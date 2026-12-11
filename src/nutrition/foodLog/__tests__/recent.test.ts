import { describe, expect, it } from 'vitest';
import { buildFoodLogSuggestions, recentFoodLogIds } from '../recent';
import type { NutritionDailyLog } from '../../../types/nutrition';

function log(items: { foodId: string; source: 'food_log_catalog' | 'catalog'; millis: number; grams?: number; snapshotPer100g?: unknown }[]): NutritionDailyLog {
  return { localDate: '2026-10-09', meals: [{ slot: 'breakfast', items: items.map((item, index) => ({
    id: String(index), foodId: item.foodId, source: item.source, grams: item.grams ?? 100,
    snapshot: { name: item.foodId, kcal: 100, proteinG: 1, carbsG: 1, fatG: 1, fiberG: null },
    ...(item.snapshotPer100g ? { snapshotPer100g: item.snapshotPer100g } : {}),
    loggedAt: { toMillis: () => item.millis },
  })), totals: { kcal: 0, proteinG: 0, carbsG: 0, fatG: 0, fiberG: 0 } }], updatedAt: null } as NutritionDailyLog;
}

describe('recentFoodLogIds', () => {
  it('returns unique flc ids newest-first without extra reads', () => {
    const result = recentFoodLogIds([log([
      { foodId: 'flc_old', source: 'food_log_catalog', millis: 1 },
      { foodId: 'nf_ignore', source: 'catalog', millis: 4 },
      { foodId: 'flc_new', source: 'food_log_catalog', millis: 3 },
      { foodId: 'flc_old', source: 'food_log_catalog', millis: 2 },
    ])]);
    expect(result).toEqual(['flc_new', 'flc_old']);
  });

  it('honors the small max and rejects invalid max values', () => {
    const data = [log([
      { foodId: 'flc_a', source: 'food_log_catalog', millis: 1 },
      { foodId: 'flc_b', source: 'food_log_catalog', millis: 2 },
    ])];
    expect(recentFoodLogIds(data, 1)).toEqual(['flc_b']);
    expect(recentFoodLogIds(data, 0)).toEqual([]);
  });
});

describe('buildFoodLogSuggestions — etapa 8 (recent + frequent, zero extra reads)', () => {
  it('ranks by frequency first, most-recent as tie-break, derived from the frozen snapshot', () => {
    const data = [log([
      { foodId: 'flc_rare', source: 'food_log_catalog', millis: 5 },
      { foodId: 'flc_frequent', source: 'food_log_catalog', millis: 1 },
      { foodId: 'flc_frequent', source: 'food_log_catalog', millis: 2 },
      { foodId: 'flc_frequent', source: 'food_log_catalog', millis: 3 },
    ])];
    const result = buildFoodLogSuggestions(data);
    expect(result.map((s) => s.foodId)).toEqual(['flc_frequent', 'flc_rare']);
    expect(result[0].nutritionPer100g.kcal).toBe(100); // grams=100 -> per100g equals the logged amount
  });

  it('two foods logged equally often tie-break on the most recent occurrence', () => {
    const data = [log([
      { foodId: 'flc_a', source: 'food_log_catalog', millis: 1 },
      { foodId: 'flc_b', source: 'food_log_catalog', millis: 2 },
    ])];
    expect(buildFoodLogSuggestions(data).map((s) => s.foodId)).toEqual(['flc_b', 'flc_a']);
  });

  it('ignores non-food_log_catalog sources and respects the cap', () => {
    const data = [log([
      { foodId: 'nf_ignored', source: 'catalog', millis: 9 },
      { foodId: 'flc_1', source: 'food_log_catalog', millis: 1 },
      { foodId: 'flc_2', source: 'food_log_catalog', millis: 2 },
    ])];
    expect(buildFoodLogSuggestions(data, 1)).toHaveLength(1);
    expect(buildFoodLogSuggestions(data, 1)[0].foodId).toBe('flc_2');
    expect(buildFoodLogSuggestions(data, 0)).toEqual([]);
  });

  it('uses the already-frozen snapshotPer100g when present, never recomputing it from the amount', () => {
    const data = [log([{ foodId: 'flc_1', source: 'food_log_catalog', millis: 1, grams: 50, snapshotPer100g: { kcal: 999, proteinG: 0, carbsG: 0, fatG: 0, fiberG: null } }])];
    expect(buildFoodLogSuggestions(data)[0].nutritionPer100g.kcal).toBe(999);
  });

  it('a malformed legacy item (invalid grams) is skipped rather than throwing', () => {
    const data = [log([{ foodId: 'flc_bad', source: 'food_log_catalog', millis: 1, grams: 0 }])];
    expect(() => buildFoodLogSuggestions(data)).not.toThrow();
    expect(buildFoodLogSuggestions(data)).toEqual([]);
  });
});
