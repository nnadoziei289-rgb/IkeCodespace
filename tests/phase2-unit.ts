import assert from 'node:assert/strict';
import {
  buildSanitizedAssistantMsgFromSteps,
  extractGeminiThoughtSignatures,
  filterThoughtSignaturesForProvider,
  stripSignatureFieldsDeep,
  stripThoughtSignaturesFromMessages,
  type CompatChatMessage,
} from '../src/utils/thoughtSignatures.ts';

const sampleSteps = [
  {
    type: 'thought',
    signature: 'SIG_GEMINI_THOUGHT_ABC123',
    content: [{ type: 'thought', text: 'internal reasoning', thought_signature: 'SIG_PART_999' }],
  },
  {
    type: 'function_call',
    id: 'call_1',
    name: 'read_project_file',
    arguments: { path: 'secret.txt' },
    thought_signature: 'SIG_FC_XYZ',
  },
];

// 1. Thought signatures extracted strictly as metadata
const extracted = extractGeminiThoughtSignatures(sampleSteps, 1, 'v1_inter_1');
assert.equal(extracted.length, 3, 'Expected 3 extracted signature metadata entries');
assert.equal(extracted[0].sourceProvider, 'google');
assert.equal(extracted[0].signature, 'SIG_GEMINI_THOUGHT_ABC123');
assert.equal(extracted[2].callId, 'call_1');

// 2. Replayed only to Gemini endpoints, stripped for other providers
assert.equal(filterThoughtSignaturesForProvider(extracted, 'google').length, 3);
assert.equal(filterThoughtSignaturesForProvider(extracted, 'openrouter').length, 0);
assert.equal(filterThoughtSignaturesForProvider(extracted, 'openai_compat').length, 0);

// 3. Cross-provider assistant tool-call bridge excludes thoughts and signatures
const assistantMsg = buildSanitizedAssistantMsgFromSteps(sampleSteps, '');
assert.ok(assistantMsg && assistantMsg.role === 'assistant');
assert.ok(Array.isArray(assistantMsg.tool_calls) && assistantMsg.tool_calls.length === 1);
assert.equal(assistantMsg.tool_calls[0].id, 'call_1');
assert.equal(assistantMsg.tool_calls[0].function.name, 'read_project_file');
assert.equal(JSON.stringify(assistantMsg).includes('SIG_'), false);

// 4. Non-Gemini provider stripping removes developer role carriers and nested signatures
const mixedMessages: CompatChatMessage[] = [
  { role: 'system', content: 'System rules' },
  { role: 'developer', content: 'thought_signature=SIG_SHOULD_NOT_BE_SENT' },
  {
    ...assistantMsg,
    // simulate accidental signature attachment
    ...({ thought_signature: 'SIG_LEAK', signature: 'SIG_LEAK2' } as Record<string, unknown>),
  } as CompatChatMessage,
  { role: 'tool', tool_call_id: 'call_1', name: 'read_project_file', content: '{"ok":true}' },
];

const strippedOpenRouter = stripThoughtSignaturesFromMessages(mixedMessages, 'openrouter');
assert.equal(strippedOpenRouter.some((m) => m.role === 'developer'), false);
assert.equal(JSON.stringify(strippedOpenRouter).includes('SIG_'), false);
assert.equal(strippedOpenRouter.length, 3);

const cleanPayload = stripSignatureFieldsDeep({
  model: 'qwen/qwen3-coder:free',
  previous_interaction_id: 'v1_inter_1',
  thoughtSignatureMetadata: extracted,
  messages: strippedOpenRouter,
});
assert.equal('thoughtSignatureMetadata' in cleanPayload, false);
assert.equal(cleanPayload.messages.length, 3);

console.log('PHASE2_UNIT_TESTS_PASSED', {
  extractedCount: extracted.length,
  googleReplayCount: filterThoughtSignaturesForProvider(extracted, 'google').length,
  openrouterReplayCount: filterThoughtSignaturesForProvider(extracted, 'openrouter').length,
  openaiCompatReplayCount: filterThoughtSignaturesForProvider(extracted, 'openai_compat').length,
  strippedMessageRoles: strippedOpenRouter.map((m) => m.role),
});
