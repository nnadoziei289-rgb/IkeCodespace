import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import {
  redactForJournal,
  type JournalEventType,
  type JournalEventRow,
  type UnknownWriteIntentRecord,
  type CompletedWriteOutcomeRecord,
  type JournalWriteRecoveryState,
} from './journalTypes.ts';

export {
  redactForJournal,
  type JournalEventType,
  type JournalEventRow,
  type UnknownWriteIntentRecord,
  type CompletedWriteOutcomeRecord,
  type JournalWriteRecoveryState,
};

export class TaskJournal {
  readonly dbPath: string;
  private db: DatabaseSync;

  constructor(dbPath?: string) {
    this.dbPath =
      dbPath?.trim() ||
      process.env.JOURNAL_DB_PATH?.trim() ||
      path.resolve(process.cwd(), '.data', 'journal.sqlite');
    fs.mkdirSync(path.dirname(this.dbPath), { recursive: true });
    this.db = new DatabaseSync(this.dbPath);
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = FULL;
      PRAGMA busy_timeout = 5000;

      CREATE TABLE IF NOT EXISTS journal_events (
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
      );

      CREATE INDEX IF NOT EXISTS idx_journal_task_seq ON journal_events(task_id, seq);

      CREATE TRIGGER IF NOT EXISTS trg_journal_no_update
      BEFORE UPDATE ON journal_events
      BEGIN
        SELECT RAISE(ABORT, 'journal_events is strictly append-only');
      END;

      CREATE TRIGGER IF NOT EXISTS trg_journal_no_delete
      BEFORE DELETE ON journal_events
      BEGIN
        SELECT RAISE(ABORT, 'journal_events is strictly append-only');
      END;

      CREATE TABLE IF NOT EXISTS journal_imports (
        source_name TEXT PRIMARY KEY,
        source_path TEXT NOT NULL,
        imported_tasks INTEGER NOT NULL,
        source_mtime_ms REAL,
        source_sha256 TEXT,
        imported_at TEXT NOT NULL
      );
    `);
  }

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
  }): number {
    const redacted = redactForJournal(input.payload ?? {});
    const payloadJson = JSON.stringify(redacted);
    const createdAt = input.createdAt ?? new Date().toISOString();

    const stmt = this.db.prepare(`
      INSERT INTO journal_events (
        task_id, event_type, stage, round, call_id, action_id, tool_name, provider, model_id, payload_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const info = stmt.run(
      input.taskId,
      input.eventType,
      input.stage ?? null,
      typeof input.round === 'number' ? input.round : null,
      input.callId ?? null,
      input.actionId ?? null,
      input.toolName ?? null,
      input.provider ?? null,
      input.modelId ?? null,
      payloadJson,
      createdAt,
    );
    return Number(info.lastInsertRowid);
  }

  getTaskEvents(taskId: string): JournalEventRow[] {
    const rows = this.db
      .prepare(`
        SELECT seq, task_id, event_type, stage, round, call_id, action_id, tool_name, provider, model_id, payload_json, created_at
        FROM journal_events
        WHERE task_id = ?
        ORDER BY seq ASC
      `)
      .all(taskId) as Array<Record<string, unknown>>;

    return rows.map((r) => {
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
  }

  listDistinctTaskIds(): string[] {
    const rows = this.db
      .prepare(`
        SELECT task_id
        FROM journal_events
        GROUP BY task_id
        ORDER BY MAX(seq) DESC
      `)
      .all() as Array<{ task_id: string }>;
    return rows.map((r) => String(r.task_id));
  }

  getJournalStatus(): {
    dbPath: string;
    journalMode: string;
    totalEvents: number;
    taskCount: number;
    imports: Array<{
      sourceName: string;
      sourcePath: string;
      importedTasks: number;
      sourceMtimeMs: number | null;
      sourceSha256: string | null;
      importedAt: string;
    }>;
  } {
    const modeRow = this.db.prepare('PRAGMA journal_mode').get() as { journal_mode?: string } | undefined;
    const countRow = this.db
      .prepare('SELECT COUNT(*) AS cnt, COUNT(DISTINCT task_id) AS task_cnt FROM journal_events')
      .get() as { cnt?: number; task_cnt?: number } | undefined;
    const importRows = this.db
      .prepare(
        'SELECT source_name, source_path, imported_tasks, source_mtime_ms, source_sha256, imported_at FROM journal_imports',
      )
      .all() as Array<Record<string, unknown>>;

    return {
      dbPath: this.dbPath,
      journalMode: String(modeRow?.journal_mode ?? 'unknown'),
      totalEvents: Number(countRow?.cnt ?? 0),
      taskCount: Number(countRow?.task_cnt ?? 0),
      imports: importRows.map((r) => ({
        sourceName: String(r.source_name),
        sourcePath: String(r.source_path),
        importedTasks: Number(r.imported_tasks),
        sourceMtimeMs: r.source_mtime_ms == null ? null : Number(r.source_mtime_ms),
        sourceSha256: r.source_sha256 == null ? null : String(r.source_sha256),
        importedAt: String(r.imported_at),
      })),
    };
  }

  /**
   * Imports `.data/tasks.json` at most once without modifying or deleting the source file.
   */
  importLegacyTasksJsonOnce(tasksJsonPath: string): {
    imported: boolean;
    importedCount: number;
    alreadyImported: boolean;
  } {
    const existing = this.db
      .prepare('SELECT source_name FROM journal_imports WHERE source_name = ?')
      .get('tasks.json');
    if (existing) {
      return { imported: false, importedCount: 0, alreadyImported: true };
    }

    if (!fs.existsSync(tasksJsonPath)) {
      return { imported: false, importedCount: 0, alreadyImported: false };
    }

    const stat = fs.statSync(tasksJsonPath);
    const rawText = fs.readFileSync(tasksJsonPath, 'utf8');
    const sha256 = crypto.createHash('sha256').update(rawText).digest('hex');

    let tasks: Array<Record<string, unknown>> = [];
    try {
      const parsed = JSON.parse(rawText) as { tasks?: Array<Record<string, unknown>> };
      if (Array.isArray(parsed?.tasks)) {
        tasks = parsed.tasks.filter((t) => Boolean(t && typeof t === 'object' && typeof t.id === 'string'));
      }
    } catch {
      tasks = [];
    }

    const now = new Date().toISOString();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      for (const task of tasks) {
        const taskId = String(task.id);
        this.appendEvent({
          taskId,
          eventType: 'legacy_task_imported',
          stage: typeof task.stage === 'string' ? task.stage : null,
          round: typeof task.currentRound === 'number' ? task.currentRound : null,
          modelId: typeof task.modelUsed === 'string' ? task.modelUsed : null,
          payload: {
            source: 'tasks.json',
            importedAt: now,
            task,
          },
          createdAt: now,
        });
      }

      this.db
        .prepare(
          `INSERT INTO journal_imports (source_name, source_path, imported_tasks, source_mtime_ms, source_sha256, imported_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run('tasks.json', tasksJsonPath, tasks.length, stat.mtimeMs, sha256, now);

      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }

    return { imported: true, importedCount: tasks.length, alreadyImported: false };
  }

  getWriteRecoveryState(taskId: string): JournalWriteRecoveryState {
    const events = this.getTaskEvents(taskId);
    let lastAckedSeq = 0;

    for (const ev of events) {
      if (ev.eventType === 'round_acknowledged') {
        lastAckedSeq = ev.seq;
      }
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
        const ok = p.ok !== false;
        const skipped = p.skippedDuplicateWrite === true;
        if (ok && !skipped) {
          const outcomePath =
            typeof p.path === 'string'
              ? p.path
              : intentsByAction.get(ev.actionId)?.path;
          const outcomeRec: CompletedWriteOutcomeRecord = {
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
          completedByActionId.set(ev.actionId, outcomeRec);
          if (ev.callId) completedByCallId.set(ev.callId, outcomeRec);

          const intentSeq = intentsByAction.get(ev.actionId)?.seq ?? ev.seq;
          if (intentSeq > lastAckedSeq && ev.seq > lastAckedSeq) {
            unackedByActionId.set(ev.actionId, outcomeRec);
            if (ev.callId) unackedByCallId.set(ev.callId, outcomeRec);
            if (outcomeRec.writeKey) unackedByWriteKey.set(outcomeRec.writeKey, outcomeRec);
            if (outcomeRec.path) unackedLastByPath.set(outcomeRec.path, outcomeRec);
          }
        }
      } else if (ev.eventType === 'outcome_unknown_resolved' && ev.actionId) {
        const resolution = String(p.resolution ?? '');
        if (resolution === 'retry' || resolution === 'skip') {
          resolvedActions.add(ev.actionId);
          if (resolution === 'skip') {
            const intent = intentsByAction.get(ev.actionId);
            const outcomeRec: CompletedWriteOutcomeRecord = {
              seq: ev.seq,
              actionId: ev.actionId,
              callId: ev.callId ?? intent?.callId ?? null,
              toolName: ev.toolName ?? intent?.toolName ?? 'write_project_file',
              writeKey: String(p.writeKey ?? intent?.writeKey ?? ''),
              path: intent?.path,
              preWriteHash: intent?.preWriteHash,
              output: {
                ok: true,
                confirmedByUser: true,
                skippedDuplicateWrite: true,
                path: intent?.path,
              },
              modifiedFiles: intent?.path ? [intent.path] : [],
              createdArtifacts: [],
              createdAt: ev.createdAt,
            };
            completedByActionId.set(ev.actionId, outcomeRec);
            if (outcomeRec.callId) completedByCallId.set(outcomeRec.callId, outcomeRec);
            if (ev.seq > lastAckedSeq) {
              unackedByActionId.set(ev.actionId, outcomeRec);
              if (outcomeRec.callId) unackedByCallId.set(outcomeRec.callId, outcomeRec);
              if (outcomeRec.writeKey) unackedByWriteKey.set(outcomeRec.writeKey, outcomeRec);
              if (outcomeRec.path) unackedLastByPath.set(outcomeRec.path, outcomeRec);
            }
          }
        }
      }
    }

    const unknownWrites: UnknownWriteIntentRecord[] = [];
    for (const [actionId, intent] of intentsByAction.entries()) {
      if (!resolvedActions.has(actionId)) {
        unknownWrites.push(intent);
      }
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

  reconstructTaskFromJournal(taskId: string): {
    snapshot?: Record<string, unknown>;
    latestStage?: string;
    latestRound?: number;
    pendingActions?: Array<Record<string, unknown>>;
    toolResults?: Array<Record<string, unknown>>;
    writeRecovery: JournalWriteRecoveryState;
    agentHandoffs: Array<Record<string, unknown>>;
    eventCount: number;
  } {
    const events = this.getTaskEvents(taskId);
    let snapshot: Record<string, unknown> | undefined;
    let latestStage: string | undefined;
    let latestRound: number | undefined;
    let pendingActions: Array<Record<string, unknown>> | undefined;
    const toolResults: Array<Record<string, unknown>> = [];
    const agentHandoffs: Array<Record<string, unknown>> = [];

    for (const ev of events) {
      const p = (ev.payload && typeof ev.payload === 'object' ? ev.payload : {}) as Record<string, unknown>;
      if (ev.stage) latestStage = ev.stage;
      if (typeof ev.round === 'number') latestRound = ev.round;

      if (ev.eventType === 'legacy_task_imported' && p.task && typeof p.task === 'object') {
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
      writeRecovery: this.getWriteRecoveryState(taskId),
      agentHandoffs,
      eventCount: events.length,
    };
  }

  close(): void {
    this.db.close();
  }
}
