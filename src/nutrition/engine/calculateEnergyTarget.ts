import type { NutritionGoalCategory, NutritionProgressionPace, Sex } from '../../types/nutrition';
import {
  BODY_RECOMPOSITION_DEFICIT_PERCENTAGE,
  DEFICIT_PERCENTAGE_BY_PACE,
  MINIMUM_CALORIES_BY_SEX,
  SURPLUS_PERCENTAGE_BY_PACE,
  TARGET_WEIGHT_EQUALITY_TOLERANCE_KG,
  TARGET_WEIGHT_DEFAULT_PACE,
} from './constants';
import { NutritionEngineError } from './errors';
import { NUTRITION_PROGRESSION_PACES } from '../../types/nutrition';

export interface EnergyTargetResult {
  targetKcal: number;
  preClampTargetKcal: number;
  safetyClampApplied: boolean;
}

/**
 * Goal adjustment (`canonical/nutrition_rules.json` `goals.*Percentages`/
 * `bodyRecompositionRule`) followed by the safety-floor clamp
 * (`safety.minimumCaloriesBySex`) — clamp is always applied AFTER the goal
 * adjustment, never before, so the AI can never be handed a pre-clamped
 * "budget" to work around.
 */
export function calculateEnergyTarget(
  tdeeKcal: number,
  goalCategory: NutritionGoalCategory,
  pace: NutritionProgressionPace | undefined,
  sex: Sex,
): EnergyTargetResult {
  const preClampKcal = applyGoalAdjustment(tdeeKcal, goalCategory, pace);

  const floorKcal = MINIMUM_CALORIES_BY_SEX[sex];
  const safetyClampApplied = preClampKcal < floorKcal;
  const targetKcal = safetyClampApplied ? floorKcal : preClampKcal;

  return { targetKcal, safetyClampApplied, preClampTargetKcal: preClampKcal };
}

function applyGoalAdjustment(
  tdeeKcal: number,
  goalCategory: NutritionGoalCategory,
  pace: NutritionProgressionPace | undefined,
): number {
  switch (goalCategory) {
    case 'weight_loss':
      return tdeeKcal * (1 - DEFICIT_PERCENTAGE_BY_PACE[requirePace(pace, goalCategory)]);
    case 'muscle_gain':
      return tdeeKcal * (1 + SURPLUS_PERCENTAGE_BY_PACE[requirePace(pace, goalCategory)]);
    case 'maintenance':
      return tdeeKcal;
    case 'body_recomposition':
      // Deliberately pace-independent — see goals_and_adjustments.md §2.1.
      return tdeeKcal * (1 - BODY_RECOMPOSITION_DEFICIT_PERCENTAGE);
    default: {
      const exhaustiveCheck: never = goalCategory;
      throw new Error(`Unhandled NutritionGoalCategory: ${exhaustiveCheck}`);
    }
  }
}

function requirePace(
  pace: NutritionProgressionPace | undefined,
  goalCategory: 'weight_loss' | 'muscle_gain',
): NutritionProgressionPace {
  if (pace == null) {
    throw new NutritionEngineError(
      'PROGRESSION_PACE_REQUIRED',
      `nutritionProfile.progressionPace is required when the resolved goal category is "${goalCategory}".`,
    );
  }
  return pace;
}

export type EnergyDirection = 'deficit' | 'surplus' | 'maintenance';
export interface EnergyAdjustmentDecision {
  source: 'goal' | 'target_weight';
  requestedDirection: EnergyDirection;
  energyCategory: NutritionGoalCategory;
  effectivePace: NutritionProgressionPace | undefined;
  paceSource: 'profile' | 'default' | 'not_applicable';
}

/** Target weight controls energy only; never replace the strategy used for protein.
 * Input validation belongs to validateNutritionEngineInput. No-target preserves
 * the original category and pace, including its original missing-pace error. */
export function resolveEnergyAdjustment(
  strategy: NutritionGoalCategory, currentWeightKg: number,
  targetWeightKg: number | null | undefined, pace: NutritionProgressionPace | undefined,
): EnergyAdjustmentDecision {
  const source = targetWeightKg == null ? 'goal' : 'target_weight';
  let energyCategory = strategy;
  if (targetWeightKg != null) {
    // Normalize subtraction noise at the inclusive +/-0.1 kg boundary without
    // rounding the physical weight used by RMR, TDEE or macros.
    const delta = Number((targetWeightKg - currentWeightKg).toFixed(9));
    energyCategory = Math.abs(delta) <= TARGET_WEIGHT_EQUALITY_TOLERANCE_KG ? 'maintenance'
      : delta > 0 ? 'muscle_gain'
      : strategy === 'body_recomposition' ? 'body_recomposition' : 'weight_loss';
    if (pace !== undefined && !NUTRITION_PROGRESSION_PACES.includes(pace)) {
      throw new NutritionEngineError('INVALID_PROGRESSION_PACE', 'Invalid progression pace.');
    }
  }
  const needsPace = energyCategory === 'weight_loss' || energyCategory === 'muscle_gain';
  const effectivePace = source === 'target_weight'
    ? needsPace ? pace ?? TARGET_WEIGHT_DEFAULT_PACE : undefined
    : pace;
  return {
    source, energyCategory, effectivePace,
    requestedDirection: energyCategory === 'maintenance' ? 'maintenance'
      : energyCategory === 'muscle_gain' ? 'surplus' : 'deficit',
    paceSource: !needsPace ? 'not_applicable'
      : pace !== undefined ? 'profile' : source === 'target_weight' ? 'default' : 'not_applicable',
  };
}
