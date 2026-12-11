import { describe, expect, it, vi } from 'vitest';

const { mockedLoadCustomFood } = vi.hoisted(() => ({
  mockedLoadCustomFood: vi.fn(async (_uid: string, id: string) => (id === 'custom_shared'
    ? { id, nutritionPer100g: { kcal: 100, proteinG: 1, carbsG: 1, fatG: 1, fiberG: null } } : null)),
}));

vi.mock('../../lib/firebase', () => ({ db: {} }));
vi.mock('../nutritionFoods', () => ({
  loadCatalogFood: vi.fn(async () => null),
  loadCustomFood: mockedLoadCustomFood,
}));
vi.mock('../foodLogCatalog', () => ({
  loadFoodLogEntry: vi.fn(async (id: string) => id === 'flc_off_whey'
    ? { id, nutritionPer100g: { kcal: 400, proteinG: 80, carbsG: 8, fatG: 4, fiberG: null } } : null),
}));

import { resolveRecipeFoodValues, resolveRecipeFoodValuesBatch } from '../nutritionRecipes';

describe('recipe food-log catalog compatibility', () => {
  it('resolves an flc_ ingredient from the broad logging catalog', async () => {
    const values = await resolveRecipeFoodValues('uid', { ingredients: [{ foodId: 'flc_off_whey', grams: 30 }] });
    expect(values.get('flc_off_whey')).toEqual({ kcal: 400, proteinG: 80, carbsG: 8, fatG: 4, fiberG: null });
  });

  it('keeps missing catalog entries unresolved so recipe calculation fails safely instead of inventing macros', async () => {
    const values = await resolveRecipeFoodValues('uid', { ingredients: [{ foodId: 'flc_off_missing', grams: 30 }] });
    expect(values.has('flc_off_missing')).toBe(false);
  });
});

/** Etapa 10 (auditoria final, Bloco 3) — the batched resolver the Biblioteca's Receitas tab uses to dedupe ingredient reads across a whole page. */
describe('resolveRecipeFoodValuesBatch', () => {
  it('reads a shared ingredient exactly ONCE across multiple recipes that both reference it', async () => {
    mockedLoadCustomFood.mockClear();
    const recipeA = { ingredients: [{ foodId: 'custom_shared', grams: 100 }] };
    const recipeB = { ingredients: [{ foodId: 'custom_shared', grams: 50 }] };
    const values = await resolveRecipeFoodValuesBatch('uid', [recipeA, recipeB]);
    expect(values.get('custom_shared')).toEqual({ kcal: 100, proteinG: 1, carbsG: 1, fatG: 1, fiberG: null });
    expect(mockedLoadCustomFood).toHaveBeenCalledOnce();
  });

  it('isolates a per-id failure — an unknown namespace in ONE recipe never affects resolution of another recipe in the same batch', async () => {
    mockedLoadCustomFood.mockClear();
    const broken = { ingredients: [{ foodId: 'weird_namespace', grams: 10 }] };
    const ok = { ingredients: [{ foodId: 'custom_shared', grams: 100 }] };
    const values = await resolveRecipeFoodValuesBatch('uid', [broken, ok]);
    expect(values.has('weird_namespace')).toBe(false);
    expect(values.get('custom_shared')).toEqual({ kcal: 100, proteinG: 1, carbsG: 1, fatG: 1, fiberG: null });
  });
});
