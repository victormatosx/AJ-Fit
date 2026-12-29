import { getCommonFoodLogFoodById, getTopCommonFoodLogFoods } from '../catalog/commonFoodLogCatalog';
import type { FoodFrecencyRanking } from './foodUsageIndex';
import type { FoodLogSuggestion } from './recent';

/** Centralized, easily-adjustable cap for the zero-query "recent & common" suggestion list — see `FoodSearchScreen.tsx`'s own re-export. */
export const INITIAL_SUGGESTIONS_LIMIT = 20;

export interface BuildPersonalizedFoodLogSuggestionsParams {
  /** `rankFoodsByFrecency`'s output for this uid — empty for a brand-new user or before the Etapa 3 index has loaded. */
  usageFrecencyRanking: readonly FoodFrecencyRanking[];
  /** Name/nutrition metadata for foods already known locally (e.g. `buildFoodLogSuggestions` over the already-subscribed diary week) — zero extra reads. */
  knownMetadata: readonly FoodLogSuggestion[];
  limit?: number;
}

/**
 * Etapa 5 — zero-query personalization, extracted as a pure function so it
 * is unit-testable without rendering `FoodSearchScreen`. Combines, in
 * priority order:
 *
 * 1. Foods the local frecency index ranks highest, resolved via whatever
 *    local metadata is actually trustworthy — `knownMetadata` first, the
 *    static common-food catalog (Etapa 4) second (only when the ranked
 *    `foodId` happens to be one of the 40 curated foods).
 * 2. The remaining static common-food catalog entries, in their own
 *    editorial order, for whatever isn't already covered by #1 — this is
 *    what a brand-new user (empty `usageFrecencyRanking`) sees immediately.
 *
 * A historical `foodId` with a real frecency score but NO resolvable local
 * metadata (absent from `knownMetadata`, not a common food) is a
 * documented, deliberate gap — see `docs/audits/food-search-
 * personalization-integration-implementation.md` §7: it still boosts that
 * food's rank during TEXT search whenever it is already present in the
 * remote/local pool, but it is never fabricated a name/nutrition value
 * just to appear in this list. Always deterministic — same inputs, same
 * output, no randomness, no wall-clock dependency.
 */
export function buildPersonalizedFoodLogSuggestions(params: BuildPersonalizedFoodLogSuggestionsParams): FoodLogSuggestion[] {
  const limit = params.limit ?? INITIAL_SUGGESTIONS_LIMIT;
  if (!Number.isInteger(limit) || limit < 1) return [];
  const metadataById = new Map(params.knownMetadata.map((suggestion) => [suggestion.foodId, suggestion]));
  const included = new Set<string>();
  const combined: FoodLogSuggestion[] = [];
  for (const ranked of params.usageFrecencyRanking) {
    if (combined.length >= limit) break;
    if (included.has(ranked.foodId)) continue;
    const known = metadataById.get(ranked.foodId);
    const common = known ? null : getCommonFoodLogFoodById(ranked.foodId);
    const resolved: FoodLogSuggestion | null = known ?? (common
      ? { foodId: common.id, name: common.name, nutritionPer100g: common.nutritionPer100g } : null);
    if (!resolved) continue;
    included.add(ranked.foodId);
    combined.push(resolved);
  }
  for (const entry of getTopCommonFoodLogFoods(limit)) {
    if (combined.length >= limit) break;
    if (included.has(entry.id)) continue;
    included.add(entry.id);
    combined.push({ foodId: entry.id, name: entry.name, nutritionPer100g: entry.nutritionPer100g });
  }
  return combined;
}
