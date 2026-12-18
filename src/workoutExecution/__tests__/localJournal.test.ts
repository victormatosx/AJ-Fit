import { describe, expect, it, vi } from 'vitest';
import { LocalWorkoutJournal, type JournalStorage, type PendingSet, type SetDraft } from '../localJournal';
import { createRest } from '../../lib/restTimer';
import { recordPendingSetOnce } from '../setRecording';
import type { ExerciseExecution } from '../types';

function disk() {
  const data = new Map<string, string>();
  const storage: JournalStorage = {
    getItem: vi.fn(async key => data.get(key) ?? null),
    setItem: vi.fn(async (key, value) => { data.set(key, value); }),
    removeItem: vi.fn(async key => { data.delete(key); }),
  };
  return { data, storage, journal: new LocalWorkoutJournal(storage) };
}
const entry: PendingSet = { exerciseIndex: 0, setIndex: 0, weightKg: 47.5, actualReps: 8, state: 'pending' };
const draft: SetDraft = { ...entry, weightKg: 47.5, rest: createRest({ restId: 'r', workoutSessionId: 'e',
  exerciseId: 'bench', setIndex: 0, totalSets: 3, startedAt: 1000, durationSeconds: 90 }) };
const exercises = (): ExerciseExecution[] => [{ exerciseIndex: 0, exerciseId: 'bench', prescribedSets: 1,
  prescribedReps: '8-12', prescribedDuration: null, prescribedCycles: null,
  sets: [{ setIndex: 0, status: 'PENDING', actualReps: null, weightKg: null, actualDurationSeconds: null }] }];

describe('local workout durability', () => {
  it('restores exact load, reps and absolute deadline in a new process', async () => {
    const { journal, storage } = disk();
    await journal.saveDraft('u', 'e', draft);
    const recovered = await new LocalWorkoutJournal(storage).read('u', 'e');
    expect(recovered.draft).toEqual(draft);
    expect(recovered.draft?.rest?.endsAt).toBe(91_000);
    await journal.accept('u', 'e', entry);
    expect((await new LocalWorkoutJournal(storage).read('u', 'e')).sets).toEqual([entry]);
    expect((await journal.read('u', 'e')).drafts).toEqual([]);
  });

  it('serializes typing, acceptance and acknowledgement without resurrecting a draft', async () => {
    const { journal } = disk();
    const operations = [journal.saveDraft('u', 'e', { ...draft, weightKg: 4 }),
      journal.saveDraft('u', 'e', draft), journal.accept('u', 'e', entry), journal.acknowledge('u', 'e', entry)];
    await Promise.all(operations);
    expect(await journal.read('u', 'e')).toMatchObject({ sets: [], draft: null, drafts: [] });
  });

  it('does not confirm acceptance if the disk write fails, and permits retry', async () => {
    const { journal, storage } = disk();
    vi.mocked(storage.setItem).mockRejectedValueOnce(new Error('disk full'));
    await expect(journal.accept('u', 'e', entry)).rejects.toThrow('disk full');
    expect((await journal.read('u', 'e')).sets).toEqual([]);
    await journal.accept('u', 'e', entry);
    expect((await journal.read('u', 'e')).sets).toHaveLength(1);
  });

  it('preserves rejected values and a different set currently being typed', async () => {
    const { journal, storage } = disk();
    await journal.accept('u', 'e', entry);
    const nextDraft = { ...draft, setIndex: 1, weightKg: 42, actualReps: null };
    await journal.saveDraft('u', 'e', nextDraft);
    await journal.reject('u', 'e', entry);
    const recovered = await new LocalWorkoutJournal(storage).read('u', 'e');
    expect(recovered.sets).toEqual([{ ...entry, state: 'rejected' }]);
    expect(recovered.draft).toEqual(nextDraft);
    expect(recovered.drafts).toEqual(expect.arrayContaining([nextDraft, { ...entry, rest: null }]));
  });

  it('preserves an explicitly absent load independently from zero', async () => {
    const { journal } = disk();
    await journal.accept('u', 'e', { ...entry, weightKg: null, actualReps: null });
    expect((await journal.read('u', 'e')).sets[0]).toMatchObject({ weightKg: null, actualReps: null });
  });

  it('isolates users and executions and clears only the explicitly ended session', async () => {
    const { journal } = disk();
    await journal.accept('u', 'e', entry);
    await journal.accept('other', 'e', entry);
    await journal.accept('u', 'other', entry);
    await journal.clear('u', 'e');
    expect((await journal.read('u', 'e')).sets).toEqual([]);
    expect((await journal.read('other', 'e')).sets).toHaveLength(1);
    expect((await journal.read('u', 'other')).sets).toHaveLength(1);
  });

  it('fails closed on malformed storage instead of dropping unacknowledged records', async () => {
    const { journal, storage } = disk();
    vi.mocked(storage.getItem).mockResolvedValueOnce('{broken');
    await expect(journal.read('u', 'e')).rejects.toThrow();
    vi.mocked(storage.getItem).mockResolvedValueOnce(JSON.stringify({ version: 1, sets: [entry], draft: { ...draft, rest: {} } }));
    await expect(journal.read('u', 'e')).rejects.toThrow('WORKOUT_JOURNAL_INVALID');
  });

  it('never duplicates a set or overwrites a confirmed edit when a previous acknowledgement was lost', () => {
    const first = recordPendingSetOnce(exercises(), 0, 0, { weightKg: 47.5, actualReps: 8, actualDurationSeconds: null });
    const edited = [{ ...first[0], sets: [{ ...first[0].sets[0], weightKg: 50, actualReps: 10 }] }];
    const replay = recordPendingSetOnce(edited, 0, 0, { weightKg: 47.5, actualReps: 8, actualDurationSeconds: null });
    expect(replay).toBe(edited);
    expect(replay[0].sets).toHaveLength(1);
    expect(replay[0].sets[0]).toMatchObject({ weightKg: 50, actualReps: 10 });
    expect(() => recordPendingSetOnce([{ ...first[0], sets: [{ ...first[0].sets[0], status: 'SKIPPED' }] }], 0, 0,
      { weightKg: 47.5, actualReps: 8, actualDurationSeconds: null })).toThrow('SET_ALREADY_SETTLED');
  });
});
