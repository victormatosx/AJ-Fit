import { normalizeSearchText } from './normalize';
import { expandSynonyms } from '../foodLog/aliases';

/** Minimal shape — satisfied by `NutritionFood` (the generation catalog this ranks). */
export interface CatalogRankable { name: string; aliases: readonly string[] }

function tokensOf(value: string): string[] {
  return normalizeSearchText(value).split(' ').filter(Boolean);
}

const STOPWORDS = new Set(['de', 'da', 'do', 'das', 'dos', 'com', 'sem', 'e', 'a', 'o', 'em']);

/**
 * Etapa 8 — "avaliar o reaproveitamento da lógica lexical do catálogo
 * logging no catálogo generation". A trimmed-down version of
 * `rankFoodLogResults` (`nutrition/foodLog/rank.ts`) — same
 * normalize/synonym-aware tier ladder, minus the two tiers that don't
 * apply to this catalog (`brand` is a food-log-only concept; there is no
 * per-result "source priority" equivalent here). Deliberately does NOT
 * touch `generationStatus`/eligibility — this only reorders whatever
 * `searchNutritionCatalog` already filtered to `approved`, never widens
 * or narrows that set, and diet-generation rules (`nutrition/generation/`)
 * never read result ORDER, only the approved set itself — so this has no
 * effect on diet-generation eligibility.
 */
export function rankNutritionCatalogResults<T extends CatalogRankable>(entries: readonly T[], query_: string): T[] {
  const normalizedQuery = normalizeSearchText(query_);
  const needleVariants = expandSynonyms(normalizedQuery);
  const queryTokens = normalizedQuery.split(' ').filter((token) => token.length >= 2 && !STOPWORDS.has(token));
  const tier = (food: T): number => {
    const name = normalizeSearchText(food.name);
    const aliasNorms = food.aliases.map((alias) => normalizeSearchText(alias));
    if (needleVariants.includes(name)) return 0;
    if (aliasNorms.some((alias) => needleVariants.includes(alias))) return 1;
    const nameTokens = tokensOf(food.name);
    const aliasTokens = aliasNorms.flatMap((alias) => alias.split(' '));
    if (needleVariants.some((needle) => nameTokens[0] === needle)) return 2;
    if (queryTokens.length > 0 && queryTokens.every((token) => expandSynonyms(token).some((variant) => nameTokens.includes(variant)))) return 3;
    const allTokens = [...nameTokens, ...aliasTokens];
    if (queryTokens.length > 0 && queryTokens.every((token) => expandSynonyms(token).some((variant) => allTokens.includes(variant)))) return 4;
    if (needleVariants.some((needle) => nameTokens.includes(needle) || aliasTokens.includes(needle))) return 5;
    if (needleVariants.some((needle) => name.startsWith(needle))) return 6;
    if (needleVariants.some((needle) => name.includes(needle) || aliasNorms.some((alias) => alias.includes(needle)))) return 7;
    return 8;
  };
  return [...entries].sort((a, b) => {
    const tierDiff = tier(a) - tier(b);
    if (tierDiff !== 0) return tierDiff;
    return a.name.localeCompare(b.name, 'pt-BR');
  });
}
