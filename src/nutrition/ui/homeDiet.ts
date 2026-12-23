/**
 * Pure helpers behind the Home's "DIETA · HOJE" block (`HomeDietCard`).
 *
 * Nothing here is new diet logic: the goals come from the active plan's own
 * snapshot, the consumption from today's diary and the next meal from
 * `nextPlanMeal` — exactly what the Dieta tab's home (`NutritionHomeScreen`)
 * reads, so the two screens can never disagree about the same day.
 */
import type { NutritionDailyLogDoc } from '../../services/nutritionDiary';
import type { NutritionPlanDoc } from '../../services/nutritionPlans';
import type { NutritionMeal } from '../../types/nutrition';
import { nextPlanMeal } from './planView';

export type DietMacroKey = 'protein' | 'carbs' | 'fat';
export type DietMacros = Record<DietMacroKey, number>;

const KCAL_PER_GRAM: Record<DietMacroKey, number> = { protein: 4, carbs: 4, fat: 9 };

/**
 * Width, in percent of the track, of each segment of the stacked macro bar:
 * the kcal that macro supplied over the kcal goal of the day. Each segment
 * stops at 100%. A goal that is missing, zero or not finite draws nothing
 * (never NaN/Infinity), and a missing or negative amount counts as 0 — the bar
 * never renders a broken segment.
 */
export function dietBarSegments(consumed: DietMacros, goalKcal: number): DietMacros {
  if (!Number.isFinite(goalKcal) || goalKcal <= 0) return { protein: 0, carbs: 0, fat: 0 };
  const share = (key: DietMacroKey) => {
    const grams = consumed[key];
    const safeGrams = Number.isFinite(grams) && grams > 0 ? grams : 0;
    return Math.min(100, ((safeGrams * KCAL_PER_GRAM[key]) / goalKcal) * 100);
  };
  return { protein: share('protein'), carbs: share('carbs'), fat: share('fat') };
}

/**
 * A whole number with the thousands separator of the active language (dot in
 * pt-BR and es: 2.380; comma in English: 2,380). Done by hand on purpose — it
 * must never depend on `Intl` being complete in the JS engine, and never throw.
 */
export function formatDietNumber(value: number, locale: string): string {
  // `|| 0` also turns a rounded -0 into 0, which would otherwise print as "-0".
  const whole = Number.isFinite(value) ? Math.round(value) || 0 : 0;
  const separator = locale.toLowerCase().startsWith('en') ? ',' : '.';
  return String(whole).replace(/\B(?=(\d{3})+(?!\d))/g, separator);
}

export interface HomeDietPlanData {
  consumedKcal: number;
  targetKcal: number;
  consumed: DietMacros;
  target: DietMacros;
  /** First planned meal with nothing logged today; `null` once every one is logged. */
  next: NutritionMeal | null;
}

/** The plan-mode numbers of the block, from the same sources the Dieta tab uses. */
export function homeDietPlanData(plan: NutritionPlanDoc, todayDiary: NutritionDailyLogDoc | null): HomeDietPlanData {
  const { energy, macros } = plan.engineSnapshot.output;
  // Real consumption vs. goal — never the plan's own totals, which are only a recommendation.
  const totals = todayDiary?.totals ?? { kcal: 0, proteinG: 0, carbsG: 0, fatG: 0 };
  return {
    consumedKcal: totals.kcal,
    targetKcal: energy.targetKcal,
    consumed: { protein: totals.proteinG, carbs: totals.carbsG, fat: totals.fatG },
    target: { protein: macros.proteinG, carbs: macros.carbsG, fat: macros.fatG },
    next: nextPlanMeal(plan, todayDiary),
  };
}

export type HomeDietState =
  | { kind: 'hidden' }
  | { kind: 'loading' }
  | { kind: 'error' }
  | { kind: 'noProfile' }
  | { kind: 'noPlan' }
  | { kind: 'generating' }
  | { kind: 'plan'; plan: NutritionPlanDoc; todayDiary: NutritionDailyLogDoc | null };

/**
 * Which state the Home shows. The same outcomes as the Dieta tab's home
 * (loading, error, no profile, no plan, generating, plan), derived from the
 * same sources. `hidden` is the Home-only case: with nutrition off for the
 * account its tab is hidden too, so the block has nowhere to lead.
 */
export function deriveHomeDietState(input: {
  enabled: boolean | null;
  signedIn: boolean;
  planLoaded: boolean;
  planFailed: boolean;
  plan: NutritionPlanDoc | null;
  jobLoaded: boolean;
  jobActive: boolean;
  profileChecked: boolean;
  hasProfile: boolean;
  todayDiary: NutritionDailyLogDoc | null;
}): HomeDietState {
  if (!input.signedIn || input.enabled !== true) return { kind: 'hidden' };
  if (input.plan) return { kind: 'plan', plan: input.plan, todayDiary: input.todayDiary };
  if (input.planFailed) return { kind: 'error' };
  if (!input.planLoaded) return { kind: 'loading' };
  if (!input.jobLoaded) return { kind: 'loading' };
  if (input.jobActive) return { kind: 'generating' };
  if (!input.profileChecked) return { kind: 'loading' };
  return input.hasProfile ? { kind: 'noPlan' } : { kind: 'noProfile' };
}
