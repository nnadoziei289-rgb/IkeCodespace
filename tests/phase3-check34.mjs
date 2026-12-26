import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI } from '@google/genai';
import { redactSecrets } from './verify-models.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const LOG_DIR = path.resolve(__dirname, 'logs');
const SERVER_URL = process.env.PHASE3_SERVER_URL?.trim() || 'http://127.0.0.1:3000';
const MODEL_ID = 'gemini-3.5-flash-lite';
const TIMEOUT_MS = Number(process.env.FLASH_LITE_TIMEOUT_MS) || 60_000;

const READ_TOOL = [
  {
    type: 'function',
    name: 'read_project_file',
    description: 'Read a file from the virtual workspace by path.',
    parameters: {
      type: 'object',
      properties: { path: { type: 'string' } },
      required: ['path'],
    },
  },
];

const VIRTUAL_FILES = new Map([
  ['probe.txt', { path: 'probe.txt', content: 'VALUE=NOVA-88', language: 'plaintext' }],
]);

const TEST_PROMPT =
  'Remember context tag FOXTROT-41. Call read_project_file on "probe.txt" immediately (do not call update_swarm_state first). After receiving the file content, reply ONLY with the exact value and FOXTROT-41.';

function extractOutputText(steps, fallbackText) {
  let out = '';
  for (const s of steps || []) {
    if (s?.type === 'model_output' && Array.isArray(s.content)) {
      for (const p of s.content) {
        if (p?.type === 'text' && typeof p.text === 'string') out += p.text;
      }
    }
  }
  return (out || fallbackText || '').trim();
}

function summarizeRawStreamEvent(ev) {
  return {
    event_type: ev?.event_type ?? null,
    index: ev?.index ?? null,
    step: ev?.step
      ? {
          type: ev.step.type ?? null,
          id: ev.step.id ?? null,
          name: ev.step.name ?? null,
          content: ev.step.content ?? null,
          arguments: ev.step.arguments ?? null,
          hasSignature: Boolean(ev.step.signature),
        }
      : undefined,
    delta: ev?.delta ?? undefined,
    usage: ev?.usage ?? ev?.interaction?.usage ?? ev?.metadata?.total_usage ?? undefined,
    interactionText: ev?.interaction?.output_text ?? undefined,
  };
}

async function runDirectSdkStreamDetailed(ai, payload) {
  const startedAt = new Date().toISOString();
  const t0 = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error(`Direct SDK timeout (${TIMEOUT_MS}ms)`)), TIMEOUT_MS);

  let firstTokenMs = null;
  let completedInteraction = null;
  let latestUsage = null;
  let interactionId = null;
  const rawEvents = [];
  const textChunks = [];
  const stepsByIndex = new Map();
  const textByIndex = new Map();
  const argsJsonByIndex = new Map();

  try {
    const stream = await ai.interactions.create(
      { ...payload, stream: true },
      { timeout_ms: TIMEOUT_MS, fetch_options: { signal: controller.signal } },
    );
    for await (const ev of stream) {
      rawEvents.push(summarizeRawStreamEvent(ev));
      if (ev?.interaction?.id) interactionId = ev.interaction.id;
      if (ev?.interaction?.usage) latestUsage = ev.interaction.usage;
      if (ev?.usage) latestUsage = ev.usage;
      if (ev?.metadata?.total_usage) latestUsage = ev.metadata.total_usage;

      if (ev?.event_type === 'interaction.completed' && ev.interaction) {
        completedInteraction = ev.interaction;
      } else if (ev?.event_type === 'step.start' && typeof ev.index === 'number' && ev.step) {
        const cloned = { ...ev.step };
        stepsByIndex.set(ev.index, cloned);
        if (cloned.type === 'model_output' && Array.isArray(cloned.content)) {
          const initialText = cloned.content
            .filter((p) => p?.type === 'text' && typeof p.text === 'string')
            .map((p) => p.text)
            .join('');
          if (initialText) {
            textChunks.push({ source: 'step.start', index: ev.index, text: initialText });
            textByIndex.set(ev.index, (textByIndex.get(ev.index) ?? '') + initialText);
            if (firstTokenMs === null) firstTokenMs = Date.now() - t0;
          }
        }
      } else if (ev?.event_type === 'step.delta' && typeof ev.index === 'number' && ev.delta) {
        const dType = String(ev.delta.type ?? '');
        if (firstTokenMs === null && ['text', 'thought_summary', 'arguments_delta', 'thought_signature'].includes(dType)) {
          firstTokenMs = Date.now() - t0;
        }
        const existing = stepsByIndex.get(ev.index) ?? { type: dType === 'text' ? 'model_output' : 'thought' };
        if (dType === 'text' && typeof ev.delta.text === 'string') {
          textChunks.push({ source: 'step.delta', index: ev.index, text: ev.delta.text });
          textByIndex.set(ev.index, (textByIndex.get(ev.index) ?? '') + ev.delta.text);
          existing.type = 'model_output';
          existing.content = [{ type: 'text', text: textByIndex.get(ev.index) }];
        } else if (dType === 'thought_signature' && typeof ev.delta.signature === 'string') {
          existing.signature = ev.delta.signature;
        } else if (dType === 'arguments_delta' && typeof ev.delta.arguments === 'string') {
          const nextJson = (argsJsonByIndex.get(ev.index) ?? '') + ev.delta.arguments;
          argsJsonByIndex.set(ev.index, nextJson);
          try {
            existing.arguments = JSON.parse(nextJson);
          } catch {
            // wait
          }
        }
        stepsByIndex.set(ev.index, existing);
      }
    }

    const completionMs = Date.now() - t0;
    const steps = Array.isArray(completedInteraction?.steps)
      ? completedInteraction.steps
      : Array.from(stepsByIndex.entries()).sort(([a], [b]) => a - b).map(([, s]) => s);
    const usage = completedInteraction?.usage ?? latestUsage ?? null;
    const outputText = extractOutputText(steps, completedInteraction?.output_text ?? Array.from(textByIndex.values()).join(''));
    return {
      payload,
      interactionId: completedInteraction?.id ?? interactionId,
      steps,
      usage,
      outputText,
      textChunks,
      rawEvents,
      metrics: {
        startedAt,
        completedAt: new Date().toISOString(),
        firstTokenMs,
        completionMs,
        thinkingTokens: Number(usage?.total_thought_tokens ?? 0),
      },
    };
  } finally {
    clearTimeout(timer);
  }
}

async function runServerWithDebugRaw() {
  const requestBody = {
    prompt: TEST_PROMPT,
    projectFiles: Array.from(VIRTUAL_FILES.values()),
    connectors: { googleSearch: false, urlContext: false, hackerNews: false, github: false, pdfExport: false, customHttp: [] },
    skills: [],
    subAgents: [],
    dynamicMcpRouting: true,
    debugRawTelemetry: true,
    modelConfig: {
      id: MODEL_ID,
      mode: 'model',
      thinkingLevel: 'low',
      autoRouteEnabled: false,
      freeOnlyRouting: true,
      timeoutMs: TIMEOUT_MS,
    },
  };

  const resp = await fetch(`${SERVER_URL}/api/agent/stream`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'IKECodespace' },
    body: JSON.stringify(requestBody),
    signal: AbortSignal.timeout(TIMEOUT_MS + 10_000),
  });
  if (!resp.ok || !resp.body) {
    throw new Error(`Server error ${resp.status}: ${await resp.text().catch(() => '')}`);
  }

  const reader = resp.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let taskId = null;
  const sseFrames = [];
  const debugRounds = [];
  const roundMetrics = [];
  let donePayload = null;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let sepIdx;
    while ((sepIdx = buffer.indexOf('\n\n')) !== -1) {
      const frame = buffer.slice(0, sepIdx);
      buffer = buffer.slice(sepIdx + 2);
      let eventType = 'message';
      const dataLines = [];
      for (const line of frame.split('\n')) {
        if (line.startsWith('event:')) eventType = line.slice(6).trim();
        else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
      }
      if (dataLines.length === 0) continue;
      let parsed = null;
      try {
        parsed = JSON.parse(dataLines.join('\n'));
      } catch {
        continue;
      }
      if (eventType === 'debug_raw_round') {
        debugRounds.push({
          round: parsed.round,
          candidateId: parsed.candidateId,
          payload: parsed.payload,
          rawEvents: (parsed.rawEvents || []).map(summarizeRawStreamEvent),
        });
      } else {
        sseFrames.push({ event: eventType, data: parsed });
      }
      if (eventType === 'task_state' && parsed?.id) taskId = parsed.id;
      if (eventType === 'round_metrics') roundMetrics.push(parsed);
      if (eventType === 'done') donePayload = parsed;
    }
  }

  if (taskId) {
    await fetch(`${SERVER_URL}/api/tasks/${encodeURIComponent(taskId)}`, {
      method: 'DELETE',
      headers: { 'X-Requested-With': 'IKECodespace' },
    }).catch(() => null);
  }

  return {
    requestPrompt: TEST_PROMPT,
    taskId,
    deletedTaskById: Boolean(taskId),
    outputText: String(donePayload?.text ?? ''),
    roundMetrics,
    debugRounds,
    sseTextFrames: sseFrames.filter((f) => f.event === 'text'),
  };
}

async function runDirectSequence(ai, round1Payload, buildRound2Payload) {
  const r1 = await runDirectSdkStreamDetailed(ai, round1Payload);
  const fc = r1.steps.find((s) => s?.type === 'function_call' && s?.name === 'read_project_file');
  if (!fc?.id || !r1.interactionId) {
    return { ok: false, r1, r2: null, reason: 'Round 1 did not emit read_project_file call' };
  }
  const entry = VIRTUAL_FILES.get(String(fc.arguments?.path ?? ''));
  const toolRes = entry ? { ok: true, ...entry } : { ok: false, error: 'File not found' };
  const r2Payload = buildRound2Payload({
    interactionId: r1.interactionId,
    callId: fc.id,
    resultJson: JSON.stringify(toolRes),
  });
  const r2 = await runDirectSdkStreamDetailed(ai, r2Payload);
  return {
    ok: r2.outputText.toUpperCase().includes('FOXTROT-41') && r2.outputText.toUpperCase().includes('NOVA-88'),
    outputText: r2.outputText,
    r1,
    r2,
  };
}

async function main() {
  const dryRun = process.argv.slice(2).includes('--dry-run');
  const estimate = {
    checks: ['check3_raw_chunks_and_prompts', 'check4_payload_diff_and_identical_rerun'],
    targetModel: MODEL_ID,
    geminiHeliumRequests: 0,
    plannedRequests: {
      serverDebugRun: 2,
      directOriginalPayload: 2,
      directIdenticalToServerPayload: 2,
    },
    totalEstimatedRequests: 6,
  };

  console.log('=== CHECK 3 & CHECK 4 REQUEST ESTIMATE ===');
  console.log(JSON.stringify(estimate, null, 2));
  if (dryRun) {
    console.log('Dry run requested; exiting before live API calls.');
    return;
  }

  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    console.error('GEMINI_API_KEY missing');
    process.exit(1);
  }
  const ai = new GoogleGenAI({ apiKey });

  // 1) Server run with raw payload + raw stream event capture
  const serverRun = await runServerWithDebugRaw();

  // 2) Direct run with original differing payload
  const directOriginal = await runDirectSequence(
    ai,
    {
      model: MODEL_ID,
      system_instruction: 'Use the provided tool directly without unnecessary planning calls.',
      input: TEST_PROMPT,
      tools: READ_TOOL,
      generation_config: { thinking_level: 'low' },
    },
    ({ interactionId, callId, resultJson }) => ({
      model: MODEL_ID,
      previous_interaction_id: interactionId,
      input: [{ type: 'function_result', call_id: callId, name: 'read_project_file', result: resultJson }],
      generation_config: { thinking_level: 'low' },
    }),
  );

  // 3) Direct run with IDENTICAL payload to Server Round 1 & Round 2
  const serverR1Payload = serverRun.debugRounds[0]?.payload;
  const serverR2Payload = serverRun.debugRounds[1]?.payload;
  if (!serverR1Payload || !serverR2Payload) {
    throw new Error(`Expected 2 server rounds in debugRounds, got ${serverRun.debugRounds.length}`);
  }

  const directIdentical = await runDirectSequence(
    ai,
    {
      model: MODEL_ID,
      system_instruction: serverR1Payload.system_instruction,
      input: serverR1Payload.input,
      tools: serverR1Payload.tools,
      generation_config: serverR1Payload.generation_config,
    },
    ({ interactionId, callId, resultJson }) => ({
      model: MODEL_ID,
      previous_interaction_id: interactionId,
      input: [{ type: 'function_result', call_id: callId, name: 'read_project_file', result: resultJson }],
      tools: serverR2Payload.tools,
      generation_config: serverR2Payload.generation_config,
    }),
  );

  const report = redactSecrets({
    ranAt: new Date().toISOString(),
    modelId: MODEL_ID,
    estimate,
    serverRun,
    directOriginal,
    directIdentical,
  });

  fs.mkdirSync(LOG_DIR, { recursive: true });
  const latestPath = path.join(LOG_DIR, 'check34-latest.json');
  fs.writeFileSync(latestPath, JSON.stringify(report, null, 2), 'utf8');

  console.log('\n=== CHECK 3 & 4 RESULTS SUMMARY ===');
  console.log('1) Server Run:');
  console.log(`   output="${serverRun.outputText}" taskDeletedById=${serverRun.deletedTaskById} (${serverRun.taskId})`);
  for (const r of serverRun.debugRounds) {
    const rTextDeltas = r.rawEvents.filter((e) => e.delta?.type === 'text').map((e) => e.delta.text);
    const rMetric = serverRun.roundMetrics.find((m) => m.round === r.round);
    console.log(`   [Server R${r.round}] sysLen=${String(r.payload.system_instruction ?? '').length} toolsCount=${(r.payload.tools || []).length} genConfig=${JSON.stringify(r.payload.generation_config)} rawTextDeltas=${JSON.stringify(rTextDeltas)} thinkingTokens=${rMetric?.thinkingTokens}`);
  }
  console.log('2) Direct (Original Differing Payload):');
  console.log(`   output="${directOriginal.outputText}"`);
  for (const [idx, r] of [directOriginal.r1, directOriginal.r2].entries()) {
    if (!r) continue;
    const rTextDeltas = r.rawEvents.filter((e) => e.delta?.type === 'text').map((e) => e.delta.text);
    console.log(`   [DirectOrig R${idx + 1}] sysLen=${String(r.payload.system_instruction ?? '').length} toolsCount=${(r.payload.tools || []).length} genConfig=${JSON.stringify(r.payload.generation_config)} rawTextDeltas=${JSON.stringify(rTextDeltas)} thinkingTokens=${r.metrics.thinkingTokens} usage=${JSON.stringify(r.usage)}`);
  }
  console.log('3) Direct (IDENTICAL Payload to Server):');
  console.log(`   output="${directIdentical.outputText}"`);
  for (const [idx, r] of [directIdentical.r1, directIdentical.r2].entries()) {
    if (!r) continue;
    const rTextDeltas = r.rawEvents.filter((e) => e.delta?.type === 'text').map((e) => e.delta.text);
    console.log(`   [DirectSame R${idx + 1}] sysLen=${String(r.payload.system_instruction ?? '').length} toolsCount=${(r.payload.tools || []).length} genConfig=${JSON.stringify(r.payload.generation_config)} rawTextDeltas=${JSON.stringify(rTextDeltas)} thinkingTokens=${r.metrics.thinkingTokens} usage=${JSON.stringify(r.usage)}`);
  }
  console.log(`Saved redacted log to: ${path.relative(process.cwd(), latestPath)}`);
}

main().catch((err) => {
  console.error('Fatal in phase3-check34:', redactSecrets(err?.message ?? String(err)));
  process.exit(1);
});
