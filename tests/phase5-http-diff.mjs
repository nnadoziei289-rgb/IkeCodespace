import 'dotenv/config';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { GoogleGenAI } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const LOG_DIR = path.resolve(__dirname, 'logs');
const PRELOAD_URL = pathToFileURL(path.resolve(__dirname, 'phase5-http-capture-preload.mjs')).href;
const MODEL_ID = 'gemini-3.5-flash-lite';
const RUNS = 5;

const VIRTUAL_FILES = [
  { path: 'probe.txt', content: 'VALUE=NOVA-88', language: 'plaintext' },
];
const TEST_PROMPT =
  'Remember context tag FOXTROT-41. Call read_project_file on "probe.txt" immediately (do not call update_swarm_state first). After receiving the file content, reply ONLY with the exact value and FOXTROT-41.';

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = http.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      srv.close((err) => (err ? reject(err) : resolve(addr.port)));
    });
  });
}

async function stopChildGroup(child) {
  if (!child || child.exitCode !== null) return;
  const done = new Promise((resolve) => {
    const t = setTimeout(resolve, 3000);
    child.once('exit', () => {
      clearTimeout(t);
      resolve();
    });
  });
  try {
    process.kill(-child.pid, 'SIGKILL');
  } catch {
    try {
      child.kill('SIGKILL');
    } catch {
      // gone
    }
  }
  await done;
}

async function startCapturedServer({ port, captureFile, dbPath, tasksPath }) {
  const preflight = path.resolve(process.cwd(), 'node_modules/tsx/dist/preflight.cjs');
  const loaderUrl = pathToFileURL(path.resolve(process.cwd(), 'node_modules/tsx/dist/loader.mjs')).href;
  const child = spawn(
    process.execPath,
    ['--import', PRELOAD_URL, '--require', preflight, '--import', loaderUrl, 'server.ts'],
    {
      cwd: process.cwd(),
      detached: true,
      env: {
        ...process.env,
        PORT: String(port),
        DISABLE_HMR: 'true',
        NODE_ENV: 'development',
        JOURNAL_DB_PATH: dbPath,
        TASKS_STORE_PATH: tasksPath,
        PHASE5_HTTP_CAPTURE_FILE: captureFile,
        PHASE5_CAPTURE_SOURCE: 'server',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  let logs = '';
  child.stdout?.on('data', (d) => (logs += d.toString('utf8')));
  child.stderr?.on('data', (d) => (logs += d.toString('utf8')));
  const baseUrl = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 25_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`Server exited: ${logs.slice(-800)}`);
    try {
      const r = await fetch(`${baseUrl}/api/journal/status`, { signal: AbortSignal.timeout(1000) });
      if (r.ok) return { child, baseUrl };
    } catch {
      // retry
    }
    await sleep(150);
  }
  await stopChildGroup(child);
  throw new Error(`Timed out starting captured server: ${logs.slice(-800)}`);
}

function readNdjson(filePath) {
  if (!fs.existsSync(filePath)) return [];
  return fs
    .readFileSync(filePath, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

function deepDiff(a, b, p = '$', diffs = []) {
  if (a === b) return diffs;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object') {
    diffs.push({ path: p, server: a, direct: b });
    return diffs;
  }
  if (Array.isArray(a) !== Array.isArray(b)) {
    diffs.push({ path: p, server: a, direct: b });
    return diffs;
  }
  if (Array.isArray(a)) {
    const maxLen = Math.max(a.length, b.length);
    for (let i = 0; i < maxLen; i++) {
      deepDiff(a[i], b[i], `${p}[${i}]`, diffs);
    }
    return diffs;
  }
  const keys = Array.from(new Set([...Object.keys(a), ...Object.keys(b)])).sort();
  for (const k of keys) {
    if (!(k in a)) diffs.push({ path: `${p}.${k}`, server: '<missing>', direct: b[k] });
    else if (!(k in b)) diffs.push({ path: `${p}.${k}`, server: a[k], direct: '<missing>' });
    else deepDiff(a[k], b[k], `${p}.${k}`, diffs);
  }
  return diffs;
}

async function runServerOnce(baseUrl) {
  const resp = await fetch(`${baseUrl}/api/agent/stream`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'IKECodespace' },
    body: JSON.stringify({
      prompt: TEST_PROMPT,
      projectFiles: VIRTUAL_FILES,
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
        timeoutMs: 60_000,
      },
    }),
    signal: AbortSignal.timeout(70_000),
  });
  const reader = resp.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  let taskId = null;
  let doneData = null;
  let errorData = null;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let idx;
    while ((idx = buf.indexOf('\n\n')) !== -1) {
      const frame = buf.slice(0, idx);
      buf = buf.slice(idx + 2);
      let event = 'message';
      const lines = [];
      for (const l of frame.split('\n')) {
        if (l.startsWith('event:')) event = l.slice(6).trim();
        else if (l.startsWith('data:')) lines.push(l.slice(5).trim());
      }
      if (!lines.length) continue;
      try {
        const parsed = JSON.parse(lines.join('\n'));
        if (event === 'task_state' && parsed?.id) taskId = parsed.id;
        if (event === 'done') doneData = parsed;
        if (event === 'error') errorData = parsed;
      } catch {
        // ignore
      }
    }
  }
  if (taskId) {
    await fetch(`${baseUrl}/api/tasks/${encodeURIComponent(taskId)}`, {
      method: 'DELETE',
      headers: { 'X-Requested-With': 'IKECodespace' },
    }).catch(() => null);
  }
  return { taskId, text: doneData?.text ?? null, error: errorData };
}

async function runDirectOnce(ai, serverR1Body, serverR2Body) {
  let r1Id = null;
  let fc = null;
  const r1Payload = { ...serverR1Body, stream: true };
  const s1 = await ai.interactions.create(r1Payload);
  for await (const ev of s1) {
    if (ev?.interaction?.id) r1Id = ev.interaction.id;
    if (ev?.event_type === 'interaction.completed' && Array.isArray(ev.interaction?.steps)) {
      fc = ev.interaction.steps.find((s) => s?.type === 'function_call' && s?.name === 'read_project_file');
    }
  }
  if (!r1Id || !fc?.id) {
    return { ok: false, error: 'Direct R1 missing interactionId or read_project_file call' };
  }
  const r2Payload = {
    ...serverR2Body,
    previous_interaction_id: r1Id,
    input: [
      {
        type: 'function_result',
        call_id: fc.id,
        name: 'read_project_file',
        result: JSON.stringify({ ok: true, path: 'probe.txt', content: 'VALUE=NOVA-88', language: 'plaintext' }),
      },
    ],
    stream: true,
  };
  let text = '';
  const s2 = await ai.interactions.create(r2Payload);
  for await (const ev of s2) {
    if (ev?.event_type === 'step.delta' && ev.delta?.type === 'text') text += ev.delta.text;
    if (ev?.event_type === 'interaction.completed' && ev.interaction?.output_text) text = ev.interaction.output_text;
  }
  return { ok: true, text: text.trim() };
}

async function main() {
  const dryRun = process.argv.slice(2).includes('--dry-run');
  const estimate = {
    phase: 5,
    item: '5_http_wire_capture_and_5x_thought_tokens',
    model: MODEL_ID,
    geminiHeliumRequests: 0,
    serverRuns: RUNS,
    directRuns: RUNS,
    estimatedTotalRequests: RUNS * 4,
  };
  console.log('=== PHASE 5 HTTP DIFF ESTIMATE ===');
  console.log(JSON.stringify(estimate, null, 2));
  if (dryRun) return;

  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) throw new Error('GEMINI_API_KEY missing');

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'p5-http-diff-'));
  const serverCapFile = path.join(tmpRoot, 'server.ndjson');
  const directCapFile = path.join(tmpRoot, 'direct.ndjson');
  const dbPath = path.join(tmpRoot, 'journal.sqlite');
  const tasksPath = path.join(tmpRoot, 'tasks.json');
  const serverPort = await getFreePort();

  // Direct SDK calls happen in a child node process with the exact same preload interceptor
  const srv = await startCapturedServer({ port: serverPort, captureFile: serverCapFile, dbPath, tasksPath });
  const serverSummary = [];
  const directSummary = [];

  try {
    for (let i = 1; i <= RUNS; i++) {
      const beforeCount = readNdjson(serverCapFile).length;
      const out = await runServerOnce(srv.baseUrl);
      const added = readNdjson(serverCapFile).slice(beforeCount);
      if (added.some((r) => r.responseStatus === 429) || out.error?.status === 429) {
        serverSummary.push({ run: i, hit429: true, error: out.error });
        break;
      }
      serverSummary.push({
        run: i,
        output: out.text,
        rounds: added.map((r, idx) => ({
          round: idx + 1,
          status: r.responseStatus,
          thoughtTokens: r.thoughtTokens,
          totalTokens: r.usage?.total_tokens ?? null,
        })),
      });
    }
  } finally {
    await stopChildGroup(srv.child);
  }

  const serverRecords = readNdjson(serverCapFile);
  if (serverRecords.length < 2) {
    throw new Error(`Expected >=2 captured server HTTP requests, got ${serverRecords.length}`);
  }
  const serverR1Body = serverRecords[0].requestBody;
  const serverR2Body = serverRecords[1].requestBody;

  // Save bodies for child Direct runner
  const bodiesFile = path.join(tmpRoot, 'bodies.json');
  fs.writeFileSync(bodiesFile, JSON.stringify({ serverR1Body, serverR2Body }), 'utf8');

  const directRunnerCode = `
    import { GoogleGenAI } from '@google/genai';
    import fs from 'node:fs';
    const { serverR1Body, serverR2Body } = JSON.parse(fs.readFileSync(${JSON.stringify(bodiesFile)}, 'utf8'));
    const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
    const out = [];
    for (let i = 1; i <= ${RUNS}; i++) {
      try {
        let r1Id = null, fc = null;
        const s1 = await ai.interactions.create({ ...serverR1Body, stream: true });
        for await (const ev of s1) {
          if (ev?.interaction?.id) r1Id = ev.interaction.id;
          if (ev?.event_type === 'step.start' && ev.step?.type === 'function_call' && ev.step?.name === 'read_project_file') {
            fc = { id: ev.step.id, name: ev.step.name };
          }
          if (ev?.event_type === 'interaction.completed' && Array.isArray(ev.interaction?.steps)) {
            const found = ev.interaction.steps.find((s) => s?.type === 'function_call' && s?.name === 'read_project_file');
            if (found?.id) fc = found;
          }
        }
        if (!r1Id || !fc?.id) { out.push({ run: i, error: 'missing r1 call' }); continue; }
        let text = '';
        const s2 = await ai.interactions.create({
          ...serverR2Body,
          previous_interaction_id: r1Id,
          input: [{ type: 'function_result', call_id: fc.id, name: 'read_project_file', result: JSON.stringify({ ok: true, path: 'probe.txt', language: 'plaintext', content: 'VALUE=NOVA-88' }) }],
          stream: true,
        });
        for await (const ev of s2) {
          if (ev?.event_type === 'step.delta' && ev.delta?.type === 'text') text += ev.delta.text;
          if (ev?.event_type === 'interaction.completed' && ev.interaction?.output_text) text = ev.interaction.output_text;
        }
        out.push({ run: i, output: text.trim() });
      } catch (err) {
        out.push({ run: i, error: err?.message || String(err), status: err?.status || null });
        if (err?.status === 429) break;
      }
    }
    fs.writeFileSync(${JSON.stringify(path.join(tmpRoot, 'direct-out.json'))}, JSON.stringify(out), 'utf8');
  `;
  const directScriptPath = path.join(__dirname, '.tmp-p5-direct-run.mjs');
  fs.writeFileSync(directScriptPath, directRunnerCode, 'utf8');

  try {
    await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ['--import', PRELOAD_URL, directScriptPath], {
        cwd: process.cwd(),
        env: {
          ...process.env,
          PHASE5_HTTP_CAPTURE_FILE: directCapFile,
          PHASE5_CAPTURE_SOURCE: 'direct',
        },
        stdio: 'inherit',
      });
      child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`Direct runner exited ${code}`))));
    });
  } finally {
    fs.rmSync(directScriptPath, { force: true });
  }

  const directRecords = readNdjson(directCapFile);
  const directOuts = JSON.parse(fs.readFileSync(path.join(tmpRoot, 'direct-out.json'), 'utf8'));
  for (let i = 0; i < directOuts.length; i++) {
    const pair = directRecords.slice(i * 2, i * 2 + 2);
    directSummary.push({
      ...directOuts[i],
      rounds: pair.map((r, idx) => ({
        round: idx + 1,
        status: r.responseStatus,
        thoughtTokens: r.thoughtTokens,
        totalTokens: r.usage?.total_tokens ?? null,
      })),
    });
  }

  // Diff actual outgoing wire URL, headers, and body for Round 1 & Round 2
  const r1HeaderDiff = deepDiff(serverRecords[0].requestHeaders, directRecords[0]?.requestHeaders);
  const r1BodyDiff = deepDiff(serverRecords[0].requestBody, directRecords[0]?.requestBody);
  const r2HeaderDiff = deepDiff(serverRecords[1].requestHeaders, directRecords[1]?.requestHeaders);
  const r2BodyDiff = deepDiff(serverRecords[1].requestBody, directRecords[1]?.requestBody);

  const report = {
    ranAt: new Date().toISOString(),
    model: MODEL_ID,
    estimate,
    wireDiffs: {
      round1UrlSame: serverRecords[0].url === directRecords[0]?.url,
      round2UrlSame: serverRecords[1].url === directRecords[1]?.url,
      round1Headers: r1HeaderDiff,
      round1Body: r1BodyDiff,
      round2Headers: r2HeaderDiff,
      round2Body: r2BodyDiff,
    },
    sampleWireRequests: {
      serverRound1: serverRecords[0],
      directRound1: directRecords[0],
      serverRound2: serverRecords[1],
      directRound2: directRecords[1],
    },
    serverSummary,
    directSummary,
  };

  fs.mkdirSync(LOG_DIR, { recursive: true });
  const outPath = path.join(LOG_DIR, 'phase5-http-diff-latest.json');
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2), 'utf8');
  fs.rmSync(tmpRoot, { recursive: true, force: true });

  console.log('\n=== WIRE DIFF SUMMARY ===');
  console.log(JSON.stringify({
    round1UrlSame: report.wireDiffs.round1UrlSame,
    round2UrlSame: report.wireDiffs.round2UrlSame,
    round1HeaderDiffCount: r1HeaderDiff.length,
    round1HeaderDiffs: r1HeaderDiff,
    round1BodyDiffCount: r1BodyDiff.length,
    round1BodyDiffs: r1BodyDiff,
    round2HeaderDiffCount: r2HeaderDiff.length,
    round2HeaderDiffs: r2HeaderDiff,
    round2BodyDiffCount: r2BodyDiff.length,
    round2BodyDiffs: r2BodyDiff,
  }, null, 2));

  console.log('\n=== THOUGHT TOKENS (5x SERVER vs 5x DIRECT) ===');
  console.log('SERVER:', JSON.stringify(serverSummary));
  console.log('DIRECT:', JSON.stringify(directSummary));
  console.log(`\nSaved redacted report to: ${path.relative(process.cwd(), outPath)}`);
}

main().catch((err) => {
  console.error('Fatal in phase5-http-diff:', err?.message ?? String(err));
  process.exit(1);
});
