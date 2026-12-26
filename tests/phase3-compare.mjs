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

async function runDirectSdkStream(ai, payload) {
  const startedAt = new Date().toISOString();
  const t0 = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error(`Direct SDK timeout (${TIMEOUT_MS}ms)`)), TIMEOUT_MS);

  let firstTokenMs = null;
  let completedInteraction = null;
  let latestUsage = null;
  let interactionId = null;
  const stepsByIndex = new Map();
  const textByIndex = new Map();
  const argsJsonByIndex = new Map();

  try {
    const stream = await ai.interactions.create(
      { ...payload, stream: true },
      { timeout_ms: TIMEOUT_MS, fetch_options: { signal: controller.signal } },
    );
    for await (const ev of stream) {
      if (ev?.interaction?.id) interactionId = ev.interaction.id;
      if (ev?.interaction?.usage) latestUsage = ev.interaction.usage;
      if (ev?.usage) latestUsage = ev.usage;
      if (ev?.metadata?.total_usage) latestUsage = ev.metadata.total_usage;

      if (ev?.event_type === 'interaction.completed' && ev.interaction) {
        completedInteraction = ev.interaction;
      } else if (ev?.event_type === 'step.start' && typeof ev.index === 'number' && ev.step) {
        stepsByIndex.set(ev.index, { ...ev.step });
      } else if (ev?.event_type === 'step.delta' && typeof ev.index === 'number' && ev.delta) {
        const dType = String(ev.delta.type ?? '');
        if (firstTokenMs === null && ['text', 'thought_summary', 'arguments_delta', 'thought_signature'].includes(dType)) {
          firstTokenMs = Date.now() - t0;
        }
        const existing = stepsByIndex.get(ev.index) ?? { type: dType === 'text' ? 'model_output' : 'thought' };
        if (dType === 'text' && typeof ev.delta.text === 'string') {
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
            // wait for complete JSON chunk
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
      interactionId: completedInteraction?.id ?? interactionId,
      steps,
      usage,
      outputText,
      metrics: {
        startedAt,
        completedAt: new Date().toISOString(),
        firstTokenMs,
        completionMs,
        retries: 0,
        backoffMs: 0,
        thinkingTokens: Number(usage?.total_thought_tokens ?? 0),
        timeoutMs: TIMEOUT_MS,
        timedOut: false,
      },
    };
  } finally {
    clearTimeout(timer);
  }
}

async function directFlashLiteCompare(apiKey) {
  const ai = new GoogleGenAI({ apiKey });
  const roundMetrics = [];
  let requestsSent = 0;

  requestsSent += 1;
  const r1 = await runDirectSdkStream(ai, {
    model: MODEL_ID,
    system_instruction: 'Use the provided tool directly without unnecessary planning calls.',
    input: TEST_PROMPT,
    tools: READ_TOOL,
    generation_config: { thinking_level: 'low' },
  });
  const fc = r1.steps.find((s) => s?.type === 'function_call' && s?.name === 'read_project_file');
  if (!fc?.id || !r1.interactionId) {
    roundMetrics.push({ round: 1, modelId: MODEL_ID, provider: 'google', ...r1.metrics, toolTimeMs: 0 });
    return {
      ok: false,
      requestsSent,
      outputText: r1.outputText,
      roundMetrics,
      reason: 'Direct SDK Round 1 did not emit read_project_file call',
    };
  }

  const tTool = Date.now();
  const entry = VIRTUAL_FILES.get(String(fc.arguments?.path ?? ''));
  const toolRes = entry ? { ok: true, ...entry } : { ok: false, error: 'File not found' };
  const toolTimeMs = Date.now() - tTool;
  roundMetrics.push({ round: 1, modelId: MODEL_ID, provider: 'google', ...r1.metrics, toolTimeMs });

  requestsSent += 1;
  const r2 = await runDirectSdkStream(ai, {
    model: MODEL_ID,
    previous_interaction_id: r1.interactionId,
    input: [
      {
        type: 'function_result',
        call_id: fc.id,
        name: 'read_project_file',
        result: JSON.stringify(toolRes),
      },
    ],
    generation_config: { thinking_level: 'low' },
  });
  roundMetrics.push({ round: 2, modelId: MODEL_ID, provider: 'google', ...r2.metrics, toolTimeMs: 0 });

  const ok = r2.outputText.toUpperCase().includes('NOVA-88') && r2.outputText.toUpperCase().includes('FOXTROT-41');
  return {
    ok,
    requestsSent,
    outputText: r2.outputText,
    roundMetrics,
  };
}

async function serverFlashLiteCompare() {
  const resp = await fetch(`${SERVER_URL}/api/agent/stream`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'IKECodespace' },
    body: JSON.stringify({
      prompt: TEST_PROMPT,
      projectFiles: Array.from(VIRTUAL_FILES.values()),
      connectors: { googleSearch: false, urlContext: false, hackerNews: false, github: false, pdfExport: false, customHttp: [] },
      skills: [],
      subAgents: [],
      dynamicMcpRouting: true,
      modelConfig: {
        id: MODEL_ID,
        mode: 'model',
        thinkingLevel: 'low',
        autoRouteEnabled: false,
        freeOnlyRouting: true,
        timeoutMs: TIMEOUT_MS,
      },
    }),
    signal: AbortSignal.timeout(TIMEOUT_MS + 10_000),
  });

  if (!resp.ok || !resp.body) {
    return { ok: false, status: resp.status, error: await resp.text().catch(() => '') };
  }

  const reader = resp.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let taskId = null;
  const roundMetrics = [];
  let donePayload = null;
  let errorPayload = null;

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
      if (eventType === 'task_state' && parsed?.id) taskId = parsed.id;
      if (eventType === 'round_metrics') roundMetrics.push(parsed);
      if (eventType === 'done') donePayload = parsed;
      if (eventType === 'error') errorPayload = parsed;
    }
  }

  let persistedTask = null;
  if (taskId) {
    const tResp = await fetch(`${SERVER_URL}/api/tasks/${encodeURIComponent(taskId)}`).catch(() => null);
    if (tResp?.ok) persistedTask = await tResp.json();
    // Clean up temporary probe task immediately so no test artifacts remain in .data/tasks.json
    await fetch(`${SERVER_URL}/api/tasks/${encodeURIComponent(taskId)}`, {
      method: 'DELETE',
      headers: { 'X-Requested-With': 'IKECodespace' },
    }).catch(() => null);
  }

  const finalText = String(donePayload?.text ?? '');
  return {
    ok:
      Boolean(donePayload?.succeeded) &&
      finalText.toUpperCase().includes('NOVA-88') &&
      finalText.toUpperCase().includes('FOXTROT-41') &&
      roundMetrics.length >= 2,
    taskId,
    cleanedUp: Boolean(taskId),
    modelUsed: donePayload?.modelUsed ?? null,
    outputText: finalText,
    roundMetrics,
    persistedRoundMetricsCount: Array.isArray(persistedTask?.roundMetrics) ? persistedTask.roundMetrics.length : 0,
    errorPayload,
  };
}

async function main() {
  const dryRun = process.argv.slice(2).includes('--dry-run');
  const estimate = {
    phase: 3,
    targetModel: MODEL_ID,
    geminiHeliumRequestsPlanned: 0,
    directSdkEstimatedRequests: 2,
    serverPathEstimatedRequests: '2-3',
    totalEstimatedRequests: '4-5',
    configuredTimeoutsMs: {
      geminiHeliumDefault: Number(process.env.HELIUM_TIMEOUT_MS) || 180_000,
      flashLiteDefault: TIMEOUT_MS,
    },
  };

  console.log('=== PHASE 3 REQUEST ESTIMATE ===');
  console.log(JSON.stringify(estimate, null, 2));

  if (dryRun) {
    console.log('Dry run requested; exiting before live API calls.');
    return;
  }

  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    console.error('GEMINI_API_KEY is missing.');
    process.exit(1);
  }

  const direct = await directFlashLiteCompare(apiKey);
  const server = await serverFlashLiteCompare();

  const report = redactSecrets({
    phase: 3,
    ranAt: new Date().toISOString(),
    modelId: MODEL_ID,
    heliumCalled: false,
    estimate,
    direct,
    server,
  });

  fs.mkdirSync(LOG_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const stampedPath = path.join(LOG_DIR, `phase3-compare-${stamp}.json`);
  const latestPath = path.join(LOG_DIR, 'phase3-latest.json');
  fs.writeFileSync(stampedPath, JSON.stringify(report, null, 2), 'utf8');
  fs.writeFileSync(latestPath, JSON.stringify(report, null, 2), 'utf8');

  console.log('\n=== PHASE 3 DIRECT VS SERVER COMPARISON (FLASH LITE) ===');
  console.log(`Direct SDK: ok=${direct.ok} requests=${direct.requestsSent} output="${direct.outputText}"`);
  for (const m of direct.roundMetrics) {
    console.log(`  [Direct R${m.round}] start=${m.startedAt} firstToken=${m.firstTokenMs}ms completion=${m.completionMs}ms retries=${m.retries} backoff=${m.backoffMs}ms tool=${m.toolTimeMs}ms thinkingTok=${m.thinkingTokens}`);
  }
  console.log(`Server SSE: ok=${server.ok} modelUsed=${server.modelUsed} output="${server.outputText}" persistedMetrics=${server.persistedRoundMetricsCount}`);
  for (const m of server.roundMetrics || []) {
    console.log(`  [Server R${m.round}] start=${m.startedAt} firstToken=${m.firstTokenMs}ms completion=${m.completionMs}ms retries=${m.retries} backoff=${m.backoffMs}ms tool=${m.toolTimeMs}ms thinkingTok=${m.thinkingTokens}`);
  }
  console.log(`Saved redacted log: ${path.relative(process.cwd(), latestPath)}`);

  if (!direct.ok || !server.ok) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('Fatal in phase3-compare:', redactSecrets(err?.message ?? String(err)));
  process.exit(1);
});
