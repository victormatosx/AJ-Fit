import { describe, expect, it } from 'vitest';
import { matchesAllQueryWords, sortFavoritesFirst } from '../searchMatch';

describe('matchesAllQueryWords — etapa 8', () => {
  it('matches a single word regardless of accent/case', () => {
    expect(matchesAllQueryWords('Pêra', 'pera')).toBe(true);
    expect(matchesAllQueryWords('Pêra', 'PERA')).toBe(true);
  });

  it('matches multi-word queries regardless of word order or extra words in between', () => {
    expect(matchesAllQueryWords('Peito de frango, grelhado', 'frango grelhado')).toBe(true);
    expect(matchesAllQueryWords('Peito de frango, grelhado', 'grelhado frango')).toBe(true);
  });

  it('requires every query word to be present — a partial match fails', () => {
    expect(matchesAllQueryWords('Frango grelhado', 'frango assado')).toBe(false);
  });

  it('an empty/whitespace-only query never matches anything', () => {
    expect(matchesAllQueryWords('Frango', '   ')).toBe(false);
    expect(matchesAllQueryWords('Frango', '')).toBe(false);
  });
});

describe('sortFavoritesFirst — etapa 8 (stable tie-break, never a full re-sort)', () => {
  it('moves favorites ahead while preserving each group\'s relative (textual-relevance) order', () => {
    const items = [{ id: 'a' }, { id: 'b', fav: true }, { id: 'c' }, { id: 'd', fav: true }];
    const sorted = sortFavoritesFirst(items, (item) => Boolean(item.fav));
    expect(sorted.map((item) => item.id)).toEqual(['b', 'd', 'a', 'c']);
  });

  it('is a no-op when nothing is favorited', () => {
    const items = [{ id: 'a' }, { id: 'b' }];
    expect(sortFavoritesFirst(items, () => false).map((item) => item.id)).toEqual(['a', 'b']);
  });
});
