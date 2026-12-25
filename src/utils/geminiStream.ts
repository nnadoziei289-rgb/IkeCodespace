import { GoogleGenAI } from '@google/genai';
import { isTimeoutError, ModelTimeoutError } from './runtimeConfig.ts';

export interface ConsumedGeminiStreamResult {
  interaction: {
    id?: string;
    output_text?: string;
    steps?: Array<Record<string, unknown>>;
    usage?: {
      total_input_tokens?: number;
      total_output_tokens?: number;
      total_thought_tokens?: number;
      total_tokens?: number;
    };
  };
  startedAt: string;
  completedAt: string;
  firstTokenMs: number | null;
  completionMs: number;
  thinkingTokens: number;
  rawEventsCount: number;
}

export async function consumeGeminiInteractionStream(params: {
  ai: Pick<GoogleGenAI, 'interactions'>;
  payload: Record<string, unknown>;
  modelId: string;
  timeoutMs: number;
  idleTimeoutMs?: number;
  isClientClosed: () => boolean;
  onRawEvent?: (ev: Record<string, unknown>) => void;
}): Promise<ConsumedGeminiStreamResult> {
  const { ai, payload, modelId, timeoutMs, isClientClosed, onRawEvent } = params;
  const effectiveIdleTimeoutMs =
    typeof params.idleTimeoutMs === 'number' && Number.isFinite(params.idleTimeoutMs) && params.idleTimeoutMs > 0
      ? Math.round(params.idleTimeoutMs)
      : timeoutMs;
  const startedAt = new Date().toISOString();
  const t0 = Date.now();
  const controller = new AbortController();
  let timedOutErr: ModelTimeoutError | undefined;
  let rejectAbort: ((err: Error) => void) | undefined;
  const abortPromise = new Promise<never>((_resolve, reject) => {
    rejectAbort = reject;
  });
  // Prevent unhandled rejection if stream completes normally before timeout
  abortPromise.catch(() => undefined);

  const triggerTimeout = (kind: 'idle' | 'total', limitMs: number) => {
    if (timedOutErr) return;
    timedOutErr = new ModelTimeoutError(modelId, limitMs, kind);
    controller.abort(timedOutErr);
    rejectAbort?.(timedOutErr);
  };

  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  const resetIdleTimer = () => {
    if (idleTimer) clearTimeout(idleTimer);
    if (timedOutErr) return;
    idleTimer = setTimeout(() => {
      triggerTimeout('idle', effectiveIdleTimeoutMs);
    }, effectiveIdleTimeoutMs);
  };

  const totalTimer = setTimeout(() => {
    triggerTimeout('total', timeoutMs);
  }, timeoutMs);
  resetIdleTimer();

  let firstTokenMs: number | null = null;
  let completedInteraction: Record<string, unknown> | undefined;
  let latestUsage: Record<string, unknown> | undefined;
  let interactionId: string | undefined;
  let rawEventsCount = 0;
  const stepsByIndex = new Map<number, Record<string, unknown>>();
  const textByIndex = new Map<number, string>();
  const argsJsonByIndex = new Map<number, string>();

  let iterator: AsyncIterator<Record<string, unknown>> | undefined;

  try {
    const stream = (await Promise.race([
      ai.interactions.create(
        { ...payload, stream: true } as Parameters<typeof ai.interactions.create>[0],
        {
          timeout_ms: timeoutMs,
          fetch_options: { signal: controller.signal },
        },
      ),
      abortPromise,
    ])) as unknown as AsyncIterable<Record<string, unknown>>;

    // Stream opened — reset idle clock for first chunk
    resetIdleTimer();
    iterator = stream[Symbol.asyncIterator]();

    while (true) {
      if (isClientClosed() || timedOutErr) {
        if (timedOutErr) throw timedOutErr;
        throw new Error('Client disconnected.');
      }

      const nextStep = await Promise.race([iterator.next(), abortPromise]);
      if (nextStep.done) break;

      // Chunk arrived — reset idle timeout while leaving total cap ticking
      resetIdleTimer();

      const ev = nextStep.value as {
        event_type?: string;
        index?: number;
        step?: Record<string, unknown>;
        delta?: Record<string, unknown>;
        metadata?: { total_usage?: Record<string, unknown> };
        usage?: Record<string, unknown>;
        interaction?: Record<string, unknown>;
        error?: { message?: string; code?: string | number };
      };
      rawEventsCount += 1;
      onRawEvent?.(ev as unknown as Record<string, unknown>);

      if (ev?.event_type === 'error') {
        const err = new Error(ev.error?.message || 'Gemini interaction stream error');
        if (ev.error?.code) (err as { code?: string | number }).code = ev.error.code;
        throw err;
      }

      if (ev?.interaction?.id && typeof ev.interaction.id === 'string') {
        interactionId = ev.interaction.id;
      }
      if (ev?.interaction?.usage && typeof ev.interaction.usage === 'object') {
        latestUsage = ev.interaction.usage as Record<string, unknown>;
      }
      if (ev?.usage) {
        latestUsage = ev.usage;
      }
      if (ev?.metadata?.total_usage) {
        latestUsage = ev.metadata.total_usage;
      }

      if (ev?.event_type === 'interaction.completed' && ev.interaction) {
        completedInteraction = ev.interaction;
      } else if (ev?.event_type === 'step.start' && typeof ev.index === 'number' && ev.step) {
        const cloned = { ...ev.step };
        stepsByIndex.set(ev.index, cloned);
        if (cloned.type === 'model_output' && Array.isArray(cloned.content)) {
          const initialText = (cloned.content as Array<Record<string, unknown>>)
            .filter((p) => p?.type === 'text' && typeof p.text === 'string')
            .map((p) => String(p.text))
            .join('');
          if (initialText) {
            textByIndex.set(ev.index, (textByIndex.get(ev.index) ?? '') + initialText);
            if (firstTokenMs === null) firstTokenMs = Date.now() - t0;
          }
        }
      } else if (ev?.event_type === 'step.delta' && typeof ev.index === 'number' && ev.delta) {
        const delta = ev.delta;
        const dType = String(delta.type ?? '');
        if (
          firstTokenMs === null &&
          (dType === 'text' || dType === 'thought_summary' || dType === 'arguments_delta' || dType === 'thought_signature')
        ) {
          firstTokenMs = Date.now() - t0;
        }
        const existing: Record<string, unknown> =
          stepsByIndex.get(ev.index) ?? { type: dType === 'text' ? 'model_output' : 'thought' };
        if (dType === 'text' && typeof delta.text === 'string') {
          textByIndex.set(ev.index, (textByIndex.get(ev.index) ?? '') + delta.text);
          existing.type = 'model_output';
          existing.content = [{ type: 'text', text: textByIndex.get(ev.index) }];
        } else if (dType === 'thought_signature' && typeof delta.signature === 'string') {
          existing.signature = delta.signature;
        } else if (dType === 'arguments_delta' && typeof delta.arguments === 'string') {
          const nextJson = (argsJsonByIndex.get(ev.index) ?? '') + delta.arguments;
          argsJsonByIndex.set(ev.index, nextJson);
          try {
            existing.arguments = JSON.parse(nextJson);
          } catch {
            // Wait for complete JSON chunk
          }
        }
        stepsByIndex.set(ev.index, existing);
      }
    }

    if (timedOutErr) {
      throw timedOutErr;
    }

    const completedAt = new Date().toISOString();
    const completionMs = Date.now() - t0;
    const completedSteps = Array.isArray(completedInteraction?.steps)
      ? (completedInteraction.steps as Array<Record<string, unknown>>)
      : Array.from(stepsByIndex.entries())
          .sort(([a], [b]) => a - b)
          .map(([, step]) => step);
    const finalUsage = (completedInteraction?.usage ?? latestUsage) as
      | {
          total_input_tokens?: number;
          total_output_tokens?: number;
          total_thought_tokens?: number;
          total_tokens?: number;
        }
      | undefined;

    return {
      interaction: {
        id: (completedInteraction?.id as string | undefined) ?? interactionId,
        output_text:
          (completedInteraction?.output_text as string | undefined) ??
          (Array.from(textByIndex.values()).join('') || undefined),
        steps: completedSteps,
        usage: finalUsage,
      },
      startedAt,
      completedAt,
      firstTokenMs,
      completionMs,
      thinkingTokens: Number(finalUsage?.total_thought_tokens ?? 0),
      rawEventsCount,
    };
  } catch (err) {
    if (iterator && typeof iterator.return === 'function') {
      iterator.return().catch(() => undefined);
    }
    if (timedOutErr) {
      throw timedOutErr;
    }
    if (isTimeoutError(err)) {
      throw new ModelTimeoutError(modelId, timeoutMs, 'total');
    }
    throw err;
  } finally {
    if (idleTimer) clearTimeout(idleTimer);
    clearTimeout(totalTimer);
  }
}
