import { normalizeSearchText } from '../catalog/normalize';

/**
 * Etapa 8 — "melhorar a consistência da busca por múltiplas palavras... e
 * acentuação." Replaces the previous `name.toLocaleLowerCase('pt-BR').
 * includes(needle)` custom-food/recipe match (FoodSearchScreen), which had
 * neither: it required the WHOLE trimmed query to appear as one literal
 * substring (so "frango grelhado" never matched "Peito de frango,
 * grelhado" — wrong word order/extra words in between — and never
 * accent-folded either side, so "pera" never matched "Pêra"). Every
 * meaningful query word (order-independent) must appear somewhere in the
 * normalized name — same "every token present" principle the logging
 * catalog's `matchesRefineWords`/`rankFoodLogResults` already apply, kept
 * intentionally simpler here (no synonyms/tiers) since custom
 * foods/recipes are a small, already-fully-loaded personal list, not a
 * large shared catalog.
 */
export function matchesAllQueryWords(name: string, query: string): boolean {
  if (query.trim().length === 0) return false;
  const words = normalizeSearchText(query).split(' ').filter(Boolean);
  if (words.length === 0) return false;
  const haystack = normalizeSearchText(name);
  return words.every((word) => haystack.includes(word));
}

/**
 * Favorite-first STABLE partition — never a full re-sort. Textual
 * relevance (the order `items` already arrives in) stays the primary
 * signal; this only breaks ties by moving favorites ahead of
 * non-favorites while preserving each group's relative order, mirroring
 * how `rankFoodLogResults`' `personalRank` only tie-breaks within a tier,
 * never overriding it.
 */
export function sortFavoritesFirst<T>(items: readonly T[], isFavorite: (item: T) => boolean): T[] {
  return [...items].sort((a, b) => Number(isFavorite(b)) - Number(isFavorite(a)));
}
