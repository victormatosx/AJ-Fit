import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { describe, expect, it, vi } from 'vitest';
import { WorkoutMutationQueue } from '../../workoutLifecycle/mutationQueue';
import { LocalWorkoutJournal, setKey } from '../localJournal';
import { beginSetRecordFlight, classifySetRecordFailure, projectSetCompleted, rollbackOptimisticSetCompletion } from '../setRecording';
import type { ExerciseExecution } from '../types';

/**
 * Discarding a workout and starting the SAME workout again.
 *
 * Restarting an abandoned attempt re-uses the abandoned document (same
 * `executionId`, see `startOrResumeWorkoutExecution` → `kind: 'restarted'`), so
 * the discarded attempt and the new one share one identity and one local
 * journal key. Everything the user entered in the discarded attempt is meant
 * to be thrown away, and the new attempt must record its sets normally.
 *
 * These run the REAL hook callbacks (same technique as `durableSetFlow.test.ts`:
 * no native renderer, no duplicated logic).
 */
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

const freshExercises = (): ExerciseExecution[] => [{ exerciseIndex: 0, exerciseId: 'bench', prescribedSets: 1,
  prescribedReps: '8-12', prescribedDuration: null, prescribedCycles: null,
  sets: [{ setIndex: 0, status: 'PENDING', actualReps: null, weightKg: null, actualDurationSeconds: null }] }];
const attempt = () => ({ executionId: 'e', status: 'IN_PROGRESS', exercises: freshExercises() });

function deferred<T = void>() {
  let resolve!: (value: T) => void; let reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

function harness() {
  const data = new Map<string, string>();
  const storage = { getItem: async (key: string) => data.get(key) ?? null,
    setItem: async (key: string, value: string) => { data.set(key, value); },
    removeItem: async (key: string) => { data.delete(key); } };
  const journal = new LocalWorkoutJournal(storage);
  let current: ReturnType<typeof attempt> = attempt();
  let revision = 0;
  let recoveredDraft: unknown = null;
  const remote = vi.fn(async (..._args: unknown[]): Promise<void> => {});
  const abandonRemote = vi.fn(async (..._args: unknown[]) => {});
  const context: Record<string, unknown> = {
    uid: 'u', execution: current, workoutJournal: journal, beginSetRecordFlight,
    classifySetRecordFailure, projectSetCompleted, rollbackOptimisticSetCompletion, setKey,
    recordSetFlightsRef: { current: new Map() }, localFlightsRef: { current: new Map() },
    currentUidRef: { current: 'u' }, executionIdentityRef: { current: 'u:e' },
    disposedExecutionsRef: { current: new Set() }, executionAttemptsRef: { current: new Map() },
    mutationQueueRef: { current: new WorkoutMutationQueue() }, WorkoutMutationQueue,
    setExecution: (update: (previous: typeof current) => typeof current) => { current = update(current); },
    setReconciliationRevision: (update: (value: number) => number) => { revision = update(revision); },
    setSyncingSets: vi.fn(), setHasUnreconciledMutations: vi.fn(),
    setRecoveredDraft: (value: unknown) => { recoveredDraft = value; },
    recordSetExecution: remote, abandonWorkoutExecution: abandonRemote,
    reconcileTerminalWorkoutJournal: vi.fn(async () => false),
    publishWorkoutLoadRefresh: vi.fn(), logInfo: vi.fn(), recordPerfTrace: vi.fn(), logWarn: vi.fn(), __DEV__: false,
  };
  context.queueJournalSet = callback('queueJournalSet', context);
  context.disposeExecution = callback('disposeExecution', context);
  const hook = {
    // A re-render hands the callbacks the execution state of the moment.
    recordFor: (execution: unknown) => callback('recordSet', { ...context, execution }),
    abandonFor: (execution: unknown) => callback('abandon', { ...context, execution }),
    restore: callback('restoreJournal', context),
  };
  return { data, journal, remote, abandonRemote, context, hook,
    get current() { return current; }, set current(value) { current = value; },
    get revision() { return revision; }, get recoveredDraft() { return recoveredDraft; } };
}

/** Runs the sequence of the report: record in attempt 1, discard, start the same workout again. */
async function discardAndRestart(h: ReturnType<typeof harness>) {
  const first = attempt();
  h.current = first;
  await h.hook.recordFor(first)(0, 0, 60, 8);
  const discarded = await h.hook.abandonFor(h.current)();
  const restarted = attempt(); // same executionId, every set PENDING again
  h.current = await h.hook.restore('u', restarted);
  return { discarded, restarted: h.current };
}

describe('discarding a workout and starting the same one again', () => {
  it('lets the new attempt record its sets (the reported "não foi possível salvar as alterações")', async () => {
    const h = harness();
    const { discarded, restarted } = await discardAndRestart(h);
    expect(discarded).toEqual({ ok: true });

    await expect(h.hook.recordFor(restarted)(0, 0, 20, 7)).resolves.toBeUndefined();

    expect(h.current.exercises[0].sets[0]).toMatchObject({ status: 'COMPLETED', weightKg: 20, actualReps: 7 });
    // Sent to the server with the NEW values and, once confirmed, acknowledged out of the journal.
    expect(h.remote).toHaveBeenLastCalledWith(expect.objectContaining({ executionId: 'e', weightKg: 20, actualReps: 7 }));
    await new Promise(resolve => setTimeout(resolve, 0)); // let the remote flight settle
    expect(await h.journal.read('u', 'e')).toMatchObject({ sets: [], draft: null, drafts: [] });
  });

  it('throws away what was entered in the discarded attempt: nothing is pre-filled or replayed', async () => {
    const h = harness();
    const first = attempt();
    h.current = first;
    await h.hook.recordFor(first)(0, 0, 60, 8);
    await h.hook.abandonFor(first)();
    // A write that was still in flight when the user discarded lands after the clear.
    await h.journal.saveDraft('u', 'e', { exerciseIndex: 0, setIndex: 0, weightKg: 60, actualReps: 8, rest: null });
    await h.journal.accept('u', 'e', { exerciseIndex: 0, setIndex: 0, weightKg: 60, actualReps: 8 });

    h.current = await h.hook.restore('u', attempt());

    expect(h.recoveredDraft).toBeNull();
    expect(await h.journal.read('u', 'e')).toMatchObject({ sets: [], draft: null, drafts: [] });
  });

  it('is not disturbed by the discarded attempt\'s set write failing late, after the new attempt began', async () => {
    const h = harness();
    const late = deferred<void>();
    h.remote.mockReturnValueOnce(late.promise); // attempt 1's write is still in flight
    const first = attempt();
    h.current = first;
    await h.hook.recordFor(first)(0, 0, 60, 8);
    await h.hook.abandonFor(h.current)();
    h.current = await h.hook.restore('u', attempt());
    await h.hook.recordFor(h.current)(0, 0, 20, 7);
    await Promise.resolve();

    // The abandoned document now refuses the old write.
    late.reject(Object.assign(new Error('abandoned'), { code: 'permission-denied' }));
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(h.current.exercises[0].sets[0]).toMatchObject({ status: 'COMPLETED', weightKg: 20, actualReps: 7 });
    expect(h.revision).toBe(0);
    expect(h.recoveredDraft).toBeNull();
    expect((await h.journal.read('u', 'e')).sets.some(set => set.state === 'rejected')).toBe(false);
  });

  it('still blocks recording on a discarded attempt that was NOT restarted (late taps on the closed screen)', async () => {
    const h = harness();
    const first = attempt();
    h.current = first;
    await h.hook.abandonFor(first)();
    await expect(h.hook.recordFor(first)(0, 0, 60, 8)).rejects.toThrow('NO_ACTIVE_EXECUTION');
    expect((await h.journal.read('u', 'e')).sets).toEqual([]);
  });

  it('does not clear anything when resuming a workout that was never discarded in this session', async () => {
    const h = harness();
    await h.journal.saveDraft('u', 'e', { exerciseIndex: 0, setIndex: 0, weightKg: 40, actualReps: 10, rest: null });

    h.current = await h.hook.restore('u', attempt());

    expect(h.recoveredDraft).toMatchObject({ weightKg: 40, actualReps: 10 });
    expect((await h.journal.read('u', 'e')).drafts).toHaveLength(1);
  });
});
