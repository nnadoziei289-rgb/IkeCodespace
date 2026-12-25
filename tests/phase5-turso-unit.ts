import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createClient } from '@libsql/client';
import { runWithWriteOnceGuard } from '../src/utils/orchestratorState.ts';
import { DurableStoreError, TursoJournal } from '../src/utils/tursoJournal.ts';

async function testMissingCredentialsRefusesWrites(): Promise<void> {
  const prevUrl = process.env.TURSO_DATABASE_URL;
  const prevTok = process.env.TURSO_AUTH_TOKEN;
  delete process.env.TURSO_DATABASE_URL;
  delete process.env.TURSO_AUTH_TOKEN;
  try {
    const j = new TursoJournal();
    assert.equal(j.isConfigured(), false);
    const status = await j.getStatus();
    assert.equal(status.configured, false);
    assert.equal(status.reachable, false);

    await assert.rejects(
      () =>
        j.appendEvent({
          taskId: 't-no-creds',
          eventType: 'task_created',
          payload: { ok: true },
        }),
      (err: unknown) => err instanceof DurableStoreError && err.status === 503 && err.code === 'TURSO_NOT_CONFIGURED',
    );
    await assert.rejects(
      () =>
        j.upsertTaskSnapshot({
          id: 't-no-creds',
          status: 'running',
          stage: 'start',
          updatedAt: new Date().toISOString(),
        }),
      (err: unknown) => err instanceof DurableStoreError && err.status === 503 && err.code === 'TURSO_NOT_CONFIGURED',
    );
    console.log('[TURSO-MISSING-CREDS-REFUSED] PASSED: HTTP 503 TURSO_NOT_CONFIGURED (no silent fallback)');
  } finally {
    if (prevUrl !== undefined) process.env.TURSO_DATABASE_URL = prevUrl;
    if (prevTok !== undefined) process.env.TURSO_AUTH_TOKEN = prevTok;
  }
}

async function testUnreachableTursoRefusesWrites(): Promise<void> {
  const j = new TursoJournal({ url: 'http://127.0.0.1:1', authToken: 'dummy' });
  const status = await j.getStatus();
  assert.equal(status.configured, true);
  assert.equal(status.reachable, false);

  await assert.rejects(
    () =>
      j.appendEvent({
        taskId: 't-unreach',
        eventType: 'task_created',
        payload: { ok: true },
      }),
    (err: unknown) => err instanceof DurableStoreError && err.status === 503 && err.code === 'TURSO_UNREACHABLE',
  );
  j.close();
  console.log('[TURSO-UNREACHABLE-REFUSED] PASSED: HTTP 503 TURSO_UNREACHABLE (no silent fallback)');
}

async function testLibsqlTriggersRedactionSnapshotsAndAba(): Promise<void> {
  // Local libsql file URL strictly verifies SQL schema, triggers, redaction & A-B-A logic via @libsql/client.
  // Live Turso Cloud durability & delete-.data recovery remain not_tested until real credentials are supplied.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p5-libsql-'));
  const fileUrl = `file:${path.join(dir, 'turso-local-check.db')}`;
  try {
    const j = new TursoJournal({ url: fileUrl });
    await j.ensureReady();
    const st = await j.getStatus();
    assert.equal(st.reachable, true);

    await j.appendEvent({
      taskId: 'task-1798113809811-krhj',
      eventType: 'context_snapshot',
      stage: 'redact',
      round: 1,
      payload: {
        id: 'task-1798113809811-krhj',
        apiKey: 'AIzaSyFakeGoogleKeyValue1234567890abcd',
        note: 'sk-or-v1-0123456789abcdef012345 Bearer eyJhbGciOiJIUzI1NiJ9.a.b',
      },
    });

    const events = await j.getTaskEvents('task-1798113809811-krhj');
    assert.equal(events.length, 1);
    const dumped = JSON.stringify(events[0].payload);
    assert.ok(dumped.includes('task-1798113809811-krhj'));
    assert.ok(!dumped.includes('AIzaSyFakeGoogleKey'));
    assert.ok(!dumped.includes('sk-or-v1-'));
    assert.ok(!dumped.includes('eyJhbGci'));

    // Append-only triggers block UPDATE & DELETE
    const raw = createClient({ url: fileUrl });
    await assert.rejects(
      () => raw.execute(`UPDATE journal_events SET stage = 'tampered'`),
      /append-only/i,
    );
    await assert.rejects(
      () => raw.execute(`DELETE FROM journal_events`),
      /append-only/i,
    );
    raw.close();

    // Task snapshot upsert / load / delete
    await j.upsertTaskSnapshot({
      id: 'task-snap-1',
      status: 'recoverable',
      stage: 'paused',
      updatedAt: new Date().toISOString(),
      title: 'Snap Test',
      apiKey: 'AIzaSyShouldRedactInSnapshot1234567890',
    });
    const loaded = await j.loadTaskSnapshots(10);
    assert.equal(loaded.length, 1);
    assert.ok(!JSON.stringify(loaded[0]).includes('AIzaSyShouldRedactInSnapshot'));
    assert.equal(await j.deleteTaskSnapshot('task-snap-1'), true);
    assert.equal((await j.loadTaskSnapshots(10)).length, 0);

    // A -> B -> A over TursoJournal async adapter
    const files = new Map<string, string>();
    const execs: string[] = [];
    const w = (callId: string, content: string) =>
      runWithWriteOnceGuard({
        taskId: 'task-turso-aba',
        round: 1,
        callId,
        actionId: `act-${callId}`,
        name: 'write_project_file',
        args: { path: 'x.txt', content },
        journal: j,
        getCurrentContent: () => files.get('x.txt'),
        execute: async () => {
          execs.push(content);
          files.set('x.txt', content);
          return { output: { ok: true, path: 'x.txt' }, modifiedFiles: ['x.txt'], createdArtifacts: [] };
        },
      });
    await w('t1', 'A');
    await w('t2', 'B');
    await w('t3', 'A');
    assert.deepEqual(execs, ['A', 'B', 'A']);
    assert.equal(files.get('x.txt'), 'A');

    j.close();
    console.log('[TURSO-LIBSQL-SCHEMA-TRIGGERS-REDACTION-ABA] PASSED (local @libsql/client file check)');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function main(): Promise<void> {
  await testMissingCredentialsRefusesWrites();
  await testUnreachableTursoRefusesWrites();
  await testLibsqlTriggersRedactionSnapshotsAndAba();
  console.log('ALL PHASE 5 TURSO ADAPTER UNIT TESTS PASSED');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
