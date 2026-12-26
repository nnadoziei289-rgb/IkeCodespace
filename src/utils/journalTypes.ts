export type JournalEventType =
  | 'task_created'
  | 'task_resumed'
  | 'stage_changed'
  | 'pending_actions_staged'
  | 'write_intent'
  | 'write_outcome'
  | 'tool_result'
  | 'agent_handoff'
  | 'context_snapshot'
  | 'round_acknowledged'
  | 'outcome_unknown_paused'
  | 'outcome_unknown_resolved'
  | 'task_deleted'
  | 'legacy_task_imported';

export interface JournalEventRow {
  seq: number;
  taskId: string;
  eventType: JournalEventType;
  stage: string | null;
  round: number | null;
  callId: string | null;
  actionId: string | null;
  toolName: string | null;
  provider: string | null;
  modelId: string | null;
  payload: unknown;
  createdAt: string;
}

export interface UnknownWriteIntentRecord {
  seq: number;
  actionId: string;
  callId: string | null;
  round: number | null;
  toolName: string;
  writeKey: string;
  path?: string;
  preWriteHash?: string;
  args: Record<string, unknown>;
  createdAt: string;
}

export interface CompletedWriteOutcomeRecord {
  seq: number;
  actionId: string;
  callId: string | null;
  toolName: string;
  writeKey: string;
  path?: string;
  preWriteHash?: string;
  postWriteHash?: string;
  output: Record<string, unknown>;
  modifiedFiles: string[];
  createdArtifacts: string[];
  createdAt: string;
}

export interface JournalWriteRecoveryState {
  lastAckedSeq: number;
  unknownWrites: UnknownWriteIntentRecord[];
  unackedByActionId: Map<string, CompletedWriteOutcomeRecord>;
  unackedByCallId: Map<string, CompletedWriteOutcomeRecord>;
  unackedByWriteKey: Map<string, CompletedWriteOutcomeRecord>;
  unackedLastByPath: Map<string, CompletedWriteOutcomeRecord>;
  completedByActionId: Map<string, CompletedWriteOutcomeRecord>;
  completedByCallId: Map<string, CompletedWriteOutcomeRecord>;
}

const SENSITIVE_KEY_RE =
  /^(?:api[-_]?key|authorization|auth[-_]?token|access[-_]?token|refresh[-_]?token|client[-_]?secret|password|secret[-_]?key|private[-_]?key|cookie|set-cookie|bearer[-_]?token)$/i;

const ENV_SECRET_NAMES = [
  'GEMINI_API_KEY',
  'OPENROUTER_API_KEY',
  'OPENAI_COMPAT_API_KEY',
  'NVIDIA_API_KEY',
  'TURSO_AUTH_TOKEN',
  'TURSO_DATABASE_URL',
  'APP_ACCESS_TOKEN',
  'SESSION_SIGNING_KEY',
  'GITHUB_TOKEN',
  'GH_TOKEN',
];

export function redactForJournal<T>(value: T): T {
  if (typeof value === 'string') {
    let out = value
      .replace(/eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{4,}(?:\.[A-Za-z0-9_-]*)?/g, '[REDACTED_JWT]')
      .replace(/eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, '[REDACTED_JWT]')
      .replace(/AIza[0-9A-Za-z_-]{16,}/g, '[REDACTED_GOOGLE_KEY]')
      .replace(/(^|[^A-Za-z0-9])(sk-or-v1-[0-9A-Za-z]{16,})/g, '$1[REDACTED_OPENROUTER_KEY]')
      .replace(/(^|[^A-Za-z0-9])(sk-[0-9A-Za-z_-]{16,})/g, '$1[REDACTED_API_KEY]')
      .replace(/nvapi-[0-9A-Za-z_-]{16,}/g, '[REDACTED_NVIDIA_KEY]')
      .replace(/ghp_[0-9A-Za-z]{16,}/g, '[REDACTED_GITHUB_TOKEN]')
      .replace(/github_pat_[0-9A-Za-z_]{16,}/g, '[REDACTED_GITHUB_TOKEN]')
      .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED_TOKEN]')
      .replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, '[REDACTED_PRIVATE_KEY]');

    for (const envName of ENV_SECRET_NAMES) {
      const secret = process.env[envName]?.trim();
      if (secret && secret.length >= 8) {
        out = out.split(secret).join(`[REDACTED_${envName}]`);
      }
    }
    return out as unknown as T;
  }

  if (Array.isArray(value)) {
    return value.map((item) => redactForJournal(item)) as unknown as T;
  }

  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_RE.test(k) && typeof v === 'string' && v.trim().length > 0) {
        out[k] = `[REDACTED_${k.toUpperCase()}]`;
      } else {
        out[k] = redactForJournal(v);
      }
    }
    return out as T;
  }

  return value;
}
