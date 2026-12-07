import { describe, expect, it, vi } from 'vitest';
import { FUNNEL_QUESTIONS } from '../../../onboarding/questionDefs';
import { emptyOnboardingNutrition, nutritionDraftAnswers, restoreOnboardingNutrition } from '../../../onboarding/nutritionDraft';
import { canContinueProfileStep, profileDraftFromSaved } from '../../../nutrition/ui/profileSteps';
import { serializeNutritionProfileAnswers, validateNutritionProfileAnswers, type NutritionProfileAnswers } from '../../../services/nutritionProfile';
import { kgToLb, lbToKg } from '../../../units/weightConversions';
import { nutritionFunnelQuestion } from '../nutritionFunnelQuestions';
import { toCanonicalValue, toDisplayRange, toDisplayValue } from '../unitDisplay';

vi.mock('../../../lib/firebase', () => ({ db: {} }));

function targetQuestion() {
  const question = nutritionFunnelQuestion('targetWeightKg', 'nutrition_targetWeightKg');
  if (question?.kind !== 'wheel') throw new Error('Target weight must use the shared ruler');
  return question;
}

function profile(targetWeightKg: number): NutritionProfileAnswers {
  return { questionnaireVersion: 1, nonTrainingActivityLevel: 'active', targetWeightKg,
    mealSlots: ['breakfast', 'lunch'], dietaryPattern: 'omnivore', preferredFoodIds: [],
    usualFoodIds: [], excludedFoodIds: [], supplements: [], pregnant: false,
    breastfeeding: false, varietyPreference: 'indifferent' };
}

function reopen(serialized: Record<string, unknown>) {
  const { updatedAt, ...answers } = serialized;
  validateNutritionProfileAnswers(answers);
  return profileDraftFromSaved({ ...answers, updatedAt });
}

describe('target-weight onboarding limits and canonical storage', () => {
  it('uses the same selectable range as current Weight', () => {
    const current = FUNNEL_QUESTIONS.weight;
    if (current?.kind !== 'wheel') throw new Error('Current weight must use the shared ruler');
    expect(targetQuestion()).toMatchObject({ min: 40, max: 260 });
    expect(targetQuestion()).toMatchObject({ min: current.min, max: current.max, default: current.default, digits: current.digits });
  });

  for (const unit of ['kg', 'lb'] as const) {
    it.each([180, 181, 200, 260])(`selects, persists and restores %s kg with the ruler in ${unit}`, kg => {
      const question = targetQuestion();
      const displayed = toDisplayValue(kg, unit);
      const range = toDisplayRange(question.min, question.max, unit);
      expect(displayed).toBeGreaterThanOrEqual(range.min);
      expect(displayed).toBeLessThanOrEqual(range.max);
      const canonical = toCanonicalValue(displayed, unit, question);
      expect(canonical).toBe(kg);
      const restored = restoreOnboardingNutrition(JSON.parse(JSON.stringify({
        ...emptyOnboardingNutrition(), answers: profile(canonical), targetWeightText: String(canonical), targetWeightUnits: 'metric',
      })));
      const answers = nutritionDraftAnswers(restored);
      expect(answers.targetWeightKg).toBe(kg);
      expect(canContinueProfileStep('targetWeightKg', answers)).toBe(true);
      const saved = serializeNutritionProfileAnswers({ ...profile(canonical), ...answers });
      expect(reopen(saved).targetWeightKg).toBe(kg);
    });

    it.each([261, 300, 500, 1000])(`clamps an attempted %s kg selection to 260 kg in ${unit}`, kg => {
      expect(toCanonicalValue(toDisplayValue(kg, unit), unit, targetQuestion())).toBe(260);
    });
  }

  it('round-trips every canonical tick without unit-switch drift, including the 573 lb upper tick', () => {
    const question = targetQuestion();
    expect(toDisplayRange(question.min, question.max, 'lb')).toEqual({ min: 88, max: 573 });
    for (let kg = 40; kg <= 260; kg++) {
      expect(toCanonicalValue(toDisplayValue(kg, 'lb'), 'lb', question)).toBe(kg);
    }
    expect(lbToKg(kgToLb(260))).toBeCloseTo(260, 12);
    expect(toCanonicalValue(574, 'lb', question)).toBe(260);
  });

  it.each([180, 181, 200, 260])('reads historical exact imperial text for %s kg without rewriting or rounding it', kg => {
    const previous = { ...emptyOnboardingNutrition(), targetWeightText: String(kgToLb(kg)), targetWeightUnits: 'imperial' as const };
    const restored = restoreOnboardingNutrition(JSON.parse(JSON.stringify(previous)));
    expect(restored).toEqual(previous);
    expect(nutritionDraftAnswers(restored).targetWeightKg).toBeCloseTo(kg, 12);
  });

  it.each([261, 300, 500])('preserves the broader existing profile contract for legacy %s kg targets', kg => {
    const answers = profile(kg);
    expect(canContinueProfileStep('targetWeightKg', answers)).toBe(true);
    expect(reopen(serializeNutritionProfileAnswers(answers)))
      .toMatchObject({ targetWeightKg: kg });
  });

  it.each([NaN, Infinity, -1, 0, 500.1])('continues rejecting invalid persisted targets: %s', targetWeightKg => {
    const answers = profile(targetWeightKg);
    expect(canContinueProfileStep('targetWeightKg', answers)).toBe(false);
    expect(() => serializeNutritionProfileAnswers(answers)).toThrow('INVALID_NUTRITION_PROFILE');
  });
});
