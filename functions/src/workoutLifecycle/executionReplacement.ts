import type { DocumentReference, Transaction } from 'firebase-admin/firestore';
import { HttpsError } from 'firebase-functions/v2/https';
import { executionFactKey, readCompletionFacts } from './completionLedger';

export const REPLACEMENT_EXECUTION_FIELDS = ['status', 'completion', 'programId', 'programInstanceId', 'sessionIndex', 'scheduledLocalDate', 'occurrence'];

/** Transactional exclusion, including clients that predate the mutex.
 * No historical execution is changed or excluded for missing receipt fields. */
export async function readExecutionReplacementGuard(
  transaction: Transaction, root: DocumentReference, sourceInstanceId: string,
): Promise<{ staleMutex: DocumentReference | null }> {
  const mutexRef = root.collection('workoutExecutionState').doc('current');
  const [mutex, live] = await Promise.all([
    transaction.get(mutexRef),
    transaction.get(root.collection('workoutExecutions').where('status', '==', 'IN_PROGRESS').limit(1).select()),
  ]);
  if (!live.empty) throw new HttpsError('failed-precondition', 'workout_replacement_blocked_by_active_execution', { executionId: live.docs[0].id });
  const history = await transaction.get(root.collection('workoutExecutions')
    .where('programInstanceId', '==', sourceInstanceId).where('status', 'in', ['COMPLETED', 'PARTIALLY_COMPLETED'])
    .select(...REPLACEMENT_EXECUTION_FIELDS));
  const legacy = history.docs.filter(item => item.data().completion == null);
  const valid = legacy.filter(item => {
    const data = item.data();
    return typeof data.programId === 'string' && /^[A-Za-z0-9_-]{1,120}$/.test(data.programId)
      && Number.isInteger(data.sessionIndex) && data.sessionIndex >= 0
      && typeof data.scheduledLocalDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(data.scheduledLocalDate)
      && (data.occurrence === undefined || (Number.isInteger(data.occurrence) && data.occurrence >= 1));
  });
  const validIds = new Set(valid.map(item => item.id));
  const facts = await readCompletionFacts(transaction, root, valid.map(item => item.data()));
  const pending = legacy.filter(item => !validIds.has(item.id) || !facts.has(executionFactKey(item.data())));
  if (pending.length) throw new HttpsError('failed-precondition', 'workout_replacement_requires_completion_recovery', {
    executionId: pending[0].id, executionIds: pending.map(item => item.id),
  });
  // Only metadata is stale: the global query proved no execution is live.
  return { staleMutex: mutex.exists ? mutexRef : null };
}
