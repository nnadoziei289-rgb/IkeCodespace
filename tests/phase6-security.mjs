import assert from 'node:assert/strict';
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
import { apiFetch } from '../src/utils/apiFetch.ts';
import { parseWorkspaceBundle } from '../src/utils/workspace.ts';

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

function startServer({ port, dbFile }) {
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
  delete env.APP_ACCESS_TOKEN;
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

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ike-phase6-'));
const dbFile = path.join(tmpDir, 'turso-test.db');

const GET_ROUTES = [
  '/api/health',
  '/api/models/availability',
  '/api/models/discover',
  '/api/models/routing-status',
  '/api/tasks',
  '/api/tasks/nonexistent-id',
  '/api/journal/status',
  '/api/tasks/nonexistent-id/journal',
  '/api/hacker-news?category=top&limit=1',
];

const WRITE_ROUTES = [
  ['POST', '/api/models/verify', { provider: 'invalid-provider' }],
  ['DELETE', '/api/tasks/nonexistent-id', undefined],
  ['POST', '/api/connectors/github/import', { repo: '../invalid' }],
  ['POST', '/api/connectors/http-fetch', { url: 'http://127.0.0.1' }],
  ['POST', '/api/pdf/generate', { title: '', sections: [] }],
  ['POST', '/api/agent/stream', {}],
];

let activeChild = null;
try {
  // =========================================================================
  // 1) Server boots without APP_ACCESS_TOKEN; auth routes removed; CSRF on writes
  // =========================================================================
  {
    const port = await getFreePort();
    const baseUrl = `http://127.0.0.1:${port}`;
    const srv = startServer({ port, dbFile });
    activeChild = srv.child;
    await waitForHealth(baseUrl);

    // Removed auth routes return 404 (and POST without header returns 403 first)
    const authGet = await rawReq(baseUrl, 'GET', '/api/auth/session');
    assert.equal(authGet.status, 404, `GET /api/auth/session expected 404, got ${authGet.status}`);
    assert.equal(authGet.headers.get('set-cookie'), null);

    const authLogin = await rawReq(baseUrl, 'POST', '/api/auth/login', {
      headers: { ...CSRF_HEADER, Origin: baseUrl },
      body: { token: 'anything' },
    });
    assert.equal(authLogin.status, 404, `POST /api/auth/login expected 404, got ${authLogin.status}`);
    assert.equal(authLogin.headers.get('set-cookie'), null);

    const authLogout = await rawReq(baseUrl, 'POST', '/api/auth/logout', {
      headers: { ...CSRF_HEADER, Origin: baseUrl },
    });
    assert.equal(authLogout.status, 404, `POST /api/auth/logout expected 404, got ${authLogout.status}`);
    assert.equal(authLogout.headers.get('set-cookie'), null);
    console.log('PASS auth_routes_removed (/api/auth/* -> 404, no cookies)');

    // GET routes open without auth or X-Requested-With
    const getSummary = [];
    for (const route of GET_ROUTES) {
      const r = await rawReq(baseUrl, 'GET', route);
      assert.ok(
        ![401, 403, 503].includes(r.status),
        `GET ${route} failed unexpectedly (${r.status}): ${r.text.slice(0, 200)}`,
      );
      getSummary.push(`GET ${route} -> ${r.status}`);
    }
    console.log(`PASS public_get_routes (${GET_ROUTES.length} routes open without token/cookie)`);
    for (const line of getSummary) console.log(`  ${line}`);

    // Every write route enforces Origin + X-Requested-With WITHOUT a session cookie
    const writeSummary = [];
    for (const [method, route, body] of WRITE_ROUTES) {
      const noHeader = await rawReq(baseUrl, method, route, {
        headers: { Origin: baseUrl },
        body,
      });
      assert.equal(noHeader.status, 403, `${method} ${route} missing X-Requested-With expected 403, got ${noHeader.status}`);
      assert.equal(noHeader.json?.code, 'CSRF_CHECK_FAILED');

      const wrongHeader = await rawReq(baseUrl, method, route, {
        headers: { 'X-Requested-With': 'OtherApp', Origin: baseUrl },
        body,
      });
      assert.equal(wrongHeader.status, 403, `${method} ${route} wrong X-Requested-With expected 403, got ${wrongHeader.status}`);
      assert.equal(wrongHeader.json?.code, 'CSRF_CHECK_FAILED');

      const badOrigin = await rawReq(baseUrl, method, route, {
        headers: { ...CSRF_HEADER, Origin: 'https://evil.example' },
        body,
      });
      assert.equal(badOrigin.status, 403, `${method} ${route} mismatched Origin expected 403, got ${badOrigin.status}`);
      assert.equal(badOrigin.json?.code, 'CSRF_CHECK_FAILED');

      const nullOrigin = await rawReq(baseUrl, method, route, {
        headers: { ...CSRF_HEADER, Origin: 'null' },
        body,
      });
      assert.equal(nullOrigin.status, 403, `${method} ${route} Origin: null expected 403, got ${nullOrigin.status}`);
      assert.equal(nullOrigin.json?.code, 'CSRF_CHECK_FAILED');

      const matchingOrigin = await rawReq(baseUrl, method, route, {
        headers: { ...CSRF_HEADER, Origin: baseUrl },
        body,
      });
      assert.ok(
        ![401, 403, 503].includes(matchingOrigin.status),
        `${method} ${route} valid Origin+header expected non-401/403/503, got ${matchingOrigin.status}: ${matchingOrigin.text.slice(0, 200)}`,
      );

      const xfhMatch = await rawReq(baseUrl, method, route, {
        headers: {
          ...CSRF_HEADER,
          'X-Forwarded-Host': 'app.example.test',
          Origin: 'https://app.example.test',
        },
        body,
      });
      assert.ok(
        ![401, 403, 503].includes(xfhMatch.status),
        `${method} ${route} valid X-Forwarded-Host expected non-401/403/503, got ${xfhMatch.status}`,
      );

      const xfhMismatch = await rawReq(baseUrl, method, route, {
        headers: {
          ...CSRF_HEADER,
          'X-Forwarded-Host': 'app.example.test',
          Origin: 'https://evil.example',
        },
        body,
      });
      assert.equal(xfhMismatch.status, 403, `${method} ${route} mismatched X-Forwarded-Host expected 403, got ${xfhMismatch.status}`);

      writeSummary.push(
        `${method} ${route} [noHdr:${noHeader.status} badHdr:${wrongHeader.status} badOrig:${badOrigin.status} nullOrig:${nullOrigin.status} ok:${matchingOrigin.status} xfhOk:${xfhMatch.status} xfhBad:${xfhMismatch.status}]`,
      );
    }
    console.log(`PASS write_csrf_matrix (${WRITE_ROUTES.length} write routes enforced without cookies)`);
    for (const line of writeSummary) console.log(`  ${line}`);

    // Removed /api/sync/* routes stay 404
    for (const [m, r] of [['POST', '/api/sync/create'], ['GET', '/api/sync/AAAAAA'], ['PUT', '/api/sync/AAAAAA']]) {
      const res = await rawReq(baseUrl, m, r, {
        headers: m === 'GET' ? {} : CSRF_HEADER,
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
        headers: CSRF_HEADER,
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
        headers: CSRF_HEADER,
        body: { repo },
      });
      assert.equal(r.status, 400, `GitHub import payload not blocked (${r.status}): ${repo} -> ${r.text}`);
    }
    console.log(`PASS ssrf_github_import_blocked (${badRepos.length} payloads)`);

    // /api/agent/stream is not rate-limited (12 consecutive empty calls -> all 400, zero 429)
    for (let i = 1; i <= 12; i++) {
      const r = await rawReq(baseUrl, 'POST', '/api/agent/stream', {
        headers: CSRF_HEADER,
        body: {},
      });
      assert.equal(r.status, 400, `agent stream request #${i} expected 400, got ${r.status}`);
    }
    console.log('PASS agent_stream_no_per_client_limit (12/12 -> 400, 0 x 429)');

    // Export/Import round-trip of all 17 workspace fields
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
  // 2) apiFetch attaches X-Requested-With on same-origin /api/* calls
  // =========================================================================
  {
    const origFetch = globalThis.fetch;
    const calls = [];
    globalThis.fetch = async (input, init) => {
      calls.push({ input, init });
      return new Response('ok', { status: 200 });
    };
    try {
      await apiFetch('/api/agent/stream', { method: 'POST', body: '{}' });
      assert.equal(calls.length, 1);
      assert.equal(new Headers(calls[0].init?.headers).get('X-Requested-With'), 'IKECodespace');

      await apiFetch('https://external.example/api/data', { method: 'POST' });
      assert.equal(calls.length, 2);
      assert.equal(new Headers(calls[1].init?.headers).get('X-Requested-With'), null);
      console.log('PASS apiFetch_attaches_x_requested_with');
    } finally {
      globalThis.fetch = origFetch;
    }
  }

  // =========================================================================
  // 3) Unit tests for SSRF DNS, redirects, size cap, timeout, allowlist
  // =========================================================================
  {
    for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.5.4', '192.168.0.1', '169.254.169.254', '100.64.0.1', '::1', '::ffff:127.0.0.1', '::ffff:192.168.0.1', 'fe80::1', 'fc00::1', '64:ff9b::127.0.0.1']) {
      assert.equal(isBlockedIp(ip), true, `Expected blocked IP: ${ip}`);
    }
    assert.equal(isBlockedIp('93.184.216.34'), false);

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

    const origHttpRequest = http.request;
    const publicLookup = async () => [{ address: '93.184.216.34', family: 4 }];
    try {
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
  // 4) Client bundle check (dist/): ensure auth UI/routes/tokens are completely gone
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
    const forbidden = ['AuthGate', 'APP_ACCESS_TOKEN', 'SESSION_SIGNING_KEY', '/api/auth/', 'ike-auth-required'];
    let hits = 0;
    for (const file of files) {
      const content = fs.readFileSync(file, 'utf8');
      for (const term of forbidden) {
        if (content.includes(term)) {
          console.error(`BUNDLE_HIT (${term}): ${path.relative(process.cwd(), file)}`);
          hits++;
        }
      }
    }
    assert.equal(hits, 0, `Found ${hits} bundle reference(s) to removed auth`);
    console.log(`PASS client_bundle_clean (${files.length} dist files scanned, 0 auth artifacts)`);
  }

  console.log('ALL_PHASE6_SECURITY_TESTS_PASSED');
} finally {
  if (activeChild) await stopServer(activeChild);
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
