import type { EvolutionQuality } from '../workoutLifecycle/types';

/**
 * Pure derivation logic for the progress facts that must survive a
 * `NO_ACTION`/`IN_PROGRESS_EXECUTION` decision (docs: Home indicators hidden
 * during active workout — root cause + fix audit). Extracted from
 * `useWorkoutEvolution` so this is testable without React/Firestore
 * involved at all — mirrors `foregroundReconcile.ts`'s own "pure decision
 * logic only" boundary.
 *
 * `useWorkoutEvolution.load()` is the only caller; it feeds this the
 * `evaluateProgressionV2ForUserFull` result it already fetches for
 * `pausedAtLocalDate`/`intermediateCyclesEarned` (no new read) and the
 * `cycleNumber` of the `lifecycle` it resolved in the SAME `load()` call.
 */

/**
 * Progress facts that are already true regardless of whether a NEW
 * evolution may be evaluated right now — sourced from `ProgressionSnapshotV2`
 * (`evaluateProgressionV2ForUserFull`), which computes `activeTime`/
 * `adherence`/`validSessionCount` independently of `hasInProgressExecution`
 * (that flag only gates `evaluateProgressionV2`'s ACTION decision, never the
 * underlying calculation — see `cycleProgression.ts`/
 * `prescribedOpportunities.ts`, neither of which this module touches or
 * duplicates).
 */
export interface ConsolidatedProgress {
  activeDays: number;
  validSessionCount: number;
  adherenceRatio: number;
  adherenceQuality: EvolutionQuality;
}

/**
 * The minimal shape `evaluateProgressionV2ForUserFull`'s resolved value must
 * satisfy — narrower than its full return type on purpose, so this module
 * never has to import the service layer (structural typing lets the real,
 * wider return value be passed in as-is).
 */
export interface ConsolidatedProgressSource {
  cycleNumber: number;
  snapshot: {
    activeTime: { activeDays: number };
    validSessionCount: number;
    adherence: { ratio: number; quality: EvolutionQuality };
  };
}

/**
 * `null` in exactly two cases:
 *  - `progressionFull` itself didn't resolve for this load (rare — the same
 *    "nothing to show yet" case `pausedAtLocalDate`/`intermediateCyclesEarned`
 *    already tolerate in the caller).
 *  - It resolved for a DIFFERENT cycle than `lifecycleCycleNumber` describes.
 *    `lifecycle`/`progressionFull` are two independent reads — `lifecycle`
 *    comes back already resolved from `reconcileWorkoutLifecycle` (which is
 *    fully awaited, including any mutation it makes, before this load's own
 *    `Promise.all` — and therefore `progressionFull`'s own internal read —
 *    ever starts; NOT the same in-flight-deduped call in that common path).
 *    That ordering means the two normally agree, but nothing stops a THIRD
 *    party (another device, an auto-activation) from advancing the cycle in
 *    the narrow window between reconcile finishing and this read starting.
 *    This check is the free, no-extra-read guard against using a snapshot
 *    from a cycle that has since been superseded — a stale/divergent cycle
 *    falls back to `null` (the pre-fix, conservative behavior) rather than
 *    ever risking offering stale numbers as if they belonged to the current
 *    one. It is NOT a full guarantee: a same-cycle ProgramInstance switch
 *    (ADAPT) in that same window would not be caught here, since
 *    `activeDays`/`adherence` are deliberately cycle-scoped, not
 *    instance-scoped (docs: `cycleProgression.ts`) — a benign, pre-existing
 *    gap shared with `pausedAtLocalDate`/`intermediateCyclesEarned`, which
 *    have no such guard at all.
 */
export function deriveConsolidatedProgress(input: {
  progressionFull: ConsolidatedProgressSource | null;
  lifecycleCycleNumber: number;
}): ConsolidatedProgress | null {
  const { progressionFull, lifecycleCycleNumber } = input;
  if (!progressionFull || progressionFull.cycleNumber !== lifecycleCycleNumber) return null;
  return {
    activeDays: progressionFull.snapshot.activeTime.activeDays,
    validSessionCount: progressionFull.snapshot.validSessionCount,
    adherenceRatio: progressionFull.snapshot.adherence.ratio,
    adherenceQuality: progressionFull.snapshot.adherence.quality,
  };
}
