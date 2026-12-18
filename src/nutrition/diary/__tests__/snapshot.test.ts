import { describe, expect, it } from 'vitest';
import { diaryItemQuantity, diaryItemUnit, planSnapshotNutrition, validatePlanSnapshotBase } from '../snapshot';
import type { NutritionCatalogLoggedFoodItem } from '../../../types/nutrition';

const catalogItem = (overrides: Partial<NutritionCatalogLoggedFoodItem> = {}): NutritionCatalogLoggedFoodItem => ({
  id: 'item1', foodId: 'coke-310', grams: 310, source: 'catalog_food',
  snapshot: { name: 'Coca cola', kcal: 130, proteinG: 0, carbsG: 33, fatG: 0 }, loggedAt: null as never, ...overrides,
});
describe('diaryItemUnit / diaryItemQuantity — legacy (catalog/custom/recipe) item', () => {
  it('defaults to grams when loggedUnit is absent (every pre-existing item)', () => {
    const item = catalogItem();
    expect(diaryItemUnit(item)).toBe('g');
    expect(diaryItemQuantity(item)).toBe(310);
  });
  it('reports the real unit when loggedUnit was persisted at add time', () => {
    const item = catalogItem({ loggedUnit: 'ml' });
    expect(diaryItemUnit(item)).toBe('ml');
    // The number itself never changes — it's the same `grams` field the per-100g math already used.
    expect(diaryItemQuantity(item)).toBe(310);
  });
});
const base = { name: 'Synthetic oats', quantity: 40, unit: 'g', preparationNote: 'Synthetic preparation',
  nutrition: { kcal: 156, proteinG: 6.8, carbsG: 26.5, fatG: 2.8, fiberG: 4.2 } };
describe('immutable plan snapshot arithmetic', () => {
  it.each(['g', 'ml', 'unidade'])('retains original %s amount and nutrition; has no gram conversion', unit => {
    const b = { ...base, unit }; expect(planSnapshotNutrition(b, 40)).toEqual(base.nutrition);
    expect(b).toEqual({ ...base, unit });
  });
  it('edits fractions from the base, independent of previous edits and rounding', () => {
    expect(planSnapshotNutrition(base, 13.33).kcal).toBe(51.99);
    expect(planSnapshotNutrition(base, 20)).toEqual({ kcal: 78, proteinG: 3.4, carbsG: 13.25, fatG: 1.4, fiberG: 2.1 });
    expect(planSnapshotNutrition(base, 40)).toEqual(base.nutrition);
  });
  it.each([0, -1, NaN, Infinity, 5001])('rejects invalid amount %s', quantity => expect(() => planSnapshotNutrition(base, quantity)).toThrow());
  it('does not turn missing fiber into zero', () => expect(() => validatePlanSnapshotBase({ ...base, nutrition: { ...base.nutrition, fiberG: null } })).toThrow());
});
