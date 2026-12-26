import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import {
  isBlockedIp,
  resolveAndValidatePublicUrl,
  safePublicFetch,
} from '../src/utils/accessControl.ts';
import { parseWorkspaceBundle } from '../src/utils/workspace.ts';

const TEST_TOKEN = `phase6-test-token-${crypto.randomBytes(24).toString('hex')}`;
const WRONG_TOKEN = `phase6-wrong-token-${crypto.randomBytes(24).toString('hex')}`;
const CSRF_HEADER = { 'X-Requested-With': 'IKECodespace' };

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      srv.close(() => resolve(addr.port));
    });
    srv.on('error', reject);
  });
}

async function waitForHealth(baseUrl, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${baseUrl}/api/health`);
      if (res.ok) return;
    } catch {
      // keep polling
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Server at ${baseUrl} did not become healthy within ${timeoutMs}ms`);
}

function startServer({ port, dbFile, accessToken }) {
  const env = {
    ...process.env,
    NODE_ENV: 'production',
    PORT: String(port),
    NGINX_PORT: '0',
    DEFAULT_APP_PORT: String(port),
    TURSO_DATABASE_URL: `file:${dbFile}`,
    TURSO_AUTH_TOKEN: '',
    GEMINI_API_KEY: '',
  };
  if (accessToken === undefined) {
    delete env.APP_ACCESS_TOKEN;
  } else {
    env.APP_ACCESS_TOKEN = accessToken;
  }
  delete env.SESSION_SIGNING_KEY;

  const preflight = path.resolve(process.cwd(), 'node_modules/tsx/dist/preflight.cjs');
  const loaderUrl = pathToFileURL(path.resolve(process.cwd(), 'node_modules/tsx/dist/loader.mjs')).href;
  const child = spawn(
    process.execPath,
    ['--require', preflight, '--import', loaderUrl, 'server.ts'],
    {
      cwd: process.cwd(),
      detached: true,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  let logs = '';
  child.stdout.on('data', (d) => { logs += d.toString(); });
  child.stderr.on('data', (d) => { logs += d.toString(); });
  return { child, getLogs: () => logs };
}

async function stopServer(child) {
  if (!child || child.exitCode !== null) return;
  try { process.kill(-child.pid, 'SIGTERM'); } catch {
    try { child.kill('SIGTERM'); } catch {}
  }
  await new Promise((resolve) => {
    const t = setTimeout(() => {
      try { process.kill(-child.pid, 'SIGKILL'); } catch {
        try { child.kill('SIGKILL'); } catch {}
      }
      resolve();
    }, 3000);
    child.once('exit', () => {
      clearTimeout(t);
      resolve();
    });
  });
}

async function rawReq(baseUrl, method, route, { headers = {}, body } = {}) {
  const init = {
    method,
    headers: { ...headers },
  };
  if (body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const res = await fetch(`${baseUrl}${route}`, init);
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, headers: res.headers, text, json };
}

function extractCookiePair(setCookie) {
  assert.ok(setCookie, 'Expected Set-Cookie header');
  const first = setCookie.split(';')[0];
  assert.ok(first.startsWith('ike_session='), `Unexpected cookie: ${first}`);
  return first;
}

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ike-phase6-'));
const dbFile = path.join(tmpDir, 'turso-test.db');

const ALL_PROTECTED_ROUTES = [
  ['GET', '/api/auth/session'],
  ['POST', '/api/auth/logout'],
  ['GET', '/api/models/availability'],
  ['GET', '/api/models/discover'],
  ['GET', '/api/models/routing-status'],
  ['POST', '/api/models/verify', { provider: 'invalid-provider' }],
  ['GET', '/api/tasks'],
  ['GET', '/api/tasks/nonexistent-id'],
  ['DELETE', '/api/tasks/nonexistent-id'],
  ['GET', '/api/journal/status'],
  ['GET', '/api/tasks/nonexistent-id/journal'],
  ['GET', '/api/hacker-news?category=top&limit=1'],
  ['POST', '/api/connectors/github/import', { repo: '../invalid' }],
  ['POST', '/api/connectors/http-fetch', { url: 'http://127.0.0.1' }],
  ['POST', '/api/pdf/generate', { title: '', sections: [] }],
  ['POST', '/api/agent/stream', {}],
];

// Note: GET /api/hacker-news and GET /api/models/discover may make non-AI outbound HTTP calls;
// verify auth status only (pass/fail is "not 401/403/503"). Keep zero live model calls.

let activeChild = null;
try {
  // =========================================================================
  // 1) Fail-closed: missing APP_ACCESS_TOKEN
  // =========================================================================
  {
    const port = await getFreePort();
    const baseUrl = `http://127.0.0.1:${port}`;
    const srv = startServer({ port, dbFile, accessToken: undefined });
    activeChild = srv.child;
    await waitForHealth(baseUrl);

    const health = await rawReq(baseUrl, 'GET', '/api/health');
    assert.equal(health.status, 200, 'health should remain public');

    const tasks = await rawReq(baseUrl, 'GET', '/api/tasks');
    assert.equal(tasks.status, 503);
    assert.equal(tasks.json?.code, 'ACCESS_TOKEN_NOT_CONFIGURED');

    const login = await rawReq(baseUrl, 'POST', '/api/auth/login', {
      headers: CSRF_HEADER,
      body: { token: TEST_TOKEN },
    });
    assert.equal(login.status, 503);
    assert.equal(login.json?.code, 'ACCESS_TOKEN_NOT_CONFIGURED');

    await stopServer(srv.child);
    activeChild = null;
    console.log('PASS fail_closed_missing_token');
  }

  // =========================================================================
  // 2) Fail-closed: short APP_ACCESS_TOKEN (< 32 chars)
  // =========================================================================
  {
    const port = await getFreePort();
    const baseUrl = `http://127.0.0.1:${port}`;
    const srv = startServer({ port, dbFile, accessToken: 'too-short-31-chars-12345678901' });
    activeChild = srv.child;
    await waitForHealth(baseUrl);

    const health = await rawReq(baseUrl, 'GET', '/api/health');
    assert.equal(health.status, 200);

    const tasks = await rawReq(baseUrl, 'GET', '/api/tasks');
    assert.equal(tasks.status, 503);
    assert.equal(tasks.json?.code, 'ACCESS_TOKEN_NOT_CONFIGURED');

    const withBearer = await rawReq(baseUrl, 'GET', '/api/tasks', {
      headers: { Authorization: 'Bearer too-short-31-chars-12345678901' },
    });
    assert.equal(withBearer.status, 503);
    assert.equal(withBearer.json?.code, 'ACCESS_TOKEN_NOT_CONFIGURED');

    await stopServer(srv.child);
    activeChild = null;
    console.log('PASS fail_closed_short_token');
  }

  // =========================================================================
  // 3) Full route matrix + CSRF + SSRF + rate limits
  // =========================================================================
  {
    const port = await getFreePort();
    const baseUrl = `http://127.0.0.1:${port}`;
    const srv = startServer({ port, dbFile, accessToken: TEST_TOKEN });
    activeChild = srv.child;
    await waitForHealth(baseUrl);

    // Health always 200
    const health = await rawReq(baseUrl, 'GET', '/api/health');
    assert.equal(health.status, 200);

    // Login cookie flow + attribute assertions
    const loginOk = await rawReq(baseUrl, 'POST', '/api/auth/login', {
      headers: { ...CSRF_HEADER, Origin: baseUrl },
      body: { token: TEST_TOKEN },
    });
    assert.equal(loginOk.status, 200, `Expected 200 on valid login, got ${loginOk.status}: ${loginOk.text}`);
    const setCookie = loginOk.headers.get('set-cookie') || '';
    for (const attr of ['HttpOnly', 'Secure', 'SameSite=None', 'Partitioned']) {
      assert.ok(setCookie.includes(attr), `Set-Cookie missing ${attr}: ${setCookie}`);
    }
    const cookiePair = extractCookiePair(setCookie);

    // Check every protected route without token, wrong bearer, wrong cookie, right bearer, right cookie
    const routeSummary = [];
    for (const [method, route, body] of ALL_PROTECTED_ROUTES) {
      const noTok = await rawReq(baseUrl, method, route, { body });
      assert.equal(noTok.status, 401, `${method} ${route} without token expected 401, got ${noTok.status}`);

      const wrongBearer = await rawReq(baseUrl, method, route, {
        headers: { Authorization: `Bearer ${WRONG_TOKEN}` },
        body,
      });
      assert.equal(wrongBearer.status, 401, `${method} ${route} wrong bearer expected 401, got ${wrongBearer.status}`);

      const wrongCookie = await rawReq(baseUrl, method, route, {
        headers: { Cookie: 'ike_session=bad.1234567890123.invalidsig' },
        body,
      });
      assert.equal(wrongCookie.status, 401, `${method} ${route} wrong cookie expected 401, got ${wrongCookie.status}`);

      const rightBearer = await rawReq(baseUrl, method, route, {
        headers: { Authorization: `Bearer ${TEST_TOKEN}` },
        body,
      });
      assert.ok(
        ![401, 403, 503].includes(rightBearer.status),
        `${method} ${route} right bearer failed auth (${rightBearer.status}): ${rightBearer.text.slice(0, 200)}`,
      );

      const rightCookie = await rawReq(baseUrl, method, route, {
        headers: { Cookie: cookiePair, ...CSRF_HEADER, Origin: baseUrl },
        body,
      });
      assert.ok(
        ![401, 403, 503].includes(rightCookie.status),
        `${method} ${route} right cookie failed auth (${rightCookie.status}): ${rightCookie.text.slice(0, 200)}`,
      );

      routeSummary.push(`${method} ${route} [no:${noTok.status} wrongB:${wrongBearer.status} wrongC:${wrongCookie.status} okB:${rightBearer.status} okC:${rightCookie.status}]`);
    }
    console.log(`PASS route_matrix (${routeSummary.length} routes + /api/health)`);
    for (const line of routeSummary) console.log(`  ${line}`);

    // CSRF tests on cookie-authenticated write routes + login
    const csrfTargets = [
      ['POST', '/api/auth/login', { token: TEST_TOKEN }],
      ['POST', '/api/connectors/github/import', { repo: '../invalid' }],
      ['DELETE', '/api/tasks/nonexistent-id', undefined],
      ['POST', '/api/connectors/http-fetch', { url: 'http://127.0.0.1' }],
      ['POST', '/api/auth/logout', undefined],
    ];
    for (const [method, route, body] of csrfTargets) {
      const noHeader = await rawReq(baseUrl, method, route, {
        headers: { Cookie: cookiePair, Origin: baseUrl },
        body,
      });
      assert.equal(noHeader.status, 403, `CSRF missing header on ${method} ${route} expected 403, got ${noHeader.status}`);
      assert.equal(noHeader.json?.code, 'CSRF_CHECK_FAILED');

      const badOrigin = await rawReq(baseUrl, method, route, {
        headers: { Cookie: cookiePair, ...CSRF_HEADER, Origin: 'https://evil.example' },
        body,
      });
      assert.equal(badOrigin.status, 403, `CSRF bad Origin on ${method} ${route} expected 403, got ${badOrigin.status}`);
      assert.equal(badOrigin.json?.code, 'CSRF_CHECK_FAILED');
    }
    // Verify X-Forwarded-Host CSRF matching behind proxy still works
    const xfhOk = await rawReq(baseUrl, 'POST', '/api/connectors/http-fetch', {
      headers: {
        Cookie: cookiePair,
        ...CSRF_HEADER,
        'X-Forwarded-Host': 'app.example.test',
        Origin: 'https://app.example.test',
      },
      body: { url: 'http://127.0.0.1' },
    });
    assert.equal(xfhOk.status, 400, `Expected CSRF pass (SSRF 400) with matching X-Forwarded-Host, got ${xfhOk.status}`);
    const xfhBad = await rawReq(baseUrl, 'POST', '/api/connectors/http-fetch', {
      headers: {
        Cookie: cookiePair,
        ...CSRF_HEADER,
        'X-Forwarded-Host': 'app.example.test',
        Origin: 'https://evil.example',
      },
      body: { url: 'http://127.0.0.1' },
    });
    assert.equal(xfhBad.status, 403, `Expected CSRF 403 with mismatched Origin vs X-Forwarded-Host, got ${xfhBad.status}`);
    console.log(`PASS csrf_matrix (${csrfTargets.length} write routes + X-Forwarded-Host check)`);

    // Verify removed /api/sync/* routes no longer exist (still protected by auth middleware -> 404 when authed)
    for (const [m, r] of [['POST', '/api/sync/create'], ['GET', '/api/sync/AAAAAA'], ['PUT', '/api/sync/AAAAAA']]) {
      const res = await rawReq(baseUrl, m, r, {
        headers: { Authorization: `Bearer ${TEST_TOKEN}` },
        body: m === 'GET' ? undefined : { snapshot: {} },
      });
      assert.equal(res.status, 404, `Removed sync route ${m} ${r} expected 404, got ${res.status}`);
    }
    console.log('PASS sync_routes_removed (POST/GET/PUT /api/sync/* -> 404)');

    // SSRF via POST /api/connectors/http-fetch
    const ssrfUrls = [
      'http://127.0.0.1:8080',
      'http://localhost',
      'http://localhost.',
      'http://169.254.169.254/latest/meta-data/',
      'http://metadata.google.internal/',
      'http://metadata.goog/',
      'http://10.0.0.1',
      'http://172.16.0.1',
      'http://192.168.1.1',
      'http://100.64.0.1',
      'http://[::1]',
      'http://[::ffff:127.0.0.1]',
      'http://2130706433',
      'http://0x7f000001',
      'http://0177.0.0.1',
      'file:///etc/passwd',
      'ftp://example.com',
      'https://user:pass@example.com',
    ];
    for (const url of ssrfUrls) {
      const r = await rawReq(baseUrl, 'POST', '/api/connectors/http-fetch', {
        headers: { Authorization: `Bearer ${TEST_TOKEN}` },
        body: { url },
      });
      assert.equal(r.status, 400, `SSRF URL not blocked (${r.status}): ${url} -> ${r.text}`);
      assert.equal(r.json?.ok, false);
    }
    console.log(`PASS ssrf_http_fetch_blocked (${ssrfUrls.length} payloads)`);

    // SSRF / path traversal via POST /api/connectors/github/import
    const badRepos = [
      'http://127.0.0.1/owner/repo',
      'https://evil.example/owner/repo',
      'http://github.com/owner/repo',
      '../evil',
      'owner/..',
      './repo',
    ];
    for (const repo of badRepos) {
      const r = await rawReq(baseUrl, 'POST', '/api/connectors/github/import', {
        headers: { Authorization: `Bearer ${TEST_TOKEN}` },
        body: { repo },
      });
      assert.equal(r.status, 400, `GitHub import payload not blocked (${r.status}): ${repo} -> ${r.text}`);
    }
    console.log(`PASS ssrf_github_import_blocked (${badRepos.length} payloads)`);

    // Single-user: /api/agent/stream is NOT per-IP rate-limited (12 consecutive empty calls -> all 400, zero 429)
    for (let i = 1; i <= 12; i++) {
      const r = await rawReq(baseUrl, 'POST', '/api/agent/stream', {
        headers: { Authorization: `Bearer ${TEST_TOKEN}` },
        body: {},
      });
      assert.equal(r.status, 400, `agent stream request #${i} expected 400 (no rate limit), got ${r.status}`);
    }
    console.log('PASS agent_stream_no_per_client_limit (12/12 -> 400, 0 x 429)');

    // Global failed-login limiter (5 failed attempts -> 6th wrong token returns 429),
    // AND correct APP_ACCESS_TOKEN MUST STILL SUCCEED (200) and reset the failed-login window.
    let login429 = null;
    for (let i = 1; i <= 6; i++) {
      const r = await rawReq(baseUrl, 'POST', '/api/auth/login', {
        headers: { ...CSRF_HEADER, 'X-Forwarded-For': `198.51.100.${i}` },
        body: { token: WRONG_TOKEN },
      });
      if (i <= 5) {
        assert.equal(r.status, 401, `login fail #${i} expected 401, got ${r.status}`);
      } else {
        login429 = r;
      }
    }
    assert.equal(login429?.status, 429, `Expected 429 on 6th global failed login, got ${login429?.status}`);
    assert.ok(Number(login429?.headers.get('retry-after')) >= 1, 'Expected Retry-After header on login 429');

    // Correct token MUST NOT be locked out even while failed-login limiter is at 429
    const validAfterLockout = await rawReq(baseUrl, 'POST', '/api/auth/login', {
      headers: { ...CSRF_HEADER, 'X-Forwarded-For': '203.0.113.100' },
      body: { token: TEST_TOKEN },
    });
    assert.equal(validAfterLockout.status, 200, `Expected 200 with valid token during lockout, got ${validAfterLockout.status}`);
    assert.ok((validAfterLockout.headers.get('set-cookie') || '').includes('HttpOnly'));

    // Successful login resets the global failed-login window
    const wrongAfterReset = await rawReq(baseUrl, 'POST', '/api/auth/login', {
      headers: { ...CSRF_HEADER },
      body: { token: WRONG_TOKEN },
    });
    assert.equal(wrongAfterReset.status, 401, `Expected fresh 401 after reset, got ${wrongAfterReset.status}`);
    console.log(`PASS global_failed_login_limiter (5x401 -> 6th 429 Retry-After=${login429.headers.get('retry-after')} -> valid 200 -> reset 401)`);

    // Verify JSON Export/Import round-trips all 17 workspace fields previously carried by sync
    const sampleSnapshot = {
      version: 6,
      exportedAt: '2026-12-26T00:00:00.000Z',
      runs: [{ id: 'r1', title: 'Run 1', messages: [], steps: [], createdAt: '2026-12-26T00:00:00.000Z', updatedAt: '2026-12-26T00:00:00.000Z' }],
      artifacts: [{ id: 'a1', filename: 'out.pdf', title: 'Out', kind: 'pdf', mimeType: 'application/pdf', sizeBytes: 10, base64Data: 'AA==', createdAt: '2026-12-26T00:00:00.000Z' }],
      projectFiles: [{ path: 'index.html', content: '<h1>hi</h1>', language: 'html', updatedAt: '2026-12-26T00:00:00.000Z', source: 'user' }],
      codingFiles: [{ path: 'app.ts', content: 'export {}', language: 'typescript', updatedAt: '2026-12-26T00:00:00.000Z', source: 'user' }],
      codingRuns: [{ id: 'cr1', title: 'CR1', messages: [], steps: [], createdAt: '2026-12-26T00:00:00.000Z', updatedAt: '2026-12-26T00:00:00.000Z' }],
      toolLinks: [{ id: 't1', name: 'Docs', url: 'https://example.com', category: 'Docs' }],
      skills: [{ id: 's1', name: 'Skill', description: 'd', triggers: ['x'], instructions: 'i', enabled: true, updatedAt: '2026-12-26T00:00:00.000Z' }],
      subAgents: [{ id: 'sa1', slug: 'coder', name: 'Coder', description: 'd', role: 'specialist', instructions: 'i', toolPermissions: ['project_read'], enabled: true, builtIn: true, updatedAt: '2026-12-26T00:00:00.000Z' }],
      personas: [{ id: 'p1', name: 'Default', description: 'd', instructions: 'i', updatedAt: '2026-12-26T00:00:00.000Z' }],
      connectors: [{ id: 'c1', name: 'GH', description: 'd', kind: 'builtin', builtInId: 'github', enabled: true }],
      modelConfig: { id: 'gemini-helium', mode: 'model', thinkingLevel: 'auto', autoRouteEnabled: true, freeOnlyRouting: true },
      savedDiffs: [{ id: 'd1', runId: 'r1', path: 'app.ts', before: 'a', after: 'b', added: 1, removed: 1, createdAt: '2026-12-26T00:00:00.000Z' }],
      usageRecords: [{ id: 'u1', dateKey: '2026-12-26', weekKey: '2026-W52', modelId: 'gemini-helium', source: 'workspace', inputTokens: 1, outputTokens: 2, estimated: false, createdAt: '2026-12-26T00:00:00.000Z' }],
      quotaConfig: { dailyTokenLimit: 1000, weeklyTokenLimit: 5000, warningPercent: 80 },
      dynamicMcpRouting: true,
    };
    const roundTripped = parseWorkspaceBundle(JSON.stringify(sampleSnapshot));
    assert.deepEqual(Object.keys(roundTripped).sort(), Object.keys(sampleSnapshot).sort());
    assert.deepEqual(roundTripped, sampleSnapshot);
    console.log(`PASS workspace_export_import_roundtrip (${Object.keys(sampleSnapshot).length} fields exact match)`);

    await stopServer(srv.child);
    activeChild = null;
  }

  // =========================================================================
  // 4) Unit tests for SSRF DNS, redirects, size cap, timeout, allowlist
  // =========================================================================
  {
    // Blocked IP checks
    for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.5.4', '192.168.0.1', '169.254.169.254', '100.64.0.1', '::1', '::ffff:127.0.0.1', '::ffff:192.168.0.1', 'fe80::1', 'fc00::1', '64:ff9b::127.0.0.1']) {
      assert.equal(isBlockedIp(ip), true, `Expected blocked IP: ${ip}`);
    }
    assert.equal(isBlockedIp('93.184.216.34'), false);

    // DNS resolving to blocked IPs
    for (const badIp of ['127.0.0.1', '169.254.169.254', '10.1.2.3', '::ffff:192.168.0.1']) {
      await assert.rejects(
        () => resolveAndValidatePublicUrl('https://attacker.example/', {
          lookupFn: async () => [
            { address: '93.184.216.34', family: 4 },
            { address: badIp, family: badIp.includes(':') ? 6 : 4 },
          ],
        }),
        /blocked/i,
      );
    }

    // Host allowlist & requireHttps
    await assert.rejects(
      () => resolveAndValidatePublicUrl('https://evil.example/file.js', {
        allowedHosts: ['raw.githubusercontent.com'],
        requireHttps: true,
        lookupFn: async () => [{ address: '93.184.216.34', family: 4 }],
      }),
      /not allowed/i,
    );
    await assert.rejects(
      () => resolveAndValidatePublicUrl('http://raw.githubusercontent.com/a/b/main/c.js', {
        allowedHosts: ['raw.githubusercontent.com'],
        requireHttps: true,
        lookupFn: async () => [{ address: '93.184.216.34', family: 4 }],
      }),
      /only https/i,
    );

    // Mock http.request to test redirect blocking, size cap, and timeout without weakening IP rules
    const origHttpRequest = http.request;
    const publicLookup = async () => [{ address: '93.184.216.34', family: 4 }];
    try {
      // Redirect to metadata / localhost
      for (const target of ['http://169.254.169.254/latest/meta-data/', 'http://127.0.0.1/admin']) {
        http.request = (_url, _opts, cb) => {
          const req = new EventEmitter();
          req.destroy = (err) => { if (err) req.emit('error', err); };
          req.end = () => {
            const res = new EventEmitter();
            res.statusCode = 302;
            res.headers = { location: target };
            res.resume = () => {};
            res.destroy = () => {};
            process.nextTick(() => cb(res));
          };
          return req;
        };
        await assert.rejects(
          () => safePublicFetch('http://public.example/start', { lookupFn: publicLookup, maxRedirects: 3 }),
          /blocked/i,
        );
      }

      // Size cap abort
      http.request = (_url, _opts, cb) => {
        const req = new EventEmitter();
        req.destroy = () => {};
        req.end = () => {
          const res = new EventEmitter();
          res.statusCode = 200;
          res.headers = {};
          res.destroy = () => {};
          process.nextTick(() => {
            cb(res);
            res.emit('data', Buffer.alloc(600, 'A'));
            res.emit('data', Buffer.alloc(600, 'B'));
            res.emit('end');
          });
        };
        return req;
      };
      await assert.rejects(
        () => safePublicFetch('http://public.example/big', { lookupFn: publicLookup, maxBytes: 1024 }),
        /size limit/i,
      );

      // Slow-drip timeout abort
      http.request = (_url, _opts, cb) => {
        const req = new EventEmitter();
        let timer = null;
        req.destroy = (err) => {
          if (timer) clearInterval(timer);
          if (err) req.emit('error', err);
        };
        req.end = () => {
          const res = new EventEmitter();
          res.statusCode = 200;
          res.headers = {};
          res.destroy = () => {};
          process.nextTick(() => {
            cb(res);
            timer = setInterval(() => res.emit('data', Buffer.from('x')), 40);
          });
        };
        return req;
      };
      await assert.rejects(
        () => safePublicFetch('http://public.example/slow', { lookupFn: publicLookup, timeoutMs: 120 }),
        /timed out/i,
      );
    } finally {
      http.request = origHttpRequest;
    }

    console.log('PASS ssrf_unit_dns_redirect_size_timeout');
  }

  // =========================================================================
  // 5) Client bundle check (dist/)
  // =========================================================================
  {
    const distDir = path.resolve(process.cwd(), 'dist');
    assert.ok(fs.existsSync(distDir), 'dist/ directory missing; run build first');
    const files = [];
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (/\.(js|css|html|json|map)$/i.test(entry.name)) files.push(full);
      }
    };
    walk(distDir);
    let hits = 0;
    for (const file of files) {
      const content = fs.readFileSync(file, 'utf8');
      if (content.includes(TEST_TOKEN) || content.includes('process.env.APP_ACCESS_TOKEN') || content.includes('APP_ACCESS_TOKEN')) {
        // Allow user-facing setup message? No, AuthGate intentionally avoids printing env name; check strictly.
        console.error(`BUNDLE_HIT: ${path.relative(process.cwd(), file)}`);
        hits++;
      }
    }
    assert.equal(hits, 0, `Found ${hits} bundle reference(s) to access token`);
    console.log(`PASS client_bundle_clean (${files.length} dist files scanned)`);
  }

  console.log('ALL_PHASE6_SECURITY_TESTS_PASSED');
} finally {
  if (activeChild) await stopServer(activeChild);
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
