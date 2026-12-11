import { isCatalogLinkedOption } from '../nutrition/catalog/binding';
import {
  collection, deleteDoc, doc, getDoc, getDocs, limit, orderBy, query,
  runTransaction, serverTimestamp, setDoc, type Timestamp,
} from 'firebase/firestore';
import { db } from '../lib/firebase';
import type { NutritionFavoriteMealOption, NutritionFoodNutritionValues, NutritionPreferences } from '../types/nutrition';
import { loadCatalogFood, loadCustomFood } from './nutritionFoods';
import { loadFoodLogEntry } from './foodLogCatalog';
import { calculateStoredRecipeBreakdown, loadNutritionRecipe } from './nutritionRecipes';
import type { RecipeNutritionBreakdown } from '../nutrition/catalog/math';
import { InvalidatableCache } from './nutritionCacheUtils';

export type NutritionPreferencesDoc = NutritionPreferences<Timestamp>;
const MAX_FAVORITE_MEAL_OPTIONS = 10;
/**
 * Abuse/document-shape guard, not a product-facing "ten favorites" limit.
 * Kept in sync with Firestore Rules. Twenty total ids across foods + recipes
 * keeps full per-element validation below Firestore's expression budget.
 */
export const MAX_NUTRITION_FAVORITE_IDS = 20;

function prefsRef(uid: string) { return doc(db, 'users', uid, 'nutritionPreferences', 'current'); }
function favoritesRef(uid: string) { return collection(db, 'users', uid, 'nutritionFavoriteMealOptions'); }
function newFavoriteId() { return doc(collection(db, 'users')).id; }

export async function loadNutritionPreferences(uid: string): Promise<NutritionPreferencesDoc | null> {
  const [snap, favorites] = await Promise.all([
    getDoc(prefsRef(uid)),
    getDocs(query(favoritesRef(uid), orderBy('createdAt', 'desc'), limit(MAX_FAVORITE_MEAL_OPTIONS))),
  ]);
  if (!snap.exists() && favorites.empty) return null;
  const stored = snap.exists() ? snap.data() as NutritionPreferencesDoc : null;
  const persisted = favorites.docs
    .map((favorite) => favorite.data() as NutritionFavoriteMealOption<Timestamp>)
    .reverse();
  return {
    favoriteFoodIds: stored?.favoriteFoodIds ?? [],
    favoriteRecipeIds: stored?.favoriteRecipeIds ?? [],
    favoriteMealOptions: persisted.length > 0 ? persisted : stored?.favoriteMealOptions ?? [],
    updatedAt: stored?.updatedAt ?? persisted[persisted.length - 1]!.createdAt,
  };
}

/**
 * `favoriteFoodIds`/`favoriteRecipeIds` are two INDEPENDENT fields on the
 * same `nutritionPreferences/current` doc — a food is never a recipe, so
 * toggling one never reads or writes the other's array. On the very first
 * favorite ever (no doc yet), the full canonical shape (both arrays, one
 * empty) is created so the document never needs a later migration.
 */
async function toggleFavoriteId(
  uid: string, field: 'favoriteFoodIds' | 'favoriteRecipeIds', id: string,
): Promise<void> {
  if (id.length === 0 || id.length > 120) throw new Error('INVALID_NUTRITION_FAVORITE_ID');
  const ref = prefsRef(uid);
  await runTransaction(db, async (transaction) => {
    const snapshot = await transaction.get(ref);
    const existing = snapshot.exists() ? snapshot.data() as NutritionPreferencesDoc : null;
    const current = existing?.[field] ?? [];
    const next = current.includes(id) ? current.filter((item) => item !== id) : [...current, id];
    const favoriteFoodIds = field === 'favoriteFoodIds' ? next : existing?.favoriteFoodIds ?? [];
    const favoriteRecipeIds = field === 'favoriteRecipeIds' ? next : existing?.favoriteRecipeIds ?? [];
    if (favoriteFoodIds.length + favoriteRecipeIds.length > MAX_NUTRITION_FAVORITE_IDS) {
      throw new Error('NUTRITION_FAVORITES_LIMIT');
    }
    if (existing) {
      // Always normalize both independent arrays. This upgrades a legacy
      // food-only preferences document without ever mixing the namespaces.
      transaction.update(ref, { favoriteFoodIds, favoriteRecipeIds, updatedAt: serverTimestamp() });
    }
    else {
      transaction.set(ref, {
        favoriteFoodIds,
        favoriteRecipeIds,
        updatedAt: serverTimestamp(),
      });
    }
  });
}

export async function toggleFavoriteFoodId(uid: string, foodId: string): Promise<void> {
  await toggleFavoriteId(uid, 'favoriteFoodIds', foodId);
  invalidateFavoriteFoodsCache(uid);
}

export async function toggleFavoriteRecipeId(uid: string, recipeId: string): Promise<void> {
  await toggleFavoriteId(uid, 'favoriteRecipeIds', recipeId);
  invalidateFavoriteRecipesCache(uid);
}

export type NewFavoriteMealOption = Omit<NutritionFavoriteMealOption<unknown>, 'id' | 'createdAt'>;

/** Keeps at most `MAX_FAVORITE_MEAL_OPTIONS`, dropping the oldest when already full — a personal shortcut list, not a historical record. */
export async function addFavoriteMealOption(uid: string, favorite: NewFavoriteMealOption, optionId?: string): Promise<string> {
  if (favorite.foods.some(food => food.catalogBinding)) {
    if (!optionId || !isCatalogLinkedOption(favorite.foods)) throw new Error('DIARY_OPTION_NOT_LINKED');
    const [{ httpsCallable }, { functions }] = await Promise.all([import('firebase/functions'), import('../lib/firebaseFunctions')]);
    const result = await httpsCallable<unknown, { favoriteId: string }>(functions, 'favoriteCatalogMeal')({
      origin: favorite.source, documentId: favorite.source === 'plan' ? favorite.planId : favorite.alternativeId,
      optionId, slot: favorite.slot,
    });
    return result.data.favoriteId;
  }
  const id = newFavoriteId();
  await setDoc(doc(favoritesRef(uid), id), { ...favorite, id, createdAt: serverTimestamp() });
  const newest = await getDocs(query(favoritesRef(uid), orderBy('createdAt', 'desc'), limit(MAX_FAVORITE_MEAL_OPTIONS + 1)));
  await Promise.all(newest.docs.slice(MAX_FAVORITE_MEAL_OPTIONS).map((favoriteDoc) => deleteDoc(favoriteDoc.ref)));
  return id;
}

export async function removeFavoriteMealOption(uid: string, favoriteId: string): Promise<void> {
  await deleteDoc(doc(favoritesRef(uid), favoriteId));
}

export interface FavoriteFoodView {
  foodId: string; name: string; origin: 'catalog' | 'custom' | 'food_log';
  nutritionPer100g: NutritionFoodNutritionValues | null; available: boolean;
}

/**
 * Resolves `favoriteFoodIds` into display records straight from the
 * canonical catalog/custom-food/food-log-catalog documents — the id is the
 * only thing ever persisted as a favorite (round brief §6), so there is no
 * stored nutrition snapshot that could ever drift from the real food. A
 * A food that no longer resolves, or a logging item later marked
 * hidden/deprecated, remains removable in the UI but cannot be selected.
 * ID prefix dispatch (`custom_`/`flc_`/else)
 * mirrors `resolveRecipeFoodValues` in `nutritionRecipes.ts` — same
 * namespace convention, extended here for the Fase C2 food-log catalog.
 */
export async function loadFavoriteFoods(uid: string, foodIds: readonly string[]): Promise<FavoriteFoodView[]> {
  return Promise.all(foodIds.map(async (foodId): Promise<FavoriteFoodView> => {
    const origin: 'catalog' | 'custom' | 'food_log' = foodId.startsWith('custom_') ? 'custom'
      : foodId.startsWith('flc_') ? 'food_log' : 'catalog';
    const food = origin === 'custom' ? await loadCustomFood(uid, foodId)
      : origin === 'food_log' ? await loadFoodLogEntry(foodId) : await loadCatalogFood(foodId);
    if (!food) return { foodId, name: '', origin, nutritionPer100g: null, available: false };
    const available = origin !== 'food_log' || !('status' in food) || food.status === 'active';
    return { foodId, name: food.name, origin, nutritionPer100g: available ? food.nutritionPer100g : null, available };
  }));
}

/**
 * `available: false` covers BOTH ways a favorited recipe can go stale: the
 * recipe document itself no longer exists (deleted on another device
 * before this account's own atomic favorite cleanup ran, or legacy data
 * from before that cleanup existed), or it still exists but its nutrition
 * can no longer be resolved (e.g. an `nf_`/`flc_` ingredient that was
 * itself removed/deprecated — `custom_` ingredients can never cause this,
 * since a custom food cannot be deleted while any recipe still uses it).
 * `name` is `''` only in the first case (nothing to read a name from).
 */
export interface FavoriteRecipeView { recipeId: string; name: string; breakdown: RecipeNutritionBreakdown | null; available: boolean }

/**
 * Resolves `favoriteRecipeIds` into the SAME live-recalculated breakdown
 * `CreateRecipeScreen` previews — never a stored macro. Mirrors
 * `loadFavoriteFoods`'s contract exactly: NEVER drops an id from the
 * result, even when it no longer resolves to anything — round brief
 * "nunca ocultar silenciosamente um favorito indisponível; exibi-lo,
 * permitir removê-lo" applies identically to recipe favorites.
 */
export async function loadFavoriteRecipes(uid: string, recipeIds: readonly string[]): Promise<FavoriteRecipeView[]> {
  return Promise.all(recipeIds.map(async (recipeId): Promise<FavoriteRecipeView> => {
    const recipe = await loadNutritionRecipe(uid, recipeId);
    if (!recipe) return { recipeId, name: '', breakdown: null, available: false };
    try {
      const breakdown = await calculateStoredRecipeBreakdown(uid, recipeId);
      return { recipeId, name: recipe.name, breakdown, available: true };
    } catch {
      return { recipeId, name: recipe.name, breakdown: null, available: false };
    }
  }));
}

/**
 * Etapa 10 (auditoria final, Bloco 3) — `loadFavoriteFoods`/`loadFavoriteRecipes`
 * resolve every favorited id with its own read (up to `MAX_NUTRITION_FAVORITE_IDS`
 * = 20 total, and a recipe favorite additionally reads every one of its
 * ingredients — up to `MAX_RECIPE_INGREDIENTS` per recipe). That cost was
 * paid again on every single open of the Library's Favoritos tab, the
 * Biblioteca's Alimentos/Receitas tabs (under the "Favoritos" filter), and
 * `FoodSearchScreen`'s own empty-query "Favoritos" section (etapa 9) — the
 * SAME favorite, re-resolved from scratch each time, with no cache.
 *
 * The cache key includes the exact (sorted) id list, not just the uid:
 * `favoriteFoodIds`/`favoriteRecipeIds` themselves change over time (a
 * toggle), and a changed id list is naturally a cache miss without any
 * extra invalidation logic — only the CONTENT of an already-favorited item
 * changing (its name/nutrition edited, or the item deleted) needs an
 * explicit invalidation, which is what `invalidateFavoriteFoodsCache`/
 * `invalidateFavoriteRecipesCache` are for (called from `toggleFavorite*Id`
 * above, and from `nutritionFoods.ts`/`nutritionRecipes.ts`'s own
 * create/update/delete — see those files). Built on `InvalidatableCache`
 * (etapa 10) — a fetch already in flight when an invalidation happens
 * never repopulates the cache with the stale result it was fetching.
 *
 * Mesma consistência eventual entre dispositivos documentada em
 * `nutritionOwnItemsCache.ts` — cache em memória por processo, nunca
 * compartilhado pela rede; uma mudança feita em outro dispositivo da MESMA
 * conta só aparece aqui quando o TTL (5 min) expirar nesse processo, ou
 * quando este processo escrever algo e invalidar o próprio cache local.
 */
const favoriteFoodsCache = new InvalidatableCache<FavoriteFoodView[]>();
const favoriteRecipesCache = new InvalidatableCache<FavoriteRecipeView[]>();

function idsCacheKey(uid: string, ids: readonly string[]): string {
  return `${uid}:${[...ids].sort().join(',')}`;
}

export async function loadFavoriteFoodsCached(uid: string, foodIds: readonly string[]): Promise<FavoriteFoodView[]> {
  if (foodIds.length === 0) return [];
  return favoriteFoodsCache.get(idsCacheKey(uid, foodIds), () => loadFavoriteFoods(uid, foodIds));
}

export async function loadFavoriteRecipesCached(uid: string, recipeIds: readonly string[]): Promise<FavoriteRecipeView[]> {
  if (recipeIds.length === 0) return [];
  return favoriteRecipesCache.get(idsCacheKey(uid, recipeIds), () => loadFavoriteRecipes(uid, recipeIds));
}

/** Invalidates every id-list variant cached for this uid — the caller never knows which exact list is currently cached. */
export function invalidateFavoriteFoodsCache(uid: string): void {
  favoriteFoodsCache.invalidateByPrefix(`${uid}:`);
}

export function invalidateFavoriteRecipesCache(uid: string): void {
  favoriteRecipesCache.invalidateByPrefix(`${uid}:`);
}

/** Etapa 10 (B3.3) — called on sign-out so a shared device never keeps a signed-out user's favorites in memory. */
export function clearNutritionFavoritesCache(): void {
  favoriteFoodsCache.clear();
  favoriteRecipesCache.clear();
}
