import { describe, expect, it } from 'vitest';
import type { NutritionDailyLogDoc } from '../../../services/nutritionDiary';
import type { NutritionPlanDoc } from '../../../services/nutritionPlans';
import { deriveHomeDietState, dietBarSegments, formatDietNumber, homeDietPlanData } from '../homeDiet';

const meal = (slot: string) => ({ slot, recommendedOptionId: 'o1', options: [{ id: 'o1', foods: [{ name: 'Iogurte' }], totals: { kcal: 335, proteinG: 20, carbsG: 40, fatG: 8, fiberG: 3 } }] });
const plan = {
  engineSnapshot: { output: { energy: { targetKcal: 2380 }, macros: { proteinG: 156, carbsG: 262, fatG: 74, fiberG: 30 } } },
  meals: [meal('breakfast'), meal('lunch'), meal('afternoon_snack')],
} as unknown as NutritionPlanDoc;
const diary = (slots: string[], totals = { kcal: 923, proteinG: 77, carbsG: 106, fatG: 20, fiberG: 9 }) =>
  ({ totals, meals: slots.map((slot) => ({ slot, items: [{}], totals })) }) as unknown as NutritionDailyLogDoc;

describe('dietBarSegments — the stacked macro bar', () => {
  it('sizes each segment by that macro\'s own kcal over the day goal (protein and carbs x4, fat x9)', () => {
    const s = dietBarSegments({ protein: 77, carbs: 106, fat: 20 }, 2380);
    expect(s.protein).toBeCloseTo((77 * 4 / 2380) * 100, 6);
    expect(s.carbs).toBeCloseTo((106 * 4 / 2380) * 100, 6);
    expect(s.fat).toBeCloseTo((20 * 9 / 2380) * 100, 6);
  });

  it('is empty for a day with nothing registered, and never passes 100% on a segment', () => {
    expect(dietBarSegments({ protein: 0, carbs: 0, fat: 0 }, 2380)).toEqual({ protein: 0, carbs: 0, fat: 0 });
    expect(dietBarSegments({ protein: 900, carbs: 900, fat: 900 }, 2000)).toEqual({ protein: 100, carbs: 100, fat: 100 });
  });

  it.each([0, -50, Number.NaN, Number.POSITIVE_INFINITY])('draws nothing (never NaN/Infinity) when the goal is %s', (goal) => {
    expect(dietBarSegments({ protein: 77, carbs: 106, fat: 20 }, goal)).toEqual({ protein: 0, carbs: 0, fat: 0 });
  });

  it('counts a missing or negative amount as 0', () => {
    const s = dietBarSegments({ protein: Number.NaN, carbs: -10, fat: 20 }, 2380);
    expect(s.protein).toBe(0);
    expect(s.carbs).toBe(0);
    expect(s.fat).toBeCloseTo((20 * 9 / 2380) * 100, 6);
  });
});

describe('formatDietNumber — whole numbers, no Intl needed', () => {
  it('puts a dot between thousands in pt-BR and es (1.457 / 2.380)', () => {
    expect(formatDietNumber(1457, 'pt-BR')).toBe('1.457');
    expect(formatDietNumber(2380, 'pt-BR')).toBe('2.380');
    expect(formatDietNumber(923, 'pt-BR')).toBe('923');
    expect(formatDietNumber(2380, 'es')).toBe('2.380');
  });

  it('puts a comma in English', () => {
    expect(formatDietNumber(1457, 'en')).toBe('1,457');
    expect(formatDietNumber(2380, 'en-US')).toBe('2,380');
  });

  it('rounds to a whole number, and groups bigger numbers too', () => {
    expect(formatDietNumber(922.6, 'pt-BR')).toBe('923');
    expect(formatDietNumber(155.5, 'pt-BR')).toBe('156');
    expect(formatDietNumber(1234567, 'pt-BR')).toBe('1.234.567');
  });

  it('prints 0 for anything that is not a finite number, and never "-0"', () => {
    expect(formatDietNumber(Number.NaN, 'pt-BR')).toBe('0');
    expect(formatDietNumber(Number.POSITIVE_INFINITY, 'pt-BR')).toBe('0');
    expect(formatDietNumber(-0.4, 'pt-BR')).toBe('0');
  });

  it('keeps the sign of a real negative number', () => {
    expect(formatDietNumber(-1500, 'pt-BR')).toBe('-1.500');
  });
});

describe('homeDietPlanData — the numbers the Dieta tab already uses', () => {
  it('takes the goals from the plan snapshot and the consumption from today\'s diary', () => {
    const data = homeDietPlanData(plan, diary(['breakfast', 'lunch']));
    expect(data.targetKcal).toBe(2380);
    expect(data.target).toEqual({ protein: 156, carbs: 262, fat: 74 });
    expect(data.consumedKcal).toBe(923);
    expect(data.consumed).toEqual({ protein: 77, carbs: 106, fat: 20 });
  });

  it('the next meal is the first planned slot with nothing logged yet', () => {
    expect(homeDietPlanData(plan, diary(['breakfast', 'lunch'])).next?.slot).toBe('afternoon_snack');
    expect(homeDietPlanData(plan, null).next?.slot).toBe('breakfast');
  });

  it('has no next meal once every planned slot is logged', () => {
    expect(homeDietPlanData(plan, diary(['breakfast', 'lunch', 'afternoon_snack'])).next).toBeNull();
  });

  it('shows zero consumption — never a made-up number — when nothing was logged today', () => {
    const data = homeDietPlanData(plan, null);
    expect(data.consumedKcal).toBe(0);
    expect(data.consumed).toEqual({ protein: 0, carbs: 0, fat: 0 });
  });
});

describe('deriveHomeDietState — which of the Home\'s states applies', () => {
  const base = {
    enabled: true as boolean | null, signedIn: true,
    planLoaded: true, planFailed: false, plan: null as NutritionPlanDoc | null,
    jobLoaded: true, jobActive: false, profileChecked: true, hasProfile: true,
    todayDiary: null as NutritionDailyLogDoc | null,
  };

  it('shows nothing when nutrition is not enabled for the account (its tab is hidden too), or while that is unknown', () => {
    expect(deriveHomeDietState({ ...base, enabled: false }).kind).toBe('hidden');
    expect(deriveHomeDietState({ ...base, enabled: null }).kind).toBe('hidden');
    expect(deriveHomeDietState({ ...base, signedIn: false }).kind).toBe('hidden');
  });

  it('is loading until the plan answered', () => {
    expect(deriveHomeDietState({ ...base, planLoaded: false }).kind).toBe('loading');
  });

  it('shows the plan with today\'s diary once there is a plan', () => {
    const state = deriveHomeDietState({ ...base, plan, todayDiary: diary(['breakfast']) });
    expect(state.kind).toBe('plan');
    if (state.kind === 'plan') {
      expect(state.plan).toBe(plan);
      expect(state.todayDiary).not.toBeNull();
    }
  });

  it('keeps the plan on screen even if a later read fails', () => {
    expect(deriveHomeDietState({ ...base, plan, planFailed: true }).kind).toBe('plan');
  });

  it('reports an error when the plan could not be read and there is nothing to show', () => {
    expect(deriveHomeDietState({ ...base, planFailed: true }).kind).toBe('error');
  });

  it('says "generating" while a generation is in flight and there is no plan yet', () => {
    expect(deriveHomeDietState({ ...base, jobActive: true }).kind).toBe('generating');
  });

  it('waits (loading) for the generation check and the profile check before deciding', () => {
    expect(deriveHomeDietState({ ...base, jobLoaded: false }).kind).toBe('loading');
    expect(deriveHomeDietState({ ...base, profileChecked: false }).kind).toBe('loading');
  });

  it('distinguishes no profile from no plan', () => {
    expect(deriveHomeDietState({ ...base, hasProfile: false }).kind).toBe('noProfile');
    expect(deriveHomeDietState({ ...base, hasProfile: true }).kind).toBe('noPlan');
  });
});
