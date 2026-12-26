import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createClient } from '@libsql/client';
import { pathToFileURL } from 'node:url';

const TEST_ACCESS_TOKEN = `p5-aba-test-token-${crypto.randomBytes(24).toString('hex')}`;
const AUTH_HEADERS = { Authorization: `Bearer ${TEST_ACCESS_TOKEN}` };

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
  throw new Error(`Port ${port} still open after SIGKILL`);
}

async function startChildServer({ port, mockBaseUrl, dbPath, tasksPath }) {
  const preflight = path.resolve(process.cwd(), 'node_modules/tsx/dist/preflight.cjs');
  const loaderUrl = pathToFileURL(path.resolve(process.cwd(), 'node_modules/tsx/dist/loader.mjs')).href;
  const child = spawn(process.execPath, ['--require', preflight, '--import', loaderUrl, 'server.ts'], {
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
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '';
  child.stdout?.on('data', (d) => (logs += d.toString('utf8')));
  child.stderr?.on('data', (d) => (logs += d.toString('utf8')));
  const baseUrl = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 25_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`Child exited: ${logs.slice(-800)}`);
    try {
      const r = await fetch(`${baseUrl}/api/journal/status`, {
        headers: AUTH_HEADERS,
        signal: AbortSignal.timeout(1000),
      });
      if (r.ok) return { child, baseUrl, pid: child.pid };
    } catch {
      // retry
    }
    await sleep(150);
  }
  await stopChildGroup(child);
  throw new Error(`Timed out starting child server: ${logs.slice(-800)}`);
}

async function consumeSse(resp) {
  const reader = resp.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  const events = [];
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let idx;
    while ((idx = buf.indexOf('\n\n')) !== -1) {
      const frame = buf.slice(0, idx);
      buf = buf.slice(idx + 2);
      let event = 'message';
      const dataLines = [];
      for (const line of frame.split('\n')) {
        if (line.startsWith('event:')) event = line.slice(6).trim();
        else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
      }
      if (!dataLines.length) continue;
      try {
        events.push({ event, data: JSON.parse(dataLines.join('\n')) });
      } catch {
        events.push({ event, data: dataLines.join('\n') });
      }
    }
  }
  return events;
}

async function queryRows(dbPath, where = '1=1') {
  const client = createClient({ url: `file:${dbPath}` });
  try {
    const res = await client.execute(
      `SELECT seq, task_id, event_type, stage, call_id, action_id, payload_json FROM journal_events WHERE ${where} ORDER BY seq ASC`,
    );
    return res.rows;
  } finally {
    client.close();
  }
}

async function waitForRows(dbPath, predicate, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fs.existsSync(dbPath)) {
      try {
        const res = predicate(await queryRows(dbPath));
        if (res) return res;
      } catch {
        // retry
      }
    }
    await sleep(50);
  }
  throw new Error('Timed out waiting for journal rows');
}

async function main() {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'p5-aba-kill-'));
  const dbPath = path.join(tmpRoot, 'turso.db');
  const tasksPath = path.join(tmpRoot, 'tasks.json');
  const mockPort = await getFreePort();
  const serverPort = await getFreePort();

  let holdRound2 = true;
  let replayAttempt = 0;
  const mock = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      const msgs = Array.isArray(body.messages) ? body.messages : [];
      const hasToolRes = msgs.some((m) => m.role === 'tool');
      if (!hasToolRes) {
        // Single unacknowledged round emits A -> B -> A on the same file
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            id: 'chat-aba-r1',
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: null,
                  tool_calls: [
                    { id: 'call_aba_1', type: 'function', function: { name: 'write_project_file', arguments: JSON.stringify({ path: 'aba.txt', content: 'A' }) } },
                    { id: 'call_aba_2', type: 'function', function: { name: 'write_project_file', arguments: JSON.stringify({ path: 'aba.txt', content: 'B' }) } },
                    { id: 'call_aba_3', type: 'function', function: { name: 'write_project_file', arguments: JSON.stringify({ path: 'aba.txt', content: 'A' }) } },
                  ],
                },
              },
            ],
            usage: { prompt_tokens: 50, completion_tokens: 30, total_tokens: 80 },
          }),
        );
        return;
      }
      if (holdRound2) {
        // Hang after A->B->A write_outcomes commit so SIGKILL fires before Round 2 completes
        return;
      }
      replayAttempt += 1;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          id: `chat-aba-r2-${replayAttempt}`,
          choices: [{ message: { role: 'assistant', content: 'ABA_REPLAY_COMPLETE' } }],
          usage: { prompt_tokens: 50, completion_tokens: 10, total_tokens: 60 },
        }),
      );
    });
  });
  await new Promise((r) => mock.listen(mockPort, '127.0.0.1', r));
  const mockBaseUrl = `http://127.0.0.1:${mockPort}/v1`;

  let srv = await startChildServer({ port: serverPort, mockBaseUrl, dbPath, tasksPath });
  try {
    const abortCtrl = new AbortController();
    const inflight = fetch(`${srv.baseUrl}/api/agent/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...AUTH_HEADERS },
      body: JSON.stringify({
        prompt: 'Write A then B then A to aba.txt',
        projectFiles: [],
        modelConfig: { id: 'local-openai-compat', mode: 'model', autoRouteEnabled: false, freeOnlyRouting: true },
      }),
      signal: abortCtrl.signal,
    }).catch(() => null);

    // Wait until all 3 write_outcomes commit AND Round 2 begins (unacked round)
    const taskId = await waitForRows(dbPath, (rows) => {
      const outcomes = rows.filter((r) => r.event_type === 'write_outcome');
      const r2 = rows.find((r) => r.stage === 'calling_model_round_2');
      return outcomes.length === 3 && r2 ? outcomes[0].task_id : null;
    });

    const preKillOutcomes = (await queryRows(dbPath, `event_type = 'write_outcome'`)).map((r) => {
      const p = JSON.parse(String(r.payload_json));
      return p.writtenFile?.content;
    });
    assert.deepEqual(preKillOutcomes, ['A', 'B', 'A'], 'All 3 writes A->B->A must execute pre-kill');

    // Kill real server process group with SIGKILL
    const oldPid = srv.pid;
    await stopChildGroup(srv.child);
    await verifyPortClosed(serverPort);
    abortCtrl.abort();
    await inflight;

    // Restart fresh server & resume
    holdRound2 = false;
    srv = await startChildServer({ port: serverPort, mockBaseUrl, dbPath, tasksPath });
    assert.notEqual(srv.pid, oldPid);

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

    const fileWriteEvents = events.filter((e) => e.event === 'file_write' && e.data?.path === 'aba.txt');
    const finalFileContent = fileWriteEvents.length ? fileWriteEvents[fileWriteEvents.length - 1].data.content : null;
    assert.equal(finalFileContent, 'A', 'Recovered aba.txt content after SIGKILL must be A');

    // Verify zero duplicate write_outcomes after resume
    const postKillOutcomes = (await queryRows(dbPath, `event_type = 'write_outcome'`)).map((r) => {
      const p = JSON.parse(String(r.payload_json));
      return p.writtenFile?.content;
    });
    assert.deepEqual(postKillOutcomes, ['A', 'B', 'A'], 'Must not duplicate any write on resume after SIGKILL');

    const journalRes = await (await fetch(`${srv.baseUrl}/api/tasks/${encodeURIComponent(taskId)}/journal`, { headers: AUTH_HEADERS })).json();
    assert.equal(journalRes.unknownWrites.length, 0);

    console.log(
      '[P5-ABA-SIGKILL] PASSED:',
      JSON.stringify({
        taskId,
        oldPid,
        newPid: srv.pid,
        preKillOutcomes,
        postKillOutcomes,
        finalFileContent,
        doneText: doneEvt.text,
      }),
    );
  } finally {
    await stopChildGroup(srv.child);
    await new Promise((r) => mock.close(r));
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('ABA kill test failed:', err);
  process.exit(1);
});
