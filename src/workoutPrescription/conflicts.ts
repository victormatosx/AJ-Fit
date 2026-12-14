import { normalizeExperience } from './input';
import type { ConflictResolution,QuestionnaireAnswers,ResolvedModifier } from './types';

/**
 * Legacy v2.0/T001-T090 conflict resolution between `resolveModifiers`
 * output (P0-P7 matrix). Read only by `engine.ts`. Not used by the v1.27
 * pipeline — see `modifiers.ts`'s file doc for the same boundary.
 */

export function resolveConflicts(
  answers: QuestionnaireAnswers,
  _modifiers: ResolvedModifier[],
): ConflictResolution[] {
  const conflicts: ConflictResolution[] = [];
  // No muscle-priority conflicts: that preference no longer changes the prescription.
  if (answers.duration === '90' && ['never_or_starting', 'beginner'].includes(normalizeExperience(answers.level) ?? '')) {
    conflicts.push({
      id: 'beginner_over_available_time',
      winnerModifierId: `experience:${normalizeExperience(answers.level)}`,
      constrainedModifierId: 'duration:90',
      reasonCode: 'AVAILABLE_TIME_DOES_NOT_INCREASE_BEGINNER_DOSE',
    });
  }

  return conflicts;
}
