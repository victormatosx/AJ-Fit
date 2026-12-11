import type { NutritionDailyLog, NutritionFoodNutritionValues } from '../../types/nutrition';
import { per100gFromLoggedAmount } from '../catalog/math';

function timestampMillis(value: unknown): number {
  if (value && typeof value === 'object' && 'toMillis' in value && typeof value.toMillis === 'function') return value.toMillis();
  if (value && typeof value === 'object' && 'seconds' in value && typeof value.seconds === 'number') return value.seconds * 1000;
  return 0;
}

function catalogItemsOf<TTimestamp>(logs: readonly NutritionDailyLog<TTimestamp>[]) {
  return logs.flatMap((day) => day.meals.flatMap((meal) => meal.items))
    .filter((item): item is typeof item & { source: 'food_log_catalog'; foodId: string; grams: number } =>
      item.source === 'food_log_catalog' && item.foodId.startsWith('flc_'));
}

/** Derives a small recent-id set from diary data already loaded by the UI; performs no reads. */
export function recentFoodLogIds<TTimestamp>(logs: readonly NutritionDailyLog<TTimestamp>[], maxIds = 20): string[] {
  if (!Number.isInteger(maxIds) || maxIds < 1) return [];
  const items = catalogItemsOf(logs).sort((a, b) => timestampMillis(b.loggedAt) - timestampMillis(a.loggedAt));
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    if (seen.has(item.foodId)) continue;
    seen.add(item.foodId); ids.push(item.foodId);
    if (ids.length >= maxIds) break;
  }
  return ids;
}

export interface FoodLogSuggestion { foodId: string; name: string; nutritionPer100g: NutritionFoodNutritionValues }

/**
 * Etapa 8 — "priorizar alimentos recentes e frequentemente consumidos
 * quando a busca estiver vazia". Ranks by how many times each `flc_` food
 * was logged across the SAME already-subscribed window `recentFoodLogIds`
 * already reuses (`weeklyLogs` in `NutritionShell`), tie-broken by most
 * recent. Zero extra reads, zero new persisted structures — a per-food
 * frequency COUNTER would need a new write path (every diary mutation) and
 * a new document per (uid, foodId); this instead recomputes from data
 * already in memory, which is the precedent `recentFoodLogIds` itself set.
 * Cost/tradeoff: frequency is only as deep as the window already
 * subscribed (today, one calendar week) — not true all-time frequency.
 * Widening that window (subscribing to more weeks) would add real
 * standing-subscription cost and is deliberately NOT done here; see the
 * etapa 8 report for the justification this task required before any new
 * persistence/read cost.
 *
 * `nutritionPer100g` is derived from the item's own frozen
 * `snapshot`/`snapshotPer100g` (never a fresh catalog read) — consistent
 * with every other diary-history display in this app never trusting a
 * live lookup for a past log. A legacy item (logged before
 * `snapshotPer100g` existed) is derived on the fly via
 * `per100gFromLoggedAmount`, same as `rescaleLoggedNutrition` already does
 * elsewhere for the same reason.
 */
export function buildFoodLogSuggestions<TTimestamp>(
  logs: readonly NutritionDailyLog<TTimestamp>[], maxIds = 12,
): FoodLogSuggestion[] {
  if (!Number.isInteger(maxIds) || maxIds < 1) return [];
  const items = catalogItemsOf(logs);
  const byId = new Map<string, { count: number; lastLoggedAtMs: number; name: string; nutritionPer100g: NutritionFoodNutritionValues }>();
  for (const item of items) {
    const ms = timestampMillis(item.loggedAt);
    let per100g: NutritionFoodNutritionValues;
    try {
      const { name, ...amount } = item.snapshot;
      per100g = item.snapshotPer100g ?? per100gFromLoggedAmount(amount, item.grams);
    } catch { continue; } // a malformed legacy item contributes nothing rather than crashing the suggestion list
    const existing = byId.get(item.foodId);
    if (!existing) { byId.set(item.foodId, { count: 1, lastLoggedAtMs: ms, name: item.snapshot.name, nutritionPer100g: per100g }); continue; }
    existing.count += 1;
    if (ms > existing.lastLoggedAtMs) { existing.lastLoggedAtMs = ms; existing.name = item.snapshot.name; existing.nutritionPer100g = per100g; }
  }
  return [...byId.entries()]
    .sort(([, a], [, b]) => b.count - a.count || b.lastLoggedAtMs - a.lastLoggedAtMs)
    .slice(0, maxIds)
    .map(([foodId, value]) => ({ foodId, name: value.name, nutritionPer100g: value.nutritionPer100g }));
}
