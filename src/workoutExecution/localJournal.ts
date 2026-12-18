import { parseActiveRest, type ActiveRest } from '../lib/restTimer';

export interface SetDraft {
  exerciseIndex: number;
  setIndex: number;
  weightKg: number;
  actualReps: number | null;
  rest: ActiveRest | null;
}
export interface PendingSet extends Omit<SetDraft, 'rest' | 'weightKg'> {
  weightKg: number | null;
  state: 'pending' | 'rejected';
}
export interface WorkoutJournal {
  version: 1;
  sets: PendingSet[];
  draft: SetDraft | null;
  drafts: SetDraft[];
}
export interface JournalStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<unknown>;
  removeItem(key: string): Promise<unknown>;
}
export const setKey = (set: { exerciseIndex: number; setIndex: number }) =>
  `set:${set.exerciseIndex}:${set.setIndex}`;

function validValues(value: unknown, nullableWeight = false): boolean {
  if (!value || typeof value !== 'object') return false;
  const v = value as SetDraft;
  return Number.isInteger(v.exerciseIndex) && v.exerciseIndex >= 0
    && Number.isInteger(v.setIndex) && v.setIndex >= 0
    && ((nullableWeight && v.weightKg === null) || (Number.isFinite(v.weightKg) && v.weightKg >= 0))
    && (v.actualReps === null || (Number.isInteger(v.actualReps) && v.actualReps > 0));
}

/** One serialized journal per account/execution. Failed writes never count as acceptance. */
export class LocalWorkoutJournal {
  private tails = new Map<string, Promise<unknown>>();
  constructor(private storage: JournalStorage) {}
  private key(uid: string, executionId: string) {
    return `@ajfit/workout-journal/v1/${encodeURIComponent(uid)}/${encodeURIComponent(executionId)}`;
  }
  private serial<T>(key: string, operation: () => Promise<T>): Promise<T> {
    const next = (this.tails.get(key) ?? Promise.resolve()).catch(() => undefined).then(operation);
    this.tails.set(key, next);
    void next.finally(() => { if (this.tails.get(key) === next) this.tails.delete(key); }).catch(() => undefined);
    return next;
  }
  private async readKey(key: string): Promise<WorkoutJournal> {
    const raw = await this.storage.getItem(key);
    if (!raw) return { version: 1, sets: [], draft: null, drafts: [] };
    const value = JSON.parse(raw) as WorkoutJournal;
    if (value.version !== 1 || !Array.isArray(value.sets)
      || value.sets.some(s => !validValues(s, true) || !['pending', 'rejected'].includes(s.state))
      || (value.draft !== null && (!validValues(value.draft)
        || (value.draft.rest !== null && !parseActiveRest(value.draft.rest))))) throw new Error('WORKOUT_JOURNAL_INVALID');
    value.drafts ??= value.draft ? [value.draft] : [];
    if (!Array.isArray(value.drafts) || value.drafts.some(d => !validValues(d)
      || (d.rest !== null && !parseActiveRest(d.rest)))) throw new Error('WORKOUT_JOURNAL_INVALID');
    return value;
  }
  read(uid: string, executionId: string) {
    const key = this.key(uid, executionId);
    return this.serial(key, () => this.readKey(key));
  }
  private update(uid: string, executionId: string, mutate: (current: WorkoutJournal) => WorkoutJournal) {
    const key = this.key(uid, executionId);
    return this.serial(key, async () => {
      const next = mutate(await this.readKey(key));
      await this.storage.setItem(key, JSON.stringify(next));
    });
  }
  saveDraft(uid: string, executionId: string, draft: SetDraft) {
    if (!validValues(draft)) return Promise.reject(new Error('INVALID_SET_DRAFT'));
    return this.update(uid, executionId, current => ({ ...current, draft,
      drafts: [...current.drafts.filter(d => setKey(d) !== setKey(draft)), draft] }));
  }
  accept(uid: string, executionId: string, set: Omit<PendingSet, 'state'>) {
    if (!validValues(set, true)) return Promise.reject(new Error('INVALID_SET_DRAFT'));
    return this.update(uid, executionId, current => ({
      ...current,
      draft: current.draft && setKey(current.draft) !== setKey(set) ? current.draft : null,
      drafts: current.drafts.filter(d => setKey(d) !== setKey(set)),
      sets: [...current.sets.filter(s => setKey(s) !== setKey(set)), { ...set, state: 'pending' }],
    }));
  }
  acknowledge(uid: string, executionId: string, set: PendingSet) {
    return this.update(uid, executionId, current => ({ ...current, sets: current.sets.filter(s => setKey(s) !== setKey(set)) }));
  }
  reject(uid: string, executionId: string, set: PendingSet) {
    return this.update(uid, executionId, current => ({ ...current,
      sets: current.sets.map(s => setKey(s) === setKey(set) ? { ...s, state: 'rejected' } : s),
      draft: current.draft && setKey(current.draft) !== setKey(set) ? current.draft : { ...set, weightKg: set.weightKg ?? 0, rest: null },
      drafts: [...current.drafts.filter(d => setKey(d) !== setKey(set)), { ...set, weightKg: set.weightKg ?? 0, rest: null }],
    }));
  }
  clear(uid: string, executionId: string) {
    const key = this.key(uid, executionId);
    return this.serial(key, async () => { await this.storage.removeItem(key); });
  }
}
