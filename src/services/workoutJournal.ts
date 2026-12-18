import AsyncStorage from '@react-native-async-storage/async-storage';
import { LocalWorkoutJournal } from '../workoutExecution/localJournal';
import { classifySetRecordFailure, projectSetCompleted } from '../workoutExecution/setRecording';
import { recordSetExecution, type PersistedWorkoutExecution } from './workoutExecutions';

export const workoutJournal = new LocalWorkoutJournal(AsyncStorage);

/** A terminal server record cannot accept new sets. Retain conflicting local facts for review. */
export async function reconcileTerminalWorkoutJournal(uid: string, execution: PersistedWorkoutExecution) {
  const journal = await workoutJournal.read(uid, execution.executionId);
  let conflict = false;
  for (const entry of journal.sets) {
    const canonical = execution.exercises.find(e => e.exerciseIndex === entry.exerciseIndex)
      ?.sets.find(set => set.setIndex === entry.setIndex);
    if (canonical?.status === 'COMPLETED') await workoutJournal.acknowledge(uid, execution.executionId, entry);
    else {
      conflict = true;
      await workoutJournal.reject(uid, execution.executionId, entry);
    }
  }
  if (!conflict) await workoutJournal.clear(uid, execution.executionId);
  return conflict;
}

/** Recovery-modal finalization must honor the same durable set barrier as the active screen. */
export async function flushRecoveredWorkoutJournal(uid: string, execution: PersistedWorkoutExecution) {
  if (execution.status !== 'IN_PROGRESS') return execution;
  const journal = await workoutJournal.read(uid, execution.executionId);
  let confirmed = execution;
  for (const entry of journal.sets) {
    const set = execution.exercises.find(e => e.exerciseIndex === entry.exerciseIndex)
      ?.sets.find(s => s.setIndex === entry.setIndex);
    if (!set) throw new Error('INVALID_SET_COORDINATES');
    if (set.status !== 'COMPLETED') {
      if (entry.state === 'rejected') throw new Error('WORKOUT_JOURNAL_UNRECONCILED');
      try {
        const saved = await recordSetExecution({ uid, executionId: execution.executionId, ...entry });
        confirmed = { ...confirmed, exercises: projectSetCompleted(confirmed.exercises,
          entry.exerciseIndex, entry.setIndex, saved).exercises };
      } catch (error) {
        if (classifySetRecordFailure(error) === 'PERMANENT') await workoutJournal.reject(uid, execution.executionId, entry);
        throw error;
      }
    }
    await workoutJournal.acknowledge(uid, execution.executionId, entry);
  }
  return confirmed;
}
