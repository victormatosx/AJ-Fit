import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { describe, expect, it, vi } from 'vitest';
import { WorkoutMutationQueue } from '../../workoutLifecycle/mutationQueue';
import { LocalWorkoutJournal, setKey, type PendingSet } from '../localJournal';
import { beginSetRecordFlight, classifySetRecordFailure, projectSetCompleted, rollbackOptimisticSetCompletion } from '../setRecording';
import type { ExerciseExecution } from '../types';

// Execute the actual hook callbacks without introducing a native React renderer or duplicating their logic.
const source = readFileSync('src/workoutExecution/useWorkoutExecution.ts', 'utf8');
const parsed = ts.createSourceFile('hook.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
function callback(name: string, context: Record<string, unknown>): (...args: any[]) => any {
  let expression: ts.Expression | undefined;
  const visit = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && node.name.getText(parsed) === name) expression = node.initializer;
    ts.forEachChild(node, visit);
  };
  visit(parsed);
  if (!expression) throw new Error(name);
  const js = ts.transpile(`globalThis.result = ${expression.getText(parsed)}`, { target: ts.ScriptTarget.ES2022 });
  const scope = { ...context, useCallback: (fn: unknown) => fn };
  runInNewContext(js, scope);
  return (scope as unknown as { result: (...args: any[]) => any }).result;
}
const items = (): ExerciseExecution[] => [{ exerciseIndex: 0, exerciseId: 'bench', prescribedSets: 1,
  prescribedReps: '8-12', prescribedDuration: null, prescribedCycles: null,
  sets: [{ setIndex: 0, status: 'PENDING', actualReps: null, weightKg: null, actualDurationSeconds: null }] }];
const entry: PendingSet = { exerciseIndex: 0, setIndex: 0, weightKg: 60, actualReps: 8, state: 'pending' };
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}
function harness() {
  const data = new Map<string, string>();
  const storage = { getItem: vi.fn(async (key: string) => data.get(key) ?? null),
    setItem: vi.fn(async (key: string, value: string) => { data.set(key, value); }),
    removeItem: vi.fn(async (key: string) => { data.delete(key); }) };
  const journal = new LocalWorkoutJournal(storage);
  const state = { executionId: 'e', status: 'IN_PROGRESS', exercises: items() };
  const queue = new WorkoutMutationQueue();
  let current = state;
  let revision = 0;
  let draft: unknown = null;
  const remote = vi.fn(async () => {});
  const context: Record<string, unknown> = {
    uid: 'u', execution: state, workoutJournal: journal, beginSetRecordFlight,
    classifySetRecordFailure, projectSetCompleted, rollbackOptimisticSetCompletion, setKey,
    recordSetFlightsRef: { current: new Map() }, localFlightsRef: { current: new Map() },
    currentUidRef: { current: 'u' }, executionIdentityRef: { current: 'u:e' },
    disposedExecutionsRef: { current: new Set() }, executionAttemptsRef: { current: new Map() },
    mutationQueueRef: { current: queue },
    setExecution: (update: (previous: typeof state) => typeof state) => { current = update(current); },
    setReconciliationRevision: (update: (value: number) => number) => { revision = update(revision); },
    setSyncingSets: vi.fn(),
    setRecoveredDraft: (value: unknown) => { draft = value; }, setHasUnreconciledMutations: vi.fn(),
    recordSetExecution: remote, publishWorkoutLoadRefresh: vi.fn(), logInfo: vi.fn(), recordPerfTrace: vi.fn(), logWarn: vi.fn(), __DEV__: false,
  };
  context.queueJournalSet = callback('queueJournalSet', context);
  const record = callback('recordSet', context);
  const restore = callback('restoreJournal', context);
  return { data, journal, storage, queue, remote, record, restore, context, get current() { return current; },
    get revision() { return revision; }, get draft() { return draft; } };
}

describe('actual durable set callbacks', () => {
  it('waits for local storage, coalesces double taps, and resolves before remote confirmation', async () => {
    const h = harness();
    const local = deferred(); const remote = deferred();
    h.storage.setItem.mockImplementationOnce(async (key, value) => {
      await local.promise;
      h.data.set(key, value);
    });
    h.remote.mockReturnValue(remote.promise);
    const first = h.record(0, 0, 60, 8);
    const duplicate = h.record(0, 0, 60, 8);
    expect(duplicate).toBe(first);
    expect(h.current.exercises[0].sets[0].status).toBe('PENDING');
    expect(h.remote).not.toHaveBeenCalled();
    local.resolve();
    await first;
    expect(h.current.exercises[0].sets[0].status).toBe('COMPLETED');
    expect(h.remote).toHaveBeenCalledTimes(1);
    let finished = false;
    const flush = h.queue.flush().then(() => { finished = true; });
    await Promise.resolve();
    expect(finished).toBe(false);
    remote.resolve(); await flush;
  });

  it('leaves the UI pending and sends nothing when local acceptance fails', async () => {
    const h = harness();
    h.storage.setItem.mockRejectedValueOnce(new Error('disk full'));
    await expect(h.record(0, 0, 60, 8)).rejects.toThrow('disk full');
    expect(h.remote).not.toHaveBeenCalled();
    expect(h.current.exercises[0].sets[0].status).toBe('PENDING');
    await h.record(0, 0, 60, 8);
    await h.queue.flush();
    expect(h.current.exercises[0].sets[0].status).toBe('COMPLETED');
  });

  it('keeps offline records durable, retries them at the finish barrier, and clears them only after confirmation', async () => {
    const h = harness();
    h.remote.mockRejectedValueOnce(Object.assign(new Error('offline'), { code: 'unavailable' }));
    await h.record(0, 0, 60, 8);
    await Promise.resolve(); await Promise.resolve();
    expect((await h.journal.read('u', 'e')).sets).toEqual([entry]);
    expect(h.current.exercises[0].sets[0].status).toBe('COMPLETED');
    await h.queue.flush();
    expect((await h.journal.read('u', 'e')).sets).toEqual([]);
    expect(h.remote).toHaveBeenCalledTimes(2);
  });

  it('rolls back a permanent failure, preserves the rejected values and blocks finalization', async () => {
    const h = harness();
    h.remote.mockRejectedValue(Object.assign(new Error('rules'), { code: 'permission-denied' }));
    await h.record(0, 0, 60, 8);
    await expect(h.queue.flush()).rejects.toThrow('WORKOUT_MUTATIONS_UNRECONCILED');
    expect(h.current.exercises[0].sets[0].status).toBe('PENDING');
    expect(h.revision).toBe(1);
    expect((await h.journal.read('u', 'e')).sets[0].state).toBe('rejected');
    expect(h.draft).toMatchObject({ weightKg: 60, actualReps: 8 });
    expect(h.remote).toHaveBeenCalledTimes(1);
  });

  it('treats a permanent rejection during an offline retry as terminal for automatic replay', async () => {
    const h = harness();
    h.remote.mockRejectedValueOnce(Object.assign(new Error('offline'), { code: 'unavailable' }))
      .mockRejectedValue(Object.assign(new Error('rules'), { code: 'permission-denied' }));
    await h.record(0, 0, 60, 8);
    await expect(h.queue.flush()).rejects.toThrow('WORKOUT_MUTATIONS_UNRECONCILED');
    expect(h.revision).toBe(1);
    expect((await h.journal.read('u', 'e')).sets[0].state).toBe('rejected');
    await expect(h.queue.flush()).rejects.toThrow();
    expect(h.remote).toHaveBeenCalledTimes(2);
  });

  it('keeps server-confirmed data when local acknowledgement fails, then safely retries', async () => {
    const h = harness(); const remote = deferred();
    h.remote.mockReturnValueOnce(remote.promise);
    await h.record(0, 0, 60, 8);
    h.storage.setItem.mockRejectedValueOnce(new Error('disk full during acknowledgement'));
    remote.resolve();
    await h.queue.flush();
    expect(h.revision).toBe(0);
    expect(h.current.exercises[0].sets[0]).toMatchObject({ status: 'COMPLETED', weightKg: 60 });
    expect((await h.journal.read('u', 'e')).sets).toEqual([]);
    expect(h.remote).toHaveBeenCalledTimes(2);
  });

  it('does not apply an old execution failure to a newly adopted session', async () => {
    const h = harness(); const remote = deferred();
    h.remote.mockImplementation(async () => { await remote.promise; throw Object.assign(new Error('rules'), { code: 'permission-denied' }); });
    await h.record(0, 0, 60, 8);
    (h.context.executionIdentityRef as { current: string }).current = 'u:other-execution';
    remote.resolve();
    await expect(h.queue.flush()).rejects.toThrow();
    expect(h.revision).toBe(0);
    expect(h.draft).toBeNull();
    expect((await h.journal.read('u', 'e')).sets[0].state).toBe('rejected');
  });

  it('does not automatically replay a permanent rejection on the next process', async () => {
    const h = harness();
    await h.journal.accept('u', 'e', entry);
    await h.journal.reject('u', 'e', entry);
    const restored = await h.restore('u', h.current);
    expect(restored.exercises[0].sets[0].status).toBe('PENDING');
    expect(h.draft).toMatchObject({ weightKg: 60, actualReps: 8 });
    expect(h.remote).not.toHaveBeenCalled();
    await expect(h.queue.flush()).rejects.toThrow('WORKOUT_MUTATIONS_UNRECONCILED');
  });

  it('reconstructs a pending projection after process death and acknowledges an already committed set', async () => {
    const h = harness();
    await h.journal.accept('u', 'e', entry);
    const restored = await h.restore('u', h.current);
    expect(restored.exercises[0].sets[0]).toMatchObject({ status: 'COMPLETED', weightKg: 60 });
    const canonical = { ...h.current, exercises: projectSetCompleted(items(), 0, 0,
      { weightKg: 65, actualReps: 10, actualDurationSeconds: null }).exercises };
    const committed = await h.restore('u', canonical);
    expect(committed.exercises[0].sets[0].weightKg).toBe(65);
    expect((await h.journal.read('u', 'e')).sets).toEqual([]);
    expect(h.remote).not.toHaveBeenCalled();
  });
});
