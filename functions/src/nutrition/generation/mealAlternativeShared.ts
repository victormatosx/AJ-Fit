import { HttpsError } from 'firebase-functions/v2/https';
import type { MealNutritionTarget, NutritionMealSlot } from '../shared/types/nutrition';

/** Historical plans and newly generated plans use the same immutable target.
 * Never fall back to today's engine if a required snapshot is corrupt/missing. */
export function storedMealTarget(value: unknown, slot: NutritionMealSlot): MealNutritionTarget {
  const invalid = (): never => { throw new HttpsError('failed-precondition', 'INVALID_NUTRITION_CONTEXT', { reason: 'INVALID_MEAL_TARGET_SNAPSHOT' }); };
  if (!Array.isArray(value)) return invalid();
  const matches = value.filter((entry) => entry && entry.slot === slot);
  if (matches.length !== 1) return invalid();
  const target = matches[0];
  for (const key of ['kcal', 'proteinG', 'carbsG', 'fatG', 'fiberG']) {
    const range = target[key];
    if (key === 'fiberG' && range === undefined) continue; // existing optional contract
    if (!range || !['min', 'target', 'max'].every(k => typeof range[k] === 'number'
      && Number.isFinite(range[k]) && range[k] >= 0)
      || range.min > range.target || range.target > range.max) return invalid();
  }
  if (target.kcal.target <= 0) return invalid();
  return target as MealNutritionTarget;
}

/** The current recommended option's food names — passed to the model as a soft "avoid" signal (round brief §11). Diet-quality-v3: items have no `foodId` anymore, so the avoid-list is name-based. */
export function recommendedOptionFoodNames(meal: { recommendedOptionId: string; options: { id: string; foods: { name: string }[] }[] }): string[] {
  const option = meal.options.find((item) => item.id === meal.recommendedOptionId);
  return option ? option.foods.map((food) => food.name) : [];
}
