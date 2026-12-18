import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushRecoveredWorkoutJournal, reconcileTerminalWorkoutJournal, workoutJournal } from '../workoutJournal';
import type { PersistedWorkoutExecution } from '../workoutExecutions';

const mocks = vi.hoisted(() => ({
  data: new Map<string, string>(),
  record: vi.fn(),
}));
vi.mock('@react-native-async-storage/async-storage', () => ({ default: {
  getItem: async (key: string) => mocks.data.get(key) ?? null,
  setItem: async (key: string, value: string) => { mocks.data.set(key, value); },
  removeItem: async (key: string) => { mocks.data.delete(key); },
} }));
vi.mock('../workoutExecutions', () => ({ recordSetExecution: mocks.record }));

const pending = { exerciseIndex: 0, setIndex: 0, weightKg: 40, actualReps: 8 };
function execution() {
  return { executionId: 'e', status: 'IN_PROGRESS', exercises: [{ exerciseIndex: 0, sets: [{ setIndex: 0,
    status: 'PENDING', weightKg: null, actualReps: null, actualDurationSeconds: null }] }] } as PersistedWorkoutExecution;
}
beforeEach(() => { mocks.data.clear(); mocks.record.mockReset(); });

describe('recovery-modal finalization journal barrier', () => {
  it('synchronizes accepted operations before evaluating whether the session is fully done', async () => {
    await workoutJournal.accept('u', 'e', pending);
    mocks.record.mockResolvedValue({ ...pending, status: 'COMPLETED', actualDurationSeconds: null });
    const confirmed = await flushRecoveredWorkoutJournal('u', execution());
    expect(confirmed.exercises[0].sets[0]).toMatchObject({ status: 'COMPLETED', weightKg: 40, actualReps: 8 });
    expect((await workoutJournal.read('u', 'e')).sets).toEqual([]);
    expect(mocks.record).toHaveBeenCalledOnce();
  });

  it('blocks finalization when offline and keeps the operation recoverable', async () => {
    await workoutJournal.accept('u', 'e', pending);
    mocks.record.mockRejectedValue(Object.assign(new Error('offline'), { code: 'unavailable' }));
    await expect(flushRecoveredWorkoutJournal('u', execution())).rejects.toThrow('offline');
    expect((await workoutJournal.read('u', 'e')).sets[0].state).toBe('pending');
  });

  it('persists permanent rejection and never automatically replays it', async () => {
    await workoutJournal.accept('u', 'e', pending);
    mocks.record.mockRejectedValue(Object.assign(new Error('rules'), { code: 'permission-denied' }));
    await expect(flushRecoveredWorkoutJournal('u', execution())).rejects.toThrow('rules');
    await expect(flushRecoveredWorkoutJournal('u', execution())).rejects.toThrow('WORKOUT_JOURNAL_UNRECONCILED');
    expect(mocks.record).toHaveBeenCalledOnce();
    expect((await workoutJournal.read('u', 'e')).draft?.weightKg).toBe(40);
  });

  it('preserves a newer canonical edit if the previous process already committed remotely', async () => {
    await workoutJournal.accept('u', 'e', pending);
    const canonical = execution();
    Object.assign(canonical.exercises[0].sets[0], { status: 'COMPLETED', weightKg: 45, actualReps: 10 });
    const confirmed = await flushRecoveredWorkoutJournal('u', canonical);
    expect(confirmed.exercises[0].sets[0]).toMatchObject({ weightKg: 45, actualReps: 10 });
    expect(mocks.record).not.toHaveBeenCalled();
  });
  it('retains values if another process finalized the session before local sets reached the server', async () => {
    await workoutJournal.accept('u', 'e', pending);
    const terminal = execution();
    terminal.status = 'COMPLETED';
    terminal.exercises[0].sets[0].status = 'SKIPPED';
    expect(await reconcileTerminalWorkoutJournal('u', terminal)).toBe(true);
    expect((await workoutJournal.read('u', 'e')).sets[0]).toMatchObject({ ...pending, state: 'rejected' });
    expect((await workoutJournal.read('u', 'e')).draft?.weightKg).toBe(40);
    expect(mocks.record).not.toHaveBeenCalled();
  });

});
