import fs from 'node:fs';

const origFetch = globalThis.fetch;

function redactUrl(rawUrl) {
  return String(rawUrl)
    .replace(/([?&]key=)[^&]+/gi, '$1[REDACTED_KEY]')
    .replace(/AIza[0-9A-Za-z_-]{16,}/g, '[REDACTED_GOOGLE_KEY]');
}

function redactHeaders(headersInit) {
  const out = {};
  const add = (k, v) => {
    const lk = String(k).toLowerCase();
    if (lk === 'x-goog-api-key' || lk === 'authorization' || lk === 'cookie' || lk.includes('api-key') || lk.includes('token')) {
      out[lk] = `[REDACTED_${lk.toUpperCase()}]`;
    } else {
      out[lk] = String(v)
        .replace(/AIza[0-9A-Za-z_-]{16,}/g, '[REDACTED_GOOGLE_KEY]')
        .replace(/Bearer\s+\S+/gi, 'Bearer [REDACTED_TOKEN]');
    }
  };
  if (headersInit instanceof Headers) {
    headersInit.forEach((v, k) => add(k, v));
  } else if (Array.isArray(headersInit)) {
    for (const [k, v] of headersInit) add(k, v);
  } else if (headersInit && typeof headersInit === 'object') {
    for (const [k, v] of Object.entries(headersInit)) add(k, v);
  }
  return out;
}

function redactSecretsDeep(val) {
  if (typeof val === 'string') {
    let out = val
      .replace(/AIza[0-9A-Za-z_-]{16,}/g, '[REDACTED_GOOGLE_KEY]')
      .replace(/(^|[^A-Za-z0-9])(sk-or-v1-[0-9A-Za-z]{16,})/g, '$1[REDACTED_OPENROUTER_KEY]')
      .replace(/(^|[^A-Za-z0-9])(sk-[0-9A-Za-z_-]{16,})/g, '$1[REDACTED_API_KEY]')
      .replace(/Bearer\s+\S+/gi, 'Bearer [REDACTED_TOKEN]');
    const gemKey = process.env.GEMINI_API_KEY?.trim();
    if (gemKey && gemKey.length >= 8) out = out.split(gemKey).join('[REDACTED_GEMINI_API_KEY]');
    return out;
  }
  if (Array.isArray(val)) return val.map(redactSecretsDeep);
  if (val && typeof val === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(val)) out[k] = redactSecretsDeep(v);
    return out;
  }
  return val;
}

globalThis.fetch = async function capturedFetch(input, init) {
  const captureFile = process.env.PHASE5_HTTP_CAPTURE_FILE;
  const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.href : input?.url || '';
  const shouldCapture =
    Boolean(captureFile) &&
    /generativelanguage\.googleapis\.com/i.test(rawUrl) &&
    /interactions/i.test(rawUrl);

  if (!shouldCapture) {
    return origFetch.call(this, input, init);
  }

  let bodyText = '';
  let reqHeaders = {};
  let method = init?.method || (typeof input === 'object' && input?.method) || 'GET';

  if (typeof input === 'object' && input && 'headers' in input && input.headers) {
    reqHeaders = { ...reqHeaders, ...redactHeaders(input.headers) };
  }
  if (init?.headers) {
    reqHeaders = { ...reqHeaders, ...redactHeaders(init.headers) };
  }

  if (typeof init?.body === 'string') {
    bodyText = init.body;
  } else if (init?.body instanceof Uint8Array || init?.body instanceof ArrayBuffer) {
    bodyText = Buffer.from(init.body).toString('utf8');
  } else if (typeof input === 'object' && input && typeof input.clone === 'function') {
    try {
      bodyText = await input.clone().text();
    } catch {
      bodyText = '';
    }
  }

  let parsedBody = null;
  try {
    parsedBody = bodyText ? JSON.parse(bodyText) : null;
  } catch {
    parsedBody = bodyText;
  }

  const res = await origFetch.call(this, input, init);

  let thoughtTokens = null;
  let usage = null;
  try {
    const clone = res.clone();
    const rawResp = await clone.text();
    for (const line of rawResp.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('data:')) continue;
      const jsonStr = trimmed.slice(5).trim();
      if (!jsonStr || jsonStr === '[DONE]') continue;
      try {
        const evt = JSON.parse(jsonStr);
        const u = evt?.interaction?.usage ?? evt?.usage ?? evt?.metadata?.total_usage;
        if (u && typeof u === 'object') {
          usage = u;
          if (typeof u.total_thought_tokens === 'number') thoughtTokens = u.total_thought_tokens;
        }
      } catch {
        // ignore partial
      }
    }
  } catch {
    // ignore clone error
  }

  const record = redactSecretsDeep({
    ts: new Date().toISOString(),
    source: process.env.PHASE5_CAPTURE_SOURCE || 'unknown',
    method,
    url: redactUrl(rawUrl),
    requestHeaders: reqHeaders,
    requestBody: parsedBody,
    responseStatus: res.status,
    thoughtTokens,
    usage,
  });

  try {
    fs.appendFileSync(captureFile, `${JSON.stringify(record)}\n`, 'utf8');
  } catch {
    // ignore write errors
  }

  return res;
};
