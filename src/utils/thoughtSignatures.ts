export type EndpointProvider = 'google' | 'openrouter' | 'openai_compat';

export interface ThoughtSignatureRecord {
  round: number;
  interactionId?: string;
  stepType: string;
  callId?: string;
  signature: string;
  sourceProvider: 'google';
}

export interface CompatToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

export type CompatChatMessage =
  | { role: 'system' | 'user' | 'developer'; content: string }
  | { role: 'assistant'; content: string | null; tool_calls?: CompatToolCall[] }
  | { role: 'tool'; tool_call_id: string; name?: string; content: string };

const SIGNATURE_KEYS = new Set([
  'signature',
  'thought_signature',
  'thoughtSignature',
  'thoughtSignatures',
  'thought_signatures',
  'reasoning_signature',
  'reasoningSignature',
  'thoughtSignatureMetadata',
]);

export function extractGeminiThoughtSignatures(
  steps: unknown,
  round: number,
  interactionId?: string,
): ThoughtSignatureRecord[] {
  if (!Array.isArray(steps)) return [];
  const records: ThoughtSignatureRecord[] = [];
  for (const rawStep of steps) {
    if (!rawStep || typeof rawStep !== 'object') continue;
    const step = rawStep as Record<string, unknown>;
    const stepType = String(step.type ?? 'unknown');
    const callId = typeof step.id === 'string' ? step.id : undefined;

    const directSig =
      typeof step.signature === 'string' && step.signature.trim()
        ? step.signature
        : typeof step.thought_signature === 'string' && step.thought_signature.trim()
          ? step.thought_signature
          : typeof step.thoughtSignature === 'string' && step.thoughtSignature.trim()
            ? step.thoughtSignature
            : undefined;

    if (directSig) {
      records.push({
        round,
        interactionId,
        stepType,
        callId,
        signature: directSig,
        sourceProvider: 'google',
      });
    }

    if (Array.isArray(step.content)) {
      for (const rawPart of step.content) {
        if (!rawPart || typeof rawPart !== 'object') continue;
        const part = rawPart as Record<string, unknown>;
        const partSig =
          typeof part.signature === 'string' && part.signature.trim()
            ? part.signature
            : typeof part.thought_signature === 'string' && part.thought_signature.trim()
              ? part.thought_signature
              : typeof part.thoughtSignature === 'string' && part.thoughtSignature.trim()
                ? part.thoughtSignature
                : undefined;
        if (partSig) {
          records.push({
            round,
            interactionId,
            stepType: `${stepType}:${String(part.type ?? 'part')}`,
            callId,
            signature: partSig,
            sourceProvider: 'google',
          });
        }
      }
    }
  }
  return records;
}

export function filterThoughtSignaturesForProvider(
  records: ThoughtSignatureRecord[] | undefined,
  provider: EndpointProvider,
): ThoughtSignatureRecord[] {
  if (provider !== 'google' || !Array.isArray(records)) {
    return [];
  }
  return records.filter((r) => r && r.sourceProvider === 'google' && typeof r.signature === 'string' && r.signature.length > 0);
}

export function buildSanitizedAssistantMsgFromSteps(
  steps: unknown,
  outputText?: string,
): CompatChatMessage | undefined {
  const stepArr = Array.isArray(steps) ? steps : [];
  const toolCalls: CompatToolCall[] = [];
  for (const rawStep of stepArr) {
    if (!rawStep || typeof rawStep !== 'object') continue;
    const step = rawStep as Record<string, unknown>;
    if (step.type === 'function_call' && typeof step.name === 'string' && step.name.trim()) {
      const argsObj =
        step.arguments && typeof step.arguments === 'object' && !Array.isArray(step.arguments)
          ? stripSignatureFieldsDeep(step.arguments)
          : {};
      toolCalls.push({
        id:
          typeof step.id === 'string' && step.id.trim()
            ? step.id
            : `call-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        type: 'function',
        function: {
          name: step.name.trim(),
          arguments: JSON.stringify(argsObj),
        },
      });
    }
  }

  const cleanText = typeof outputText === 'string' ? outputText.trim() : '';
  if (toolCalls.length > 0) {
    return {
      role: 'assistant',
      content: cleanText || null,
      tool_calls: toolCalls,
    };
  }
  if (cleanText) {
    return {
      role: 'assistant',
      content: cleanText,
    };
  }
  return undefined;
}

export function stripSignatureFieldsDeep<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => stripSignatureFieldsDeep(item)) as unknown as T;
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SIGNATURE_KEYS.has(k)) continue;
      out[k] = stripSignatureFieldsDeep(v);
    }
    return out as T;
  }
  return value;
}

export function stripThoughtSignaturesFromMessages(
  messages: CompatChatMessage[],
  provider: EndpointProvider,
): CompatChatMessage[] {
  if (!Array.isArray(messages)) return [];
  const sanitized: CompatChatMessage[] = [];
  for (const msg of messages) {
    if (!msg || typeof msg !== 'object') continue;
    // Never forward developer-role messages (especially any signature/thought carrier) to non-Gemini endpoints
    if (provider !== 'google' && msg.role === 'developer') {
      continue;
    }
    const cleanMsg = stripSignatureFieldsDeep(msg);
    if (provider !== 'google' && 'content' in cleanMsg && Array.isArray((cleanMsg as unknown as { content: unknown }).content)) {
      const blocks = (cleanMsg as unknown as { content: unknown[] }).content.filter((part) => {
        if (!part || typeof part !== 'object') return true;
        const p = part as Record<string, unknown>;
        return p.type !== 'thought' && !p.signature && !p.thought_signature && !p.thoughtSignature;
      });
      (cleanMsg as unknown as { content: unknown[] }).content = blocks;
    }
    sanitized.push(cleanMsg);
  }
  return sanitized;
}

export function normalizePromptToGeminiSteps(input: unknown): Array<Record<string, unknown>> {
  if (typeof input === 'string') {
    return [{ type: 'user_input', content: [{ type: 'text', text: input }] }];
  }
  if (Array.isArray(input)) {
    const looksLikeSteps = input.some(
      (item) =>
        item &&
        typeof item === 'object' &&
        ['user_input', 'thought', 'model_output', 'function_call', 'function_result'].includes(
          String((item as Record<string, unknown>).type ?? ''),
        ),
    );
    if (looksLikeSteps) {
      return input
        .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
        .map((item) => ({ ...item }));
    }
    return [{ type: 'user_input', content: input }];
  }
  return [{ type: 'user_input', content: [{ type: 'text', text: String(input ?? '') }] }];
}

export function extractGeminiReplayableSteps(
  steps: unknown,
  provider: EndpointProvider,
  outputText?: string,
): Array<Record<string, unknown>> {
  const stepArr = Array.isArray(steps) ? steps : [];
  const replayable: Array<Record<string, unknown>> = [];

  for (const rawStep of stepArr) {
    if (!rawStep || typeof rawStep !== 'object') continue;
    const step = rawStep as Record<string, unknown>;
    const stepType = String(step.type ?? '');

    if (stepType === 'thought') {
      // Only preserve thought steps & signatures produced natively by Gemini endpoints
      if (provider === 'google' && typeof step.signature === 'string' && step.signature.trim()) {
        const thoughtStep: Record<string, unknown> = {
          type: 'thought',
          signature: step.signature,
        };
        if (Array.isArray(step.summary) && step.summary.length > 0) {
          thoughtStep.summary = step.summary;
        }
        replayable.push(thoughtStep);
      }
      continue;
    }

    if (stepType === 'function_call' && typeof step.name === 'string' && step.name.trim()) {
      replayable.push({
        type: 'function_call',
        id:
          typeof step.id === 'string' && step.id.trim()
            ? step.id
            : `call-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        name: step.name.trim(),
        arguments:
          step.arguments && typeof step.arguments === 'object' && !Array.isArray(step.arguments)
            ? stripSignatureFieldsDeep(step.arguments)
            : {},
      });
      continue;
    }

    if (stepType === 'model_output') {
      if (Array.isArray(step.content) && step.content.length > 0) {
        replayable.push({
          type: 'model_output',
          content: stripSignatureFieldsDeep(step.content),
        });
      } else if (typeof step.text === 'string' && step.text.trim()) {
        replayable.push({
          type: 'model_output',
          content: [{ type: 'text', text: step.text }],
        });
      }
    }
  }

  if (replayable.length === 0 && typeof outputText === 'string' && outputText.trim()) {
    replayable.push({
      type: 'model_output',
      content: [{ type: 'text', text: outputText.trim() }],
    });
  }

  return replayable;
}

export function buildStatelessGeminiInput(
  historySteps: Array<Record<string, unknown>>,
  pendingInput: unknown,
): Array<Record<string, unknown>> {
  const combined: Array<Record<string, unknown>> = [];
  for (const step of historySteps) {
    if (!step || typeof step !== 'object') continue;
    combined.push({ ...step });
  }
  const nextSteps = normalizePromptToGeminiSteps(pendingInput);
  for (const step of nextSteps) {
    const isDuplicateTrailing =
      combined.length > 0 &&
      JSON.stringify(combined[combined.length - 1]) === JSON.stringify(step);
    if (!isDuplicateTrailing) {
      combined.push(step);
    }
  }
  return combined;
}

