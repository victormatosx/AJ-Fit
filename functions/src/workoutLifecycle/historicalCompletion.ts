import { FieldValue, Timestamp, type DocumentData, type Firestore } from 'firebase-admin/firestore';
import { HttpsError } from 'firebase-functions/v2/https';
import type { FinalizeWorkoutSessionRequest, FinalizeWorkoutSessionResult, WorkoutCompletionResult } from './finalizeWorkoutSession';
import { prescribedExecutionCounts } from './finalizationAuthority';
import { completionEventId, executionFactKey, readCompletionFacts } from './completionLedger';
import { completeSession, readSessionSuggestion } from './scheduleEngine/sessionSuggestion';
import { addDaysLocal } from './scheduleEngine/calendar';

type Operations = {
  completionFromCounts: (counts: { completed: number; prescribed: number }) => WorkoutCompletionResult;
  sweepAndStatus: (exercises: DocumentData[]) => { exercises: DocumentData[]; status: 'COMPLETED' | 'PARTIALLY_COMPLETED' };
  validCardioDuration: (value: unknown) => boolean;
};

function insufficient(executionId: string, reason: string): never {
  throw new HttpsError('failed-precondition', 'historical_completion_evidence_required', { executionId, reason });
}

function civilDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  try { return addDaysLocal(value, 0) === value; } catch { return false; }
}

/** Compatibility boundary of the EXISTING callable. Terminal recovery is a
 * historical fact, not a fresh attempt to satisfy today's calendar/cardio.
 * V1 stays V1, including when this account has since migrated. */
export async function finalizeLegacyOrHistorical(
  uid: string, input: FinalizeWorkoutSessionRequest, db: Firestore, operations: Operations,
): Promise<FinalizeWorkoutSessionResult> {
  const root = db.collection('users').doc(uid);
  const executionRef = root.collection('workoutExecutions').doc(input.executionId);
  return db.runTransaction(async tx => {
    const snapshot = await tx.get(executionRef);
    if (!snapshot.exists) throw new HttpsError('not-found', 'execution_not_found');
    const execution = snapshot.data()!;
    const terminal = ['COMPLETED', 'PARTIALLY_COMPLETED'].includes(execution.status);
    const instanceId = typeof execution.programInstanceId === 'string' ? execution.programInstanceId : undefined;
    const legacy = execution.executionSchemaVersion === 1 && !Object.prototype.hasOwnProperty.call(execution, 'programInstanceId');
    if (!terminal && (!legacy || execution.status !== 'IN_PROGRESS')) insufficient(input.executionId, 'execution_not_recoverable');
    if (!legacy && !instanceId) insufficient(input.executionId, 'instance_identity_missing');
    if (execution.occurrence !== undefined && (!Number.isInteger(execution.occurrence) || execution.occurrence < 1)) insufficient(input.executionId, 'occurrence_identity_invalid');
    if (typeof execution.programId !== 'string' || !/^[A-Za-z0-9_-]{1,120}$/.test(execution.programId)
      || !Number.isInteger(execution.sessionIndex) || !civilDate(execution.scheduledLocalDate)) {
      insufficient(input.executionId, 'prescription_identity_missing');
    }
    const programRef = root.collection('workoutPrograms').doc(execution.programId);
    const stateRef = programRef.collection('scheduleState').doc(instanceId ?? 'current');
    const [programDoc, stateDoc, pointer, lifecycle, active, instance] = await Promise.all([
      tx.get(programRef), tx.get(stateRef), tx.get(root.collection('workoutExecutionState').doc('current')),
      tx.get(root.collection('workoutLifecycleState').doc('current')), tx.get(root.collection('workoutProgramState').doc('active')),
      instanceId ? tx.get(root.collection('programInstances').doc(instanceId)) : Promise.resolve(null),
    ]);
    const program = programDoc.data();
    if (!programDoc.exists || (instanceId && instance?.data()?.contentIdentity !== execution.programId)) insufficient(input.executionId, 'original_prescription_missing');
    const session = program?.sessions?.[execution.sessionIndex];
    const counts = prescribedExecutionCounts(execution, session, instanceId);
    if (!counts) insufficient(input.executionId, 'original_sets_do_not_match_prescription');
    if (!(execution.createdAt instanceof Timestamp) || !(execution.startedAt instanceof Timestamp)
      || (terminal && (!(execution.finishedAt instanceof Timestamp) || execution.finishedAt.toMillis() < execution.startedAt.toMillis()))) {
      insufficient(input.executionId, 'original_timestamps_missing');
    }
    if (execution.status === 'COMPLETED' && counts.completed !== counts.prescribed) insufficient(input.executionId, 'terminal_status_conflicts_with_sets');
    const performed = execution.performedLocalDate ?? execution.scheduledLocalDate;
    if (!civilDate(performed)) insufficient(input.executionId, 'performed_date_missing');
    // The old contract records its own civil date, sometimes without a
    // timezone/performed-date pin. Never reinterpret it using today's zone.
    // Old V1 had no authoritative substitution protocol. Preserve its original
    // exercise IDs; never validate a guessed instance/current equipment set.
    if (legacy && execution.exercises.some((slot: DocumentData) => slot.exerciseId !== (slot.prescribedExerciseId ?? slot.exerciseId))) {
      insufficient(input.executionId, 'legacy_substitution_requires_verification');
    }
    const completedCardio = execution.cardio?.status === 'COMPLETED' && operations.validCardioDuration(execution.cardio.actualDurationSeconds);
    const skippedCardio = execution.cardio?.status === 'SKIPPED' && execution.cardio.reason === 'EARLY_FINISH';
    const hasCardio = !!session?.cardioFinisher;
    const mode = input.mode ?? 'NORMAL';
    if (!terminal && mode === 'EARLY' && counts.completed === 0) throw new HttpsError('failed-precondition', 'early_finish_requires_completed_set');
    if (!terminal && mode === 'NORMAL' && hasCardio && !completedCardio && !skippedCardio && !input.cardio) throw new HttpsError('failed-precondition', 'cardio_completion_required');
    if (!terminal && !hasCardio && input.cardio) throw new HttpsError('failed-precondition', 'session_has_no_cardio_finisher');
    const facts = await readCompletionFacts(tx, root, [execution]);
    const alreadyCompleted = facts.has(executionFactKey(execution));
    if (!terminal && alreadyCompleted) insufficient(input.executionId, 'opportunity_already_completed');
    const expectedRef = programRef.collection('scheduleEvents').doc(completionEventId(execution));
    const expected = await tx.get(expectedRef);
    const eventRef = expected.exists && !alreadyCompleted
      ? programRef.collection('scheduleEvents').doc(`recovered_${input.executionId}`) : expectedRef;
    const alternative = eventRef.path !== expectedRef.path ? await tx.get(eventRef) : null;
    if (!alreadyCompleted && alternative?.exists) insufficient(input.executionId, 'completion_receipt_collision');
    const completion = operations.completionFromCounts(counts);
    let executionStatus = execution.status as 'COMPLETED' | 'PARTIALLY_COMPLETED';
    if (!terminal) {
      const swept = operations.sweepAndStatus(execution.exercises);
      executionStatus = swept.status;
      tx.update(executionRef, {
        exercises: swept.exercises, status: swept.status, completion, finalizationMode: mode,
        finishedAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
        ...(hasCardio && !completedCardio && mode === 'EARLY' ? { cardio: { status: 'SKIPPED', reason: 'EARLY_FINISH', skippedAt: FieldValue.serverTimestamp() } } : {}),
        ...(hasCardio && mode === 'NORMAL' && input.cardio ? { cardio: { status: 'COMPLETED', actualDurationSeconds: input.cardio.actualDurationSeconds, completedAt: FieldValue.serverTimestamp() } } : {}),
      });
    }
    if (pointer.data()?.executionId === input.executionId) tx.delete(pointer.ref);
    if (!alreadyCompleted) {
      tx.create(eventRef, {
        type: 'COMPLETED', ...(instanceId ? { programInstanceId: instanceId } : {}),
        sessionIndex: execution.sessionIndex, scheduledDate: execution.scheduledLocalDate, performedLocalDate: performed,
        occurrence: execution.occurrence ?? 1, executionId: input.executionId,
        occurredAt: terminal ? execution.finishedAt : FieldValue.serverTimestamp(),
      });
      const state = stateDoc.data();
      const ownsCurrentRotation = instanceId ? lifecycle.data()?.activeProgramInstanceId === instanceId
        : !lifecycle.exists && active.data()?.programId === execution.programId;
      // Never replay an old fact over a later cursor, miss decision, or user
      // selection. A missing fact can advance only its still-current slot.
      const selectionProven = state?.suggestionVersion == null || execution.startedFromSuggestionVersion === state.suggestionVersion;
      if (ownsCurrentRotation && selectionProven && (!state || (state.cursorDate < performed && !state.pendingMissDecision && state.nextSessionIndex === execution.sessionIndex))) {
        const suggestion = readSessionSuggestion(state ?? null, program!.sessions.length);
        const transition = completeSession(suggestion, { sessionIndex: execution.sessionIndex, sessionCount: program!.sessions.length,
          ...(Number.isInteger(execution.startedFromSuggestionVersion) ? { startedFromVersion: execution.startedFromSuggestionVersion } : {}) });
        if (transition.status !== 'REJECTED') tx.set(stateRef, {
          ...(state ?? {}), programId: execution.programId, ...(instanceId ? { programInstanceId: instanceId } : {}),
          nextSessionIndex: (execution.sessionIndex + 1) % program!.sessions.length,
          ...(state?.suggestionVersion != null ? {
            suggestedSessionIndex: transition.suggestion.suggestedSessionIndex, suggestionVersion: transition.suggestion.version,
            lastSelectedSessionIndex: transition.suggestion.lastSelectedSessionIndex,
          } : {}),
          cursorDate: performed, lastCompletedAt: performed, lastPerformedLocalDate: performed,
          pendingMissDecision: null, updatedAt: FieldValue.serverTimestamp(),
        });
      }
    }
    return { status: 'COMPLETED', executionStatus, scheduleStatus: 'COMPLETED', completion,
      cardioStatus: !hasCardio ? 'NOT_APPLICABLE' : completedCardio || (!terminal && mode === 'NORMAL' && !!input.cardio) ? 'COMPLETED'
        : skippedCardio || (!terminal && mode === 'EARLY') ? 'SKIPPED' : 'UNKNOWN' };
  });
}
