import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createClient } from '@libsql/client';
import { pathToFileURL } from 'node:url';

const TEST_ACCESS_TOKEN = `p4-kill-test-token-${crypto.randomBytes(24).toString('hex')}`;
const AUTH_HEADERS = { Authorization: `Bearer ${TEST_ACCESS_TOKEN}` };

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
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

function startMockOpenAiServer(behavior) {
  const requestsLog = [];
  let onRequestHook = behavior.onRequestHook;

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', async () => {
      const bodyText = Buffer.concat(chunks).toString('utf8');
      let parsed = {};
      try {
        parsed = JSON.parse(bodyText);
      } catch {
        parsed = {};
      }
      const reqIndex = requestsLog.length + 1;
      requestsLog.push({ index: reqIndex, url: req.url, body: parsed });

      if (onRequestHook) {
        const result = await onRequestHook({ reqIndex, url: req.url, body: parsed, req, res });
        if (result === 'handled') return;
      }

      if (req.url?.includes('/models')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'mock-model' }] }));
        return;
      }

      const reply = behavior.handleChat(parsed, reqIndex);
      if (reply === 'hang') {
        // Intentionally hold socket open until process is killed or test finishes
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(reply));
    });
  });

  return {
    server,
    requestsLog,
    setOnRequestHook(fn) {
      onRequestHook = fn;
    },
    listen(port) {
      return new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
    },
    close() {
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

async function startChildServer({ port, mockBaseUrl, dbPath, tasksPath, extraEnv = {} }) {
  const preflight = path.resolve(process.cwd(), 'node_modules/tsx/dist/preflight.cjs');
  const loaderUrl = pathToFileURL(path.resolve(process.cwd(), 'node_modules/tsx/dist/loader.mjs')).href;
  const child = spawn(
    process.execPath,
    ['--require', preflight, '--import', loaderUrl, 'server.ts'],
    {
      cwd: process.cwd(),
      detached: true,
      env: {
        ...process.env,
        PORT: String(port),
        DISABLE_HMR: 'true',
        NODE_ENV: 'development',
        TURSO_DATABASE_URL: `file:${dbPath}`,
        TURSO_AUTH_TOKEN: '',
        APP_ACCESS_TOKEN: TEST_ACCESS_TOKEN,
        OPENAI_COMPAT_BASE_URL: mockBaseUrl,
        OPENAI_COMPAT_MODEL: 'mock-model',
        OPENAI_COMPAT_API_KEY: 'mock-compat-key',
        ...extraEnv,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );

  let logs = '';
  child.stdout?.on('data', (d) => {
    logs += d.toString('utf8');
  });
  child.stderr?.on('data', (d) => {
    logs += d.toString('utf8');
  });

  const baseUrl = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 25_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`Child server exited early (${child.exitCode}): ${logs.slice(-1000)}`);
    }
    try {
      const r = await fetch(`${baseUrl}/api/journal/status`, {
        headers: AUTH_HEADERS,
        signal: AbortSignal.timeout(1000),
      });
      if (r.ok) {
        return { child, baseUrl, pid: child.pid, getLogs: () => logs };
      }
    } catch {
      // keep polling
    }
    await sleep(150);
  }
  await stopChildGracefullyOrKill(child);
  throw new Error(`Timed out waiting for child server on ${baseUrl}. Logs:\n${logs.slice(-1000)}`);
}

async function stopChildGracefullyOrKill(child) {
  if (!child || child.exitCode !== null) return;
  const exitPromise = new Promise((resolve) => {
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
      // already gone
    }
  }
  await exitPromise;
}

async function verifyPortClosed(port) {
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    try {
      await fetch(`http://127.0.0.1:${port}/api/journal/status`, { signal: AbortSignal.timeout(300) });
      await sleep(50);
    } catch {
      return;
    }
  }
  throw new Error(`Expected port ${port} to be closed after SIGKILL`);
}

async function consumeSse(resp) {
  const reader = resp.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const events = [];
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let idx;
    while ((idx = buffer.indexOf('\n\n')) !== -1) {
      const frame = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);
      let type = 'message';
      const lines = [];
      for (const l of frame.split('\n')) {
        if (l.startsWith('event:')) type = l.slice(6).trim();
        else if (l.startsWith('data:')) lines.push(l.slice(5).trim());
      }
      if (lines.length === 0) continue;
      try {
        events.push({ event: type, data: JSON.parse(lines.join('\n')) });
      } catch {
        events.push({ event: type, data: lines.join('\n') });
      }
    }
  }
  return events;
}

async function queryJournalRows(dbPath, whereSql = '1=1') {
  const client = createClient({ url: `file:${dbPath}` });
  try {
    const res = await client.execute(`SELECT seq, task_id, event_type, stage, round, call_id, action_id, tool_name, payload_json FROM journal_events WHERE ${whereSql} ORDER BY seq ASC`);
    return res.rows;
  } finally {
    client.close();
  }
}

async function waitForJournalCondition(dbPath, predicate, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fs.existsSync(dbPath)) {
      try {
        const rows = await queryJournalRows(dbPath);
        const res = predicate(rows);
        if (res) return res;
      } catch {
        // DB may still be initializing
      }
    }
    await sleep(50);
  }
  throw new Error(`Timed out waiting for journal condition in ${dbPath}`);
}

function makeChatToolResponse(callId, filePath, content) {
  return {
    id: `chat-${callId}`,
    choices: [
      {
        message: {
          role: 'assistant',
          content: null,
          tool_calls: [
            {
              id: callId,
              type: 'function',
              function: {
                name: 'write_project_file',
                arguments: JSON.stringify({ path: filePath, content }),
              },
            },
          ],
        },
      },
    ],
    usage: { prompt_tokens: 40, completion_tokens: 15, total_tokens: 55 },
  };
}

function makeChatFinalResponse(text) {
  return {
    id: `chat-final-${Date.now()}`,
    choices: [{ message: { role: 'assistant', content: text } }],
    usage: { prompt_tokens: 60, completion_tokens: 12, total_tokens: 72 },
  };
}

// SCENARIO 1: SIGKILL BEFORE WRITE
async function testKillBeforeWrite(tmpRoot) {
  const dir = path.join(tmpRoot, 'kill-before');
  fs.mkdirSync(dir, { recursive: true });
  const dbPath = path.join(dir, 'turso.db');
  const tasksPath = path.join(dir, 'tasks.json');
  const mockPort = await getFreePort();
  const serverPort = await getFreePort();

  let phase = 'hang_first_call';
  const mock = startMockOpenAiServer({
    handleChat(body, reqIndex) {
      if (phase === 'hang_first_call') return 'hang';
      const msgs = Array.isArray(body.messages) ? body.messages : [];
      const hasToolRes = msgs.some((m) => m.role === 'tool');
      if (!hasToolRes) {
        return makeChatToolResponse('call_before_1', 'before.txt', 'BEFORE-CONTENT-101');
      }
      const userPrompt = msgs.find((m) => m.role === 'user')?.content ?? '';
      return makeChatFinalResponse(`RESUMED_BEFORE:${String(userPrompt).includes('CTX-ALPHA-11') ? 'CTX_OK' : 'CTX_LOST'}`);
    },
  });
  await mock.listen(mockPort);
  const mockBaseUrl = `http://127.0.0.1:${mockPort}/v1`;

  let srv = await startChildServer({ port: serverPort, mockBaseUrl, dbPath, tasksPath });
  try {
    // Fire agent request without awaiting completion (it will be SIGKILLed mid-flight)
    const reqAbort = new AbortController();
    const inflight = fetch(`${srv.baseUrl}/api/agent/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...AUTH_HEADERS },
      body: JSON.stringify({
        prompt: 'Context CTX-ALPHA-11: write before.txt',
        projectFiles: [{ path: 'seed.txt', content: 'SEED_DATA', language: 'plaintext' }],
        modelConfig: { id: 'local-openai-compat', mode: 'model', autoRouteEnabled: false, freeOnlyRouting: true },
      }),
      signal: reqAbort.signal,
    }).catch(() => null);

    // Wait until SQLite WAL records calling_model_round_1 (before any write_intent exists)
    const taskId = await waitForJournalCondition(dbPath, (rows) => {
      const calling = rows.find((r) => r.stage === 'calling_model_round_1');
      return calling ? calling.task_id : null;
    });

    const preKillIntents = await queryJournalRows(dbPath, `event_type = 'write_intent'`);
    assert.equal(preKillIntents.length, 0, 'Must have 0 write_intents when killed BEFORE write');

    // Hard SIGKILL of real server process group
    const oldPid = srv.pid;
    await stopChildGracefullyOrKill(srv.child);
    await verifyPortClosed(serverPort);
    reqAbort.abort();
    await inflight;

    // Restart fresh server process on same SQLite WAL DB
    phase = 'resumed';
    srv = await startChildServer({ port: serverPort, mockBaseUrl, dbPath, tasksPath });
    assert.notEqual(srv.pid, oldPid, 'Restarted server must have a fresh PID');

    const preResumeTask = await (await fetch(`${srv.baseUrl}/api/tasks/${encodeURIComponent(taskId)}`, { headers: AUTH_HEADERS })).json();
    assert.equal(preResumeTask.id, taskId);
    assert.equal(preResumeTask.status, 'recoverable');

    const resumeResp = await fetch(`${srv.baseUrl}/api/agent/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...AUTH_HEADERS },
      body: JSON.stringify({
        resumeTaskId: taskId,
        modelConfig: { id: 'local-openai-compat', mode: 'model', autoRouteEnabled: false, freeOnlyRouting: true },
      }),
    });
    const events = await consumeSse(resumeResp);
    const doneEvt = events.find((e) => e.event === 'done')?.data;
    assert.equal(doneEvt?.succeeded, true);
    assert.ok(String(doneEvt?.text ?? '').includes('CTX_OK'), `Lost context across kill-before-write: ${doneEvt?.text}`);

    const intents = await queryJournalRows(dbPath, `event_type = 'write_intent'`);
    const outcomes = await queryJournalRows(dbPath, `event_type = 'write_outcome'`);
    assert.equal(intents.length, 1);
    assert.equal(outcomes.length, 1);

    const taskAfter = await (await fetch(`${srv.baseUrl}/api/tasks/${encodeURIComponent(taskId)}`, { headers: AUTH_HEADERS })).json();
    assert.equal(taskAfter.status, 'completed');
    assert.ok(taskAfter.modifiedFiles.includes('before.txt'));
    console.log(`[KILL-BEFORE-WRITE] PASSED: taskId=${taskId}, writeIntents=1, writeOutcomes=1, text=${doneEvt.text}`);
  } finally {
    await stopChildGracefullyOrKill(srv.child);
    await mock.close();
  }
}

// SCENARIO 2: SIGKILL DURING WRITE (between write_intent and write_outcome)
async function testKillDuringWrite(tmpRoot) {
  const dir = path.join(tmpRoot, 'kill-during');
  fs.mkdirSync(dir, { recursive: true });
  const dbPath = path.join(dir, 'turso.db');
  const tasksPath = path.join(dir, 'tasks.json');
  const mockPort = await getFreePort();
  const serverPort = await getFreePort();

  const mock = startMockOpenAiServer({
    handleChat(body) {
      const msgs = Array.isArray(body.messages) ? body.messages : [];
      const toolMsg = msgs.find((m) => m.role === 'tool');
      if (!toolMsg) {
        return makeChatToolResponse('call_during_1', 'during.txt', 'DURING-CONTENT-202');
      }
      const userPrompt = msgs.find((m) => m.role === 'user')?.content ?? '';
      return makeChatFinalResponse(
        `RESUMED_DURING:${String(userPrompt).includes('CTX-BRAVO-22') ? 'CTX_OK' : 'CTX_LOST'}:TOOL=${toolMsg.content}`,
      );
    },
  });
  await mock.listen(mockPort);
  const mockBaseUrl = `http://127.0.0.1:${mockPort}/v1`;

  // Start server with 2500ms artificial window between write_intent and execution
  let srv = await startChildServer({
    port: serverPort,
    mockBaseUrl,
    dbPath,
    tasksPath,
    extraEnv: { PHASE4_TEST_WRITE_DELAY_MS: '2500' },
  });

  try {
    const reqAbort = new AbortController();
    const inflight = fetch(`${srv.baseUrl}/api/agent/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...AUTH_HEADERS },
      body: JSON.stringify({
        prompt: 'Context CTX-BRAVO-22: write during.txt',
        projectFiles: [],
        modelConfig: { id: 'local-openai-compat', mode: 'model', autoRouteEnabled: false, freeOnlyRouting: true },
      }),
      signal: reqAbort.signal,
    }).catch(() => null);

    // Wait for write_intent committed to WAL with NO write_outcome yet
    const intentRow = await waitForJournalCondition(dbPath, (rows) => {
      const intent = rows.find((r) => r.event_type === 'write_intent');
      const outcome = rows.find((r) => r.event_type === 'write_outcome');
      return intent && !outcome ? intent : null;
    });

    // SIGKILL RIGHT IN THE MIDDLE OF WRITE EXECUTION WINDOW
    const oldPid = srv.pid;
    await stopChildGracefullyOrKill(srv.child);
    await verifyPortClosed(serverPort);
    reqAbort.abort();
    await inflight;

    const taskId = intentRow.task_id;
    const actionId = intentRow.action_id;

    // Restart server cleanly WITHOUT write delay
    srv = await startChildServer({ port: serverPort, mockBaseUrl, dbPath, tasksPath });
    assert.notEqual(srv.pid, oldPid, 'Restarted server must have a fresh PID');

    // Confirm task status is awaiting_confirmation
    const taskCheck = await (await fetch(`${srv.baseUrl}/api/tasks/${encodeURIComponent(taskId)}`, { headers: AUTH_HEADERS })).json();
    assert.equal(taskCheck.status, 'awaiting_confirmation', 'Task crashed mid-write must await confirmation');
    assert.equal(taskCheck.pendingWriteConfirmations.length, 1);

    // Attempt resume WITHOUT confirmation -> MUST refuse auto-retry & ask user
    const unconfirmedResp = await fetch(`${srv.baseUrl}/api/agent/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...AUTH_HEADERS },
      body: JSON.stringify({
        resumeTaskId: taskId,
        modelConfig: { id: 'local-openai-compat', mode: 'model', autoRouteEnabled: false, freeOnlyRouting: true },
      }),
    });
    const unconfirmedEvents = await consumeSse(unconfirmedResp);
    const confirmReq = unconfirmedEvents.find((e) => e.event === 'confirmation_required');
    const errEvt = unconfirmedEvents.find((e) => e.event === 'error');
    assert.ok(confirmReq, 'Must emit confirmation_required when outcome is unknown');
    assert.equal(errEvt?.data?.code, 'WRITE_OUTCOME_UNKNOWN');
    assert.equal(errEvt?.data?.status, 409);

    // Still only 1 write_intent and 0 write_outcomes (never auto-retried)
    assert.equal((await queryJournalRows(dbPath, `event_type = 'write_intent'`)).length, 1);
    assert.equal((await queryJournalRows(dbPath, `event_type = 'write_outcome'`)).length, 0);

    // User confirms 'skip' (e.g., user verified file already landed) -> resumes cleanly without duplicate write
    const skipResp = await fetch(`${srv.baseUrl}/api/agent/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...AUTH_HEADERS },
      body: JSON.stringify({
        resumeTaskId: taskId,
        confirmWriteResolutions: { [actionId]: 'skip' },
        modelConfig: { id: 'local-openai-compat', mode: 'model', autoRouteEnabled: false, freeOnlyRouting: true },
      }),
    });
    const skipEvents = await consumeSse(skipResp);
    const doneEvt = skipEvents.find((e) => e.event === 'done')?.data;
    assert.equal(doneEvt?.succeeded, true);
    assert.ok(String(doneEvt?.text ?? '').includes('CTX_OK'), 'Context lost across kill-during-write resume');
    assert.ok(String(doneEvt?.text ?? '').includes('"confirmedByUser":true'), 'Expected user skip confirmation in tool result');

    assert.equal((await queryJournalRows(dbPath, `event_type = 'write_intent'`)).length, 1, 'Skipped unknown write must NOT create second write_intent');
    assert.equal((await queryJournalRows(dbPath, `event_type = 'outcome_unknown_resolved'`)).length, 1);
    console.log(`[KILL-DURING-WRITE] PASSED: taskId=${taskId}, refusedAutoRetry=true, confirmedSkipSucceeded=true`);
  } finally {
    await stopChildGracefullyOrKill(srv.child);
    await mock.close();
  }
}

// SCENARIO 3: SIGKILL AFTER WRITE (after write_outcome is committed, before Round 2 finishes)
async function testKillAfterWrite(tmpRoot) {
  const dir = path.join(tmpRoot, 'kill-after');
  fs.mkdirSync(dir, { recursive: true });
  const dbPath = path.join(dir, 'turso.db');
  const tasksPath = path.join(dir, 'tasks.json');
  const mockPort = await getFreePort();
  const serverPort = await getFreePort();

  let killOnSecondModelCall = true;
  const mock = startMockOpenAiServer({
    handleChat(body) {
      const msgs = Array.isArray(body.messages) ? body.messages : [];
      const toolMsg = msgs.find((m) => m.role === 'tool');
      if (!toolMsg) {
        return makeChatToolResponse('call_after_1', 'after.txt', 'AFTER-CONTENT-303');
      }
      if (killOnSecondModelCall) {
        // Hold Round 2 response open until test SIGKILLs the server AFTER write_outcome is already committed
        return 'hang';
      }
      const userPrompt = msgs.find((m) => m.role === 'user')?.content ?? '';
      return makeChatFinalResponse(
        `RESUMED_AFTER:${String(userPrompt).includes('CTX-CHARLIE-33') ? 'CTX_OK' : 'CTX_LOST'}`,
      );
    },
  });
  await mock.listen(mockPort);
  const mockBaseUrl = `http://127.0.0.1:${mockPort}/v1`;

  let srv = await startChildServer({ port: serverPort, mockBaseUrl, dbPath, tasksPath });
  try {
    const reqAbort = new AbortController();
    const inflight = fetch(`${srv.baseUrl}/api/agent/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...AUTH_HEADERS },
      body: JSON.stringify({
        prompt: 'Context CTX-CHARLIE-33: write after.txt',
        projectFiles: [],
        modelConfig: { id: 'local-openai-compat', mode: 'model', autoRouteEnabled: false, freeOnlyRouting: true },
      }),
      signal: reqAbort.signal,
    }).catch(() => null);

    // Wait until write_outcome IS committed AND Round 2 call has started (mock already has reqIndex >= 2)
    const outcomeRow = await waitForJournalCondition(dbPath, (rows) => {
      const outcome = rows.find((r) => r.event_type === 'write_outcome');
      const r2 = rows.find((r) => r.stage === 'calling_model_round_2');
      return outcome && r2 ? outcome : null;
    });

    // SIGKILL AFTER write_outcome committed, before Round 2 returns
    const oldPid = srv.pid;
    await stopChildGracefullyOrKill(srv.child);
    await verifyPortClosed(serverPort);
    reqAbort.abort();
    await inflight;

    const taskId = outcomeRow.task_id;
    killOnSecondModelCall = false;

    // Restart fresh child server on same WAL DB
    srv = await startChildServer({ port: serverPort, mockBaseUrl, dbPath, tasksPath });
    assert.notEqual(srv.pid, oldPid, 'Restarted server must have a fresh PID');

    // Resume task (even if mock returned tool call again or resumed pending actions, write MUST NOT execute twice)
    const resumeResp = await fetch(`${srv.baseUrl}/api/agent/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...AUTH_HEADERS },
      body: JSON.stringify({
        resumeTaskId: taskId,
        modelConfig: { id: 'local-openai-compat', mode: 'model', autoRouteEnabled: false, freeOnlyRouting: true },
      }),
    });
    const events = await consumeSse(resumeResp);
    const doneEvt = events.find((e) => e.event === 'done')?.data;
    assert.equal(doneEvt?.succeeded, true);
    assert.ok(String(doneEvt?.text ?? '').includes('CTX_OK'), 'Context lost across kill-after-write');

    // Verify strictly 1 write_intent and 1 write_outcome (zero duplicate write execution)
    const intents = await queryJournalRows(dbPath, `event_type = 'write_intent'`);
    const outcomes = await queryJournalRows(dbPath, `event_type = 'write_outcome'`);
    assert.equal(intents.length, 1, 'Completed write must NEVER be re-executed after SIGKILL');
    assert.equal(outcomes.length, 1, 'Completed write outcome must remain single');

    const taskAfter = await (await fetch(`${srv.baseUrl}/api/tasks/${encodeURIComponent(taskId)}`, { headers: AUTH_HEADERS })).json();
    assert.equal(taskAfter.status, 'completed');
    assert.ok(taskAfter.modifiedFiles.includes('after.txt'), 'Written file after.txt must be preserved after resume');
    console.log(`[KILL-AFTER-WRITE] PASSED: taskId=${taskId}, writeIntents=1, writeOutcomes=1, filePreserved=after.txt, text=${doneEvt.text}`);
  } finally {
    await stopChildGracefullyOrKill(srv.child);
    await mock.close();
  }
}

async function main() {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ikecode-p4-kill-'));
  try {
    await testKillBeforeWrite(tmpRoot);
    await testKillDuringWrite(tmpRoot);
    await testKillAfterWrite(tmpRoot);
    console.log('\nALL PHASE 4 SIGKILL CRASH RECOVERY TESTS PASSED (0 LIVE API CALLS)');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('Kill test failed:', err);
  process.exit(1);
});
