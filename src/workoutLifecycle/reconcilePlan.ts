import type { ProgressionDecision } from '../progressionEngineV2/types';
import { isAutoActivationDue, toDeferralView } from './deferral';
import type { PendingEvolution, WorkoutLifecycleEvent } from './types';

/**
 * Pure planning helpers shared by `reconcileWorkoutLifecycle` (the only writer
 * of the cold-start path) and by `loadEvolutionState` (the read-only Home
 * load). They answer one question from data the Home has already read:
 * "would a reconcile write anything right now?".
 *
 * Keeping the conditions here — and calling them from BOTH sides — is what
 * makes "skip the reconcile" safe: the Home can only decide a reconcile is a
 * no-op using the very same rules the reconcile itself applies.
 */

interface TimestampLike {
  toDate(): Date;
}

/** Just the lifecycle facts the reconcile conditions read. */
export interface ReconcileLifecycleView {
  lifecycle: { activeProgramInstanceId: string; currentCycleId: string };
  cycle: { cycleId: string; programInstanceId: string };
  programInstance: {
    programInstanceId: string;
    cycleId: string;
    prescriptionInputSnapshot?: { snapshotId: string };
  };
}

export type ReconcilePendingView = Pick<
  PendingEvolution<TimestampLike>,
  | 'pendingEvolutionId'
  | 'status'
  | 'deferralCount'
  | 'nextPromptAt'
  | 'autoActivateAt'
  | 'sourceProgramInstanceId'
  | 'sourceCycleId'
  | 'sourcePrescriptionInputSnapshotId'
  | 'targetProgramInstanceId'
>;

export type ReconcileEventView = Pick<WorkoutLifecycleEvent<unknown>, 'type' | 'idempotencyKey'>;

/** Events that mark an earned transition as activated (`activation:<earnedKey>`). */
export const ACTIVATION_EVENT_TYPES: ReadonlySet<string> = new Set([
  'LEVEL_PROMOTED',
  'EVOLUTION_ACTIVATED',
  'MOTIVATIONAL_RENEWAL_ACTIVATED',
]);

/** Events that record an earned (or offered) transition awaiting activation. */
export const EARNED_EVENT_TYPES: ReadonlySet<string> = new Set([
  'EVOLUTION_EARNED',
  'MOTIVATIONAL_RENEWAL_OFFERED',
]);

export type StaleReason = 'PROGRAM_INSTANCE' | 'CYCLE' | 'INPUT_SNAPSHOT';

export type PendingReconcileClass =
  | { kind: 'ALREADY_ACTIVATED' }
  | { kind: 'STALE'; reason: StaleReason }
  | { kind: 'AUTO_ACTIVATION_DUE' }
  | { kind: 'IDLE' };

/**
 * How `reconcileWorkoutLifecycle` treats an existing pending evolution.
 * Order matters and mirrors the reconcile exactly: already-activated cleanup
 * first, then staleness (instance, cycle, input snapshot), then auto-activation.
 * `IDLE` is the only class on which the reconcile writes nothing.
 */
export function classifyPendingForReconcile(input: {
  lifecycle: ReconcileLifecycleView;
  pending: ReconcilePendingView;
  now: Date;
}): PendingReconcileClass {
  const { lifecycle, pending, now } = input;
  if (lifecycle.lifecycle.activeProgramInstanceId === pending.targetProgramInstanceId) {
    return { kind: 'ALREADY_ACTIVATED' };
  }

  const currentSnapshotId = lifecycle.programInstance.prescriptionInputSnapshot?.snapshotId
    ?? `legacy:${lifecycle.programInstance.programInstanceId}`;
  if (lifecycle.programInstance.programInstanceId !== pending.sourceProgramInstanceId) {
    return { kind: 'STALE', reason: 'PROGRAM_INSTANCE' };
  }
  if (lifecycle.cycle.cycleId !== pending.sourceCycleId) {
    return { kind: 'STALE', reason: 'CYCLE' };
  }
  if (pending.sourcePrescriptionInputSnapshotId != null
    && pending.sourcePrescriptionInputSnapshotId !== currentSnapshotId) {
    return { kind: 'STALE', reason: 'INPUT_SNAPSHOT' };
  }

  const view = toDeferralView({
    pendingEvolutionId: pending.pendingEvolutionId,
    status: pending.status,
    deferralCount: pending.deferralCount,
    nextPromptAt: pending.nextPromptAt ? pending.nextPromptAt.toDate() : null,
    autoActivateAt: pending.autoActivateAt ? pending.autoActivateAt.toDate() : null,
  });
  return isAutoActivationDue(view, now) ? { kind: 'AUTO_ACTIVATION_DUE' } : { kind: 'IDLE' };
}

/**
 * Whether the active ProgramInstance's ledger holds an earned/offered
 * transition that was never activated. That is the crash-recovery case the
 * prepare step exists for (earned, but the pending was never persisted).
 */
export function hasOutstandingEarnedCandidate(events: readonly ReconcileEventView[]): boolean {
  const activations = new Set(events
    .filter((event) => ACTIVATION_EVENT_TYPES.has(event.type))
    .map((event) => event.idempotencyKey));
  return events.some((event) => EARNED_EVENT_TYPES.has(event.type)
    && !activations.has(`activation:${event.idempotencyKey}`));
}

/**
 * `recoverWorkoutLifecyclePartialState` throws UNRECOVERABLE when the pointer,
 * the cycle and the instance disagree about which instance is active.
 */
function lifecycleIsCoherent(lifecycle: ReconcileLifecycleView): boolean {
  return lifecycle.cycle.programInstanceId === lifecycle.lifecycle.activeProgramInstanceId
    && lifecycle.programInstance.cycleId === lifecycle.lifecycle.currentCycleId;
}

/**
 * True only when a reconcile is PROVABLY a no-op from the data already read:
 * coherent lifecycle, and either an idle pending, or no pending with nothing
 * earned and nothing eligible. Anything else — including a state this cannot
 * classify — returns false so the caller keeps today's reconcile-first path.
 */
export function reconcileIsNoOp(input: {
  lifecycle: ReconcileLifecycleView;
  pending: ReconcilePendingView | null;
  decision: ProgressionDecision | null;
  events: readonly ReconcileEventView[];
  now: Date;
}): boolean {
  if (!lifecycleIsCoherent(input.lifecycle)) return false;
  if (input.pending) {
    return classifyPendingForReconcile({
      lifecycle: input.lifecycle,
      pending: input.pending,
      now: input.now,
    }).kind === 'IDLE';
  }
  if (hasOutstandingEarnedCandidate(input.events)) return false;
  return input.decision === null
    || input.decision.type === 'NO_ACTION'
    || input.decision.type === 'PROGRESS_CONTINUES';
}
