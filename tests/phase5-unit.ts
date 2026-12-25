import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { consumeGeminiInteractionStream } from '../src/utils/geminiStream.ts';
import { runWithWriteOnceGuard } from '../src/utils/orchestratorState.ts';
import { ModelTimeoutError } from '../src/utils/runtimeConfig.ts';
import { TaskJournal } from '../src/utils/taskJournal.ts';

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function testAbaWriteIdempotency(): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p5-aba-'));
  const dbPath = path.join(dir, 'journal.sqlite');
  const files = new Map<string, string>();
  const execs: string[] = [];

  try {
    let journal = new TaskJournal(dbPath);
    const runWrite = (callId: string, content: string, round = 1) =>
      runWithWriteOnceGuard({
        taskId: 'task-p5-aba',
        round,
        callId,
        actionId: `act-${callId}`,
        name: 'write_project_file',
        args: { path: 'f.txt', content },
        journal,
        getCurrentContent: () => files.get('f.txt'),
        execute: async () => {
          execs.push(content);
          files.set('f.txt', content);
          return {
            output: { ok: true, path: 'f.txt', bytes: content.length },
            modifiedFiles: ['f.txt'],
            createdArtifacts: [],
          };
        },
      });

    // 1) A -> B -> A in ONE unacknowledged round
    const r1 = await runWrite('c1', 'A', 1);
    const r2 = await runWrite('c2', 'B', 1);
    const r3 = await runWrite('c3', 'A', 1);
    assert.deepEqual(execs, ['A', 'B', 'A'], 'All 3 writes in A->B->A must execute');
    assert.deepEqual([r1.replayed, r2.replayed, r3.replayed], [false, false, false]);
    assert.equal(files.get('f.txt'), 'A', 'File must end as A after A->B->A');

    // Verify pre/post hashes persisted in journal
    const outcomes = journal
      .getTaskEvents('task-p5-aba')
      .filter((e) => e.eventType === 'write_outcome')
      .map((e) => e.payload as { preWriteHash?: string; postWriteHash?: string });
    assert.equal(outcomes.length, 3);
    assert.equal(outcomes[0].preWriteHash, '__absent__');
    assert.equal(outcomes[1].preWriteHash, outcomes[0].postWriteHash);
    assert.equal(outcomes[2].preWriteHash, outcomes[1].postWriteHash);
    assert.equal(outcomes[2].postWriteHash, outcomes[0].postWriteHash);
    assert.notEqual(outcomes[2].preWriteHash, outcomes[0].preWriteHash);

    // 2) Reopen journal (simulating restart) and replay exact actionIds -> all skipped, file stays A
    journal.close();
    journal = new TaskJournal(dbPath);
    const rep1 = await runWrite('c1', 'A', 2);
    const rep2 = await runWrite('c2', 'B', 2);
    const rep3 = await runWrite('c3', 'A', 2);
    assert.deepEqual([rep1.replayed, rep2.replayed, rep3.replayed], [true, true, true]);
    assert.deepEqual(execs, ['A', 'B', 'A'], 'Replay must not re-execute completed actions');
    assert.equal(files.get('f.txt'), 'A');

    // 3) Replay trailing A with fresh callId/actionId before round_acknowledged -> skipped
    const repNewId = await runWrite('c3_new_provider', 'A', 3);
    assert.equal(repNewId.replayed, true, 'Matching latest unacked write on path with matching hash must skip');
    assert.equal(execs.length, 3);
    assert.equal(files.get('f.txt'), 'A');

    // 4) After round_acknowledged, intentional repeat A executes
    journal.appendEvent({
      taskId: 'task-p5-aba',
      eventType: 'round_acknowledged',
      stage: 'round_4_acked',
      round: 3,
      payload: { acknowledgedBeforeRound: 4 },
    });
    const intentional = await runWrite('c4_intentional', 'A', 4);
    assert.equal(intentional.replayed, false);
    assert.equal(execs.length, 4);
    assert.equal(files.get('f.txt'), 'A');

    journal.close();
    console.log('[P5-ABA-UNIT] PASSED:', JSON.stringify({ execs, finalContent: files.get('f.txt'), outcomesCount: outcomes.length }));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function testIdleTimeoutResetsOnChunks(): Promise<void> {
  // Stream emits 4 chunks spaced 60ms apart (~240ms total), with idleTimeoutMs=110ms and totalTimeoutMs=500ms.
  // Because each chunk resets the idle timer, it MUST succeed.
  const mockAi = {
    interactions: {
      create: async () => ({
        [Symbol.asyncIterator]() {
          let i = 0;
          const chunks = [
            { event_type: 'step.start', index: 0, interaction: { id: 'int-healthy-1' }, step: { type: 'model_output', content: [] } },
            { event_type: 'step.delta', index: 0, delta: { type: 'text', text: 'PART1-' } },
            { event_type: 'step.delta', index: 0, delta: { type: 'text', text: 'PART2-' } },
            { event_type: 'step.delta', index: 0, delta: { type: 'text', text: 'PART3' } },
          ];
          return {
            async next() {
              if (i >= chunks.length) return { done: true, value: undefined };
              await sleep(60);
              return { done: false, value: chunks[i++] };
            },
          };
        },
      }),
    },
  };

  const t0 = Date.now();
  const res = await consumeGeminiInteractionStream({
    ai: mockAi as unknown as Parameters<typeof consumeGeminiInteractionStream>[0]['ai'],
    payload: { model: 'gemini-3.5-flash-lite', input: 'healthy slow stream' },
    modelId: 'gemini-3.5-flash-lite',
    timeoutMs: 500,
    idleTimeoutMs: 110,
    isClientClosed: () => false,
  });
  const elapsed = Date.now() - t0;
  assert.equal(res.interaction.output_text, 'PART1-PART2-PART3');
  assert.ok(elapsed >= 220, `Expected healthy stream > idle timeout (110ms), took ${elapsed}ms`);
  console.log('[P5-IDLE-RESET-HEALTHY] PASSED:', JSON.stringify({ elapsedMs: elapsed, idleTimeoutMs: 110, totalCapMs: 500, output: res.interaction.output_text }));
}

async function testIdleTimeoutAbortsStalledStream(): Promise<void> {
  let aborted = false;
  let returned = false;
  const mockAi = {
    interactions: {
      create: async (_p: unknown, opts?: { fetch_options?: { signal?: AbortSignal } }) => {
        opts?.fetch_options?.signal?.addEventListener('abort', () => {
          aborted = true;
        });
        return {
          [Symbol.asyncIterator]() {
            let sent = false;
            return {
              async next() {
                if (!sent) {
                  sent = true;
                  return { done: false, value: { event_type: 'step.delta', index: 0, delta: { type: 'text', text: 'HI' } } };
                }
                return await new Promise<IteratorResult<Record<string, unknown>>>(() => {});
              },
              async return() {
                returned = true;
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
      payload: { model: 'gemini-3.5-flash-lite', input: 'stalled' },
      modelId: 'gemini-3.5-flash-lite',
      timeoutMs: 800,
      idleTimeoutMs: 100,
      isClientClosed: () => false,
    });
  } catch (err) {
    caught = err;
  }
  const elapsed = Date.now() - t0;
  assert.ok(caught instanceof ModelTimeoutError);
  assert.equal((caught as ModelTimeoutError).timeoutKind, 'idle');
  assert.equal((caught as ModelTimeoutError).timeoutMs, 100);
  assert.equal(aborted, true);
  assert.equal(returned, true);
  assert.ok(elapsed < 400, `Expected idle abort near 100ms (not total cap 800ms), took ${elapsed}ms`);
  console.log('[P5-IDLE-ABORT-STALL] PASSED:', JSON.stringify({ elapsedMs: elapsed, kind: (caught as ModelTimeoutError).timeoutKind, aborted, returned }));
}

async function testTotalCapAbortsTrickleStream(): Promise<void> {
  let aborted = false;
  let returned = false;
  let chunks = 0;
  const mockAi = {
    interactions: {
      create: async (_p: unknown, opts?: { fetch_options?: { signal?: AbortSignal } }) => {
        opts?.fetch_options?.signal?.addEventListener('abort', () => {
          aborted = true;
        });
        return {
          [Symbol.asyncIterator]() {
            return {
              async next() {
                await sleep(35);
                chunks += 1;
                return { done: false, value: { event_type: 'step.delta', index: 0, delta: { type: 'text', text: '.' } } };
              },
              async return() {
                returned = true;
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
      payload: { model: 'gemini-3.5-flash-lite', input: 'trickle' },
      modelId: 'gemini-3.5-flash-lite',
      timeoutMs: 180,
      idleTimeoutMs: 150,
      isClientClosed: () => false,
    });
  } catch (err) {
    caught = err;
  }
  const elapsed = Date.now() - t0;
  assert.ok(caught instanceof ModelTimeoutError);
  assert.equal((caught as ModelTimeoutError).timeoutKind, 'total');
  assert.equal((caught as ModelTimeoutError).timeoutMs, 180);
  assert.equal(aborted, true);
  assert.equal(returned, true);
  assert.ok(chunks >= 3, `Expected multiple trickle chunks before total cap, got ${chunks}`);
  console.log('[P5-TOTAL-CAP-TRICKLE] PASSED:', JSON.stringify({ elapsedMs: elapsed, chunksBeforeAbort: chunks, kind: (caught as ModelTimeoutError).timeoutKind, aborted, returned }));
}

async function main(): Promise<void> {
  await testAbaWriteIdempotency();
  await testIdleTimeoutResetsOnChunks();
  await testIdleTimeoutAbortsStalledStream();
  await testTotalCapAbortsTrickleStream();
  console.log('ALL PHASE 5 UNIT TESTS PASSED');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
