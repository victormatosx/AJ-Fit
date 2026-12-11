import type { Timestamp } from 'firebase/firestore';
import type { NutritionCustomFood, NutritionRecipe } from '../types/nutrition';
import { listAllCustomFoods } from './nutritionFoods';
import { listAllRecipes } from './nutritionRecipes';
import { InvalidatableCache } from './nutritionCacheUtils';

/**
 * Etapa 9 (pendência #6 — "carregamento excessivo de alimentos e receitas
 * próprios"). `FoodSearchScreen`/`CreateRecipeScreen` need the user's FULL
 * custom-food/recipe list for local matching (`matchesAllQueryWords`) —
 * etapa 8 deliberately keeps that completeness (a client-truncated list
 * would silently drop real matches, the exact bug etapa 8 itself fixed).
 * The actual excess was never the SIZE of one read, it was paying it again
 * on every single screen open — adding breakfast, lunch and dinner in the
 * same session opened this picker 3+ times, each one re-paginating the
 * entire collection from zero.
 *
 * This cache changes WHEN the cost is paid, never WHAT is read: the first
 * open in a session (or after the TTL expires) still pages through
 * everything, exactly as `listAllCustomFoods`/`listAllRecipes` always did;
 * every subsequent open within the TTL reuses that in-memory result at
 * zero additional document reads. Built on `InvalidatableCache` (etapa 10)
 * — a concurrent "load custom foods" + "also load recipes" from two
 * mounted screens at once is coalesced, never a duplicate request, and a
 * fetch already in flight when a write invalidates the cache never
 * repopulates it with the now-stale result.
 *
 * Invalidated explicitly (never relies on the TTL alone) by every write
 * path that can change the set: create/update/delete in `nutritionFoods.ts`
 * and `nutritionRecipes.ts` call the matching `invalidate*` below, so a
 * food created or deleted in the Library is never missing/stale the next
 * time the picker opens, even seconds later — ON THE SAME DEVICE/PROCESS.
 *
 * **Consistência eventual entre dispositivos (documentado explicitamente,
 * etapa 10)**: este cache vive em memória, por processo JS — nunca é
 * compartilhado pela rede. Um alimento criado no celular NÃO invalida o
 * cache já carregado no tablet da mesma conta; o tablet só verá o dado
 * novo quando seu próprio TTL (`DEFAULT_TTL_MS` em `nutritionCacheUtils.ts`,
 * 5 minutos) expirar, ou quando ele mesmo escrever algo (o que invalida só
 * o SEU PRÓPRIO cache local). Isso é uma inconsistência eventual aceitável
 * — no máximo 5 minutos de atraso para ver uma mudança feita em outro
 * dispositivo — não um bug; não há (nem é necessário haver) nenhum canal
 * de invalidação push entre dispositivos para este cache client-side.
 */
const foodsCache = new InvalidatableCache<NutritionCustomFood<Timestamp>[]>();

export async function getAllCustomFoodsCached(uid: string): Promise<NutritionCustomFood<Timestamp>[]> {
  return foodsCache.get(uid, () => listAllCustomFoods(uid));
}

export function invalidateCustomFoodsCache(uid: string): void {
  foodsCache.invalidate(uid);
}

const recipesCache = new InvalidatableCache<NutritionRecipe<Timestamp>[]>();

export async function getAllRecipesCached(uid: string): Promise<NutritionRecipe<Timestamp>[]> {
  return recipesCache.get(uid, () => listAllRecipes(uid));
}

export function invalidateRecipesCache(uid: string): void {
  recipesCache.invalidate(uid);
}

/** Etapa 10 (B3.3) — called on sign-out so a shared device never keeps a signed-out user's lists in memory. */
export function clearNutritionOwnItemsCache(): void {
  foodsCache.clear();
  recipesCache.clear();
}

/** Test-only escape hatch — production code never needs to wipe every user's cache at once. */
export function clearAllNutritionOwnItemsCachesForTests(): void {
  clearNutritionOwnItemsCache();
}
