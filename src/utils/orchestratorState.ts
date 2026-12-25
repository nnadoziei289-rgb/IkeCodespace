import crypto from 'node:crypto';
import {
  buildWriteIdempotencyKey,
  isWriteToolName,
  type RoundMetric,
} from './runtimeConfig.ts';
import type {
  JournalEventType,
  JournalWriteRecoveryState,
  TaskJournal,
  UnknownWriteIntentRecord,
} from './taskJournal.ts';
import {
  extractGeminiReplayableSteps,
  normalizePromptToGeminiSteps,
  type EndpointProvider,
} from './thoughtSignatures.ts';

function hashContentForGuard(content: string | undefined): string {
  if (content === undefined) return '__absent__';
  return crypto.createHash('sha1').update(content).digest('hex').slice(0, 16);
}

export interface ProviderTurnState {
  interactionId: string | undefined;
  needsStatelessGeminiRebuild: boolean;
  geminiHistory: Array<Record<string, unknown>>;
}

export class WriteOutcomeUnknownError extends Error {
  status = 409;
  code = 'WRITE_OUTCOME_UNKNOWN';
  unknownIntent: UnknownWriteIntentRecord;

  constructor(intent: UnknownWriteIntentRecord) {
    super(
      `Previous write "${intent.toolName}"${intent.path ? ` (${intent.path})` : ''} (action=${intent.actionId}) has an unknown outcome because execution stopped after write intent was recorded. Confirm whether to skip it or retry it.`,
    );
    this.name = 'WriteOutcomeUnknownError';
    this.unknownIntent = intent;
  }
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
  actionId: string;
  output: Record<string, unknown>;
  modifiedFiles: string[];
  createdArtifacts: string[];
}

export interface WriteJournalLike {
  getWriteRecoveryState(
    taskId: string,
  ): JournalWriteRecoveryState | Promise<JournalWriteRecoveryState>;
  appendEvent(input: {
    taskId: string;
    eventType: JournalEventType;
    stage?: string | null;
    round?: number | null;
    callId?: string | null;
    actionId?: string | null;
    toolName?: string | null;
    provider?: string | null;
    modelId?: string | null;
    payload: unknown;
    createdAt?: string;
  }): number | Promise<number>;
}

/**
 * Round-number-independent write guard backed by TursoJournal (or TaskJournal in unit tests):
 * - If a write_intent exists with NO write_outcome on matching actionId/callId/path, throws WriteOutcomeUnknownError (never auto-retries).
 * - Checks exact completed actionId / callId first (safe across round renumbering & provider switches).
 * - For path-based writes (write_project_file / delete_project_file), only deduplicates an unacknowledged
 *   write with a different callId/actionId when it matches the LATEST unacked write on that path AND
 *   (when pre-write content is known) matches its pre/post hash — so A -> B -> A executes all three writes
 *   and ends on A, while replaying an already-applied write is skipped.
 * - For non-path writes (generate_pdf_report), falls back to unackedByWriteKey.
 * - Once round_acknowledged advances past prior events, intentional repeat writes execute normally.
 */
export async function runWithWriteOnceGuard(params: {
  taskId: string;
  round: number;
  callId: string;
  actionId?: string;
  name: string;
  args: Record<string, unknown>;
  journal?: WriteJournalLike | TaskJournal;
  getCurrentContent?: () => string | undefined;
  completedWriteSet?: Set<string>;
  completedWriteOutputs?: Map<string, Record<string, unknown>>;
  onBeforeExecuteAfterIntent?: () => Promise<void>;
  execute: () => Promise<{
    output: Record<string, unknown>;
    modifiedFiles: string[];
    createdArtifacts: string[];
  }>;
}): Promise<WriteOnceGuardOutcome> {
  const {
    taskId,
    round,
    callId,
    name,
    args,
    journal,
    getCurrentContent,
    completedWriteSet,
    completedWriteOutputs,
    onBeforeExecuteAfterIntent,
    execute,
  } = params;

  const actionId = params.actionId?.trim() || `act-${callId}`;
  const writeKey = buildWriteIdempotencyKey(name, args);
  const isWrite = isWriteToolName(name) && Boolean(writeKey);
  const targetPath =
    (name === 'write_project_file' || name === 'delete_project_file') && typeof args.path === 'string'
      ? args.path.trim()
      : undefined;

  const currentContent = getCurrentContent ? getCurrentContent() : undefined;
  const preWriteHash = getCurrentContent ? hashContentForGuard(currentContent) : undefined;
  const postWriteHash =
    name === 'write_project_file'
      ? hashContentForGuard(String(args.content ?? ''))
      : name === 'delete_project_file'
        ? '__absent__'
        : undefined;

  if (isWrite && journal && writeKey) {
    const recovery = await journal.getWriteRecoveryState(taskId);

    const unknownMatch = recovery.unknownWrites.find(
      (u) =>
        u.actionId === actionId ||
        (callId && u.callId === callId) ||
        (targetPath && u.path === targetPath) ||
        (!targetPath && u.writeKey === writeKey),
    );
    if (unknownMatch) {
      throw new WriteOutcomeUnknownError(unknownMatch);
    }

    let priorOutcome =
      recovery.completedByActionId.get(actionId) ??
      recovery.completedByCallId.get(callId);

    if (!priorOutcome) {
      if (targetPath) {
        const lastOnPath = recovery.unackedLastByPath.get(targetPath);
        if (lastOnPath && lastOnPath.writeKey === writeKey) {
          const hashCompatible =
            preWriteHash === undefined ||
            lastOnPath.postWriteHash === undefined ||
            preWriteHash === lastOnPath.postWriteHash ||
            preWriteHash === lastOnPath.preWriteHash;
          if (hashCompatible) {
            priorOutcome = lastOnPath;
          }
        }
      } else {
        priorOutcome = recovery.unackedByWriteKey.get(writeKey);
      }
    }

    if (priorOutcome) {
      return {
        replayed: true,
        writeKey,
        actionId,
        output: {
          ...priorOutcome.output,
          idempotentReplay: true,
          skippedDuplicateWrite: true,
        },
        modifiedFiles: [],
        createdArtifacts: [],
      };
    }

    await journal.appendEvent({
      taskId,
      eventType: 'write_intent',
      round,
      callId,
      actionId,
      toolName: name,
      payload: {
        toolName: name,
        writeKey,
        path: targetPath,
        preWriteHash,
        args,
      },
    });

    if (onBeforeExecuteAfterIntent) {
      await onBeforeExecuteAfterIntent();
    }

    const execRes = await execute();

    await journal.appendEvent({
      taskId,
      eventType: 'write_outcome',
      round,
      callId,
      actionId,
      toolName: name,
      payload: {
        toolName: name,
        writeKey,
        path: targetPath,
        preWriteHash,
        postWriteHash,
        ok: execRes.output.ok !== false,
        output: execRes.output,
        modifiedFiles: execRes.modifiedFiles,
        createdArtifacts: execRes.createdArtifacts,
        writtenFile:
          name === 'write_project_file' && execRes.output.ok !== false
            ? {
                path: String(execRes.output.path ?? args.path ?? ''),
                content: String(args.content ?? ''),
              }
            : undefined,
        deletedPath:
          name === 'delete_project_file' && execRes.output.ok !== false
            ? String(execRes.output.path ?? args.path ?? '')
            : undefined,
      },
    });

    return {
      replayed: false,
      writeKey,
      actionId,
      output: execRes.output,
      modifiedFiles: execRes.modifiedFiles,
      createdArtifacts: execRes.createdArtifacts,
    };
  }

  // Fallback in-memory guard (when no journal instance is passed)
  if (isWrite && writeKey && completedWriteSet?.has(writeKey)) {
    const cached = completedWriteOutputs?.get(writeKey);
    return {
      replayed: true,
      writeKey,
      actionId,
      output: cached
        ? { ...cached, idempotentReplay: true, skippedDuplicateWrite: true }
        : {
            ok: true,
            idempotentReplay: true,
            skippedDuplicateWrite: true,
            writeKey,
            path: targetPath,
          },
      modifiedFiles: [],
      createdArtifacts: [],
    };
  }

  const execRes = await execute();
  if (isWrite && execRes.output.ok !== false && writeKey) {
    completedWriteSet?.add(writeKey);
    completedWriteOutputs?.set(writeKey, execRes.output);
  }
  return {
    replayed: false,
    writeKey,
    actionId,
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
