import type { Timestamp } from 'firebase/firestore';

import type { ProgressionDecision } from '../progressionEngineV2/types';
import type { PersistedWorkoutLifecycleBundle } from '../services/workoutLifecycle';
import type { reconcileWorkoutLifecycle, ReconcileResult } from '../services/workoutLifecycleApplication';
import type { evaluateProgressionV2ForUserFull } from '../services/workoutProgressionV2';
import { reconcileIsNoOp } from '../workoutLifecycle/reconcilePlan';
import type { PendingEvolution, WorkoutLifecycleEvent } from '../workoutLifecycle/types';

export type ReconcileTrigger = NonNullable<Parameters<typeof reconcileWorkoutLifecycle>[0]['trigger']>;
export type ProgressionFull = NonNullable<Awaited<ReturnType<typeof evaluateProgressionV2ForUserFull>>>;

/** Every Firestore-touching collaborator, injected so the orchestration is testable without a backend. */
export interface EvolutionLoadDeps {
  now(): Date;
  loadLifecycle(uid: string): Promise<PersistedWorkoutLifecycleBundle | null>;
  loadPending(uid: string): Promise<PendingEvolution<Timestamp> | null>;
  evaluateFull(uid: string): Promise<ProgressionFull | null>;
  listEvents(uid: string, programInstanceId: string): Promise<WorkoutLifecycleEvent<Timestamp>[]>;
  reconcile(input: { uid: string; trigger: ReconcileTrigger }): Promise<ReconcileResult>;
}

export interface EvolutionLoadInput {
  uid: string;
  trigger: ReconcileTrigger;
  /** Projection-only refresh (a Firestore listener fired): never reconciles. */
  skipReconcile?: boolean;
}

interface EvolutionReadState {
  lifecycle: PersistedWorkoutLifecycleBundle | null;
  pending: PendingEvolution<Timestamp> | null;
  /** `progressionFull.decision`, or null when the progression could not be evaluated. */
  decision: ProgressionDecision | null;
  progressionFull: ProgressionFull | null;
  /** Lifecycle events of the active ProgramInstance. */
  events: WorkoutLifecycleEvent<Timestamp>[];
}

export interface EvolutionLoadResult extends EvolutionReadState {
  /** Whether a reconcile ran during this load. */
  reconciled: boolean;
}

/**
 * ONE read-only pass over everything the Evolution needs, in parallel.
 *
 * The events only need the active ProgramInstance id, which the lifecycle
 * bundle supplies after two round trips — well before the (five round trip)
 * progression evaluation finishes — so they are chained off the bundle instead
 * of waiting for the evaluation. The evaluation reads the same bundle itself
 * through the in-flight dedupe, so it costs nothing extra.
 */
async function readState(deps: EvolutionLoadDeps, uid: string): Promise<EvolutionReadState> {
  const lifecycleRead = deps.loadLifecycle(uid);
  const eventsRead = lifecycleRead.then((bundle) => bundle
    ? deps.listEvents(uid, bundle.programInstance.programInstanceId)
    : []);
  const [lifecycle, pending, progressionFull, events] = await Promise.all([
    lifecycleRead,
    deps.loadPending(uid),
    deps.evaluateFull(uid),
    eventsRead,
  ]);
  return {
    lifecycle,
    pending,
    progressionFull,
    decision: progressionFull?.decision ?? null,
    events,
  };
}

/** The one read failure the reconcile can actually repair (a lifecycle pointer whose cycle/instance is missing). */
function isRepairableLifecycleError(error: unknown): boolean {
  return error instanceof Error && error.message.includes('WORKOUT_LIFECYCLE_REFERENT_MISSING');
}

async function reconcileThenRead(
  deps: EvolutionLoadDeps,
  input: EvolutionLoadInput,
  before: EvolutionReadState | null,
): Promise<EvolutionLoadResult> {
  const result = await deps.reconcile({ uid: input.uid, trigger: input.trigger });
  // `progressionDecision` is present ONLY when the reconcile ended on NO_ACTION
  // — nothing written — so the read taken just before it is still the truth.
  // Anything else (it wrote, it raced, it found no lifecycle) reads again.
  const wroteNothing = !result.prepared
    && !result.autoActivated
    && !result.staleClearedPendingEvolution
    && result.progressionDecision !== undefined;
  if (before?.lifecycle && wroteNothing) return { ...before, reconciled: true };
  return { ...(await readState(deps, input.uid)), reconciled: true };
}

/**
 * What `useWorkoutEvolution.load()` needs, in the fewest sequential round
 * trips that still leave the Home with a terminal, authoritative state.
 *
 * Steady state — which is where every cold start lands unless an evolution was
 * just earned, is pending-and-due, or the lifecycle needs repair — is one
 * read-only pass (see `readState`). The reconcile, which writes nothing in
 * that state, is skipped; `reconcileIsNoOp` proves that from the data just
 * read, using the same rules the reconcile applies. Whenever it cannot prove
 * it, the reconcile runs FIRST exactly as before, and the state is read again
 * afterwards so the Home never shows a state the reconcile just changed.
 */
export async function loadEvolutionState(
  deps: EvolutionLoadDeps,
  input: EvolutionLoadInput,
): Promise<EvolutionLoadResult> {
  let before: EvolutionReadState;
  try {
    before = await readState(deps, input.uid);
  } catch (error) {
    if (input.skipReconcile || !isRepairableLifecycleError(error)) throw error;
    return reconcileThenRead(deps, input, null);
  }

  if (input.skipReconcile) return { ...before, reconciled: false };

  if (before.lifecycle && reconcileIsNoOp({
    lifecycle: before.lifecycle,
    pending: before.pending,
    decision: before.decision,
    events: before.events,
    now: deps.now(),
  })) {
    return { ...before, reconciled: false };
  }
  return reconcileThenRead(deps, input, before);
}
