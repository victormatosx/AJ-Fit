import { describe, expect, it } from 'vitest';
import type { NutritionEngineInput, NutritionGoal, NutritionProgressionPace } from '../../../types/nutrition';
import { calculateNutritionTargets, calculateEnergyTarget, calculateRmr, calculateTdee,
  calculateMacros, calculateFiberG, distributeMeals, resolveGoalCategory } from '../index';
import { resolveEnergyAdjustment } from '../calculateEnergyTarget';
import { resolvePlanDietPreview } from '../../../screens/plan/planDietPreview';
import { lbToKg, kgToLb } from '../../../units/weightConversions';

function input(goal: NutritionGoal = 'gain_muscle', target: number | null | undefined = 75,
  pace: NutritionProgressionPace | undefined = 'moderate'): NutritionEngineInput {
  return {
    inherited: { sex: 'm', ageYears: 30, heightCm: 180, currentWeightKg: 80, goal },
    workout: { weeklyTrainingFrequency: 3 },
    nutritionProfile: { questionnaireVersion: 1, targetWeightKg: target, progressionPace: pace,
      nonTrainingActivityLevel: 'active', mealSlots: ['breakfast', 'lunch', 'dinner'],
      dietaryPattern: 'omnivore', preferredFoodIds: [], usualFoodIds: [], excludedFoodIds: [],
      supplements: [], pregnant: false, breastfeeding: false, varietyPreference: 'indifferent', updatedAt: null },
  };
}

/** Frozen pre-change orchestration: compare all numerical outputs, not just calories. */
function legacyTargets(value: NutritionEngineInput) {
  const { inherited: p, nutritionProfile: n, workout: w } = value;
  const category = resolveGoalCategory(p.goal, n);
  const rmrKcal = calculateRmr(p.sex, p.currentWeightKg, p.heightCm, p.ageYears);
  const tdeeKcal = calculateTdee(rmrKcal, n.nonTrainingActivityLevel, w.weeklyTrainingFrequency, p.currentWeightKg);
  const { targetKcal, safetyClampApplied } = calculateEnergyTarget(tdeeKcal, category, n.progressionPace, p.sex);
  const macros = { ...calculateMacros(targetKcal, p.currentWeightKg, category), fiberG: calculateFiberG(targetKcal) };
  return { energy: { rmrKcal, tdeeKcal, targetKcal, safetyClampApplied }, macros,
    mealTargets: distributeMeals(n.mealSlots, { kcal: targetKcal, ...macros }) };
}

describe('target weight priority', () => {
  for (const goal of ['lose_fat', 'health', 'gain_muscle'] as const) {
    it.each([180, 181, 200, 260])(`keeps the existing ${goal} calculation for target %s kg`, target => {
      const value = input(goal, target);
      value.inherited.currentWeightKg = target + (goal === 'lose_fat' ? 10 : goal === 'gain_muscle' ? -10 : 0);
      const before = structuredClone(value);
      const result = calculateNutritionTargets(value);
      const direction = goal === 'lose_fat' ? 'deficit' : goal === 'gain_muscle' ? 'surplus' : 'maintenance';
      expect(result.calculationTrace.requestedEnergyDirection).toBe(direction);
      expect(result.energy.targetKcal).toBe(result.energy.tdeeKcal * (goal === 'lose_fat' ? .85 : goal === 'gain_muscle' ? 1.1 : 1));
      expect(result.macros).toEqual({ ...calculateMacros(result.energy.targetKcal, value.inherited.currentWeightKg,
        resolveGoalCategory(goal, value.nutritionProfile)), fiberG: calculateFiberG(result.energy.targetKcal) });
      expect(result.mealTargets.reduce((sum, meal) => sum + meal.kcal.target, 0)).toBeCloseTo(result.energy.targetKcal, 1);
      expect(value).toEqual(before);
    });
  }
  it.each(['gradual', 'moderate', 'accelerated'] as const)('hypertrophy + lower target uses %s deficit, original protein', pace => {
    const value = input('gain_muscle', 75, pace);
    const result = calculateNutritionTargets(value);
    const factor = { gradual: .9, moderate: .85, accelerated: .8 }[pace];
    expect(result.energy.targetKcal).toBe(result.energy.tdeeKcal * factor);
    expect(result.macros.proteinG).toBe(144);
    expect(result.macros).toEqual({ ...calculateMacros(result.energy.targetKcal, 80, 'muscle_gain'),
      fiberG: calculateFiberG(result.energy.targetKcal) });
    expect(result.calculationTrace).toMatchObject({ resolvedGoalCategory: 'muscle_gain',
      energyDecisionSource: 'target_weight', energyAdjustmentCategory: 'weight_loss',
      requestedEnergyDirection: 'deficit', effectiveEnergyDirection: 'deficit', paceSource: 'profile' });
    expect(result).toEqual(calculateNutritionTargets(value));
    expect(result.versions).toMatchObject({ nutritionEngineVersion: '2.0.0', energyRulesVersion: '2.0.0',
      macroRulesVersion: '1.0.0', mealDistributionVersion: '1.0.0' });
  });
  it.each(['gradual', 'moderate', 'accelerated'] as const)('fat loss + higher target uses %s surplus, original protein', pace => {
    const result = calculateNutritionTargets(input('lose_fat', 85, pace));
    expect(result.energy.targetKcal).toBe(result.energy.tdeeKcal * { gradual: 1.05, moderate: 1.1, accelerated: 1.15 }[pace]);
    expect(result.macros.proteinG).toBe(160);
  });
  it.each([79.9, 80, 80.1])('inclusive equality band at %s kg', target => {
    const result = calculateNutritionTargets(input('gain_muscle', target));
    expect(result.energy.targetKcal).toBe(result.energy.tdeeKcal);
  });
  it.each([[79.899999, 'deficit'], [80.100001, 'surplus']] as const)('outside equality band %s', (target, direction) => {
    expect(calculateNutritionTargets(input('gain_muscle', target)).calculationTrace.requestedEnergyDirection).toBe(direction);
  });
  it('normalizes conversion noise without rounding physical weight', () => {
    const value = input('gain_muscle', lbToKg(kgToLb(80.1)));
    expect(calculateNutritionTargets(value).calculationTrace.requestedEnergyDirection).toBe('maintenance');
    value.inherited.currentWeightKg = 80.123456789;
    value.nutritionProfile.targetWeightKg = 80.123456789;
    expect(calculateNutritionTargets(value).calculationTrace.weightKg).toBe(80.123456789);
  });
  it('re-evaluates crossing the target only when explicitly invoked', () => {
    const value = input('gain_muscle', 75);
    const original = calculateNutritionTargets(value);
    value.inherited.currentWeightKg = 75;
    expect(calculateNutritionTargets(value).calculationTrace.requestedEnergyDirection).toBe('maintenance');
    value.inherited.currentWeightKg = 74;
    expect(calculateNutritionTargets(value).calculationTrace.requestedEnergyDirection).toBe('surplus');
    expect(original.calculationTrace.requestedEnergyDirection).toBe('deficit');
  });
  it.each(['gradual', 'moderate', 'accelerated', undefined] as const)('recomposition deficit stays 10%% with pace %s', pace => {
    const value = input('body_composition', 75); value.nutritionProfile.progressionPace = pace;
    const result = calculateNutritionTargets(value);
    expect(result.energy.targetKcal).toBe(result.energy.tdeeKcal * .9);
    expect(result.calculationTrace.paceSource).toBe('not_applicable');
    value.nutritionProfile.targetWeightKg = 85;
    expect(calculateNutritionTargets(value).calculationTrace.requestedEnergyDirection).toBe('surplus');
  });
  it.each(['health', 'body_composition', 'gain_muscle', 'lose_fat'] as const)('missing pace with target uses gradual if needed: %s', goal => {
    const value = input(goal, 85); delete value.nutritionProfile.progressionPace;
    const result = calculateNutritionTargets(value);
    expect(result.energy.targetKcal).toBe(result.energy.tdeeKcal * 1.05);
    expect(result.calculationTrace).toMatchObject({ effectiveProgressionPace: 'gradual', paceSource: 'default' });
    value.nutritionProfile.targetWeightKg = 80;
    expect(calculateNutritionTargets(value).calculationTrace.paceSource).toBe('not_applicable');
  });
  it.each([NaN, Infinity, -Infinity, 0, -1, 500.1, '75', false])('rejects invalid target %s', target => {
    expect(() => calculateNutritionTargets(input('health', target as number))).toThrow(/targetWeightKg/);
  });
  it('rejects invalid pace on target path, never silently falls back', () => {
    expect(() => calculateNutritionTargets(input('health', 85, 'invalid' as NutritionProgressionPace))).toThrow('Invalid progression pace');
  });
  it('ambiguous objective still requires a strategy', () => {
    expect(() => calculateNutritionTargets(input('strength'))).toThrow(/no direct nutrition category/);
    const value = input('strength'); value.nutritionProfile.nutritionGoalCategory = 'maintenance';
    expect(calculateNutritionTargets(value).macros.proteinG).toBe(128);
  });
  it.each(['m', 'f'] as const)('safety floor overrides requested direction for %s', sex => {
    const value = input('health', 35);
    Object.assign(value.inherited, { sex, currentWeightKg: 40, heightCm: 120, ageYears: 90 });
    const result = calculateNutritionTargets(value);
    expect(result.energy.targetKcal).toBe(sex === 'm' ? 1500 : 1200);
    expect(result.energy.safetyClampApplied).toBe(true);
    expect(result.calculationTrace).toMatchObject({ requestedEnergyDirection: 'deficit', effectiveEnergyDirection: 'surplus' });
    expect(result.calculationTrace.preClampTargetKcal).toBeLessThan(result.energy.targetKcal);
  });
  it('keeps macro infeasibility rather than changing protein strategy', () => {
    const value = input('gain_muscle', 490, 'accelerated');
    Object.assign(value.inherited, { currentWeightKg: 500, ageYears: 100, heightCm: 100 });
    expect(() => calculateNutritionTargets(value)).toThrow(/cannot allocate/);
  });
});

describe('no target: complete pre-change numerical parity', () => {
  const goals: NutritionGoal[] = ['gain_muscle', 'hyper', 'lose_fat', 'cut', 'health', 'body_composition', 'def',
    'strength', 'conditioning', 'perf', 'return_to_training', 'recon'];
  for (const goal of goals) for (const target of [undefined, null]) for (const pace of ['gradual', 'moderate', 'accelerated'] as const) {
    it(`${goal}, target=${target}, pace=${pace}`, () => {
      const value = input(goal, null, pace); value.nutritionProfile.targetWeightKg = target;
      value.nutritionProfile.nutritionGoalCategory = 'maintenance';
      for (const sex of ['m', 'f'] as const) {
        value.inherited.sex = sex;
        const expected = legacyTargets(value);
        const actual = calculateNutritionTargets(value);
        expect({ energy: actual.energy, macros: actual.macros, mealTargets: actual.mealTargets }).toEqual(expected);
        expect(actual.calculationTrace.energyDecisionSource).toBe('goal');
      }
    });
  }
  it.each(['gain_muscle', 'lose_fat'] as const)('preserves missing-pace errors: %s', goal => {
    const value = input(goal, null); delete value.nutritionProfile.progressionPace;
    expect(() => calculateNutritionTargets(value)).toThrow(/progressionPace is required/);
  });
  it('does not require pace for original maintenance/recomposition', () => {
    expect(resolveEnergyAdjustment('maintenance', 80, null, undefined).effectivePace).toBeUndefined();
    const value = input('body_composition', null); delete value.nutritionProfile.progressionPace;
    expect(calculateNutritionTargets(value).energy.targetKcal).toBe(legacyTargets(value).energy.targetKcal);
  });
});


describe('preview shares the same deterministic engine', () => {
  it('shows the deficit for hypertrophy with a lower target and original protein', () => {
    const value = input('gain_muscle', 75);
    const result = calculateNutritionTargets(value);
    const preview = resolvePlanDietPreview({ goal: value.inherited.goal, sex: 'm', heightCm: 180,
      weightKg: 80, birthDate: new Date('1996-01-01'), weeklyTrainingFrequency: 3,
      draft: value.nutritionProfile }, new Date('2026-01-01'));
    expect(preview.goalCategory).toBe('muscle_gain');
    expect(preview.targets).toMatchObject({ kcal: Math.round(result.energy.targetKcal), proteinG: 144,
      fatG: Math.round(result.macros.fatG), carbsG: Math.round(result.macros.carbsG) });
  });
});
