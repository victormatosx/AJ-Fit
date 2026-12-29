import type { Timestamp } from 'firebase/firestore';
import type { FoodLogEntry, NutritionFoodCategory } from '../../types/nutrition';
import { getCommonFoodLogCatalog, type CommonFoodLogEntry } from '../catalog/commonFoodLogCatalog';
import type { FoodUsageMetadataRecord } from './foodUsageIndex';
import { normalizeSearchText } from './normalize';
import { dedupeFoodLogSearchResults, rankFoodLogResults } from './rank';
import { buildFoodLogSearchPlan, matchesRefineWords } from './search';
import type { FoodSearchProvider, FoodSearchProviderOptions, FoodSearchResult } from './searchProvider';

/**
 * Etapa 5 — local candidate augmentation + final personalized ranking,
 * wrapping the EXISTING local+FatSecret federated provider WITHOUT
 * modifying it. This is the critical seam the complementary audit (§6)
 * flagged: `createFederatedFoodLogSearchProvider`'s fallback decision
 * (`isLocalResultSufficient`) must keep seeing exactly the same candidates
 * and criteria as before. By calling `baseProvider.search(...)` FIRST and
 * only ever reading its already-finalized `{ foods, nextCursor }` output —
 * never touching its internals, never re-entering it with a different
 * pool — the fallback decision is made entirely inside the untouched
 * federated provider, before any augmentation/personalization below ever
 * runs. See `docs/audits/food-search-personalization-integration-
 * implementation.md` §8 for the regression tests proving this.
 *
 * Scope of local candidate injection:
 *  1. The static common-food catalog (`commonFoodLogCatalog.ts`) — its `id`,
 *     `source`, `aliases`, `searchPrefixes` etc. are the real, canonical
 *     values from the same normalization pipeline that populates
 *     `foodLogCatalog` (Etapa 4).
 *  2. Etapa 7 (F-04) — a HISTORICAL `food_log_catalog` food outside the
 *     static catalog and outside the current remote/FatSecret pool, built
 *     from `foodUsageIndex.ts`'s `metadataByFoodId` dictionary
 *     (`toHistoricalSearchCandidate` below). Only ever promoted once that
 *     dictionary holds a genuinely-observed `sourceType`/`sourceId`/
 *     `sourceName`/`nutritionPer100g` for it (never fabricated — see the
 *     dictionary's own doc comment) — a food whose metadata is still
 *     name-only (e.g. seeded only by passive reconciliation, never
 *     actually selected through search) cannot be promoted yet; it
 *     continues to receive the pre-existing frecency ranking BOOST
 *     whenever it's already present in the combined pool, same as before.
 *     Every candidate from source #2 is ALWAYS flagged in `needsRevalidationIds`
 *     (F-01) — it is never treated as authoritative for display/selection.
 */

/** Builds a `FoodLogEntry`-compatible candidate from a common-catalog entry — structurally identical, since both share the real `FoodLogEntryBody` shape from the same normalization pipeline. `provenance`/`createdAt`/`updatedAt` are inert placeholders: never read by ranking/dedup/display, only present to satisfy the shared type. */
function toSearchCandidate(entry: CommonFoodLogEntry): FoodLogEntry<Timestamp> {
  return {
    ...entry,
    provenance: { license: 'public_domain', attributionRequired: false },
    createdAt: null as unknown as Timestamp,
    updatedAt: null as unknown as Timestamp,
  };
}

/**
 * Same filter Firestore itself applies (`array-contains-any` on anchor
 * terms, refined client-side by the remaining words) — run here in-memory
 * over the 40-item static catalog instead of a second query. Keeps
 * "utilize os mecanismos atuais de normalização e correspondência textual"
 * literally true: this is not a new matching algorithm, it is the existing
 * one applied to one more (tiny, local) source.
 */
function matchingCommonCatalogCandidates(text: string): FoodLogEntry<Timestamp>[] {
  const { anchorTerms, refineWords } = buildFoodLogSearchPlan(text);
  if (anchorTerms.length === 0) return [];
  const anchorSet = new Set(anchorTerms);
  return getCommonFoodLogCatalog()
    .filter((entry) => entry.searchPrefixes.some((prefix) => anchorSet.has(prefix)) && matchesRefineWords(entry, refineWords))
    .map(toSearchCandidate);
}

/**
 * Etapa 7 (F-04) — only promotable once genuinely observed (never
 * fabricated): `sourceType`/`sourceId`/`sourceName` (known only once this
 * `foodId` has actually been resolved through a real `FoodLogEntry` at
 * search-selection time) AND `nutritionPer100g` (required for display —
 * never defaulted to zero/guessed, per the round brief). A name-only
 * record (reconciliation-seeded, never yet selected through search)
 * returns `null` here — it still gets the pre-existing frecency ranking
 * boost whenever it's already present in the combined pool, just not a
 * brand-new injected candidate. `locale`/`provenance`/`catalogVersion`/
 * `searchSourcePriority`/`createdAt`/`updatedAt`/the `'other'` category
 * fallback are the SAME kind of inert placeholder `toSearchCandidate`
 * above already uses — never read by ranking/dedup/display, only present
 * to satisfy the shared `FoodLogEntry` type.
 */
function toHistoricalSearchCandidate(record: FoodUsageMetadataRecord): FoodLogEntry<Timestamp> | null {
  if (!record.sourceType || !record.sourceId || !record.sourceName || !record.nutritionPer100g) return null;
  return {
    id: record.foodId,
    source: { type: record.sourceType, sourceId: record.sourceId, sourceName: record.sourceName },
    name: record.name,
    aliases: record.aliases ?? [],
    brand: record.brandName ? { name: record.brandName } : null,
    locale: 'pt-BR',
    category: (record.category as NutritionFoodCategory | undefined) ?? 'other',
    nutritionPer100g: record.nutritionPer100g,
    status: 'active',
    provenance: { license: 'internal', attributionRequired: false },
    catalogVersion: 'historical-v1',
    searchPrefixes: [],
    searchSourcePriority: 1,
    createdAt: null as unknown as Timestamp,
    updatedAt: null as unknown as Timestamp,
  };
}

function nameTokens(value: string): string[] {
  return normalizeSearchText(value).split(' ').filter(Boolean);
}

/**
 * Etapa 7 (F-04) — matches directly against the candidate's own
 * name/alias TOKENS (via the same `normalizeSearchText`/`expandSynonyms`
 * machinery `buildFoodLogSearchPlan`/`rank.ts` already use), rather than a
 * precomputed `searchPrefixes` array like the static catalog has — a
 * historical record never has one (never fabricated — see the dictionary's
 * doc comment), so this reuses the EXISTING normalization/matching
 * mechanism applied directly to the text that is actually known, instead
 * of inventing a parallel one. `matchesRefineWords` (same function the
 * static catalog and `searchFoodLogCatalog` itself already use) refines
 * exactly as it does for any other `{name, aliases}` candidate.
 */
function matchingHistoricalCandidates(
  text: string, metadataByFoodId: ReadonlyMap<string, FoodUsageMetadataRecord>,
): FoodLogEntry<Timestamp>[] {
  const { anchorTerms, refineWords } = buildFoodLogSearchPlan(text);
  if (anchorTerms.length === 0) return [];
  const anchorSet = new Set(anchorTerms);
  const results: FoodLogEntry<Timestamp>[] = [];
  for (const record of metadataByFoodId.values()) {
    const candidate = toHistoricalSearchCandidate(record);
    if (!candidate) continue;
    const tokens = new Set([...nameTokens(candidate.name), ...candidate.aliases.flatMap(nameTokens)]);
    if (![...anchorSet].some((term) => tokens.has(term))) continue;
    if (!matchesRefineWords(candidate, refineWords)) continue;
    results.push(candidate);
  }
  return results;
}

function identityOf<TTimestamp>(food: FoodLogEntry<TTimestamp>): string {
  return `${food.source.type}:${food.source.sourceId}`;
}

export interface PersonalizedSearchProviderOptions {
  /** The existing local+FatSecret federated provider — called unmodified; its decision/output is never second-guessed, only augmented afterward. */
  baseProvider: FoodSearchProvider<Timestamp>;
}

/**
 * Wraps `baseProvider` (today, the federated local+FatSecret provider) with
 * local candidate augmentation and the final personalized ranking pass.
 * Only the FIRST page (`!options.cursor`) is ever augmented — "load more"
 * always just forwards `baseProvider`'s own next page untouched (Etapa 5
 * round brief §7: candidatos locais só na primeira página; cursor derivado
 * exclusivamente dos documentos remotos).
 *
 * Deliberately does NOT re-slice the combined, re-ranked list down to
 * `pageSize` — a remote candidate that `baseProvider` already decided to
 * show is never bumped off the page by a newly-injected local candidate;
 * the page may end up very slightly longer than `pageSize` when local
 * matches exist. This is the simplest strategy that satisfies "não
 * descarte silenciosamente candidatos remotos... enquanto avança o
 * cursor" — the alternative (re-slicing) would have silently hidden an
 * already-decided remote result instead.
 */
export function createPersonalizedFoodLogSearchProvider(
  options: PersonalizedSearchProviderOptions,
): FoodSearchProvider<Timestamp> {
  const { baseProvider } = options;
  return {
    providerName: 'personalized',
    async search(text, searchOptions): Promise<FoodSearchResult<Timestamp>> {
      const base = await baseProvider.search(text, searchOptions);
      if (searchOptions?.cursor) return base;
      const localCandidates = matchingCommonCatalogCandidates(text);
      const historicalCandidates = searchOptions?.historicalFoodMetadata
        ? matchingHistoricalCandidates(text, searchOptions.historicalFoodMetadata) : [];
      const injected = [...localCandidates, ...historicalCandidates];
      if (injected.length === 0) {
        // Still worth re-ranking: frecency/commonPriorities may reorder the
        // remote-only pool even with nothing new to inject.
        const ranked = rankFoodLogResults(base.foods, text, buildRankContext(searchOptions));
        return { foods: ranked, nextCursor: base.nextCursor };
      }
      // `base.foods` FIRST — a duplicate identity keeps the fresher remote/
      // FatSecret document, never the static catalog/historical snapshot
      // (round brief §5/§3.7: "sem substituir informações recentes do
      // catálogo por... dados estáticos/históricos antigos").
      const combined = dedupeFoodLogSearchResults([...base.foods, ...injected]);
      const ranked = rankFoodLogResults(combined, text, buildRankContext(searchOptions));
      // F-01 — anything that survived dedup but ISN'T one of `base.foods`'
      // own identities only exists in this result because it was INJECTED
      // (static catalog or historical) — never a fresh/cached remote read
      // from this exact call, so it must be revalidated before selection.
      const baseIdentities = new Set(base.foods.map(identityOf));
      const needsRevalidationIds = new Set(
        combined.filter((food) => !baseIdentities.has(identityOf(food))).map((food) => food.id),
      );
      return { foods: ranked, nextCursor: base.nextCursor, needsRevalidationIds };
    },
  };
}

function buildRankContext(searchOptions: FoodSearchProviderOptions | undefined) {
  return {
    favoriteIds: searchOptions?.favoriteIds,
    recentIds: searchOptions?.recentIds,
    frecencyScores: searchOptions?.frecencyScores,
    commonPriorities: searchOptions?.commonPriorities,
  };
}
