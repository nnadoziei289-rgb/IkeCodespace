import {
  buildWriteIdempotencyKey,
  type RoundMetric,
} from './runtimeConfig.ts';
import {
  extractGeminiReplayableSteps,
  normalizePromptToGeminiSteps,
  type EndpointProvider,
} from './thoughtSignatures.ts';

export interface ProviderTurnState {
  interactionId: string | undefined;
  needsStatelessGeminiRebuild: boolean;
  geminiHistory: Array<Record<string, unknown>>;
}

export function appendPendingInputToGeminiHistory(
  geminiHistory: Array<Record<string, unknown>>,
  pendingInput: unknown,
): Array<Record<string, unknown>> {
  const next = [...geminiHistory];
  const steps = normalizePromptToGeminiSteps(pendingInput);
  for (const step of steps) {
    const serialized = JSON.stringify(step);
    const trailing = next.length > 0 ? JSON.stringify(next[next.length - 1]) : undefined;
    if (serialized !== trailing) {
      next.push(step);
    }
  }
  return next;
}

export function applyProviderTurnTransition(params: {
  state: ProviderTurnState;
  provider: EndpointProvider;
  interactionId?: string;
  steps: unknown;
  outputText?: string;
}): ProviderTurnState {
  const { state, provider, interactionId, steps, outputText } = params;
  const replayable = extractGeminiReplayableSteps(steps, provider, outputText);
  const nextHistory = [...state.geminiHistory, ...replayable];

  if (provider === 'google') {
    return {
      interactionId: interactionId || undefined,
      needsStatelessGeminiRebuild: false,
      geminiHistory: nextHistory,
    };
  }

  // Non-Gemini model answered: clear Gemini interactionId and force stateless
  // history rebuild (preserving valid Gemini thought signatures) if routing returns to Gemini.
  return {
    interactionId: undefined,
    needsStatelessGeminiRebuild: true,
    geminiHistory: nextHistory,
  };
}

export interface WriteOnceGuardOutcome {
  replayed: boolean;
  writeKey?: string;
  output: Record<string, unknown>;
  modifiedFiles: string[];
  createdArtifacts: string[];
}

export async function runWithWriteOnceGuard(params: {
  name: string;
  args: Record<string, unknown>;
  completedWriteSet: Set<string>;
  completedWriteOutputs?: Map<string, Record<string, unknown>>;
  execute: () => Promise<{
    output: Record<string, unknown>;
    modifiedFiles: string[];
    createdArtifacts: string[];
  }>;
}): Promise<WriteOnceGuardOutcome> {
  const { name, args, completedWriteSet, completedWriteOutputs, execute } = params;
  const writeKey = buildWriteIdempotencyKey(name, args);

  if (writeKey && completedWriteSet.has(writeKey)) {
    const cached = completedWriteOutputs?.get(writeKey);
    return {
      replayed: true,
      writeKey,
      output: cached
        ? { ...cached, idempotentReplay: true, skippedDuplicateWrite: true }
        : {
            ok: true,
            idempotentReplay: true,
            skippedDuplicateWrite: true,
            writeKey,
            path: typeof args.path === 'string' ? args.path : undefined,
            message: `Skipped duplicate write for ${name} (${writeKey}) after timeout/retry.`,
          },
      modifiedFiles: [],
      createdArtifacts: [],
    };
  }

  const execRes = await execute();
  if (writeKey && execRes.output.ok !== false) {
    completedWriteSet.add(writeKey);
    completedWriteOutputs?.set(writeKey, execRes.output);
  }
  return {
    replayed: false,
    writeKey,
    output: execRes.output,
    modifiedFiles: execRes.modifiedFiles,
    createdArtifacts: execRes.createdArtifacts,
  };
}

export function buildRoundMetricRecord(params: {
  round: number;
  modelId: string;
  provider: EndpointProvider;
  startedAt: string;
  completedAt: string;
  firstTokenMs: number | null;
  completionMs: number;
  retries: number;
  backoffMs: number;
  toolTimeMs: number;
  thinkingTokens: number;
  timeoutMs: number;
  timedOut: boolean;
}): RoundMetric {
  return {
    round: params.round,
    modelId: params.modelId,
    provider: params.provider,
    startedAt: params.startedAt,
    completedAt: params.completedAt,
    firstTokenMs: params.firstTokenMs,
    completionMs: params.completionMs,
    retries: params.retries,
    backoffMs: params.backoffMs,
    toolTimeMs: params.toolTimeMs,
    thinkingTokens: params.thinkingTokens,
    timeoutMs: params.timeoutMs,
    timedOut: params.timedOut,
  };
}
