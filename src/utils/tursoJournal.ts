import { createClient, type Client, type InValue } from '@libsql/client';
import {
  redactForJournal,
  type JournalEventRow,
  type JournalEventType,
  type JournalWriteRecoveryState,
  type CompletedWriteOutcomeRecord,
  type UnknownWriteIntentRecord,
} from './journalTypes.ts';

export class DurableStoreError extends Error {
  status = 503;
  code: 'TURSO_NOT_CONFIGURED' | 'TURSO_UNREACHABLE';

  constructor(code: 'TURSO_NOT_CONFIGURED' | 'TURSO_UNREACHABLE', message: string) {
    super(message);
    this.name = 'DurableStoreError';
    this.code = code;
  }
}

export interface TursoJournalStatus {
  backend: 'turso';
  configured: boolean;
  reachable: boolean;
  urlHost: string | null;
  totalEvents: number;
  taskCount: number;
  error?: string;
}

function maskTursoHost(rawUrl: string | undefined): string | null {
  if (!rawUrl) return null;
  try {
    const u = new URL(rawUrl);
    return `${u.protocol}//${u.host}`;
  } catch {
    return 'invalid-url';
  }
}

function toInValue(val: unknown): InValue {
  if (val === undefined || val === null) return null;
  if (typeof val === 'string' || typeof val === 'number' || typeof val === 'bigint') return val;
  if (typeof val === 'boolean') return val ? 1 : 0;
  return String(val);
}

function sanitizeDbError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  return String(redactForJournal(raw));
}

function validateTursoUrl(rawUrl: string): { ok: true } | { ok: false; reason: string } {
  const trimmed = rawUrl.trim();
  if (/^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(trimmed)) {
    return {
      ok: false,
      reason:
        'TURSO_DATABASE_URL appears to contain a JWT auth token instead of a libsql:// database URL. Rotate that token and set TURSO_DATABASE_URL to libsql://<db>-<org>.turso.io.',
    };
  }
  try {
    const u = new URL(trimmed);
    if (!['libsql:', 'https:', 'http:', 'ws:', 'wss:', 'file:'].includes(u.protocol)) {
      return {
        ok: false,
        reason: `TURSO_DATABASE_URL uses unsupported protocol "${u.protocol}". Expected libsql:// or https://.`,
      };
    }
    return { ok: true };
  } catch {
    return {
      ok: false,
      reason: 'TURSO_DATABASE_URL is not a valid URL. Expected libsql://<db>-<org>.turso.io.',
    };
  }
}

/**
 * Durable append-only journal + task snapshot store backed strictly by Turso (libSQL).
 * Never silently falls back to local disk (.data/). Throws DurableStoreError (HTTP 503)
 * whenever TURSO_DATABASE_URL is missing or the database is unreachable.
 */
export class TursoJournal {
  readonly url: string | undefined;
  readonly authToken: string | undefined;
  private client: Client | null = null;
  private schemaReady = false;
  private lastError: string | undefined;

  constructor(opts?: { url?: string; authToken?: string }) {
    this.url = (opts?.url ?? process.env.TURSO_DATABASE_URL)?.trim() || undefined;
    this.authToken = (opts?.authToken ?? process.env.TURSO_AUTH_TOKEN)?.trim() || undefined;
    if (this.url) {
      const check = validateTursoUrl(this.url);
      if (!check.ok) {
        this.client = null;
        this.lastError = check.reason;
      } else {
        try {
          this.client = createClient({
            url: this.url,
            authToken: this.authToken,
          });
        } catch (err) {
          this.client = null;
          this.lastError = `Invalid TURSO_DATABASE_URL (${sanitizeDbError(err)}).`;
        }
      }
    } else {
      this.lastError =
        'TURSO_DATABASE_URL is not configured. Durable writes are refused (no silent fallback to local storage).';
    }
  }

  isConfigured(): boolean {
    return Boolean(this.client && this.url);
  }

  private requireClient(): Client {
    if (!this.client || !this.url) {
      throw new DurableStoreError(
        'TURSO_NOT_CONFIGURED',
        this.lastError ??
          'TURSO_DATABASE_URL is missing. Set TURSO_DATABASE_URL and TURSO_AUTH_TOKEN to enable durable task & journal writes (local fallback is disabled).',
      );
    }
    return this.client;
  }

  async ensureReady(): Promise<void> {
    const client = this.requireClient();
    if (this.schemaReady) return;
    try {
      await client.batch(
        [
          `CREATE TABLE IF NOT EXISTS journal_events (
            seq INTEGER PRIMARY KEY AUTOINCREMENT,
            task_id TEXT NOT NULL,
            event_type TEXT NOT NULL,
            stage TEXT,
            round INTEGER,
            call_id TEXT,
            action_id TEXT,
            tool_name TEXT,
            provider TEXT,
            model_id TEXT,
            payload_json TEXT NOT NULL,
            created_at TEXT NOT NULL
          )`,
          `CREATE INDEX IF NOT EXISTS idx_journal_task_seq ON journal_events(task_id, seq)`,
          `CREATE TRIGGER IF NOT EXISTS trg_journal_no_update
          BEFORE UPDATE ON journal_events
          BEGIN
            SELECT RAISE(ABORT, 'journal_events is strictly append-only');
          END`,
          `CREATE TRIGGER IF NOT EXISTS trg_journal_no_delete
          BEFORE DELETE ON journal_events
          BEGIN
            SELECT RAISE(ABORT, 'journal_events is strictly append-only');
          END`,
          `CREATE TABLE IF NOT EXISTS task_snapshots (
            task_id TEXT PRIMARY KEY,
            status TEXT NOT NULL,
            stage TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            snapshot_json TEXT NOT NULL
          )`,
          `CREATE INDEX IF NOT EXISTS idx_task_snapshots_updated ON task_snapshots(updated_at DESC)`,
        ],
        'write',
      );
      this.schemaReady = true;
      this.lastError = undefined;
    } catch (err) {
      const msg = sanitizeDbError(err);
      this.lastError = msg;
      throw new DurableStoreError(
        'TURSO_UNREACHABLE',
        `Turso database is unreachable (${msg}). Write refused (no silent fallback to local storage).`,
      );
    }
  }

  async appendEvent(input: {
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
  }): Promise<number> {
    await this.ensureReady();
    const client = this.requireClient();
    const redacted = redactForJournal(input.payload ?? {});
    const payloadJson = JSON.stringify(redacted);
    const createdAt = input.createdAt ?? new Date().toISOString();

    try {
      const res = await client.execute({
        sql: `INSERT INTO journal_events (
          task_id, event_type, stage, round, call_id, action_id, tool_name, provider, model_id, payload_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        args: [
          input.taskId,
          input.eventType,
          toInValue(input.stage),
          typeof input.round === 'number' ? input.round : null,
          toInValue(input.callId),
          toInValue(input.actionId),
          toInValue(input.toolName),
          toInValue(input.provider),
          toInValue(input.modelId),
          payloadJson,
          createdAt,
        ],
      });
      this.lastError = undefined;
      return Number(res.lastInsertRowid ?? 0);
    } catch (err) {
      const msg = sanitizeDbError(err);
      this.lastError = msg;
      throw new DurableStoreError(
        'TURSO_UNREACHABLE',
        `Failed writing journal event to Turso (${msg}). Write refused (no silent fallback to local storage).`,
      );
    }
  }

  async upsertTaskSnapshot(task: {
    id: string;
    status: string;
    stage: string;
    updatedAt: string;
    [key: string]: unknown;
  }): Promise<void> {
    await this.ensureReady();
    const client = this.requireClient();
    const redacted = redactForJournal(task);
    try {
      await client.execute({
        sql: `INSERT INTO task_snapshots (task_id, status, stage, updated_at, snapshot_json)
              VALUES (?, ?, ?, ?, ?)
              ON CONFLICT(task_id) DO UPDATE SET
                status = excluded.status,
                stage = excluded.stage,
                updated_at = excluded.updated_at,
                snapshot_json = excluded.snapshot_json`,
        args: [task.id, task.status, task.stage, task.updatedAt, JSON.stringify(redacted)],
      });
      this.lastError = undefined;
    } catch (err) {
      const msg = sanitizeDbError(err);
      this.lastError = msg;
      throw new DurableStoreError(
        'TURSO_UNREACHABLE',
        `Failed saving task snapshot to Turso (${msg}). Write refused (no silent fallback to local storage).`,
      );
    }
  }

  async deleteTaskSnapshot(taskId: string): Promise<boolean> {
    await this.ensureReady();
    const client = this.requireClient();
    try {
      const res = await client.execute({
        sql: `DELETE FROM task_snapshots WHERE task_id = ?`,
        args: [taskId],
      });
      return Number(res.rowsAffected ?? 0) > 0;
    } catch (err) {
      const msg = sanitizeDbError(err);
      this.lastError = msg;
      throw new DurableStoreError(
        'TURSO_UNREACHABLE',
        `Failed deleting task snapshot from Turso (${msg}).`,
      );
    }
  }

  async loadTaskSnapshots(limit = 50): Promise<Array<Record<string, unknown>>> {
    await this.ensureReady();
    const client = this.requireClient();
    try {
      const res = await client.execute({
        sql: `SELECT snapshot_json FROM task_snapshots ORDER BY updated_at DESC LIMIT ?`,
        args: [limit],
      });
      const out: Array<Record<string, unknown>> = [];
      for (const row of res.rows) {
        try {
          const parsed = JSON.parse(String(row.snapshot_json ?? 'null'));
          if (parsed && typeof parsed === 'object') out.push(parsed as Record<string, unknown>);
        } catch {
          // skip corrupt row
        }
      }
      return out;
    } catch (err) {
      const msg = sanitizeDbError(err);
      this.lastError = msg;
      throw new DurableStoreError(
        'TURSO_UNREACHABLE',
        `Failed reading task snapshots from Turso (${msg}).`,
      );
    }
  }

  async getTaskEvents(taskId: string): Promise<JournalEventRow[]> {
    await this.ensureReady();
    const client = this.requireClient();
    try {
      const res = await client.execute({
        sql: `SELECT seq, task_id, event_type, stage, round, call_id, action_id, tool_name, provider, model_id, payload_json, created_at
              FROM journal_events
              WHERE task_id = ?
              ORDER BY seq ASC`,
        args: [taskId],
      });
      return res.rows.map((r) => {
        let payload: unknown = null;
        try {
          payload = JSON.parse(String(r.payload_json ?? 'null'));
        } catch {
          payload = null;
        }
        return {
          seq: Number(r.seq),
          taskId: String(r.task_id),
          eventType: String(r.event_type) as JournalEventType,
          stage: r.stage == null ? null : String(r.stage),
          round: r.round == null ? null : Number(r.round),
          callId: r.call_id == null ? null : String(r.call_id),
          actionId: r.action_id == null ? null : String(r.action_id),
          toolName: r.tool_name == null ? null : String(r.tool_name),
          provider: r.provider == null ? null : String(r.provider),
          modelId: r.model_id == null ? null : String(r.model_id),
          payload,
          createdAt: String(r.created_at),
        };
      });
    } catch (err) {
      const msg = sanitizeDbError(err);
      this.lastError = msg;
      throw new DurableStoreError(
        'TURSO_UNREACHABLE',
        `Failed reading journal events from Turso (${msg}).`,
      );
    }
  }

  async getWriteRecoveryState(taskId: string): Promise<JournalWriteRecoveryState> {
    const events = await this.getTaskEvents(taskId);
    let lastAckedSeq = 0;
    for (const ev of events) {
      if (ev.eventType === 'round_acknowledged') lastAckedSeq = ev.seq;
    }

    const intentsByAction = new Map<string, UnknownWriteIntentRecord>();
    const resolvedActions = new Set<string>();
    const completedByActionId = new Map<string, CompletedWriteOutcomeRecord>();
    const completedByCallId = new Map<string, CompletedWriteOutcomeRecord>();
    const unackedByActionId = new Map<string, CompletedWriteOutcomeRecord>();
    const unackedByCallId = new Map<string, CompletedWriteOutcomeRecord>();
    const unackedByWriteKey = new Map<string, CompletedWriteOutcomeRecord>();
    const unackedLastByPath = new Map<string, CompletedWriteOutcomeRecord>();

    for (const ev of events) {
      const p = (ev.payload && typeof ev.payload === 'object' ? ev.payload : {}) as Record<string, unknown>;
      if (ev.eventType === 'write_intent' && ev.actionId) {
        intentsByAction.set(ev.actionId, {
          seq: ev.seq,
          actionId: ev.actionId,
          callId: ev.callId,
          round: ev.round,
          toolName: ev.toolName ?? String(p.toolName ?? 'unknown'),
          writeKey: String(p.writeKey ?? ''),
          path: typeof p.path === 'string' ? p.path : undefined,
          preWriteHash: typeof p.preWriteHash === 'string' ? p.preWriteHash : undefined,
          args: (p.args && typeof p.args === 'object' ? p.args : {}) as Record<string, unknown>,
          createdAt: ev.createdAt,
        });
      } else if (ev.eventType === 'write_outcome' && ev.actionId) {
        resolvedActions.add(ev.actionId);
        if (p.ok !== false && p.skippedDuplicateWrite !== true) {
          const outcomePath =
            typeof p.path === 'string' ? p.path : intentsByAction.get(ev.actionId)?.path;
          const rec: CompletedWriteOutcomeRecord = {
            seq: ev.seq,
            actionId: ev.actionId,
            callId: ev.callId,
            toolName: ev.toolName ?? String(p.toolName ?? 'unknown'),
            writeKey: String(p.writeKey ?? ''),
            path: outcomePath,
            preWriteHash: typeof p.preWriteHash === 'string' ? p.preWriteHash : undefined,
            postWriteHash: typeof p.postWriteHash === 'string' ? p.postWriteHash : undefined,
            output: (p.output && typeof p.output === 'object' ? p.output : { ok: true }) as Record<string, unknown>,
            modifiedFiles: Array.isArray(p.modifiedFiles) ? p.modifiedFiles.map(String) : [],
            createdArtifacts: Array.isArray(p.createdArtifacts) ? p.createdArtifacts.map(String) : [],
            createdAt: ev.createdAt,
          };
          completedByActionId.set(ev.actionId, rec);
          if (ev.callId) completedByCallId.set(ev.callId, rec);
          const intentSeq = intentsByAction.get(ev.actionId)?.seq ?? ev.seq;
          if (intentSeq > lastAckedSeq && ev.seq > lastAckedSeq) {
            unackedByActionId.set(ev.actionId, rec);
            if (ev.callId) unackedByCallId.set(ev.callId, rec);
            if (rec.writeKey) unackedByWriteKey.set(rec.writeKey, rec);
            if (rec.path) unackedLastByPath.set(rec.path, rec);
          }
        }
      } else if (ev.eventType === 'outcome_unknown_resolved' && ev.actionId) {
        const resolution = String(p.resolution ?? '');
        if (resolution === 'retry' || resolution === 'skip') {
          resolvedActions.add(ev.actionId);
          if (resolution === 'skip') {
            const intent = intentsByAction.get(ev.actionId);
            const rec: CompletedWriteOutcomeRecord = {
              seq: ev.seq,
              actionId: ev.actionId,
              callId: ev.callId ?? intent?.callId ?? null,
              toolName: ev.toolName ?? intent?.toolName ?? 'write_project_file',
              writeKey: String(p.writeKey ?? intent?.writeKey ?? ''),
              path: intent?.path,
              preWriteHash: intent?.preWriteHash,
              output: { ok: true, confirmedByUser: true, skippedDuplicateWrite: true, path: intent?.path },
              modifiedFiles: intent?.path ? [intent.path] : [],
              createdArtifacts: [],
              createdAt: ev.createdAt,
            };
            completedByActionId.set(ev.actionId, rec);
            if (rec.callId) completedByCallId.set(rec.callId, rec);
            if (ev.seq > lastAckedSeq) {
              unackedByActionId.set(ev.actionId, rec);
              if (rec.callId) unackedByCallId.set(rec.callId, rec);
              if (rec.writeKey) unackedByWriteKey.set(rec.writeKey, rec);
              if (rec.path) unackedLastByPath.set(rec.path, rec);
            }
          }
        }
      }
    }

    const unknownWrites: UnknownWriteIntentRecord[] = [];
    for (const [actionId, intent] of intentsByAction.entries()) {
      if (!resolvedActions.has(actionId)) unknownWrites.push(intent);
    }

    return {
      lastAckedSeq,
      unknownWrites,
      unackedByActionId,
      unackedByCallId,
      unackedByWriteKey,
      unackedLastByPath,
      completedByActionId,
      completedByCallId,
    };
  }

  async listDistinctTaskIds(limit = 50): Promise<string[]> {
    await this.ensureReady();
    const client = this.requireClient();
    try {
      const res = await client.execute({
        sql: `SELECT task_id FROM (
                SELECT task_id, MAX(seq) AS max_seq
                FROM journal_events
                GROUP BY task_id
              ) ORDER BY max_seq DESC LIMIT ?`,
        args: [limit],
      });
      return res.rows.map((r) => String(r.task_id));
    } catch (err) {
      const msg = sanitizeDbError(err);
      this.lastError = msg;
      throw new DurableStoreError(
        'TURSO_UNREACHABLE',
        `Failed listing task IDs from Turso (${msg}).`,
      );
    }
  }

  async reconstructTaskFromJournal(taskId: string): Promise<{
    snapshot?: Record<string, unknown>;
    latestStage?: string;
    latestRound?: number;
    pendingActions?: Array<Record<string, unknown>>;
    toolResults: Array<Record<string, unknown>>;
    writeRecovery: JournalWriteRecoveryState;
    agentHandoffs: Array<Record<string, unknown>>;
    eventCount: number;
    deleted: boolean;
  }> {
    const events = await this.getTaskEvents(taskId);
    let snapshot: Record<string, unknown> | undefined;
    let latestStage: string | undefined;
    let latestRound: number | undefined;
    let pendingActions: Array<Record<string, unknown>> | undefined;
    let deleted = false;
    const toolResults: Array<Record<string, unknown>> = [];
    const agentHandoffs: Array<Record<string, unknown>> = [];

    for (const ev of events) {
      const p = (ev.payload && typeof ev.payload === 'object' ? ev.payload : {}) as Record<string, unknown>;
      if (ev.stage) latestStage = ev.stage;
      if (typeof ev.round === 'number') latestRound = ev.round;

      if (ev.eventType === 'task_deleted') {
        deleted = true;
      } else if (ev.eventType === 'task_created' || ev.eventType === 'task_resumed') {
        deleted = false;
      } else if (ev.eventType === 'legacy_task_imported' && p.task && typeof p.task === 'object') {
        snapshot = p.task as Record<string, unknown>;
      } else if (ev.eventType === 'context_snapshot' && p.task && typeof p.task === 'object') {
        snapshot = p.task as Record<string, unknown>;
      } else if (ev.eventType === 'pending_actions_staged') {
        if (Array.isArray(p.pendingActions)) {
          pendingActions = p.pendingActions as Array<Record<string, unknown>>;
        }
      } else if (ev.eventType === 'round_acknowledged') {
        pendingActions = [];
      } else if (ev.eventType === 'tool_result' || ev.eventType === 'write_outcome') {
        toolResults.push({
          seq: ev.seq,
          callId: ev.callId,
          actionId: ev.actionId,
          toolName: ev.toolName,
          round: ev.round,
          payload: p,
        });
        if (ev.eventType === 'write_outcome' && snapshot) {
          const files = Array.isArray(snapshot.fileSnapshotMap)
            ? [...(snapshot.fileSnapshotMap as Array<Record<string, unknown>>)]
            : [];
          const modSet = new Set<string>(
            Array.isArray(snapshot.modifiedFiles) ? snapshot.modifiedFiles.map(String) : [],
          );
          if (p.writtenFile && typeof p.writtenFile === 'object') {
            const wf = p.writtenFile as { path?: string; content?: string };
            if (wf.path) {
              const idx = files.findIndex((f) => f.path === wf.path);
              const entry = { path: wf.path, content: String(wf.content ?? ''), language: 'plaintext' };
              if (idx >= 0) files[idx] = { ...files[idx], content: entry.content };
              else files.push(entry);
              modSet.add(wf.path);
              snapshot.fileSnapshotMap = files;
              snapshot.modifiedFiles = Array.from(modSet);
            }
          } else if (typeof p.deletedPath === 'string' && p.deletedPath) {
            snapshot.fileSnapshotMap = files.filter((f) => f.path !== p.deletedPath);
            modSet.add(p.deletedPath);
            snapshot.modifiedFiles = Array.from(modSet);
          }
        }
      } else if (ev.eventType === 'agent_handoff') {
        agentHandoffs.push({
          seq: ev.seq,
          round: ev.round,
          modelId: ev.modelId,
          provider: ev.provider,
          payload: p,
        });
      }
    }

    return {
      snapshot,
      latestStage,
      latestRound,
      pendingActions,
      toolResults,
      writeRecovery: await this.getWriteRecoveryState(taskId),
      agentHandoffs,
      eventCount: events.length,
      deleted,
    };
  }

  async verifyAppendOnlyTriggers(): Promise<{
    seq: number;
    updateRejected: boolean;
    updateError: string | null;
    deleteRejected: boolean;
    deleteError: string | null;
  }> {
    await this.ensureReady();
    const client = this.requireClient();
    const sample = await client.execute('SELECT seq FROM journal_events ORDER BY seq ASC LIMIT 1');
    if (sample.rows.length === 0) {
      throw new Error('No rows in journal_events to verify triggers against.');
    }
    const seq = Number(sample.rows[0].seq);

    let updateRejected = false;
    let updateError: string | null = null;
    try {
      await client.execute({ sql: 'UPDATE journal_events SET stage = stage WHERE seq = ?', args: [seq] });
    } catch (err) {
      updateRejected = true;
      updateError = sanitizeDbError(err);
    }

    let deleteRejected = false;
    let deleteError: string | null = null;
    try {
      await client.execute({ sql: 'DELETE FROM journal_events WHERE seq = ?', args: [seq] });
    } catch (err) {
      deleteRejected = true;
      deleteError = sanitizeDbError(err);
    }

    return { seq, updateRejected, updateError, deleteRejected, deleteError };
  }

  async getStatus(): Promise<TursoJournalStatus> {
    if (!this.client || !this.url) {
      return {
        backend: 'turso',
        configured: false,
        reachable: false,
        urlHost: null,
        totalEvents: 0,
        taskCount: 0,
        error: this.lastError ?? 'TURSO_DATABASE_URL is not set.',
      };
    }
    try {
      await this.ensureReady();
      const res = await this.client.execute(
        'SELECT COUNT(*) AS cnt, COUNT(DISTINCT task_id) AS task_cnt FROM journal_events',
      );
      const row = res.rows[0] as unknown as { cnt?: number | bigint; task_cnt?: number | bigint } | undefined;
      return {
        backend: 'turso',
        configured: true,
        reachable: true,
        urlHost: maskTursoHost(this.url),
        totalEvents: Number(row?.cnt ?? 0),
        taskCount: Number(row?.task_cnt ?? 0),
      };
    } catch (err) {
      const msg = sanitizeDbError(err);
      this.lastError = msg;
      return {
        backend: 'turso',
        configured: true,
        reachable: false,
        urlHost: maskTursoHost(this.url),
        totalEvents: 0,
        taskCount: 0,
        error: msg,
      };
    }
  }

  close(): void {
    this.client?.close();
  }
}
