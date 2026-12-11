import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../lib/firebase', () => ({ db: {} }));

const { listAllCustomFoods, listAllRecipes } = vi.hoisted(() => ({ listAllCustomFoods: vi.fn(), listAllRecipes: vi.fn() }));
vi.mock('../nutritionFoods', () => ({ listAllCustomFoods }));
vi.mock('../nutritionRecipes', () => ({ listAllRecipes }));

// eslint-disable-next-line import/first
import {
  clearAllNutritionOwnItemsCachesForTests, getAllCustomFoodsCached, getAllRecipesCached,
  invalidateCustomFoodsCache, invalidateRecipesCache,
} from '../nutritionOwnItemsCache';

/**
 * Etapa 9 (pendência #6) — proves the cache actually changes WHEN the cost
 * is paid (once per uid, not once per screen open) without ever returning
 * stale data once a write invalidates it. The completeness guarantee
 * itself (full pagination, never truncated) is `listAllCustomFoods`'s own
 * responsibility and already covered by
 * `nutritionLibraryPagination.integration.test.ts` — this suite only
 * covers the caching/invalidation layer added on top of it.
 */
describe('nutritionOwnItemsCache', () => {
  beforeEach(() => {
    clearAllNutritionOwnItemsCachesForTests();
    listAllCustomFoods.mockReset().mockResolvedValue([{ id: 'custom_1' }]);
    listAllRecipes.mockReset().mockResolvedValue([{ id: 'recipe_1' }]);
  });
  afterEach(() => vi.clearAllMocks());

  it('reuses the cached result across repeated opens instead of re-reading every time', async () => {
    await getAllCustomFoodsCached('uid-1');
    await getAllCustomFoodsCached('uid-1');
    await getAllCustomFoodsCached('uid-1');
    expect(listAllCustomFoods).toHaveBeenCalledTimes(1);
  });

  it('coalesces concurrent requests for the same uid into a single read', async () => {
    const [a, b] = await Promise.all([getAllCustomFoodsCached('uid-1'), getAllCustomFoodsCached('uid-1')]);
    expect(a).toEqual(b);
    expect(listAllCustomFoods).toHaveBeenCalledTimes(1);
  });

  it('keeps each uid independently cached', async () => {
    await getAllCustomFoodsCached('uid-1');
    await getAllCustomFoodsCached('uid-2');
    expect(listAllCustomFoods).toHaveBeenCalledTimes(2);
  });

  it('never serves stale data after an explicit invalidation (create/update/delete)', async () => {
    await getAllCustomFoodsCached('uid-1');
    listAllCustomFoods.mockResolvedValue([{ id: 'custom_1' }, { id: 'custom_2' }]);
    invalidateCustomFoodsCache('uid-1');
    const next = await getAllCustomFoodsCached('uid-1');
    expect(listAllCustomFoods).toHaveBeenCalledTimes(2);
    expect(next).toHaveLength(2);
  });

  it('recipes cache behaves the same as the foods cache, independently', async () => {
    await getAllRecipesCached('uid-1');
    await getAllRecipesCached('uid-1');
    expect(listAllRecipes).toHaveBeenCalledTimes(1);
    invalidateRecipesCache('uid-1');
    await getAllRecipesCached('uid-1');
    expect(listAllRecipes).toHaveBeenCalledTimes(2);
    expect(listAllCustomFoods).not.toHaveBeenCalled();
  });

  it('a failed read is never cached — the next call retries instead of repeating the failure forever', async () => {
    listAllCustomFoods.mockRejectedValueOnce(new Error('offline'));
    await expect(getAllCustomFoodsCached('uid-1')).rejects.toThrow('offline');
    listAllCustomFoods.mockResolvedValueOnce([{ id: 'custom_1' }]);
    await expect(getAllCustomFoodsCached('uid-1')).resolves.toEqual([{ id: 'custom_1' }]);
    expect(listAllCustomFoods).toHaveBeenCalledTimes(2);
  });
});
