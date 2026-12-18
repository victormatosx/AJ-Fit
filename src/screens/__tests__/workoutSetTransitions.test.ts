import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { describe, expect, it, vi } from 'vitest';
import { LocalWorkoutJournal } from '../../workoutExecution/localJournal';
import { deriveWorkoutHydration } from '../../workoutExecution/hydration';
import { projectSetCompleted } from '../../workoutExecution/setRecording';
import { createRest } from '../../lib/restTimer';
import { materializeRestNextAction } from '../../workoutExecution/restActivityProjection';

const source = readFileSync('src/screens/WorkoutScreen.tsx', 'utf8');
const parsed = ts.createSourceFile('screen.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
function actual(name: string, context: Record<string, unknown>): (...args: any[]) => Promise<void> {
  let initializer: ts.Expression | undefined;
  function visit(node: ts.Node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(parsed) === name) initializer = node.initializer;
    ts.forEachChild(node, visit);
  }
  visit(parsed);
  if (!initializer) throw new Error(name);
  const scope = { ...context };
  runInNewContext(ts.transpile(`globalThis.result = ${initializer.getText(parsed)}`, { target: ts.ScriptTarget.ES2022 }), scope);
  return (scope as unknown as { result: (...args: any[]) => Promise<void> }).result;
}
function delayed() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}
function harness(restSeconds = 90, last = false) {
  const data = new Map<string, string>();
  const storage = { getItem: vi.fn(async (key: string) => data.get(key) ?? null),
    setItem: vi.fn(async (key: string, value: string) => { data.set(key, value); }), removeItem: vi.fn(async () => {}) };
  const journal = new LocalWorkoutJournal(storage);
  const ex = { id: 'bench', name: 'Bench', rest: restSeconds, doseKind: 'reps', sets: [{ w: 0 }, { w: 0 }] };
  const changes = { pending: null as unknown, progress: {} as Record<string, number>, finished: false };
  const remote = vi.fn(async () => {});
  const context: Record<string, any> = {
    ex, exIdx: 0, setIdx: last ? 1 : 0, exercises: [ex], workoutSessionId: 'e',
    pending: null, progress: {}, order: [0], regWeight: 40, regReps: null,
    draftRef: { current: null }, completeClaimRef: { current: null }, advancedClaimsRef: { current: new Set() },
    actionPerfRef: { current: null }, pendingRegisteredPerfRef: { current: new Map() },
    transitionEpochRef: { current: 0 }, progressionClosedRef: { current: false },
    acceptingRef: { current: false }, consumedRestIdRef: { current: null },
    user: { uid: 'u' }, execution: { executionId: 'e' }, workoutJournal: journal,
    lastWeight: () => 40, logged: {}, loggedReps: {}, lastEnteredForExercise: () => ({ reps: 8 }),
    markAction: vi.fn(), setLocalSaveError: vi.fn(), setAcceptingSet: vi.fn(),
    setPending: (value: unknown) => { changes.pending = value; }, setRegWeight: vi.fn(), setRegReps: vi.fn(),
    setProgress: (value: Record<string, number>) => { changes.progress = value; }, setLogged: vi.fn(), setLoggedReps: vi.fn(),
    setFinished: (value: boolean) => { changes.finished = value; },
    setOrder: vi.fn(), setSkipped: vi.fn(), setExComplete: vi.fn(), setShowCardioFinisher: vi.fn(),
    isLastOverall: last, cardioFinisher: null, loadsLoading: false,
    previousRecords: { bench: 100 }, loggedWeightsForExercise: () => [],
    evaluateSetForPersonalRecord: () => ({ isRecord: false }), sanitizeActualReps: (value: number | null) => value,
    pendingPrChecksRef: { current: [] }, setPr: vi.fn(),
    onSetLogged: remote, publishNextAction: vi.fn(), setTimeout: vi.fn(),
    deriveWorkoutHydration, projectSetCompleted, createRest, randomUUID: () => 'r', materializeRestNextAction,
    workoutDisplayName: 'Workout', workoutStartedAtMs: 1000,
    formatWorkoutLoadFromKg: (value: number) => String(value), resolvedUnits: 'metric', loadUnit: 'kg',
    recordPerfTrace: vi.fn(), perfNowMsSinceAppEpoch: () => 0, t: (key: string) => key, resolve: (value: unknown) => value, logWarn: vi.fn(),
    startRest: vi.fn((input: Parameters<typeof createRest>[0]) => createRest({ ...input, restId: 'r', workoutSessionId: 'e' })),
  };
  const advance = actual('advanceAfterRest', context);
  context.advanceAfterRest = advance;
  const complete = actual('completeSet', context);
  return { context, storage, data, journal, changes, advance, complete: () => complete(Date.now()), remote };
}

describe('actual workout transition handlers', () => {
  it('accepts a complete-set tap only once while local storage is slow and anchors rest to the original action', async () => {
    const h = harness(); const disk = delayed();
    h.storage.setItem.mockImplementationOnce(async (key, value) => { await disk.promise; h.data.set(key, value); });
    const first = h.complete(); const second = h.complete();
    expect(h.context.startRest).not.toHaveBeenCalled();
    disk.resolve(); await first; await second;
    expect(h.context.startRest).toHaveBeenCalledTimes(1);
    const saved = await h.journal.read('u', 'e');
    expect(saved.draft?.rest?.startedAt).toBe(h.context.startRest.mock.calls[0][0].startedAt);
    expect(saved.draft?.weightKg).toBe(40);
    expect(h.remote).not.toHaveBeenCalled();
  });

  it('keeps the final set pending for load entry, with no rest or remote completion', async () => {
    const h = harness(90, true);
    await h.complete();
    expect(h.changes.pending).toMatchObject({ setIdx: 1 });
    expect(h.changes.finished).toBe(false);
    expect(h.context.startRest).not.toHaveBeenCalled();
    expect(h.remote).not.toHaveBeenCalled();
  });

  it('coalesces next-set taps, preserves frozen input values and advances only after local confirmation', async () => {
    const h = harness(); const disk = delayed();
    h.context.draftRef.current = { weightKg: 55, actualReps: null };
    h.remote.mockReturnValue(disk.promise);
    const pending = { exId: 'bench', exIdx: 0, setIdx: 0 };
    const first = h.advance(pending); const second = h.advance(pending);
    expect(h.changes.progress).toEqual({});
    expect(h.remote).toHaveBeenCalledOnce();
    expect(h.remote).toHaveBeenCalledWith(0, 0, 55, null);
    disk.resolve(); await first; await second;
    expect(h.changes.progress).toEqual({ 0: 1 });
  });

  it('retains the input and permits retry after a local write failure', async () => {
    const h = harness();
    const pending = { exId: 'bench', exIdx: 0, setIdx: 0 };
    h.context.draftRef.current = { weightKg: 55, actualReps: 8 };
    h.remote.mockRejectedValueOnce(new Error('disk full'));
    await h.advance(pending);
    expect(h.changes.progress).toEqual({});
    expect(h.context.draftRef.current).toEqual({ weightKg: 55, actualReps: 8 });
    expect(h.context.setLocalSaveError).toHaveBeenLastCalledWith(true);
    await h.advance(pending);
    expect(h.changes.progress).toEqual({ 0: 1 });
  });

  it('does not publish native next-action before local acceptance succeeds', async () => {
    const h = harness(); const disk = delayed();
    h.context.consumedRestIdRef.current = 'r';
    h.remote.mockReturnValue(disk.promise);
    const result = h.advance({ exId: 'bench', exIdx: 0, setIdx: 0 });
    expect(h.context.publishNextAction).not.toHaveBeenCalled();
    disk.resolve(); await result;
    expect(h.context.publishNextAction).toHaveBeenCalledWith('r');
  });

  it('preserves zero-rest semantics without creating a fake rest or delay', async () => {
    const h = harness(0);
    await h.complete(); await Promise.resolve();
    expect(h.context.startRest).not.toHaveBeenCalled();
    expect(h.changes.pending).toBeNull();
    expect(h.remote).toHaveBeenCalledWith(0, 0, 40, 8);
    expect(h.context.setTimeout).not.toHaveBeenCalled();
    expect(h.changes.progress).toEqual({ 0: 1 });
  });

  it('ignores a stale local completion after permanent-failure reconciliation or discard', async () => {
    const h = harness(); const disk = delayed();
    h.remote.mockReturnValue(disk.promise);
    const completion = h.advance({ exId: 'bench', exIdx: 0, setIdx: 0 }, 40, 8);
    h.context.transitionEpochRef.current += 1;
    disk.resolve(); await completion;
    expect(h.changes.progress).toEqual({});
    expect(h.changes.pending).toBeNull();
    expect(h.context.publishNextAction).not.toHaveBeenCalled();
  });

  it('does not repeat a later set already accepted before an earlier permanent rejection', async () => {
    const h = harness();
    h.context.execution.exercises = [{ exerciseIndex: 0, sets: [
      { setIndex: 0, status: 'PENDING', weightKg: null, actualReps: null, actualDurationSeconds: null },
      { setIndex: 1, status: 'COMPLETED', weightKg: 55, actualReps: 8, actualDurationSeconds: null },
    ] }];
    await h.advance({ exId: 'bench', exIdx: 0, setIdx: 0 }, 40, 8);
    expect(h.changes.progress).toEqual({ 0: 2 });
    expect(h.changes.finished).toBe(true);
  });

  it('gates actual reps by dose kind and keeps cardio immediately accessible on the last transition', async () => {
    const h = harness(90, true);
    h.context.ex.doseKind = 'duration';
    h.context.cardioFinisher = { duration: '10min' };
    // Re-extract after changing the closure fixture.
    const advance = actual('advanceAfterRest', h.context);
    await advance({ exId: 'bench', exIdx: 0, setIdx: 1 }, 40, 20);
    expect(h.remote).toHaveBeenCalledWith(0, 1, 40, null);
    expect(h.context.setShowCardioFinisher).toHaveBeenCalledWith(true);
    expect(h.context.setExComplete).toHaveBeenCalledWith(expect.objectContaining({ continuesToCardio: true }));
  });
});
