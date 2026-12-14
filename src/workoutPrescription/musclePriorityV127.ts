import type { MusclePriorityTargetV127 } from './canonicalMusclePriorityV127';
import type { FinalWorkoutSession } from './types';

export interface MusclePriorityDecisionV127 {
  sessionIndex: number;
  /** True only when this session's resistance-exercise order actually changed. */
  reordered: boolean;
  prioritizedExerciseIds: string[];
}

export interface MusclePriorityResultV127 {
  sessions: FinalWorkoutSession[];
  decisions: MusclePriorityDecisionV127[];
}

/**
 * Compatibility entry point for historical callers and trace contracts.
 * Muscle preferences remain persisted questionnaire data, but must never
 * transform a prescription, including when this helper is called directly.
 */
export function applyMusclePriorityV127(
  sessions: readonly FinalWorkoutSession[],
  _targets: readonly MusclePriorityTargetV127[],
): MusclePriorityResultV127 {
  return { sessions: sessions as FinalWorkoutSession[], decisions: [] };
}
