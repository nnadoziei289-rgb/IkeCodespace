import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI } from '@google/genai';
import { redactSecrets } from './verify-models.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const LOG_DIR = path.resolve(__dirname, 'logs');

const SERVER_URL = process.env.PHASE2_SERVER_URL || 'http://127.0.0.1:3000';
const TEST_MODEL = 'gemini-3.5-flash-lite';

function parseSseFrames(rawText) {
  const events = [];
  const blocks = rawText.split(/\r?\n\r?\n/);
  for (const block of blocks) {
    const trimmed = block.trim();
    if (!trimmed) continue;
    let eventName = 'message';
    const dataLines = [];
    for (const line of trimmed.split(/\r?\n/)) {
      if (line.startsWith('event:')) {
        eventName = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trim());
      }
    }
    if (dataLines.length === 0) continue;
    const rawData = dataLines.join('\n');
    let data = rawData;
    try {
      data = JSON.parse(rawData);
    } catch {
      // leave string
    }
    events.push({ event: eventName, data });
  }
  return events;
}

async function runDirectSdkMultiRound(ai) {
  const tStart = Date.now();
  const tools = [
    {
      type: 'function',
      name: 'read_project_file',
      description: 'Read the full text contents of a project file.',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string' } },
        required: ['path'],
      },
    },
  ];
  const req1 = {
    model: TEST_MODEL,
    system_instruction: 'Use the provided tool directly without unnecessary planning calls.',
    input: 'Remember context tag KILO-92. Call read_project_file with path "secret.txt". After receiving the file content, reply ONLY with the exact secret value and KILO-92.',
    tools,
    generation_config: { thinking_level: 'low' },
  };
  const t1 = Date.now();
  const r1 = await ai.interactions.create(req1);
  const r1Ms = Date.now() - t1;
  const r1Steps = Array.isArray(r1?.steps) ? r1.steps : [];
  const fc = r1Steps.find((s) => s?.type === 'function_call' && s?.name === 'read_project_file');
  const r1ThoughtSigs = r1Steps
    .filter((s) => typeof s?.signature === 'string' || typeof s?.thought_signature === 'string')
    .map((s) => ({
      type: s.type,
      len: (s.signature || s.thought_signature || '').length,
    }));

  if (!fc?.id || !r1?.id) {
    return {
      ok: false,
      requestsSent: 1,
      totalMs: Date.now() - tStart,
      reason: 'Direct SDK Round 1 did not return read_project_file function_call + interaction id',
      round1: { latencyMs: r1Ms, request: req1, steps: r1Steps.map((s) => ({ type: s.type, name: s.name })) },
    };
  }

  const toolResult = { ok: true, path: 'secret.txt', language: 'plaintext', content: 'SECRET=ALPHA-77' };
  const req2 = {
    model: TEST_MODEL,
    previous_interaction_id: r1.id,
    input: [
      {
        type: 'function_result',
        call_id: fc.id,
        name: 'read_project_file',
        result: JSON.stringify(toolResult),
      },
    ],
    tools,
    generation_config: { thinking_level: 'low' },
  };
  const t2 = Date.now();
  const r2 = await ai.interactions.create(req2);
  const r2Ms = Date.now() - t2;
  const r2Steps = Array.isArray(r2?.steps) ? r2.steps : [];
  const outputText =
    r2Steps
      .filter((s) => s?.type === 'model_output' && Array.isArray(s.content))
      .flatMap((s) => s.content)
      .filter((p) => p?.type === 'text' && typeof p.text === 'string')
      .map((p) => p.text)
      .join('') ||
    r2?.output_text ||
    '';

  const upper = outputText.toUpperCase();
  const passed = upper.includes('ALPHA-77') && upper.includes('KILO-92');
  return {
    ok: passed,
    requestsSent: 2,
    totalMs: Date.now() - tStart,
    outputText: outputText.trim(),
    hasAlpha77: upper.includes('ALPHA-77'),
    hasKilo92: upper.includes('KILO-92'),
    round1: {
      latencyMs: r1Ms,
      interactionId: r1.id,
      thoughtSignatures: r1ThoughtSigs,
      functionCall: { id: fc.id, name: fc.name, arguments: fc.arguments },
      request: req1,
    },
    round2: {
      latencyMs: r2Ms,
      interactionId: r2.id,
      request: req2,
      outputText: outputText.trim(),
    },
  };
}

async function runServerPathMultiRound() {
  const tStart = Date.now();
  const requestBody = {
    prompt:
      'Remember context tag KILO-92. Call read_project_file on "secret.txt" immediately (do not call update_swarm_state first). After receiving the file content, reply ONLY with the exact secret value and KILO-92.',
    projectFiles: [{ path: 'secret.txt', content: 'SECRET=ALPHA-77', language: 'plaintext' }],
    modelConfig: {
      id: TEST_MODEL,
      mode: 'model',
      thinkingLevel: 'low',
      autoRouteEnabled: false,
      freeOnlyRouting: true,
    },
    dynamicMcpRouting: true,
    connectors: {
      googleSearch: false,
      urlContext: false,
      hackerNews: false,
      github: false,
      pdfExport: false,
      customHttp: [],
    },
    skills: [],
    subAgents: [],
  };

  const resp = await fetch(`${SERVER_URL}/api/agent/stream`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'IKECodespace' },
    body: JSON.stringify(requestBody),
    signal: AbortSignal.timeout(90_000),
  });

  const rawBody = await resp.text();
  const events = parseSseFrames(rawBody);
  const steps = events.filter((e) => e.event === 'step').map((e) => e.data);
  const doneEv = events.find((e) => e.event === 'done')?.data ?? null;
  const errEv = events.find((e) => e.event === 'error')?.data ?? null;
  const fnCalls = steps.filter((s) => s?.type === 'function_call');
  const fnResults = steps.filter((s) => s?.type === 'function_result');
  const textEvents = events.filter((e) => e.event === 'text').map((e) => e.data?.text).filter(Boolean);
  const finalOutput = doneEv?.text || textEvents[textEvents.length - 1] || '';
  const upper = String(finalOutput).toUpperCase();

  let taskDetails = null;
  if (doneEv?.taskId) {
    const taskResp = await fetch(`${SERVER_URL}/api/tasks/${encodeURIComponent(doneEv.taskId)}`);
    if (taskResp.ok) {
      taskDetails = await taskResp.json();
    }
  }

  return {
    httpStatus: resp.status,
    ok: resp.ok && !errEv && upper.includes('ALPHA-77') && upper.includes('KILO-92'),
    totalMs: Date.now() - tStart,
    estimatedModelCallsInServer: Math.max(1, fnCalls.length > 0 ? new Set(fnCalls.map((c) => c.turn)).size + 1 : 1),
    modelUsed: doneEv?.modelUsed ?? null,
    outputText: String(finalOutput).trim(),
    hasAlpha77: upper.includes('ALPHA-77'),
    hasKilo92: upper.includes('KILO-92'),
    functionCalls: fnCalls.map((c) => ({ turn: c.turn, name: c.title, args: c.args })),
    functionResults: fnResults.map((r) => ({ turn: r.turn, name: r.title, summary: r.summary, preview: r.resultPreview })),
    thoughtStepsCount: steps.filter((s) => s?.type === 'thought').length,
    errorEvent: errEv,
    doneEvent: doneEv,
    taskRound: taskDetails?.currentRound ?? null,
    taskThoughtSignatureCount: taskDetails?.thoughtSignatureCount ?? 0,
    request: requestBody,
  };
}

async function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');

  const estimate = {
    model: TEST_MODEL,
    geminiHeliumCalls: 0,
    directSdkMultiRound: 2,
    serverStreamMultiRound: '2-3 (1 tool call round + 1 continuation round)',
    totalEstimatedRequests: '4-5',
  };

  console.log('=== PHASE 2 SERVER VS SDK ESTIMATE ===');
  console.log(JSON.stringify(estimate, null, 2));

  if (dryRun) {
    console.log('Dry run requested; exiting before live API calls.');
    return;
  }

  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    console.error('GEMINI_API_KEY is not set.');
    process.exit(1);
  }
  const ai = new GoogleGenAI({ apiKey });

  const direct = await runDirectSdkMultiRound(ai);
  const server = await runServerPathMultiRound();

  const report = redactSecrets({
    phase: 2,
    timestamp: new Date().toISOString(),
    estimate,
    direct,
    server,
    comparison: {
      directPassed: direct.ok,
      serverPassed: server.ok,
      directMs: direct.totalMs,
      serverMs: server.totalMs,
      latencyOverheadMs: server.totalMs - direct.totalMs,
      serverFunctionCalls: server.functionCalls,
    },
  });

  fs.mkdirSync(LOG_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const logPath = path.join(LOG_DIR, `phase2-compare-${stamp}.json`);
  const latestPath = path.join(LOG_DIR, 'phase2-latest.json');
  fs.writeFileSync(logPath, JSON.stringify(report, null, 2), 'utf8');
  fs.writeFileSync(latestPath, JSON.stringify(report, null, 2), 'utf8');

  console.log('\n=== PHASE 2 COMPARISON SUMMARY ===');
  console.log(JSON.stringify(report.comparison, null, 2));
  console.log(`Saved redacted log to: ${path.relative(process.cwd(), logPath)}`);
}

main().catch((err) => {
  console.error('Fatal error in phase2-compare:', redactSecrets(err?.message ?? String(err)));
  process.exit(1);
});
