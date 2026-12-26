import crypto from 'node:crypto';

export const DEFAULT_HELIUM_TIMEOUT_MS = 180_000;
export const DEFAULT_HYDROGEN_TIMEOUT_MS = 120_000;
export const DEFAULT_FLASH_LITE_TIMEOUT_MS = 60_000;
export const DEFAULT_MODEL_TIMEOUT_MS = 60_000;

export const DEFAULT_HELIUM_IDLE_TIMEOUT_MS = 90_000;
export const DEFAULT_HYDROGEN_IDLE_TIMEOUT_MS = 45_000;
export const DEFAULT_FLASH_LITE_IDLE_TIMEOUT_MS = 30_000;
export const DEFAULT_MODEL_IDLE_TIMEOUT_MS = 30_000;

export interface RoundMetric {
  round: number;
  modelId: string;
  provider: 'google' | 'openrouter' | 'openai_compat';
  startedAt: string;
  completedAt: string;
  firstTokenMs: number | null;
  completionMs: number;
  retries: number;
  backoffMs: number;
  toolTimeMs: number;
  thinkingTokens: number;
  timeoutMs: number;
  idleTimeoutMs?: number;
  timeoutKind?: 'idle' | 'total';
  timedOut: boolean;
}

export class ModelTimeoutError extends Error {
  code = 'ETIMEDOUT';
  status = 408;
  isTimeout = true;
  timeoutMs: number;
  timeoutKind: 'idle' | 'total';
  constructor(modelId: string, timeoutMs: number, timeoutKind: 'idle' | 'total' = 'total') {
    const label = timeoutKind === 'idle' ? 'idle timeout (no stream chunks)' : 'total cap';
    super(`Model "${modelId}" hit ${label} after ${Math.round(timeoutMs / 1000)}s (${timeoutMs}ms).`);
    this.name = 'ModelTimeoutError';
    this.timeoutMs = timeoutMs;
    this.timeoutKind = timeoutKind;
  }
}

export function isTimeoutError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const anyErr = err as { name?: string; code?: string; isTimeout?: boolean; message?: string };
  if (anyErr.isTimeout === true || anyErr.code === 'ETIMEDOUT') return true;
  if (anyErr.name === 'TimeoutError' || anyErr.name === 'AbortError' || anyErr.name === 'ModelTimeoutError') {
    return true;
  }
  return /\b(timed?\s*out|etimedout|timeout)\b/i.test(String(anyErr.message ?? ''));
}

export function getModelTimeoutMs(modelId: string, overrideMs?: number): number {
  if (typeof overrideMs === 'number' && Number.isFinite(overrideMs) && overrideMs > 0) {
    return Math.max(50, Math.min(600_000, Math.round(overrideMs)));
  }
  const lower = String(modelId ?? '').trim().toLowerCase();
  const envVal = (key: string): number | undefined => {
    const raw = process.env[key]?.trim();
    if (!raw) return undefined;
    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed) : undefined;
  };
  if (lower.includes('helium')) {
    return envVal('HELIUM_TIMEOUT_MS') ?? DEFAULT_HELIUM_TIMEOUT_MS;
  }
  if (lower.includes('hydrogen')) {
    return envVal('HYDROGEN_TIMEOUT_MS') ?? DEFAULT_HYDROGEN_TIMEOUT_MS;
  }
  if (lower.includes('flash-lite')) {
    return envVal('FLASH_LITE_TIMEOUT_MS') ?? DEFAULT_FLASH_LITE_TIMEOUT_MS;
  }
  return envVal('MODEL_TIMEOUT_MS') ?? DEFAULT_MODEL_TIMEOUT_MS;
}

export function getModelIdleTimeoutMs(modelId: string, overrideMs?: number): number {
  if (typeof overrideMs === 'number' && Number.isFinite(overrideMs) && overrideMs > 0) {
    return Math.max(30, Math.min(600_000, Math.round(overrideMs)));
  }
  const lower = String(modelId ?? '').trim().toLowerCase();
  const envVal = (key: string): number | undefined => {
    const raw = process.env[key]?.trim();
    if (!raw) return undefined;
    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed) : undefined;
  };
  if (lower.includes('helium')) {
    return envVal('HELIUM_IDLE_TIMEOUT_MS') ?? DEFAULT_HELIUM_IDLE_TIMEOUT_MS;
  }
  if (lower.includes('hydrogen')) {
    return envVal('HYDROGEN_IDLE_TIMEOUT_MS') ?? DEFAULT_HYDROGEN_IDLE_TIMEOUT_MS;
  }
  if (lower.includes('flash-lite')) {
    return envVal('FLASH_LITE_IDLE_TIMEOUT_MS') ?? DEFAULT_FLASH_LITE_IDLE_TIMEOUT_MS;
  }
  return envVal('MODEL_IDLE_TIMEOUT_MS') ?? DEFAULT_MODEL_IDLE_TIMEOUT_MS;
}

const WRITE_TOOL_NAMES = new Set(['write_project_file', 'delete_project_file', 'generate_pdf_report']);

export function isWriteToolName(name: string): boolean {
  return WRITE_TOOL_NAMES.has(name);
}

export function buildWriteIdempotencyKey(name: string, args: Record<string, unknown>): string | undefined {
  if (!isWriteToolName(name)) return undefined;
  if (name === 'write_project_file') {
    const p = String(args.path ?? '').trim();
    const contentHash = crypto
      .createHash('sha1')
      .update(String(args.content ?? ''))
      .digest('hex')
      .slice(0, 16);
    return `write:${p}:${contentHash}`;
  }
  if (name === 'delete_project_file') {
    const p = String(args.path ?? '').trim();
    return `delete:${p}`;
  }
  if (name === 'generate_pdf_report') {
    const payloadHash = crypto
      .createHash('sha1')
      .update(JSON.stringify({ filename: args.filename ?? '', title: args.title ?? '', sections: args.sections ?? [] }))
      .digest('hex')
      .slice(0, 16);
    return `pdf:${payloadHash}`;
  }
  return undefined;
}
