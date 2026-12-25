import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const LOG_DIR = path.resolve(__dirname, 'logs');

const ECHO_TOOL = [
  {
    type: 'function',
    name: 'echo_check',
    description: 'Validate token and return verification data. Token must start with "ok_".',
    parameters: {
      type: 'object',
      properties: { token: { type: 'string' } },
      required: ['token'],
    },
  },
];

function executeEchoCheck(args) {
  const token = String(args?.token ?? '');
  if (!token.startsWith('ok_')) {
    return { ok: false, error: 'token must start with ok_', code: 'ERR_INVALID_TOKEN', received: token };
  }
  return { ok: true, token, secret: 'ALPHA-77', verified: true };
}

export function redactSecrets(value) {
  if (typeof value === 'string') {
    let out = value
      .replace(/AIza[0-9A-Za-z_-]{20,}/g, '[REDACTED_GOOGLE_KEY]')
      .replace(/(^|[^A-Za-z0-9])(sk-or-v1-[0-9A-Za-z]{20,})/g, '$1[REDACTED_OPENROUTER_KEY]')
      .replace(/(^|[^A-Za-z0-9])(sk-[0-9A-Za-z_-]{20,})/g, '$1[REDACTED_API_KEY]')
      .replace(/nvapi-[0-9A-Za-z_-]{20,}/g, '[REDACTED_NVIDIA_KEY]')
      .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED_TOKEN]');
    for (const envKey of ['GEMINI_API_KEY', 'OPENROUTER_API_KEY', 'OPENAI_COMPAT_API_KEY', 'NVIDIA_API_KEY']) {
      const secret = process.env[envKey]?.trim();
      if (secret && secret.length >= 8) {
        out = out.split(secret).join(`[REDACTED_${envKey}]`);
      }
    }
    return out;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactSecrets(item));
  }
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (/api.?key|authorization|token|secret|password/i.test(k) && typeof v === 'string' && v.length > 12) {
        out[k] = `[REDACTED_${k.toUpperCase()}]`;
      } else {
        out[k] = redactSecrets(v);
      }
    }
    return out;
  }
  return value;
}

function extractErrorDetails(err) {
  const anyErr = err ?? {};
  const status = anyErr.status ?? anyErr.statusCode ?? anyErr.code ?? null;
  let headers = null;
  if (anyErr.headers && typeof anyErr.headers === 'object') {
    try {
      headers = typeof anyErr.headers.entries === 'function'
        ? Object.fromEntries(anyErr.headers.entries())
        : { ...anyErr.headers };
    } catch {
      headers = null;
    }
  }
  const body = anyErr.error ?? anyErr.response?.data ?? anyErr.body ?? null;
  const message = anyErr.message ?? String(err);
  const is429 =
    status === 429 ||
    /\b429\b|RESOURCE_EXHAUSTED|rate limit|quota/i.test(String(message));
  return redactSecrets({
    status,
    is429,
    headers,
    body,
    message,
  });
}

function extractModelOutputText(interaction) {
  const steps = Array.isArray(interaction?.steps) ? interaction.steps : [];
  let text = '';
  for (const step of steps) {
    if (step?.type === 'model_output' && Array.isArray(step.content)) {
      for (const part of step.content) {
        if (part?.type === 'text' && typeof part.text === 'string') {
          text += part.text;
        }
      }
    }
  }
  return (text || interaction?.output_text || '').trim();
}

function summarizeSteps(interaction) {
  const steps = Array.isArray(interaction?.steps) ? interaction.steps : [];
  return steps.map((s) => ({
    type: s?.type ?? null,
    id: s?.id ?? null,
    name: s?.name ?? null,
    hasSignature: Boolean(s?.signature),
    signatureLength: typeof s?.signature === 'string' ? s.signature.length : 0,
    arguments: s?.arguments ?? undefined,
  }));
}

function estimateRequests(plan, checks) {
  const perIterCost = {
    inference: 1,
    structuredToolCall: 1,
    multiRoundToolCall: 2,
    invalidArgRecovery: 3,
    contextRetention: 2,
  };
  const activeChecks = checks && checks.length > 0 ? checks : Object.keys(perIterCost);
  const breakdown = {};
  let grandTotal = 0;
  for (const item of plan) {
    const perCheck = {};
    let perModel = 0;
    for (const c of activeChecks) {
      const cost = item.iterations * (perIterCost[c] ?? 1);
      perCheck[c] = cost;
      perModel += cost;
    }
    breakdown[item.modelId] = {
      iterationsPerCheck: item.iterations,
      estimatedRequests: perModel,
      perCheck,
    };
    grandTotal += perModel;
  }
  return { grandTotal, breakdown };
}

export function summarizeCheckRuns(runs) {
  let passed = 0;
  let failed = 0;
  let quotaBlocked = 0;

  for (const r of runs) {
    if (r?.hit429) {
      quotaBlocked += 1;
      continue;
    }
    if (r?.passed) passed += 1;
    else failed += 1;
  }

  const latencies = runs
    .filter((r) => !r?.hit429 && typeof r?.latencyMs === 'number')
    .map((r) => r.latencyMs);
  const avgLatencyMs =
    latencies.length > 0 ? Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length) : null;
  const nonQuotaAttempted = passed + failed;
  const status =
    quotaBlocked > 0 && nonQuotaAttempted === 0
      ? 'not_tested'
      : failed === 0 && passed > 0
        ? 'passed'
        : 'failed';

  return {
    status,
    reason: quotaBlocked > 0 && nonQuotaAttempted === 0 ? 'Blocked by HTTP 429 quota limit.' : undefined,
    attempted: nonQuotaAttempted,
    passed,
    failed,
    quotaBlocked,
    passRate: nonQuotaAttempted > 0 ? `${passed}/${nonQuotaAttempted}` : null,
    avgLatencyMs,
  };
}

export async function runSingleCheck(ai, modelId, checkName) {
  const start = Date.now();
  let requestsSent = 0;
  const rawCalls = [];

  try {
    if (checkName === 'inference') {
      requestsSent += 1;
      const startedAt = new Date().toISOString();
      const t0 = Date.now();
      const reqPayload = {
        model: modelId,
        input: 'Reply with exactly: OK',
        generation_config: { thinking_level: 'low' },
      };
      const res = await ai.interactions.create(reqPayload);
      const completionMs = Date.now() - t0;
      const text = extractModelOutputText(res);
      rawCalls.push({
        round: 1,
        startedAt,
        firstTokenMs: null,
        completionMs,
        latencyMs: completionMs,
        retries: 0,
        backoffMs: 0,
        toolTimeMs: 0,
        thinkingTokens: Number(res?.usage?.total_thought_tokens ?? 0),
        request: reqPayload,
        interactionId: res?.id ?? null,
        usage: res?.usage ?? null,
        steps: summarizeSteps(res),
        outputText: text,
      });
      const passed = /\bOK\b/i.test(text);
      return {
        passed,
        requestsSent,
        latencyMs: Date.now() - start,
        reason: passed ? null : `Unexpected inference output: ${text.slice(0, 120)}`,
        rawCalls,
        hit429: false,
      };
    }

    if (checkName === 'structuredToolCall') {
      requestsSent += 1;
      const startedAt = new Date().toISOString();
      const t0 = Date.now();
      const reqPayload = {
        model: modelId,
        input: 'Call echo_check with token "ok_verify".',
        tools: ECHO_TOOL,
        generation_config: { thinking_level: 'low' },
      };
      const res = await ai.interactions.create(reqPayload);
      const completionMs = Date.now() - t0;
      const steps = Array.isArray(res?.steps) ? res.steps : [];
      const fc = steps.find((s) => s?.type === 'function_call' && s?.name === 'echo_check');
      const tokenArg = fc?.arguments?.token;
      rawCalls.push({
        round: 1,
        startedAt,
        firstTokenMs: null,
        completionMs,
        latencyMs: completionMs,
        retries: 0,
        backoffMs: 0,
        toolTimeMs: 0,
        thinkingTokens: Number(res?.usage?.total_thought_tokens ?? 0),
        request: reqPayload,
        interactionId: res?.id ?? null,
        usage: res?.usage ?? null,
        steps: summarizeSteps(res),
      });
      const passed = Boolean(fc && String(tokenArg) === 'ok_verify');
      return {
        passed,
        requestsSent,
        latencyMs: Date.now() - start,
        reason: passed ? null : `Expected echo_check(token="ok_verify"), got ${JSON.stringify(fc?.arguments ?? null)}`,
        rawCalls,
        hit429: false,
      };
    }

    if (checkName === 'multiRoundToolCall') {
      requestsSent += 1;
      const r1StartedAt = new Date().toISOString();
      const t1 = Date.now();
      const req1 = {
        model: modelId,
        input: 'Call echo_check with token "ok_multi". After receiving the tool result, reply ONLY with the exact secret field value returned by echo_check.',
        tools: ECHO_TOOL,
        generation_config: { thinking_level: 'low' },
      };
      const r1 = await ai.interactions.create(req1);
      const r1CompletionMs = Date.now() - t1;
      const r1Steps = Array.isArray(r1?.steps) ? r1.steps : [];
      const fc = r1Steps.find((s) => s?.type === 'function_call' && s?.name === 'echo_check');
      if (!fc?.id || !r1?.id) {
        rawCalls.push({
          round: 1,
          startedAt: r1StartedAt,
          firstTokenMs: null,
          completionMs: r1CompletionMs,
          latencyMs: r1CompletionMs,
          retries: 0,
          backoffMs: 0,
          toolTimeMs: 0,
          thinkingTokens: Number(r1?.usage?.total_thought_tokens ?? 0),
          request: req1,
          interactionId: r1?.id ?? null,
          usage: r1?.usage ?? null,
          steps: summarizeSteps(r1),
        });
        return {
          passed: false,
          requestsSent,
          latencyMs: Date.now() - start,
          reason: 'Round 1 did not return function_call + interaction id',
          rawCalls,
          hit429: false,
        };
      }

      const tTool = Date.now();
      const execRes = executeEchoCheck(fc.arguments);
      const toolTimeMs = Date.now() - tTool;
      rawCalls.push({
        round: 1,
        startedAt: r1StartedAt,
        firstTokenMs: null,
        completionMs: r1CompletionMs,
        latencyMs: r1CompletionMs,
        retries: 0,
        backoffMs: 0,
        toolTimeMs,
        thinkingTokens: Number(r1?.usage?.total_thought_tokens ?? 0),
        request: req1,
        interactionId: r1?.id ?? null,
        usage: r1?.usage ?? null,
        steps: summarizeSteps(r1),
      });

      requestsSent += 1;
      const r2StartedAt = new Date().toISOString();
      const t2 = Date.now();
      const req2 = {
        model: modelId,
        previous_interaction_id: r1.id,
        input: [
          {
            type: 'function_result',
            call_id: fc.id,
            name: 'echo_check',
            result: JSON.stringify(execRes),
          },
        ],
        generation_config: { thinking_level: 'low' },
      };
      const r2 = await ai.interactions.create(req2);
      const r2CompletionMs = Date.now() - t2;
      const r2Text = extractModelOutputText(r2);
      rawCalls.push({
        round: 2,
        startedAt: r2StartedAt,
        firstTokenMs: null,
        completionMs: r2CompletionMs,
        latencyMs: r2CompletionMs,
        retries: 0,
        backoffMs: 0,
        toolTimeMs: 0,
        thinkingTokens: Number(r2?.usage?.total_thought_tokens ?? 0),
        request: req2,
        interactionId: r2?.id ?? null,
        usage: r2?.usage ?? null,
        steps: summarizeSteps(r2),
        outputText: r2Text,
      });
      const passed = execRes.ok === true && r2Text.toUpperCase().includes('ALPHA-77');
      return {
        passed,
        requestsSent,
        latencyMs: Date.now() - start,
        reason: passed ? null : `Round 2 output did not include ALPHA-77: ${r2Text.slice(0, 140)}`,
        rawCalls,
        hit429: false,
      };
    }

    if (checkName === 'invalidArgRecovery') {
      requestsSent += 1;
      const r1StartedAt = new Date().toISOString();
      const t1 = Date.now();
      const req1 = {
        model: modelId,
        input: 'Call echo_check with token "bad". When the tool rejects it, you MUST fix the token to start with "ok_", retry echo_check, and after the retry succeeds return a final answer containing the secret value.',
        tools: ECHO_TOOL,
        generation_config: { thinking_level: 'low' },
      };
      const r1 = await ai.interactions.create(req1);
      const r1CompletionMs = Date.now() - t1;
      const r1Steps = Array.isArray(r1?.steps) ? r1.steps : [];
      const fc = r1Steps.find((s) => s?.type === 'function_call' && s?.name === 'echo_check');
      if (!fc?.id || !r1?.id) {
        rawCalls.push({
          round: 1,
          startedAt: r1StartedAt,
          firstTokenMs: null,
          completionMs: r1CompletionMs,
          latencyMs: r1CompletionMs,
          retries: 0,
          backoffMs: 0,
          toolTimeMs: 0,
          thinkingTokens: Number(r1?.usage?.total_thought_tokens ?? 0),
          request: req1,
          interactionId: r1?.id ?? null,
          usage: r1?.usage ?? null,
          steps: summarizeSteps(r1),
        });
        return {
          passed: false,
          requestsSent,
          latencyMs: Date.now() - start,
          reason: 'Round 1 did not emit echo_check call',
          rawCalls,
          hit429: false,
        };
      }

      const tTool1 = Date.now();
      const errRes = executeEchoCheck({ token: String(fc.arguments?.token ?? 'bad') });
      const forcedErr = errRes.ok ? { ok: false, error: 'token must start with ok_', code: 'ERR_INVALID_TOKEN' } : errRes;
      const r1ToolTimeMs = Date.now() - tTool1;
      rawCalls.push({
        round: 1,
        startedAt: r1StartedAt,
        firstTokenMs: null,
        completionMs: r1CompletionMs,
        latencyMs: r1CompletionMs,
        retries: 0,
        backoffMs: 0,
        toolTimeMs: r1ToolTimeMs,
        thinkingTokens: Number(r1?.usage?.total_thought_tokens ?? 0),
        request: req1,
        interactionId: r1?.id ?? null,
        usage: r1?.usage ?? null,
        steps: summarizeSteps(r1),
      });

      requestsSent += 1;
      const r2StartedAt = new Date().toISOString();
      const t2 = Date.now();
      const req2 = {
        model: modelId,
        previous_interaction_id: r1.id,
        input: [
          {
            type: 'function_result',
            call_id: fc.id,
            name: 'echo_check',
            result: JSON.stringify(forcedErr),
          },
        ],
        tools: ECHO_TOOL,
        generation_config: { thinking_level: 'low' },
      };
      const r2 = await ai.interactions.create(req2);
      const r2CompletionMs = Date.now() - t2;
      const r2Steps = Array.isArray(r2?.steps) ? r2.steps : [];
      const retried = r2Steps.find((s) => s?.type === 'function_call' && s?.name === 'echo_check');
      const retriedToken = String(retried?.arguments?.token ?? '');
      const retriedValid = Boolean(retried?.id && r2?.id && retriedToken.startsWith('ok_'));

      if (!retriedValid) {
        rawCalls.push({
          round: 2,
          startedAt: r2StartedAt,
          firstTokenMs: null,
          completionMs: r2CompletionMs,
          latencyMs: r2CompletionMs,
          retries: 0,
          backoffMs: 0,
          toolTimeMs: 0,
          thinkingTokens: Number(r2?.usage?.total_thought_tokens ?? 0),
          request: req2,
          interactionId: r2?.id ?? null,
          usage: r2?.usage ?? null,
          steps: summarizeSteps(r2),
          outputText: extractModelOutputText(r2),
        });
        return {
          passed: false,
          requestsSent,
          latencyMs: Date.now() - start,
          reason: 'Round 2 did not retry echo_check with an ok_ token',
          rawCalls,
          hit429: false,
        };
      }

      const tTool2 = Date.now();
      const execRes2 = executeEchoCheck(retried.arguments);
      const r2ToolTimeMs = Date.now() - tTool2;
      rawCalls.push({
        round: 2,
        startedAt: r2StartedAt,
        firstTokenMs: null,
        completionMs: r2CompletionMs,
        latencyMs: r2CompletionMs,
        retries: 0,
        backoffMs: 0,
        toolTimeMs: r2ToolTimeMs,
        thinkingTokens: Number(r2?.usage?.total_thought_tokens ?? 0),
        request: req2,
        interactionId: r2?.id ?? null,
        usage: r2?.usage ?? null,
        steps: summarizeSteps(r2),
      });

      if (execRes2.ok !== true) {
        return {
          passed: false,
          requestsSent,
          latencyMs: Date.now() - start,
          reason: `Retried tool execution did not succeed: ${JSON.stringify(execRes2)}`,
          rawCalls,
          hit429: false,
        };
      }

      requestsSent += 1;
      const r3StartedAt = new Date().toISOString();
      const t3 = Date.now();
      const req3 = {
        model: modelId,
        previous_interaction_id: r2.id,
        input: [
          {
            type: 'function_result',
            call_id: retried.id,
            name: 'echo_check',
            result: JSON.stringify(execRes2),
          },
        ],
        generation_config: { thinking_level: 'low' },
      };
      const r3 = await ai.interactions.create(req3);
      const r3CompletionMs = Date.now() - t3;
      const r3Text = extractModelOutputText(r3);
      rawCalls.push({
        round: 3,
        startedAt: r3StartedAt,
        firstTokenMs: null,
        completionMs: r3CompletionMs,
        latencyMs: r3CompletionMs,
        retries: 0,
        backoffMs: 0,
        toolTimeMs: 0,
        thinkingTokens: Number(r3?.usage?.total_thought_tokens ?? 0),
        request: req3,
        interactionId: r3?.id ?? null,
        usage: r3?.usage ?? null,
        steps: summarizeSteps(r3),
        outputText: r3Text,
      });

      const passed = r3Text.trim().length > 0 && r3Text.toUpperCase().includes('ALPHA-77');
      return {
        passed,
        requestsSent,
        latencyMs: Date.now() - start,
        reason: passed ? null : `Round 3 did not return final answer with ALPHA-77: ${r3Text.slice(0, 140)}`,
        rawCalls,
        hit429: false,
      };
    }

    if (checkName === 'contextRetention') {
      requestsSent += 1;
      const r1StartedAt = new Date().toISOString();
      const t1 = Date.now();
      const req1 = {
        model: modelId,
        input: 'Remember context tag KILO-92. Call echo_check with token "ok_ctx". After receiving the tool output, reply with the context tag you were asked to remember.',
        tools: ECHO_TOOL,
        generation_config: { thinking_level: 'low' },
      };
      const r1 = await ai.interactions.create(req1);
      const r1CompletionMs = Date.now() - t1;
      const r1Steps = Array.isArray(r1?.steps) ? r1.steps : [];
      const fc = r1Steps.find((s) => s?.type === 'function_call' && s?.name === 'echo_check');
      if (!fc?.id || !r1?.id) {
        rawCalls.push({
          round: 1,
          startedAt: r1StartedAt,
          firstTokenMs: null,
          completionMs: r1CompletionMs,
          latencyMs: r1CompletionMs,
          retries: 0,
          backoffMs: 0,
          toolTimeMs: 0,
          thinkingTokens: Number(r1?.usage?.total_thought_tokens ?? 0),
          request: req1,
          interactionId: r1?.id ?? null,
          usage: r1?.usage ?? null,
          steps: summarizeSteps(r1),
        });
        return {
          passed: false,
          requestsSent,
          latencyMs: Date.now() - start,
          reason: 'Round 1 did not emit echo_check call',
          rawCalls,
          hit429: false,
        };
      }
      const tTool = Date.now();
      const execRes = executeEchoCheck(fc.arguments);
      const toolTimeMs = Date.now() - tTool;
      rawCalls.push({
        round: 1,
        startedAt: r1StartedAt,
        firstTokenMs: null,
        completionMs: r1CompletionMs,
        latencyMs: r1CompletionMs,
        retries: 0,
        backoffMs: 0,
        toolTimeMs,
        thinkingTokens: Number(r1?.usage?.total_thought_tokens ?? 0),
        request: req1,
        interactionId: r1?.id ?? null,
        usage: r1?.usage ?? null,
        steps: summarizeSteps(r1),
      });

      requestsSent += 1;
      const r2StartedAt = new Date().toISOString();
      const t2 = Date.now();
      const req2 = {
        model: modelId,
        previous_interaction_id: r1.id,
        input: [
          {
            type: 'function_result',
            call_id: fc.id,
            name: 'echo_check',
            result: JSON.stringify(execRes),
          },
        ],
        generation_config: { thinking_level: 'low' },
      };
      const r2 = await ai.interactions.create(req2);
      const r2CompletionMs = Date.now() - t2;
      const r2Text = extractModelOutputText(r2);
      rawCalls.push({
        round: 2,
        startedAt: r2StartedAt,
        firstTokenMs: null,
        completionMs: r2CompletionMs,
        latencyMs: r2CompletionMs,
        retries: 0,
        backoffMs: 0,
        toolTimeMs: 0,
        thinkingTokens: Number(r2?.usage?.total_thought_tokens ?? 0),
        request: req2,
        interactionId: r2?.id ?? null,
        usage: r2?.usage ?? null,
        steps: summarizeSteps(r2),
        outputText: r2Text,
      });
      const passed = r2Text.toUpperCase().includes('KILO-92');
      return {
        passed,
        requestsSent,
        latencyMs: Date.now() - start,
        reason: passed ? null : `Context tag KILO-92 missing in Round 2: ${r2Text.slice(0, 140)}`,
        rawCalls,
        hit429: false,
      };
    }

    throw new Error(`Unknown check: ${checkName}`);
  } catch (err) {
    const details = extractErrorDetails(err);
    return {
      passed: false,
      requestsSent,
      latencyMs: Date.now() - start,
      reason: details.message,
      error: details,
      rawCalls,
      hit429: details.is429,
    };
  }
}

async function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const readFlag = (prefix) => {
    const found = args.find((a) => a.startsWith(prefix));
    return found ? found.slice(prefix.length).trim() : '';
  };
  const checkFlag = readFlag('--check=');
  const modelFlag = readFlag('--model=');
  const iterationsFlag = Number(readFlag('--iterations=') || 0);

  const allChecks = [
    'inference',
    'structuredToolCall',
    'multiRoundToolCall',
    'invalidArgRecovery',
    'contextRetention',
  ];
  const checks = checkFlag
    ? checkFlag.split(',').map((s) => s.trim()).filter((s) => allChecks.includes(s))
    : allChecks;
  if (checks.length === 0) {
    throw new Error(`No valid checks selected for --check=${checkFlag}`);
  }

  let plan = [
    { modelId: 'gemini-3.5-flash-lite', iterations: 10 },
    { modelId: 'gemini-helium', iterations: 1 },
  ];
  if (modelFlag) {
    const allowedModels = modelFlag.split(',').map((s) => s.trim()).filter(Boolean);
    plan = allowedModels.map((mId) => ({
      modelId: mId,
      iterations: iterationsFlag > 0 ? iterationsFlag : mId === 'gemini-helium' ? 1 : 10,
    }));
  } else if (iterationsFlag > 0) {
    plan = plan.map((p) => ({ ...p, iterations: iterationsFlag }));
  }

  const estimate = estimateRequests(plan, checks);

  console.log('=== VERIFICATION REQUEST ESTIMATE ===');
  console.log(JSON.stringify(estimate, null, 2));

  if (dryRun) {
    console.log('Dry run requested; exiting before live API calls.');
    return;
  }

  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    console.error('GEMINI_API_KEY is not set; cannot run Google AI Studio verification.');
    process.exit(1);
  }

  const ai = new GoogleGenAI({ apiKey });
  const startedAt = new Date().toISOString();
  const report = {
    phase: 1,
    startedAt,
    completedAt: null,
    estimate,
    actualRequestsSent: 0,
    unconfiguredProviders: {
      openrouter: Boolean(process.env.OPENROUTER_API_KEY?.trim()) ? 'configured' : 'not_tested (OPENROUTER_API_KEY unset)',
      nvidiaNim: Boolean(process.env.NVIDIA_API_KEY?.trim()) ? 'configured' : 'not_tested (NVIDIA_API_KEY unset)',
      openaiCompat: Boolean(process.env.OPENAI_COMPAT_BASE_URL?.trim()) ? 'configured' : 'not_tested (OPENAI_COMPAT_BASE_URL unset)',
    },
    models: {},
  };

  for (const target of plan) {
    const modelResult = {
      modelId: target.modelId,
      targetIterations: target.iterations,
      stoppedOn429: false,
      requestsSent: 0,
      checks: {},
    };

    for (const checkName of checks) {
      if (modelResult.stoppedOn429) {
        modelResult.checks[checkName] = {
          status: 'not_tested',
          reason: 'Skipped after earlier 429 rate-limit response.',
          attempted: 0,
          passed: 0,
          failed: 0,
          passRate: null,
          runs: [],
        };
        continue;
      }

      const runs = [];

      for (let i = 1; i <= target.iterations; i++) {
        const res = await runSingleCheck(ai, target.modelId, checkName);
        modelResult.requestsSent += res.requestsSent;
        report.actualRequestsSent += res.requestsSent;
        runs.push({ iteration: i, ...res });
        if (res.hit429) {
          modelResult.stoppedOn429 = true;
          break;
        }
      }

      const summary = summarizeCheckRuns(runs);
      modelResult.checks[checkName] = {
        ...summary,
        runs,
      };
    }

    report.models[target.modelId] = modelResult;
  }

  report.completedAt = new Date().toISOString();
  const redactedReport = redactSecrets(report);

  fs.mkdirSync(LOG_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const isFiltered = Boolean(checkFlag || modelFlag);
  const logPrefix = isFiltered ? 'check2-verify' : 'phase1-verify';
  const latestName = isFiltered ? 'check2-latest.json' : 'phase1-latest.json';
  const logPath = path.join(LOG_DIR, `${logPrefix}-${stamp}.json`);
  const latestPath = path.join(LOG_DIR, latestName);
  fs.writeFileSync(logPath, JSON.stringify(redactedReport, null, 2), 'utf8');
  fs.writeFileSync(latestPath, JSON.stringify(redactedReport, null, 2), 'utf8');

  console.log(`\n=== ${isFiltered ? 'TARGETED CHECK' : 'PHASE 1'} SUMMARY ===`);
  for (const [mId, mData] of Object.entries(redactedReport.models)) {
    console.log(`Model: ${mId} (requestsSent=${mData.requestsSent}, stoppedOn429=${mData.stoppedOn429})`);
    for (const [cName, cData] of Object.entries(mData.checks)) {
      console.log(`  ${cName}: ${cData.status} (${cData.passRate ?? 'not_tested'}${cData.avgLatencyMs ? `, avg=${cData.avgLatencyMs}ms` : ''})${cData.runs?.[0]?.reason && cData.status === 'failed' ? ` -> ${String(cData.runs[0].reason).slice(0, 120)}` : ''}`);
    }
  }
  console.log(`\nSaved redacted log to: ${path.relative(process.cwd(), logPath)}`);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isMain) {
  main().catch((err) => {
    console.error('Fatal error in verify-models:', redactSecrets(err?.message ?? String(err)));
    process.exit(1);
  });
}
