import type { FoodLogEntry } from '../../types/nutrition';
import type { FoodUsageMetadataRecord } from './foodUsageIndex';

/**
 * Fase C3 Part 10 — the seam a future external provider (FatSecret BR,
 * once contracted — `docs/nutrition/catalog-expansion/14_c3_external_providers.md`)
 * plugs into without `FoodSearchScreen`/`RegisterMealScreen` changing at
 * all: both already call something shaped exactly like
 * `FoodSearchProvider.search()` (text + `{ pageSize, cursor }` ->
 * `{ foods, nextCursor }`). Deliberately NOT a federated
 * local-then-external orchestrator yet — there is no second provider to
 * federate with today (round brief: "não faça overengineering"). Adding
 * one later is composing two `FoodSearchProvider`s behind a third
 * implementation of this same interface, not a rewrite of either screen.
 */
export interface FoodSearchResult<TTimestamp = unknown> {
  foods: FoodLogEntry<TTimestamp>[];
  nextCursor: string | null;
  /**
   * Etapa 7 (F-01) — ids whose displayed nutrition/metadata came from an
   * INJECTED (static-catalog or historical) candidate rather than a
   * fresh/cached remote document this exact call actually queried for —
   * these MUST be revalidated against the live catalog before a selection
   * based on them is confirmed (`FoodSearchScreen.selectFoodLogResult`).
   * Absent/undefined for a provider that never injects (the base
   * local/federated/FatSecret providers), meaning "trust as before" — only
   * `personalizedSearchProvider` ever sets this.
   */
  needsRevalidationIds?: ReadonlySet<string>;
}

export interface FoodSearchProviderOptions {
  pageSize?: number;
  cursor?: string;
  favoriteIds?: ReadonlySet<string>;
  recentIds?: ReadonlySet<string>;
  /** Etapa 5 — real frecency score per `foodId` (`rankFoodsByFrecency`). Only consumed by `personalizedSearchProvider`'s own ranking pass — the base local/FatSecret providers never see it, by design. */
  frecencyScores?: ReadonlyMap<string, number>;
  /** Etapa 5 — editorial priority per `foodId` from the static common-food catalog (1 = highest). Same consumption scope as `frecencyScores` above. */
  commonPriorities?: ReadonlyMap<string, number>;
  /** Etapa 7 (F-04) — this uid's `food_log_catalog` metadata dictionary (`foodUsageIndex.ts`'s `metadataByFoodId`, already loaded for frecency — zero new reads), consumed ONLY by `personalizedSearchProvider` to inject a historical candidate outside the static catalog/remote pool. The base local/federated/FatSecret providers never see it. */
  historicalFoodMetadata?: ReadonlyMap<string, FoodUsageMetadataRecord>;
}

export interface FoodSearchProvider<TTimestamp = unknown> {
  /** Stable id for logging/analytics (`source_selected`, round brief Part 19) — e.g. `'local'`, `'fatsecret'`. */
  readonly providerName: string;
  search(text: string, options?: FoodSearchProviderOptions): Promise<FoodSearchResult<TTimestamp>>;
}
