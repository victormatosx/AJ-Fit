import { describe, expect, it } from 'vitest';
import { rankNutritionCatalogResults } from '../rank';

function food(id: string, name: string, aliases: string[] = []) {
  return { id, name, aliases };
}

describe('rankNutritionCatalogResults — etapa 8 (generation catalog reuses the logging catalog lexical tiers)', () => {
  it('ranks an exact normalized match before a prefix match before a contains match', () => {
    const exact = food('a', 'Frango');
    const prefix = food('b', 'Frango grelhado');
    const contains = food('c', 'Peito de frango');
    const ranked = rankNutritionCatalogResults([contains, prefix, exact], 'frango');
    expect(ranked.map((item) => item.id)).toEqual(['a', 'b', 'c']);
  });

  it('is accent-insensitive on both the query and the stored name', () => {
    const item = food('a', 'Muçarela');
    expect(rankNutritionCatalogResults([item], 'mucarela')[0].id).toBe('a');
    expect(rankNutritionCatalogResults([item], 'MUÇARELA')[0].id).toBe('a');
  });

  it('is synonym-aware, same groups the logging catalog already uses', () => {
    const item = food('a', 'Muçarela');
    expect(rankNutritionCatalogResults([item], 'mussarela')[0].id).toBe('a');
  });

  it('matches via alias before falling back to a generic contains match', () => {
    const aliasMatch = food('a', 'Mandioca', ['Aipim']);
    const containsMatch = food('b', 'Farofa de aipim');
    const ranked = rankNutritionCatalogResults([containsMatch, aliasMatch], 'aipim');
    expect(ranked.map((item) => item.id)).toEqual(['a', 'b']);
  });

  it('a multi-word query matches regardless of word order (every meaningful token present in the name)', () => {
    const item = food('a', 'Peito de frango, grelhado');
    expect(rankNutritionCatalogResults([item], 'frango grelhado')[0].id).toBe('a');
    expect(rankNutritionCatalogResults([item], 'grelhado frango')[0].id).toBe('a');
  });

  it('falls back to alphabetical (pt-BR) at an equal tier', () => {
    const b = food('b', 'Banana');
    const a = food('a', 'Abacate');
    const ranked = rankNutritionCatalogResults([b, a], 'xyz-does-not-match-anything');
    expect(ranked.map((item) => item.id)).toEqual(['a', 'b']);
  });
});
