// Benchmark-only snapshot of Stage 1A before the approved complementary changes.
import type { DocumentData, DocumentReference, QuerySnapshot, Transaction } from 'firebase-admin/firestore';
import { HttpsError } from 'firebase-functions/v2/https';
import { scheduleEventDocumentId } from '../scheduleEngine/identities';

/** Read inside the transaction that replaces an instance (or reserves its
 * legacy grant). Never terminalizes an execution. The query also covers
 * supported clients which did not write a mutex. */
export async function readOriginalExecutionReplacementGuard(
  transaction: Transaction,
  root: DocumentReference,
  sourceInstanceId: string,
): Promise<{ staleMutex: DocumentReference | null }> {
  const mutexRef = root.collection('workoutExecutionState').doc('current');
  const [mutex, live] = await Promise.all([
    transaction.get(mutexRef),
    transaction.get(root.collection('workoutExecutions').where('status', '==', 'IN_PROGRESS').limit(1)),
  ]);
  if (!live.empty) {
    throw new HttpsError('failed-precondition', 'workout_replacement_blocked_by_active_execution', {
      executionId: live.docs[0].id,
    });
  }
  const history = await transaction.get(root.collection('workoutExecutions').where('programInstanceId', '==', sourceInstanceId));
  // Canonical completion writes `completion` and its ledger atomically; Rules
  // never let a client author that receipt. Legacy FINISH_EXECUTION can leave
  // a terminal execution waiting for COMPLETE_SCHEDULE: keep its instance
  // active until the existing finalization recovery finishes that work.
  const legacyLedgers = new Map<string, QuerySnapshot>();
  for (const item of history.docs) {
    const data = item.data();
    if (!['COMPLETED', 'PARTIALLY_COMPLETED'].includes(data.status) || data.completion != null) continue;
    if (typeof data.programId !== 'string' || !Number.isInteger(data.sessionIndex)
      || typeof data.scheduledLocalDate !== 'string') {
      throw new HttpsError('failed-precondition', 'workout_replacement_requires_completion_recovery', { executionId: item.id });
    }
    const instanceId = typeof data.programInstanceId === 'string' ? data.programInstanceId : undefined;
    const baseId = scheduleEventDocumentId({
      type: 'COMPLETED', sessionIndex: data.sessionIndex,
      scheduledDate: data.scheduledLocalDate, programInstanceId: instanceId,
    });
    const eventId = Number.isInteger(data.occurrence) && data.occurrence > 1 ? `${baseId}_o${data.occurrence}` : baseId;
    const events = root.collection('workoutPrograms').doc(data.programId).collection('scheduleEvents');
    const event = await transaction.get(events.doc(eventId));
    const matches = (fact: DocumentData | undefined) => fact?.type === 'COMPLETED'
      && fact.programInstanceId === instanceId && fact.sessionIndex === data.sessionIndex
      && fact.scheduledDate === data.scheduledLocalDate;
    let completed = matches(event.data());
    if (!completed && !(data.occurrence > 1)) {
      // Older supported clients used other ledger IDs. Rules have always
      // validated event CONTENT, not its doc ID. Reuse the same historical
      // identity (instance, session, date); never mistake an _o2+ receipt for
      // occurrence 1. This fallback query is paid once per legacy ledger.
      const key = `${data.programId}:${instanceId ?? 'legacy'}`;
      let ledger = legacyLedgers.get(key);
      if (!ledger) {
        ledger = await transaction.get(instanceId ? events.where('programInstanceId', '==', instanceId) : events.where('type', '==', 'COMPLETED'));
        legacyLedgers.set(key, ledger);
      }
      completed = ledger.docs.some(fact => !/_o(?:[2-9]|[1-9][0-9]+)$/.test(fact.id) && matches(fact.data()));
    }
    if (!completed) {
      throw new HttpsError('failed-precondition', 'workout_replacement_requires_completion_recovery', { executionId: item.id });
    }
  }
  if (!mutex.exists) return { staleMutex: null };
  // Only the pointer is stale. Deleting it in this same transaction cannot
  // discard activity, and conflicts with any concurrent mutex acquisition.
  // A terminal referent from an ALREADY superseded instance is not made
  // less recoverable by replacing the current instance: leave its history
  // alone instead of making that stale pointer a permanent global block.
  return { staleMutex: mutexRef };
}
