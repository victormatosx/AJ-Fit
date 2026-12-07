import { describe, expect, it } from 'vitest';
import { canAddFoodPreference, unavailableFoodIds } from '../foodPreferenceSelection';

describe('food preference exclusivity', () => {
  it('hides foods selected in either list from both searches', () => {
    expect(unavailableFoodIds({ preferredFoodIds: ['rice'], excludedFoodIds: ['beans'] })).toEqual(['rice', 'beans']);
  });

  it('blocks conflicts in both directions, including direct selection callbacks', () => {
    expect(canAddFoodPreference({ preferredFoodIds: ['rice'] }, 'excludedFoodIds', 'rice')).toBe(false);
    expect(canAddFoodPreference({ excludedFoodIds: ['beans'] }, 'preferredFoodIds', 'beans')).toBe(false);
  });

  it('allows the food in the other list after its previous selection is removed', () => {
    expect(canAddFoodPreference({ preferredFoodIds: [] }, 'excludedFoodIds', 'rice')).toBe(true);
  });

  it('continues rejecting duplicates and selections above the ten-food limit', () => {
    expect(canAddFoodPreference({ preferredFoodIds: ['rice'] }, 'preferredFoodIds', 'rice')).toBe(false);
    expect(canAddFoodPreference({ excludedFoodIds: Array.from({ length: 10 }, (_, i) => String(i)) }, 'excludedFoodIds', 'rice')).toBe(false);
  });
});
