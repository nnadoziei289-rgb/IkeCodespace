import crypto from 'node:crypto';
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import type { Request, Response, NextFunction } from 'express';

export const SESSION_COOKIE_NAME = 'ike_session';
export const MIN_ACCESS_TOKEN_LENGTH = 32;
export const SESSION_TTL_SECONDS = 24 * 60 * 60; // 24 hours
export const CSRF_HEADER_NAME = 'x-requested-with';
export const CSRF_HEADER_VALUE = 'IKECodespace';

export const DEFAULT_FETCH_TIMEOUT_MS = 8_000;
export const DEFAULT_FETCH_MAX_BYTES = 256 * 1024; // 256 KiB
export const DEFAULT_MAX_REDIRECTS = 3;

export const LOGIN_MAX_FAILED_ATTEMPTS = 5;
export const LOGIN_WINDOW_MS = 15 * 60 * 1000; // 15 minutes

const EPHEMERAL_FALLBACK_KEY = crypto.randomBytes(32);

export function getConfiguredAccessToken(): { ok: true; token: string } | { ok: false; reason: string } {
  const raw = process.env.APP_ACCESS_TOKEN?.trim() ?? '';
  if (!raw) {
    return {
      ok: false,
      reason: 'APP_ACCESS_TOKEN is not configured. Access is denied (fail closed).',
    };
  }
  if (raw.length < MIN_ACCESS_TOKEN_LENGTH) {
    return {
      ok: false,
      reason: `APP_ACCESS_TOKEN must be at least ${MIN_ACCESS_TOKEN_LENGTH} characters. Access is denied (fail closed).`,
    };
  }
  return { ok: true, token: raw };
}

export function constantTimeTokenMatch(provided: string, expected: string): boolean {
  const a = crypto.createHash('sha256').update(String(provided), 'utf8').digest();
  const b = crypto.createHash('sha256').update(String(expected), 'utf8').digest();
  return crypto.timingSafeEqual(a, b);
}

function getSessionSigningKey(): Buffer {
  const explicit = process.env.SESSION_SIGNING_KEY?.trim();
  if (explicit && explicit.length >= 16) {
    return crypto.createHash('sha256').update(explicit, 'utf8').digest();
  }
  const tokenRes = getConfiguredAccessToken();
  if (tokenRes.ok) {
    return crypto.createHash('sha256').update(`ike-session-v1:${tokenRes.token}`, 'utf8').digest();
  }
  return EPHEMERAL_FALLBACK_KEY;
}

export function createSignedSessionToken(nowMs = Date.now()): string {
  const nonce = crypto.randomBytes(16).toString('base64url');
  const expMs = nowMs + SESSION_TTL_SECONDS * 1000;
  const payload = `${nonce}.${expMs}`;
  const sig = crypto.createHmac('sha256', getSessionSigningKey()).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

export function verifySignedSessionToken(token: string | undefined, nowMs = Date.now()): boolean {
  if (!token) return false;
  const parts = token.split('.');
  if (parts.length !== 3) return false;
  const [nonce, expStr, sig] = parts;
  if (!nonce || !expStr || !sig || !/^\d+$/.test(expStr)) return false;
  const expMs = Number(expStr);
  if (!Number.isFinite(expMs) || expMs <= nowMs) return false;

  const payload = `${nonce}.${expStr}`;
  const expectedSig = crypto.createHmac('sha256', getSessionSigningKey()).update(payload).digest('base64url');
  const a = Buffer.from(sig, 'utf8');
  const b = Buffer.from(expectedSig, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const rawVal = part.slice(idx + 1).trim();
    try {
      out[key] = decodeURIComponent(rawVal);
    } catch {
      out[key] = rawVal;
    }
  }
  return out;
}

export function setSessionCookie(res: Response, sessionToken: string): void {
  res.setHeader(
    'Set-Cookie',
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(sessionToken)}; Path=/; HttpOnly; Secure; SameSite=None; Partitioned; Max-Age=${SESSION_TTL_SECONDS}`,
  );
}

export function clearSessionCookie(res: Response): void {
  res.setHeader(
    'Set-Cookie',
    `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; Secure; SameSite=None; Partitioned; Max-Age=0`,
  );
}

function getExpectedHost(req: Request): string {
  const xfh = req.headers['x-forwarded-host'];
  const raw = Array.isArray(xfh) ? xfh[0] : xfh;
  if (typeof raw === 'string' && raw.trim()) {
    return raw.split(',')[0].trim().toLowerCase();
  }
  return String(req.headers.host ?? '').trim().toLowerCase();
}

export function verifyCsrfRequest(req: Request): { ok: true } | { ok: false; reason: string } {
  const customHeader = String(req.headers[CSRF_HEADER_NAME] ?? '').trim();
  if (customHeader !== CSRF_HEADER_VALUE) {
    return {
      ok: false,
      reason: `Missing or invalid ${CSRF_HEADER_NAME} header.`,
    };
  }

  const originHeader = req.headers.origin;
  if (typeof originHeader === 'string' && originHeader.trim()) {
    let originHost: string;
    try {
      originHost = new URL(originHeader.trim()).host.toLowerCase();
    } catch {
      return { ok: false, reason: 'Invalid Origin header.' };
    }
    const expectedHost = getExpectedHost(req);
    if (!expectedHost || originHost !== expectedHost) {
      return { ok: false, reason: 'Origin host does not match request host.' };
    }
  }

  return { ok: true };
}

export interface GlobalFailedAttemptLimiter {
  check(nowMs?: number): { allowed: boolean; remaining: number; retryAfterSec: number };
  record(nowMs?: number): void;
  reset(): void;
}

export function createGlobalFailedAttemptLimiter(opts: {
  maxHits: number;
  windowMs: number;
}): GlobalFailedAttemptLimiter {
  let failures: number[] = [];

  const prune = (nowMs: number): void => {
    const cutoff = nowMs - opts.windowMs;
    failures = failures.filter((ts) => ts > cutoff);
  };

  return {
    check(nowMs = Date.now()) {
      prune(nowMs);
      if (failures.length >= opts.maxHits) {
        const oldest = failures[0];
        const retryAfterSec = Math.max(1, Math.ceil((oldest + opts.windowMs - nowMs) / 1000));
        return { allowed: false, remaining: 0, retryAfterSec };
      }
      return { allowed: true, remaining: opts.maxHits - failures.length, retryAfterSec: 0 };
    },
    record(nowMs = Date.now()) {
      prune(nowMs);
      failures.push(nowMs);
    },
    reset() {
      failures = [];
    },
  };
}

export function isWriteMethod(method: string): boolean {
  const upper = method.toUpperCase();
  return upper === 'POST' || upper === 'PUT' || upper === 'PATCH' || upper === 'DELETE';
}

export function requireAppAccess(req: Request, res: Response, next: NextFunction): void {
  // Health endpoint is the sole unauthenticated /api route.
  if (req.path === '/health' && req.method.toUpperCase() === 'GET') {
    next();
    return;
  }

  // Login route enforces its own fail-closed check, CSRF check, and rate limiter.
  if (req.path === '/auth/login' && req.method.toUpperCase() === 'POST') {
    next();
    return;
  }

  const tokenCfg = getConfiguredAccessToken();
  if (!tokenCfg.ok) {
    res.status(503).json({ error: tokenCfg.reason, code: 'ACCESS_TOKEN_NOT_CONFIGURED' });
    return;
  }

  // 1) Bearer header (server/CLI callers; immune to CSRF).
  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string' && authHeader.toLowerCase().startsWith('bearer ')) {
    const candidate = authHeader.slice(7).trim();
    if (candidate && constantTimeTokenMatch(candidate, tokenCfg.token)) {
      (req as Request & { authMethod?: 'bearer' | 'cookie' }).authMethod = 'bearer';
      next();
      return;
    }
    res.status(401).json({ error: 'Invalid access token.', code: 'AUTH_INVALID' });
    return;
  }

  // 2) Signed HttpOnly session cookie (browser UI; enforces CSRF on writes).
  const cookies = parseCookies(req.headers.cookie);
  const sessionToken = cookies[SESSION_COOKIE_NAME];
  if (sessionToken && verifySignedSessionToken(sessionToken)) {
    if (isWriteMethod(req.method)) {
      const csrf = verifyCsrfRequest(req);
      if (!csrf.ok) {
        res.status(403).json({ error: `CSRF check failed: ${csrf.reason}`, code: 'CSRF_CHECK_FAILED' });
        return;
      }
    }
    (req as Request & { authMethod?: 'bearer' | 'cookie' }).authMethod = 'cookie';
    next();
    return;
  }

  res.status(401).json({ error: 'Authentication required.', code: 'AUTH_REQUIRED' });
}

// ============================================================================
// SSRF hardening: strict scheme, hostname, DNS resolution, IP pinning,
// manual redirect re-validation, byte cap, and timeout enforcement.
// ============================================================================

const BLOCKED_EXACT_HOSTS = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
  'metadata.google.internal',
  'metadata.goog',
  'metadata',
  'instance-data',
]);

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let num = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const octet = Number(part);
    if (octet < 0 || octet > 255) return null;
    num = (num << 8) | octet;
  }
  return num >>> 0;
}

function isBlockedIpv4(ip: string): boolean {
  const n = ipv4ToInt(ip);
  if (n === null) return true;
  const inCidr = (base: string, bits: number): boolean => {
    const b = ipv4ToInt(base);
    if (b === null) return false;
    const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
    return (n & mask) === (b & mask);
  };
  return (
    inCidr('0.0.0.0', 8) ||       // "this" network
    inCidr('10.0.0.0', 8) ||      // RFC1918 private
    inCidr('100.64.0.0', 10) ||   // CGNAT / shared address space
    inCidr('127.0.0.0', 8) ||     // loopback
    inCidr('169.254.0.0', 16) ||  // link-local / cloud metadata
    inCidr('172.16.0.0', 12) ||   // RFC1918 private
    inCidr('192.0.0.0', 24) ||    // IETF protocol assignments
    inCidr('192.0.2.0', 24) ||    // TEST-NET-1
    inCidr('192.168.0.0', 16) ||  // RFC1918 private
    inCidr('198.18.0.0', 15) ||   // benchmarking
    inCidr('198.51.100.0', 24) || // TEST-NET-2
    inCidr('203.0.113.0', 24) ||  // TEST-NET-3
    inCidr('224.0.0.0', 4) ||     // multicast
    inCidr('240.0.0.0', 4)        // reserved / broadcast
  );
}

function expandIpv6(rawIp: string): number[] | null {
  const clean = rawIp.trim().toLowerCase().split('%')[0];
  let work = clean;
  // Convert trailing dotted IPv4 (e.g. ::ffff:127.0.0.1) into two hex groups
  const lastColon = work.lastIndexOf(':');
  if (lastColon !== -1 && work.slice(lastColon + 1).includes('.')) {
    const v4 = ipv4ToInt(work.slice(lastColon + 1));
    if (v4 === null) return null;
    const hi = ((v4 >>> 16) & 0xffff).toString(16);
    const lo = (v4 & 0xffff).toString(16);
    work = `${work.slice(0, lastColon)}:${hi}:${lo}`;
  }

  const sides = work.split('::');
  if (sides.length > 2) return null;
  const left = sides[0] ? sides[0].split(':') : [];
  const right = sides.length === 2 && sides[1] ? sides[1].split(':') : [];
  const missing = 8 - (left.length + right.length);
  if ((sides.length === 1 && missing !== 0) || (sides.length === 2 && missing < 0)) {
    return null;
  }
  const full = [...left, ...Array(Math.max(0, missing)).fill('0'), ...right];
  if (full.length !== 8) return null;
  const groups: number[] = [];
  for (const g of full) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    groups.push(parseInt(g, 16));
  }
  return groups;
}

export function isBlockedIp(rawIp: string): boolean {
  const clean = rawIp.trim().replace(/^\[|\]$/g, '').split('%')[0];
  const ver = net.isIP(clean);
  if (ver === 4) return isBlockedIpv4(clean);
  if (ver !== 6) return true;

  const g = expandIpv6(clean);
  if (!g) return true;

  const allZero = (end: number) => g.slice(0, end).every((x) => x === 0);
  // :: unspecified or ::1 loopback
  if (allZero(7) && (g[7] === 0 || g[7] === 1)) return true;
  // ::ffff:0:0/96 IPv4-mapped or ::/96 IPv4-compatible
  if (allZero(5) && (g[5] === 0xffff || g[5] === 0)) {
    const v4 = `${(g[6] >>> 8) & 0xff}.${g[6] & 0xff}.${(g[7] >>> 8) & 0xff}.${g[7] & 0xff}`;
    return isBlockedIpv4(v4);
  }
  // 64:ff9b::/96 NAT64 embedded IPv4
  if (g[0] === 0x0064 && g[1] === 0xff9b && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0) {
    const v4 = `${(g[6] >>> 8) & 0xff}.${g[6] & 0xff}.${(g[7] >>> 8) & 0xff}.${g[7] & 0xff}`;
    return isBlockedIpv4(v4);
  }
  // fc00::/7 unique local address
  if ((g[0] & 0xfe00) === 0xfc00) return true;
  // fe80::/10 link-local
  if ((g[0] & 0xffc0) === 0xfe80) return true;
  // ff00::/8 multicast
  if ((g[0] & 0xff00) === 0xff00) return true;
  // 2001:db8::/32 documentation
  if (g[0] === 0x2001 && g[1] === 0x0db8) return true;

  return false;
}

export type DnsLookupFn = (
  hostname: string,
) => Promise<Array<{ address: string; family: 4 | 6 }>>;

const defaultDnsLookup: DnsLookupFn = async (hostname: string) => {
  const results = await dns.promises.lookup(hostname, { all: true, verbatim: true });
  return results.map((r) => ({ address: r.address, family: r.family === 6 ? 6 : 4 }));
};

export async function resolveAndValidatePublicUrl(
  rawUrl: string,
  opts?: { allowedHosts?: string[]; requireHttps?: boolean; lookupFn?: DnsLookupFn },
): Promise<{ url: URL; address: string; family: 4 | 6 }> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('Invalid URL format.');
  }

  if (parsed.username || parsed.password) {
    throw new Error('URLs with embedded credentials are not allowed.');
  }

  if (opts?.requireHttps) {
    if (parsed.protocol !== 'https:') {
      throw new Error('Only https URLs are allowed for this endpoint.');
    }
  } else if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Only http and https URLs are allowed.');
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!host) {
    throw new Error('URL hostname is required.');
  }
  if (
    BLOCKED_EXACT_HOSTS.has(host) ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.localdomain')
  ) {
    throw new Error('Local, private, and metadata hostnames are blocked.');
  }

  if (opts?.allowedHosts && opts.allowedHosts.length > 0) {
    const allowed = opts.allowedHosts.map((h) => h.toLowerCase());
    if (!allowed.includes(host)) {
      throw new Error(`Host "${host}" is not allowed for this connector.`);
    }
  }

  // Direct IP literal check (note: URL parser normalizes decimal/hex/octal IPv4 into dotted decimal).
  const literalVer = net.isIP(host);
  if (literalVer === 4 || literalVer === 6) {
    if (isBlockedIp(host)) {
      throw new Error('Private, loopback, link-local, and metadata IP addresses are blocked.');
    }
    return { url: parsed, address: host, family: literalVer };
  }

  // Reject bare numeric/hex/octal host strings that somehow bypassed normalization
  if (/^(?:0x[0-9a-f]+|\d+)$/i.test(host)) {
    throw new Error('Numeric IP host encodings are blocked.');
  }

  const lookupFn = opts?.lookupFn ?? defaultDnsLookup;
  let records: Array<{ address: string; family: 4 | 6 }>;
  try {
    records = await lookupFn(host);
  } catch {
    throw new Error(`DNS resolution failed for "${host}".`);
  }
  if (!Array.isArray(records) || records.length === 0) {
    throw new Error(`DNS returned no addresses for "${host}".`);
  }

  for (const rec of records) {
    if (isBlockedIp(rec.address)) {
      throw new Error('Host resolves to a blocked private, loopback, link-local, or metadata address.');
    }
  }

  return { url: parsed, address: records[0].address, family: records[0].family };
}

export interface SafeFetchResult {
  ok: boolean;
  status: number;
  url: string;
  contentType: string;
  body: string;
  bytes: number;
  redirectsFollowed: number;
}

export async function safePublicFetch(
  rawUrl: string,
  opts?: {
    headers?: Record<string, string>;
    timeoutMs?: number;
    maxBytes?: number;
    maxRedirects?: number;
    allowedHosts?: string[];
    requireHttps?: boolean;
    lookupFn?: DnsLookupFn;
  },
): Promise<SafeFetchResult> {
  const timeoutMs = opts?.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS;
  const maxBytes = opts?.maxBytes ?? DEFAULT_FETCH_MAX_BYTES;
  const maxRedirects = opts?.maxRedirects ?? DEFAULT_MAX_REDIRECTS;
  const deadline = Date.now() + timeoutMs;

  let currentUrl = rawUrl;
  let redirectsFollowed = 0;

  while (true) {
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) {
      throw new Error(`Request timed out after ${timeoutMs}ms.`);
    }

    const validated = await resolveAndValidatePublicUrl(currentUrl, {
      allowedHosts: opts?.allowedHosts,
      requireHttps: opts?.requireHttps,
      lookupFn: opts?.lookupFn,
    });

    const response = await new Promise<{
      status: number;
      headers: http.IncomingHttpHeaders;
      body: string;
      bytes: number;
    }>((resolve, reject) => {
      const mod = validated.url.protocol === 'https:' ? https : http;
      let settled = false;
      let deadlineTimer: ReturnType<typeof setTimeout> | null = null;
      const done = (fn: () => void) => {
        if (settled) return;
        settled = true;
        if (deadlineTimer) {
          clearTimeout(deadlineTimer);
          deadlineTimer = null;
        }
        fn();
      };

      const req = mod.request(
        validated.url,
        {
          method: 'GET',
          headers: opts?.headers ?? {},
          timeout: Math.max(50, remainingMs),
          // Pin socket connection strictly to the validated IP (defeats DNS rebinding).
          lookup: (_hostname, _lookupOpts, cb) => {
            if (_lookupOpts && typeof _lookupOpts === 'object' && (_lookupOpts as { all?: boolean }).all) {
              (cb as unknown as (err: null, addrs: Array<{ address: string; family: 4 | 6 }>) => void)(null, [
                { address: validated.address, family: validated.family },
              ]);
            } else {
              cb(null, validated.address, validated.family);
            }
          },
        },
        (res) => {
          const status = res.statusCode ?? 0;
          // For redirects, drain nothing and let outer loop re-validate Location
          if (status >= 300 && status < 400 && res.headers.location) {
            res.resume();
            done(() => resolve({ status, headers: res.headers, body: '', bytes: 0 }));
            return;
          }

          const contentLength = Number(res.headers['content-length']);
          if (Number.isFinite(contentLength) && contentLength > maxBytes) {
            res.destroy();
            req.destroy();
            done(() => reject(new Error(`Response exceeds size limit (${maxBytes} bytes).`)));
            return;
          }

          const chunks: Buffer[] = [];
          let total = 0;
          res.on('data', (chunk: Buffer) => {
            total += chunk.length;
            if (total > maxBytes) {
              res.destroy();
              req.destroy();
              done(() => reject(new Error(`Response exceeds size limit (${maxBytes} bytes).`)));
              return;
            }
            chunks.push(chunk);
          });
          res.on('end', () => {
            done(() =>
              resolve({
                status,
                headers: res.headers,
                body: Buffer.concat(chunks).toString('utf8'),
                bytes: total,
              }),
            );
          });
          res.on('error', (err) => done(() => reject(err)));
        },
      );

      deadlineTimer = setTimeout(() => {
        req.destroy(new Error(`Request timed out after ${timeoutMs}ms.`));
      }, Math.max(50, remainingMs));
      req.on('timeout', () => {
        req.destroy(new Error(`Request timed out after ${timeoutMs}ms.`));
      });
      req.on('error', (err) => done(() => reject(err)));
      req.end();
    });

    if (response.status >= 300 && response.status < 400 && response.headers.location) {
      if (redirectsFollowed >= maxRedirects) {
        throw new Error(`Exceeded maximum redirect limit (${maxRedirects}).`);
      }
      const nextUrl = new URL(response.headers.location, validated.url).toString();
      currentUrl = nextUrl;
      redirectsFollowed += 1;
      continue;
    }

    return {
      ok: response.status >= 200 && response.status < 300,
      status: response.status,
      url: validated.url.toString(),
      contentType: String(response.headers['content-type'] ?? ''),
      body: response.body,
      bytes: response.bytes,
      redirectsFollowed,
    };
  }
}
