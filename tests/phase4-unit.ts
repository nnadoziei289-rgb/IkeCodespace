import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { consumeGeminiInteractionStream } from '../src/utils/geminiStream.ts';
import { runWithWriteOnceGuard, WriteOutcomeUnknownError } from '../src/utils/orchestratorState.ts';
import { ModelTimeoutError } from '../src/utils/runtimeConfig.ts';
import { redactForJournal, TaskJournal } from '../src/utils/taskJournal.ts';

async function testCheck5MidStreamTimeoutAbort(): Promise<void> {
  let iteratorReturned = false;
  let capturedSignal: AbortSignal | undefined;
  let yieldedFirstChunk = false;

  const mockAi = {
    interactions: {
      create: async (
        _payload: unknown,
        opts?: { fetch_options?: { signal?: AbortSignal } },
      ) => {
        capturedSignal = opts?.fetch_options?.signal;
        return {
          [Symbol.asyncIterator]() {
            let chunkIndex = 0;
            return {
              async next() {
                if (chunkIndex === 0) {
                  chunkIndex += 1;
                  yieldedFirstChunk = true;
                  return {
                    done: false,
                    value: {
                      event_type: 'step.start',
                      index: 0,
                      interaction: { id: 'int-stalled-1' },
                      step: { type: 'model_output', content: [{ type: 'text', text: 'PARTIAL-' }] },
                    },
                  };
                }
                if (chunkIndex === 1) {
                  chunkIndex += 1;
                  return {
                    done: false,
                    value: {
                      event_type: 'step.delta',
                      index: 0,
                      delta: { type: 'text', text: 'CHUNK-' },
                    },
                  };
                }
                // Simulate mid-stream network stall that never closes or emits another token
                return await new Promise<IteratorResult<Record<string, unknown>>>(() => {});
              },
              async return() {
                iteratorReturned = true;
                return { done: true, value: undefined };
              },
            };
          },
        };
      },
    },
  };

  const t0 = Date.now();
  let caught: unknown = null;
  try {
    await consumeGeminiInteractionStream({
      ai: mockAi as unknown as Parameters<typeof consumeGeminiInteractionStream>[0]['ai'],
      payload: { model: 'gemini-3.5-flash-lite', input: 'test stall' },
      modelId: 'gemini-3.5-flash-lite',
      timeoutMs: 120,
      isClientClosed: () => false,
    });
  } catch (err) {
    caught = err;
  }
  const elapsed = Date.now() - t0;

  assert.equal(yieldedFirstChunk, true, 'Stream must have begun emitting chunks before stall');
  assert.ok(caught instanceof ModelTimeoutError, 'Stalled stream must throw ModelTimeoutError');
  assert.equal((caught as ModelTimeoutError).status, 408);
  assert.equal(capturedSignal?.aborted, true, 'AbortController signal must be aborted on timeout');
  assert.equal(iteratorReturned, true, 'Stream iterator.return() must be invoked on timeout');
  assert.ok(elapsed >= 100 && elapsed < 1000, `Expected abort near 120ms, took ${elapsed}ms`);
}

async function testCheck6RoundIndependentAndIntentionalRepeat(journal: TaskJournal): Promise<void> {
  const taskId = 'task-unit-check6-idempotency';
  journal.appendEvent({
    taskId,
    eventType: 'task_created',
    stage: 'created',
    round: 1,
    payload: { prompt: 'Check 6 idempotency test' },
  });

  let execCount = 0;
  const doWrite = async () => {
    execCount += 1;
    return {
      output: { ok: true, path: 'a.txt', bytes: 2 },
      modifiedFiles: ['a.txt'],
      createdArtifacts: [],
    };
  };

  // 1) Round 1 executes write once
  const r1 = await runWithWriteOnceGuard({
    taskId,
    round: 1,
    callId: 'call_r1',
    actionId: 'act_r1',
    name: 'write_project_file',
    args: { path: 'a.txt', content: 'v1' },
    journal,
    execute: doWrite,
  });
  assert.equal(r1.replayed, false);
  assert.equal(execCount, 1);

  // 2) Before round_acknowledged, resume or provider switch changes round number to round=3 and new callId/actionId
  const replayDifferentRound = await runWithWriteOnceGuard({
    taskId,
    round: 3,
    callId: 'call_r3_provider_switch',
    actionId: 'act_r3_provider_switch',
    name: 'write_project_file',
    args: { path: 'a.txt', content: 'v1' },
    journal,
    execute: doWrite,
  });
  assert.equal(replayDifferentRound.replayed, true, 'Must skip duplicate write even when round number changes');
  assert.equal(replayDifferentRound.output.skippedDuplicateWrite, true);
  assert.equal(execCount, 1, 'Side effect must still only have executed once');

  // 3) Model acknowledges Round 1/3 tool results and moves to a later turn
  journal.appendEvent({
    taskId,
    eventType: 'round_acknowledged',
    stage: 'round_4_acknowledged',
    round: 3,
    payload: { acknowledgedBeforeRound: 4 },
  });

  // 4) Later intentional identical write in Round 4 with fresh callId/actionId MUST execute (NOT skipped)
  const intentionalRepeat = await runWithWriteOnceGuard({
    taskId,
    round: 4,
    callId: 'call_r4_intentional',
    actionId: 'act_r4_intentional',
    name: 'write_project_file',
    args: { path: 'a.txt', content: 'v1' },
    journal,
    execute: doWrite,
  });
  assert.equal(intentionalRepeat.replayed, false, 'Later intentional identical write must NOT be skipped');
  assert.equal(execCount, 2, 'Intentional repeat write must execute a second time');
}

async function testJournalWalAppendOnlyRedactionAndImport(tmpDir: string, dbPath: string): Promise<void> {
  const journal = new TaskJournal(dbPath);
  const status = journal.getJournalStatus();
  assert.equal(status.journalMode, 'wal', 'SQLite journal must run in WAL mode');

  // Test secret redaction while preserving valid task IDs containing 'task-'
  const fakeEnvSecret = 'SUPER_SECRET_TEST_TOKEN_987654';
  process.env.OPENROUTER_API_KEY = fakeEnvSecret;
  try {
    const sample = {
      id: 'task-1798113809811-krhj',
      apiKey: 'AIzaSyFakeGoogleKeyValue1234567890abcd',
      authorization: 'Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig',
      note: `leak1=AIzaSyFakeGoogleKeyValue1234567890abcd leak2=sk-or-v1-0123456789abcdef012345 leak3=sk-proj-0123456789abcdef0123 leak4=ghp_0123456789abcdef012345 leak5=${fakeEnvSecret}`,
    };
    journal.appendEvent({
      taskId: 'task-1798113809811-krhj',
      eventType: 'context_snapshot',
      stage: 'redact_test',
      round: 1,
      payload: sample,
    });
    const events = journal.getTaskEvents('task-1798113809811-krhj');
    assert.equal(events.length, 1);
    const serialized = JSON.stringify(events[0].payload);
    assert.ok(serialized.includes('task-1798113809811-krhj'), 'Valid task ID must not be mangled by sk- redactor');
    assert.ok(!serialized.includes('AIzaSyFakeGoogleKey'), 'Google API key must be redacted');
    assert.ok(!serialized.includes('sk-or-v1-'), 'OpenRouter key must be redacted');
    assert.ok(!serialized.includes('sk-proj-'), 'OpenAI key must be redacted');
    assert.ok(!serialized.includes('ghp_012345'), 'GitHub token must be redacted');
    assert.ok(!serialized.includes('eyJhbGci'), 'Bearer token must be redacted');
    assert.ok(!serialized.includes(fakeEnvSecret), 'Env secret must be redacted');

    const directRedacted = redactForJournal('sk-ant-testkey1234567890abcdef');
    assert.equal(directRedacted, '[REDACTED_API_KEY]');
  } finally {
    delete process.env.OPENROUTER_API_KEY;
  }

  // Test append-only triggers directly on the SQLite file
  const rawDb = new DatabaseSync(dbPath);
  assert.throws(
    () => rawDb.prepare(`UPDATE journal_events SET stage = 'mutated' WHERE task_id = 'task-1798113809811-krhj'`).run(),
    /append-only/i,
  );
  assert.throws(
    () => rawDb.prepare(`DELETE FROM journal_events WHERE task_id = 'task-1798113809811-krhj'`).run(),
    /append-only/i,
  );
  rawDb.close();

  // Test unknown write outcome refuses auto-retry
  const unkTaskId = 'task-unit-unknown-write';
  journal.appendEvent({
    taskId: unkTaskId,
    eventType: 'write_intent',
    round: 1,
    callId: 'call_u1',
    actionId: 'act_u1',
    toolName: 'write_project_file',
    payload: {
      toolName: 'write_project_file',
      writeKey: 'write:u.txt:1234',
      path: 'u.txt',
      args: { path: 'u.txt', content: 'hello' },
    },
  });

  await assert.rejects(
    () =>
      runWithWriteOnceGuard({
        taskId: unkTaskId,
        round: 1,
        callId: 'call_u1',
        actionId: 'act_u1',
        name: 'write_project_file',
        args: { path: 'u.txt', content: 'hello' },
        journal,
        execute: async () => {
          throw new Error('Should never auto-execute when outcome unknown');
        },
      }),
    (err: unknown) => err instanceof WriteOutcomeUnknownError && err.status === 409 && err.code === 'WRITE_OUTCOME_UNKNOWN',
  );

  // Test one-time read-only legacy tasks.json import
  const legacyPath = path.join(tmpDir, 'tasks.json');
  const legacyBody = JSON.stringify(
    {
      tasks: [
        {
          id: 'task-legacy-101',
          space: 'coding',
          title: 'Legacy preserved task',
          status: 'recoverable',
          stage: 'paused_at_round_2',
          currentRound: 2,
          requestedModel: 'gemini-3.5-flash-lite',
          modelUsed: 'gemini-3.5-flash-lite',
          prompt: 'Legacy test prompt',
          combinedPromptText: 'Legacy test prompt',
          pendingInput: 'Continue',
          combinedOutput: 'partial',
          pendingToolCalls: [],
          completedToolCalls: [],
          completedWriteKeys: [],
          thoughtSignatures: [],
          geminiHistory: [],
          needsStatelessGeminiRebuild: false,
          openAiMessages: [],
          roundMetrics: [],
          toolOpts: { googleSearch: false, urlContext: false, hackerNews: false, github: false, pdfExport: false, customConnectors: [] },
          skills: [],
          loadedSkills: [],
          subAgents: [],
          dynamicMcpRouting: true,
          initialFileSnapshot: [],
          projectFiles: [{ path: 'legacy.ts', content: 'export const ok = true;', language: 'typescript' }],
          modifiedFiles: ['legacy.ts'],
          createdArtifacts: [],
          reviewRejectCount: 0,
          createdAt: '2026-12-24T00:00:00.000Z',
          updatedAt: '2026-12-24T00:01:00.000Z',
        },
      ],
    },
    null,
    2,
  );
  fs.writeFileSync(legacyPath, legacyBody, 'utf8');
  const beforeHash = crypto.createHash('sha256').update(fs.readFileSync(legacyPath, 'utf8')).digest('hex');

  const firstImport = journal.importLegacyTasksJsonOnce(legacyPath);
  assert.deepEqual(firstImport, { imported: true, importedCount: 1, alreadyImported: false });

  const secondImport = journal.importLegacyTasksJsonOnce(legacyPath);
  assert.deepEqual(secondImport, { imported: false, importedCount: 0, alreadyImported: true });

  const afterHash = crypto.createHash('sha256').update(fs.readFileSync(legacyPath, 'utf8')).digest('hex');
  assert.equal(afterHash, beforeHash, 'Legacy tasks.json must never be modified by one-time import');

  const reconstructed = journal.reconstructTaskFromJournal('task-legacy-101');
  assert.ok(reconstructed?.snapshot);
  assert.equal(reconstructed.snapshot.title, 'Legacy preserved task');
  assert.equal((reconstructed.snapshot.modifiedFiles as string[])[0], 'legacy.ts');

  await testCheck6RoundIndependentAndIntentionalRepeat(journal);
  journal.close();
}

async function main(): Promise<void> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ikecode-p4-unit-'));
  const dbPath = path.join(tmpDir, 'journal.sqlite');
  try {
    await testCheck5MidStreamTimeoutAbort();
    await testJournalWalAppendOnlyRedactionAndImport(tmpDir, dbPath);
    console.log('ALL CHECK 5, CHECK 6, AND PHASE 4 UNIT ASSERTIONS PASSED');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
