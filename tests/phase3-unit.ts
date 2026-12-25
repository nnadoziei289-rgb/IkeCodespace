import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildSanitizedAssistantMsgFromSteps,
  buildStatelessGeminiInput,
  extractGeminiThoughtSignatures,
  stripThoughtSignaturesFromMessages,
  type CompatChatMessage,
} from '../src/utils/thoughtSignatures.ts';
import {
  appendPendingInputToGeminiHistory,
  applyProviderTurnTransition,
  buildRoundMetricRecord,
  runWithWriteOnceGuard,
  type ProviderTurnState,
} from '../src/utils/orchestratorState.ts';
import {
  getModelTimeoutMs,
  isTimeoutError,
  ModelTimeoutError,
} from '../src/utils/runtimeConfig.ts';
import { runSingleCheck, summarizeCheckRuns } from './verify-models.mjs';

async function testGeminiOtherGeminiMocked(): Promise<void> {
  const sysPrompt = 'You are Shadow Swarm.';
  const openAiMsgs: CompatChatMessage[] = [
    { role: 'system', content: sysPrompt },
    { role: 'user', content: 'Inspect alpha.txt then beta.txt.' },
  ];

  let state: ProviderTurnState = {
    interactionId: undefined,
    needsStatelessGeminiRebuild: false,
    geminiHistory: [],
  };

  // Round 1: Gemini responds with thought signature + function_call + interactionId
  const round1Input = 'Inspect alpha.txt then beta.txt.';
  state = {
    ...state,
    geminiHistory: appendPendingInputToGeminiHistory(state.geminiHistory, round1Input),
  };

  const r1Steps = [
    {
      type: 'thought',
      signature: 'SIG_R1_GEMINI_ALPHA',
      summary: [{ type: 'text', text: 'Checking alpha.txt first' }],
    },
    {
      type: 'function_call',
      id: 'call_r1_alpha',
      name: 'read_project_file',
      arguments: { path: 'alpha.txt' },
    },
  ];
  const r1MetaSigs = extractGeminiThoughtSignatures(r1Steps, 1, 'int_r1_google');
  assert.equal(r1MetaSigs.length, 1);
  assert.equal(r1MetaSigs[0].signature, 'SIG_R1_GEMINI_ALPHA');

  const r1AssistantBridge = buildSanitizedAssistantMsgFromSteps(r1Steps, '');
  if (r1AssistantBridge) openAiMsgs.push(r1AssistantBridge);

  state = applyProviderTurnTransition({
    state,
    provider: 'google',
    interactionId: 'int_r1_google',
    steps: r1Steps,
    outputText: '',
  });
  assert.equal(state.interactionId, 'int_r1_google');
  assert.equal(state.needsStatelessGeminiRebuild, false);

  // Round 1 tool result -> pendingInput for Round 2
  const r1ToolRes = [
    {
      type: 'function_result',
      call_id: 'call_r1_alpha',
      name: 'read_project_file',
      result: '{"ok":true,"content":"ALPHA=1"}',
    },
  ];
  openAiMsgs.push({
    role: 'tool',
    tool_call_id: 'call_r1_alpha',
    name: 'read_project_file',
    content: '{"ok":true,"content":"ALPHA=1"}',
  });

  // Round 2: Fallback / routed to non-Gemini provider (openrouter)
  state = {
    ...state,
    geminiHistory: appendPendingInputToGeminiHistory(state.geminiHistory, r1ToolRes),
  };
  const outboundToOpenRouter = stripThoughtSignaturesFromMessages(
    [
      ...openAiMsgs,
      { role: 'developer', content: 'SIG_R1_GEMINI_ALPHA' },
    ],
    'openrouter',
  );
  const serializedOpenRouterPayload = JSON.stringify(outboundToOpenRouter);
  assert.ok(!serializedOpenRouterPayload.includes('SIG_R1_GEMINI_ALPHA'), 'Signature leaked to OpenRouter');
  assert.ok(!serializedOpenRouterPayload.includes('"role":"developer"'), 'Developer carrier leaked to OpenRouter');

  const r2Steps = [
    {
      type: 'thought',
      signature: 'NON_GEMINI_SHOULD_DROP',
    },
    {
      type: 'function_call',
      id: 'call_r2_beta',
      name: 'read_project_file',
      arguments: { path: 'beta.txt' },
    },
  ];
  const r2Bridge = buildSanitizedAssistantMsgFromSteps(r2Steps, '');
  if (r2Bridge) openAiMsgs.push(r2Bridge);

  state = applyProviderTurnTransition({
    state,
    provider: 'openrouter',
    interactionId: 'or_resp_should_clear',
    steps: r2Steps,
    outputText: '',
  });
  assert.equal(state.interactionId, undefined, 'Gemini interactionId must be cleared after non-Gemini answer');
  assert.equal(state.needsStatelessGeminiRebuild, true, 'Must require stateless Gemini rebuild');

  // Round 3: Routing returns to Gemini
  const r2ToolRes = [
    {
      type: 'function_result',
      call_id: 'call_r2_beta',
      name: 'read_project_file',
      result: '{"ok":true,"content":"BETA=2"}',
    },
  ];
  state = {
    ...state,
    geminiHistory: appendPendingInputToGeminiHistory(state.geminiHistory, r2ToolRes),
  };

  // Build stateless Gemini payload matching server.ts behavior
  const r3Payload: Record<string, unknown> = {
    model: 'gemini-3.5-flash-lite',
    input: r2ToolRes,
  };
  if (state.interactionId && !state.needsStatelessGeminiRebuild) {
    r3Payload.previous_interaction_id = state.interactionId;
  }
  if (state.needsStatelessGeminiRebuild) {
    delete r3Payload.previous_interaction_id;
    r3Payload.system_instruction = sysPrompt;
    r3Payload.input = buildStatelessGeminiInput(state.geminiHistory, r2ToolRes);
  }

  assert.equal(r3Payload.previous_interaction_id, undefined, 'Must not send previous_interaction_id on stateless rebuild');
  assert.equal(r3Payload.system_instruction, sysPrompt, 'Must resend system_instruction on stateless rebuild');

  const rebuiltInput = r3Payload.input as Array<Record<string, unknown>>;
  const thoughtSteps = rebuiltInput.filter((s) => s.type === 'thought');
  assert.equal(thoughtSteps.length, 1, 'Only Gemini thought step with valid signature must remain');
  assert.equal(thoughtSteps[0].signature, 'SIG_R1_GEMINI_ALPHA', 'Valid Round 1 Gemini thought signature preserved');
  assert.ok(!JSON.stringify(rebuiltInput).includes('NON_GEMINI_SHOULD_DROP'), 'Non-Gemini signature must never survive');
  assert.equal(rebuiltInput.filter((s) => s.type === 'function_call').length, 2);
  assert.equal(rebuiltInput.filter((s) => s.type === 'function_result').length, 2);

  // Round 3 Gemini responds -> fresh Gemini interactionId restored, rebuild flag cleared
  const r3Steps = [
    { type: 'model_output', content: [{ type: 'text', text: 'ALPHA=1, BETA=2' }] },
  ];
  state = applyProviderTurnTransition({
    state,
    provider: 'google',
    interactionId: 'int_r3_google',
    steps: r3Steps,
    outputText: 'ALPHA=1, BETA=2',
  });
  assert.equal(state.interactionId, 'int_r3_google');
  assert.equal(state.needsStatelessGeminiRebuild, false);
}

async function testInvalidArgRecoveryFix(): Promise<void> {
  // Helper to create mock ai with canned round responses
  const makeMockAi = (responses: Array<Record<string, unknown>>) => {
    let idx = 0;
    return {
      interactions: {
        create: async () => {
          const item = responses[idx];
          idx += 1;
          return item;
        },
      },
    };
  };

  // Case A: Round 2 explains error in text without ok_ retry -> MUST FAIL
  const failNoRetry = await runSingleCheck(
    makeMockAi([
      { id: 'r1', steps: [{ type: 'function_call', id: 'c1', name: 'echo_check', arguments: { token: 'bad' } }] },
      { id: 'r2', steps: [{ type: 'model_output', content: [{ type: 'text', text: 'Sorry, the token was invalid.' }] }] },
    ]),
    'gemini-3.5-flash-lite',
    'invalidArgRecovery',
  );
  assert.equal(failNoRetry.passed, false, 'Explaining invalid token without ok_ retry must fail');

  // Case B: Round 2 retries with still-invalid token -> MUST FAIL
  const failBadRetry = await runSingleCheck(
    makeMockAi([
      { id: 'r1', steps: [{ type: 'function_call', id: 'c1', name: 'echo_check', arguments: { token: 'bad' } }] },
      { id: 'r2', steps: [{ type: 'function_call', id: 'c2', name: 'echo_check', arguments: { token: 'bad_again' } }] },
    ]),
    'gemini-3.5-flash-lite',
    'invalidArgRecovery',
  );
  assert.equal(failBadRetry.passed, false, 'Retrying without ok_ token must fail');

  // Case C: Round 2 retries with ok_ token, Round 3 returns empty final answer -> MUST FAIL
  const failEmptyFinal = await runSingleCheck(
    makeMockAi([
      { id: 'r1', steps: [{ type: 'function_call', id: 'c1', name: 'echo_check', arguments: { token: 'bad' } }] },
      { id: 'r2', steps: [{ type: 'function_call', id: 'c2', name: 'echo_check', arguments: { token: 'ok_fixed' } }] },
      { id: 'r3', steps: [{ type: 'model_output', content: [{ type: 'text', text: '   ' }] }] },
    ]),
    'gemini-3.5-flash-lite',
    'invalidArgRecovery',
  );
  assert.equal(failEmptyFinal.passed, false, 'Empty Round 3 final answer must fail');

  // Case D: Full 3-round recovery: bad -> ok_ retry -> tool succeeds -> ALPHA-77 final answer -> PASS
  const passRecovery = await runSingleCheck(
    makeMockAi([
      { id: 'r1', steps: [{ type: 'function_call', id: 'c1', name: 'echo_check', arguments: { token: 'bad' } }] },
      { id: 'r2', steps: [{ type: 'function_call', id: 'c2', name: 'echo_check', arguments: { token: 'ok_fixed' } }] },
      { id: 'r3', steps: [{ type: 'model_output', content: [{ type: 'text', text: 'Verified secret ALPHA-77 after recovery.' }] }] },
    ]),
    'gemini-3.5-flash-lite',
    'invalidArgRecovery',
  );
  assert.equal(passRecovery.passed, true, 'Full 3-round ok_ retry + ALPHA-77 answer must pass');
  assert.equal(passRecovery.requestsSent, 3);
  assert.equal(passRecovery.rawCalls.length, 3);
}

function test429ExclusionFromPassRate(): void {
  const s1 = summarizeCheckRuns([
    { passed: true, latencyMs: 100, hit429: false },
    { passed: true, latencyMs: 200, hit429: false },
    { passed: false, latencyMs: 50, hit429: true },
  ]);
  assert.equal(s1.attempted, 2);
  assert.equal(s1.passed, 2);
  assert.equal(s1.failed, 0);
  assert.equal(s1.quotaBlocked, 1);
  assert.equal(s1.passRate, '2/2');
  assert.equal(s1.status, 'passed');

  const s2 = summarizeCheckRuns([
    { passed: false, latencyMs: 50, hit429: true },
    { passed: false, latencyMs: 60, hit429: true },
  ]);
  assert.equal(s2.status, 'not_tested');
  assert.equal(s2.attempted, 0);
  assert.equal(s2.passed, 0);
  assert.equal(s2.failed, 0);
  assert.equal(s2.quotaBlocked, 2);
  assert.equal(s2.passRate, null);

  const s3 = summarizeCheckRuns([
    { passed: true, latencyMs: 120, hit429: false },
    { passed: false, latencyMs: 140, hit429: false },
    { passed: false, latencyMs: 40, hit429: true },
  ]);
  assert.equal(s3.attempted, 2);
  assert.equal(s3.passed, 1);
  assert.equal(s3.failed, 1);
  assert.equal(s3.passRate, '1/2');
  assert.equal(s3.status, 'failed');
}

async function testTimeoutsAndWriteOnceSafety(): Promise<void> {
  // Configurable timeout defaults
  assert.equal(getModelTimeoutMs('gemini-helium'), 180_000);
  assert.equal(getModelTimeoutMs('gemini-3.5-flash-lite'), 60_000);
  assert.equal(getModelTimeoutMs('gemini-3.5-flash-lite', 12_345), 12_345);

  const prevHeliumEnv = process.env.HELIUM_TIMEOUT_MS;
  const prevFlashEnv = process.env.FLASH_LITE_TIMEOUT_MS;
  process.env.HELIUM_TIMEOUT_MS = '210000';
  process.env.FLASH_LITE_TIMEOUT_MS = '45000';
  try {
    assert.equal(getModelTimeoutMs('gemini-helium'), 210_000);
    assert.equal(getModelTimeoutMs('gemini-3.5-flash-lite'), 45_000);
  } finally {
    if (prevHeliumEnv === undefined) delete process.env.HELIUM_TIMEOUT_MS;
    else process.env.HELIUM_TIMEOUT_MS = prevHeliumEnv;
    if (prevFlashEnv === undefined) delete process.env.FLASH_LITE_TIMEOUT_MS;
    else process.env.FLASH_LITE_TIMEOUT_MS = prevFlashEnv;
  }

  // Timeout classification
  const err = new ModelTimeoutError('gemini-helium', 180_000);
  assert.equal(err.status, 408);
  assert.equal(isTimeoutError(err), true);

  // Round metric builder completeness
  const metric = buildRoundMetricRecord({
    round: 1,
    modelId: 'gemini-3.5-flash-lite',
    provider: 'google',
    startedAt: '2026-12-24T00:00:00.000Z',
    completedAt: '2026-12-24T00:00:01.200Z',
    firstTokenMs: 180,
    completionMs: 1200,
    retries: 1,
    backoffMs: 2000,
    toolTimeMs: 4,
    thinkingTokens: 32,
    timeoutMs: 60_000,
    timedOut: false,
  });
  for (const key of [
    'startedAt',
    'firstTokenMs',
    'completionMs',
    'retries',
    'backoffMs',
    'toolTimeMs',
    'thinkingTokens',
    'timeoutMs',
  ]) {
    assert.ok(key in metric, `RoundMetric missing ${key}`);
  }

  // Write-once safety across timeout / resume
  const completedWriteSet = new Set<string>();
  const completedWriteOutputs = new Map<string, Record<string, unknown>>();
  let diskWrites = 0;

  const firstWrite = await runWithWriteOnceGuard({
    taskId: 'phase3-unit-write-once',
    round: 1,
    callId: 'call_write_1',
    name: 'write_project_file',
    args: { path: 'src/out.ts', content: 'export const x = 1;' },
    completedWriteSet,
    completedWriteOutputs,
    execute: async () => {
      diskWrites += 1;
      return {
        output: { ok: true, path: 'src/out.ts', bytes: 19 },
        modifiedFiles: ['src/out.ts'],
        createdArtifacts: [],
      };
    },
  });
  assert.equal(firstWrite.replayed, false);
  assert.equal(diskWrites, 1);

  // Simulate timeout before round completion, then task resume retrying the exact same write
  const secondWrite = await runWithWriteOnceGuard({
    taskId: 'phase3-unit-write-once',
    round: 2,
    callId: 'call_write_1_retry',
    name: 'write_project_file',
    args: { path: 'src/out.ts', content: 'export const x = 1;' },
    completedWriteSet,
    completedWriteOutputs,
    execute: async () => {
      diskWrites += 1;
      return {
        output: { ok: true, path: 'src/out.ts', bytes: 19 },
        modifiedFiles: ['src/out.ts'],
        createdArtifacts: [],
      };
    },
  });
  assert.equal(secondWrite.replayed, true, 'Write must be skipped on replay after timeout');
  assert.equal(secondWrite.output.skippedDuplicateWrite, true);
  assert.equal(diskWrites, 1, 'Completed write side effect must never repeat');

  // Verify no stray secret.txt on workspace disk
  assert.equal(fs.existsSync(path.resolve(process.cwd(), 'secret.txt')), false);
}

async function main(): Promise<void> {
  await testGeminiOtherGeminiMocked();
  await testInvalidArgRecoveryFix();
  test429ExclusionFromPassRate();
  await testTimeoutsAndWriteOnceSafety();
  console.log('ALL PHASE 3 UNIT + FIXES ASSERTIONS PASSED');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
