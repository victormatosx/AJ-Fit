export type FoodPreferenceTarget = 'preferredFoodIds' | 'excludedFoodIds';
type FoodPreferences = Partial<Record<FoodPreferenceTarget, readonly string[]>>;

/** A food already selected in either list cannot be added again. */
export function unavailableFoodIds(draft: FoodPreferences): string[] {
  return [...new Set([...(draft.preferredFoodIds ?? []), ...(draft.excludedFoodIds ?? [])])];
}

export function canAddFoodPreference(draft: FoodPreferences, target: FoodPreferenceTarget, foodId: string): boolean {
  return (draft[target]?.length ?? 0) < 10 && !unavailableFoodIds(draft).includes(foodId);
}
