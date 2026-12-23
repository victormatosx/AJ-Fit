import type { NutritionFoodNutritionValues, NutritionFavoriteMealOption, NutritionMealSlot } from '../../types/nutrition';
import type { RecipeNutritionBreakdown } from '../catalog/math';

export type LibraryFilter = 'all' | 'mine' | 'favorites';
export type LibraryFoodOrigin = 'custom' | 'catalog' | 'food_log';

export interface LibraryFoodItem {
  foodId: string;
  name: string;
  nutritionPer100g: NutritionFoodNutritionValues | null;
  origin: LibraryFoodOrigin;
  /** Owned by this user (`nutritionFoods/{uid}/...`) — never true for a catalog/food_log favorite. */
  isMine: boolean;
  isFavorite: boolean;
  /** Mirrors `FavoriteFoodView.available` — a food_log favorite later hidden/deprecated stays listed (removable) but unresolved. */
  available: boolean;
}

export interface LibraryRecipeItem {
  recipeId: string;
  name: string;
  /** `null` means unavailable (deleted, or an ingredient that no longer resolves) — the item still appears (never silently hidden) and stays removable from favorites; see `loadFavoriteRecipes`. */
  breakdown: RecipeNutritionBreakdown | null;
  isFavorite: boolean;
}

/** The "mine" half of a recipe merge — same shape `FavoriteRecipeView` already uses, kept local so this module never imports the Firestore-facing service. */
export interface LibraryRecipeSource { recipeId: string; name: string; breakdown: RecipeNutritionBreakdown | null }

/**
 * Merges the user's own custom foods with their resolved food favorites,
 * de-duplicated by id — a custom food that is ALSO favorited appears
 * EXACTLY ONCE, carrying both `isMine: true` and `isFavorite: true` (round
 * brief etapa 5: "não exibir itens duplicados quando uma criação própria
 * também estiver favoritada"). `mine` entries are authoritative (the real
 * owned document, always available) and overwrite a favorites-resolved
 * entry for the same id — favorites-only entries (a catalog/food_log food,
 * or a custom food not yet paginated into `mine`) pass through unchanged.
 */
export function mergeLibraryFoods(
  mine: readonly { id: string; name: string; nutritionPer100g: NutritionFoodNutritionValues }[],
  favoriteIds: ReadonlySet<string>,
  favorites: readonly { foodId: string; name: string; nutritionPer100g: NutritionFoodNutritionValues | null; origin: LibraryFoodOrigin; available: boolean }[],
): LibraryFoodItem[] {
  const byId = new Map<string, LibraryFoodItem>();
  for (const favorite of favorites) {
    byId.set(favorite.foodId, {
      foodId: favorite.foodId, name: favorite.name, nutritionPer100g: favorite.nutritionPer100g,
      origin: favorite.origin, isMine: favorite.origin === 'custom', isFavorite: true, available: favorite.available,
    });
  }
  for (const food of mine) {
    byId.set(food.id, {
      foodId: food.id, name: food.name, nutritionPer100g: food.nutritionPer100g,
      origin: 'custom', isMine: true, isFavorite: favoriteIds.has(food.id), available: true,
    });
  }
  return [...byId.values()];
}

/**
 * Same merge/de-dup contract as `mergeLibraryFoods`, specialized for
 * recipes. Every recipe is inherently "mine" (recipes live only under
 * `users/{uid}/nutritionRecipes` — there is no shared/catalog recipe), so
 * the only distinguishing flag is `isFavorite`; `mine` still takes
 * precedence (it carries a breakdown computed without the extra
 * `loadNutritionRecipe` read `favorites` entries require).
 */
export function mergeLibraryRecipes(
  mine: readonly LibraryRecipeSource[],
  favoriteIds: ReadonlySet<string>,
  favorites: readonly LibraryRecipeSource[],
): LibraryRecipeItem[] {
  const byId = new Map<string, LibraryRecipeItem>();
  for (const favorite of favorites) {
    byId.set(favorite.recipeId, { recipeId: favorite.recipeId, name: favorite.name, breakdown: favorite.breakdown, isFavorite: true });
  }
  for (const recipe of mine) {
    byId.set(recipe.recipeId, { recipeId: recipe.recipeId, name: recipe.name, breakdown: recipe.breakdown, isFavorite: favoriteIds.has(recipe.recipeId) });
  }
  return [...byId.values()];
}

export function filterLibraryFoods(items: readonly LibraryFoodItem[], filter: LibraryFilter): LibraryFoodItem[] {
  if (filter === 'mine') return items.filter((item) => item.isMine);
  if (filter === 'favorites') return items.filter((item) => item.isFavorite);
  return [...items];
}

/**
 * `'mine'` and `'all'` are the same set for recipes (every recipe is
 * inherently the user's own — see `mergeLibraryRecipes`'s doc comment);
 * the filter pill still renders on the Recipes tab for UI consistency with
 * Foods, it is just a no-op narrowing there by domain construction, not a bug.
 */
export function filterLibraryRecipes(items: readonly LibraryRecipeItem[], filter: LibraryFilter): LibraryRecipeItem[] {
  if (filter === 'favorites') return items.filter((item) => item.isFavorite);
  return [...items];
}

/** Same `toLocaleLowerCase('pt-BR').includes(needle)` substring convention every other Nutrição search uses (`FoodSearchScreen`, `RegisterMealScreen`). */
export function searchByName<T extends { name: string }>(items: readonly T[], query: string): T[] {
  const needle = query.trim().toLocaleLowerCase('pt-BR');
  if (needle.length === 0) return [...items];
  return items.filter((item) => item.name.toLocaleLowerCase('pt-BR').includes(needle));
}

/**
 * Meal favorites have no single `name` field (a slot plus several food
 * names) — matches the slot's display label OR any of its foods' names.
 * `slotLabel` is injected rather than calling `t()` directly, keeping this
 * module free of any i18n/React dependency (same convention as every other
 * `nutrition/ui/*.ts` pure model).
 */
export function searchLibraryMeals(
  favorites: readonly NutritionFavoriteMealOption<unknown>[], query: string, slotLabel: (slot: NutritionMealSlot) => string,
): NutritionFavoriteMealOption<unknown>[] {
  const needle = query.trim().toLocaleLowerCase('pt-BR');
  if (needle.length === 0) return [...favorites];
  return favorites.filter((favorite) => slotLabel(favorite.slot).toLocaleLowerCase('pt-BR').includes(needle)
    || favorite.foods.some((food) => food.name.toLocaleLowerCase('pt-BR').includes(needle)));
}

/**
 * Whether `NutritionLibraryScreen`'s "mine" source (custom foods / own
 * recipes) should show its loading spinner rather than fall through to the
 * empty-state copy. `loading` alone used to gate this — but `loading` is
 * set `true` only INSIDE the fetch-triggering effect, which runs one render
 * AFTER the screen opens (or the tab switches to Foods/Recipes). On that
 * one render, `loading` is still its default `false`, so an empty `items`
 * array read as "confirmed no items" for a real, code-confirmed instant
 * before the spinner took over (`docs/audits/
 * visual-integrity-foundation-hardening.md` §27, Etapa 3). `loaded`/`error`
 * being BOTH false covers "not yet attempted" AND "currently in flight"
 * (the in-flight `loading` flag always implies `!loaded && !error` by
 * construction, so it needs no separate check here); once either flips
 * true, this must stop reporting "loading" even if `itemCount` is still 0
 * (a genuinely empty result is not a loading state).
 */
export function librarySourceLoading(args: { loaded: boolean; error: boolean; itemCount: number }): boolean {
  return (!args.loaded && !args.error) && args.itemCount === 0;
}
