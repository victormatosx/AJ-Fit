import { describe, expect, it } from 'vitest';
import {
  filterLibraryFoods, filterLibraryRecipes, librarySourceLoading, mergeLibraryFoods, mergeLibraryRecipes, searchByName, searchLibraryMeals,
} from '../libraryModel';
import type { NutritionFavoriteMealOption } from '../../../types/nutrition';

const n = (kcal: number) => ({ kcal, proteinG: 1, carbsG: 1, fatG: 1, fiberG: 1 });

describe('mergeLibraryFoods — de-duplication (etapa 5: "não exibir itens duplicados")', () => {
  it('a custom food that is ALSO favorited appears exactly once, with both flags set', () => {
    const mine = [{ id: 'custom_a', name: 'Bolo caseiro', nutritionPer100g: n(300) }];
    const favorites = [{ foodId: 'custom_a', name: 'Bolo caseiro', nutritionPer100g: n(300), origin: 'custom' as const, available: true }];
    const result = mergeLibraryFoods(mine, new Set(['custom_a']), favorites);
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ foodId: 'custom_a', isMine: true, isFavorite: true, available: true });
  });

  it('a custom food NOT favorited keeps isFavorite: false', () => {
    const mine = [{ id: 'custom_b', name: 'Vitamina', nutritionPer100g: n(150) }];
    const result = mergeLibraryFoods(mine, new Set(), []);
    expect(result).toEqual([{ foodId: 'custom_b', name: 'Vitamina', nutritionPer100g: n(150), origin: 'custom', isMine: true, isFavorite: false, available: true }]);
  });

  it('a favorited CATALOG food (never owned) appears with isMine: false', () => {
    const favorites = [{ foodId: 'nf_rice', name: 'Arroz', nutritionPer100g: n(130), origin: 'catalog' as const, available: true }];
    const result = mergeLibraryFoods([], new Set(['nf_rice']), favorites);
    expect(result).toEqual([{ foodId: 'nf_rice', name: 'Arroz', nutritionPer100g: n(130), origin: 'catalog', isMine: false, isFavorite: true, available: true }]);
  });

  it('a favorited food_log food that became unavailable stays listed, unresolved', () => {
    const favorites = [{ foodId: 'flc_x', name: '', nutritionPer100g: null, origin: 'food_log' as const, available: false }];
    const result = mergeLibraryFoods([], new Set(['flc_x']), favorites);
    expect(result[0]).toMatchObject({ foodId: 'flc_x', isMine: false, isFavorite: true, available: false, nutritionPer100g: null });
  });

  it('"mine" is authoritative and overrides a stale/partial favorites-resolved entry for the same id', () => {
    const mine = [{ id: 'custom_c', name: 'Receita atualizada', nutritionPer100g: n(200) }];
    // Simulates a favorites resolution that ran before the food was last edited.
    const favorites = [{ foodId: 'custom_c', name: 'Receita antiga', nutritionPer100g: n(999), origin: 'custom' as const, available: true }];
    const result = mergeLibraryFoods(mine, new Set(['custom_c']), favorites);
    expect(result).toHaveLength(1);
    expect(result[0].name).toBe('Receita atualizada');
    expect(result[0].nutritionPer100g).toEqual(n(200));
  });

  it('three independent foods never collapse into fewer than three', () => {
    const mine = [{ id: 'custom_a', name: 'A', nutritionPer100g: n(1) }, { id: 'custom_b', name: 'B', nutritionPer100g: n(2) }];
    const favorites = [{ foodId: 'nf_c', name: 'C', nutritionPer100g: n(3), origin: 'catalog' as const, available: true }];
    expect(mergeLibraryFoods(mine, new Set(), favorites)).toHaveLength(3);
  });
});

describe('mergeLibraryRecipes — same de-dup contract, recipes are always "mine"', () => {
  it('a recipe present in both "mine" and favorites appears once, "mine" breakdown wins', () => {
    const mine = [{ recipeId: 'recipe_a', name: 'Sopa', breakdown: { total: n(400) } as never }];
    const favorites = [{ recipeId: 'recipe_a', name: 'Sopa', breakdown: { total: n(999) } as never }];
    const result = mergeLibraryRecipes(mine, new Set(['recipe_a']), favorites);
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ recipeId: 'recipe_a', isFavorite: true });
    expect(result[0].breakdown).toEqual({ total: n(400) });
  });

  it('a favorited recipe not yet paginated into "mine" still appears, resolved from the favorites side', () => {
    const favorites = [{ recipeId: 'recipe_b', name: 'Receita paginação', breakdown: { total: n(250) } as never }];
    const result = mergeLibraryRecipes([], new Set(['recipe_b']), favorites);
    expect(result).toEqual([{ recipeId: 'recipe_b', name: 'Receita paginação', breakdown: { total: n(250) }, isFavorite: true }]);
  });

  it('a non-favorited owned recipe has isFavorite: false', () => {
    const mine = [{ recipeId: 'recipe_c', name: 'Caldo', breakdown: { total: n(100) } as never }];
    const result = mergeLibraryRecipes(mine, new Set(), []);
    expect(result[0].isFavorite).toBe(false);
  });
});

describe('filterLibraryFoods', () => {
  const items = [
    { foodId: 'custom_a', name: 'A', nutritionPer100g: n(1), origin: 'custom' as const, isMine: true, isFavorite: true, available: true },
    { foodId: 'custom_b', name: 'B', nutritionPer100g: n(2), origin: 'custom' as const, isMine: true, isFavorite: false, available: true },
    { foodId: 'nf_c', name: 'C', nutritionPer100g: n(3), origin: 'catalog' as const, isMine: false, isFavorite: true, available: true },
  ];
  it('"all" returns everything unchanged', () => expect(filterLibraryFoods(items, 'all')).toHaveLength(3));
  it('"mine" returns only owned foods', () => expect(filterLibraryFoods(items, 'mine').map((i) => i.foodId)).toEqual(['custom_a', 'custom_b']));
  it('"favorites" returns only favorited foods, including a non-owned one', () => expect(filterLibraryFoods(items, 'favorites').map((i) => i.foodId)).toEqual(['custom_a', 'nf_c']));
});

describe('filterLibraryRecipes', () => {
  const items = [
    { recipeId: 'recipe_a', name: 'A', breakdown: null, isFavorite: true },
    { recipeId: 'recipe_b', name: 'B', breakdown: null, isFavorite: false },
  ];
  it('"all" and "mine" are identical — every recipe is inherently owned', () => {
    expect(filterLibraryRecipes(items, 'all')).toEqual(filterLibraryRecipes(items, 'mine'));
    expect(filterLibraryRecipes(items, 'mine')).toHaveLength(2);
  });
  it('"favorites" narrows to favorited recipes only', () => {
    expect(filterLibraryRecipes(items, 'favorites').map((i) => i.recipeId)).toEqual(['recipe_a']);
  });
});

describe('searchByName', () => {
  const items = [{ name: 'Arroz branco' }, { name: 'Feijão preto' }, { name: 'Bolo de cenoura' }];
  it('matches a substring case/locale-insensitively', () => {
    expect(searchByName(items, 'arroz').map((i) => i.name)).toEqual(['Arroz branco']);
    expect(searchByName(items, 'BOLO').map((i) => i.name)).toEqual(['Bolo de cenoura']);
  });
  it('an empty/whitespace query returns everything, unfiltered', () => {
    expect(searchByName(items, '')).toHaveLength(3);
    expect(searchByName(items, '   ')).toHaveLength(3);
  });
  it('no match returns an empty array', () => expect(searchByName(items, 'xyz')).toEqual([]));
});

describe('searchLibraryMeals', () => {
  const slotLabel = (slot: string) => ({ lunch: 'Almoço', dinner: 'Jantar' })[slot] ?? slot;
  const favorites: NutritionFavoriteMealOption<unknown>[] = [
    { id: 'fav1', source: 'plan', slot: 'lunch' as never, foods: [{ name: 'Arroz' } as never, { name: 'Feijão' } as never], totals: n(500) as never, createdAt: null },
    { id: 'fav2', source: 'plan', slot: 'dinner' as never, foods: [{ name: 'Sopa' } as never], totals: n(300) as never, createdAt: null },
  ];
  it('matches by the slot label', () => {
    expect(searchLibraryMeals(favorites, 'almoço', slotLabel).map((f) => f.id)).toEqual(['fav1']);
  });
  it('matches by any food name inside the favorite', () => {
    expect(searchLibraryMeals(favorites, 'feijão', slotLabel).map((f) => f.id)).toEqual(['fav1']);
    expect(searchLibraryMeals(favorites, 'sopa', slotLabel).map((f) => f.id)).toEqual(['fav2']);
  });
  it('empty query returns every favorite unfiltered', () => {
    expect(searchLibraryMeals(favorites, '', slotLabel)).toHaveLength(2);
  });
});

describe('librarySourceLoading (Etapa 3 — confirmed "empty" flash on every open)', () => {
  it('is true on the very first render, before the fetch-triggering effect has even run (loaded=false, error=false, nothing loaded yet) — the exact confirmed bug', () => {
    expect(librarySourceLoading({ loaded: false, error: false, itemCount: 0 })).toBe(true);
  });
  it('stays true while a fetch is genuinely in flight (same loaded=false/error=false shape, whatever triggered it)', () => {
    expect(librarySourceLoading({ loaded: false, error: false, itemCount: 0 })).toBe(true);
  });
  it('is false once resolved, even with zero items — a genuinely empty result is not a loading state', () => {
    expect(librarySourceLoading({ loaded: true, error: false, itemCount: 0 })).toBe(false);
  });
  it('is false once resolved with items', () => {
    expect(librarySourceLoading({ loaded: true, error: false, itemCount: 3 })).toBe(false);
  });
  it('is false on a terminal error, even though nothing ever loaded — must fall through to the error state, not loading forever', () => {
    expect(librarySourceLoading({ loaded: false, error: true, itemCount: 0 })).toBe(false);
  });
  it('is false whenever items are already present, regardless of loaded/error (retained content during a retry attempt stays visible, not reverted to a spinner)', () => {
    expect(librarySourceLoading({ loaded: false, error: false, itemCount: 2 })).toBe(false);
    expect(librarySourceLoading({ loaded: false, error: true, itemCount: 2 })).toBe(false);
  });
});
