import { collection, doc, documentId, getDoc, getDocs, limit, orderBy, query, startAfter,
  type QueryConstraint, type Timestamp } from 'firebase/firestore';
import { db } from '../lib/firebase';
import type { NutritionFoodNutritionValues, NutritionRecipe, NutritionRecipeIngredient } from '../types/nutrition';
import { calculateRecipeBreakdown, calculateRecipeNutrition, MAX_RECIPE_INGREDIENTS, type RecipeNutritionBreakdown } from '../nutrition/catalog/math';
import { normalizeFoodName } from '../nutrition/catalog/normalize';
import { loadCatalogFood, loadCustomFood } from './nutritionFoods';
import { loadFoodLogEntry } from './foodLogCatalog';
import { invalidateRecipesCache } from './nutritionOwnItemsCache';

export { MAX_RECIPE_INGREDIENTS };

// Deferred, not a top-level import — see the identical comment in
// `nutritionFoods.ts`: `nutritionFavorites.ts` imports from THIS file
// (`calculateStoredRecipeBreakdown`/`loadNutritionRecipe`), so a static
// import here would be circular.
async function invalidateFavoriteRecipesCache(uid: string): Promise<void> {
  const { invalidateFavoriteRecipesCache: invalidate } = await import('./nutritionFavorites');
  invalidate(uid);
}

/**
 * Auditoria de integridade referencial (2026-12): criar/editar/excluir uma
 * receita passou a ser EXCLUSIVO do backend (`createNutritionRecipeV1`/
 * `updateNutritionRecipeV1`/`deleteNutritionRecipeV1`, Cloud Functions) —
 * `firestore.rules` nega toda escrita direta neste subcoleção (`allow
 * create, update, delete: if false`). A geração anterior mantinha um
 * contador `recipeReferenceCount` nos alimentos, incrementado/decrementado
 * por transações do CLIENTE a cada criação/edição/exclusão de receita;
 * testes reproduzíveis contra o Emulador confirmaram que um cliente antigo
 * (ou uma escrita direta) podia desincronizar esse contador sem que as
 * Rules detectassem — quebrando a garantia que ele deveria oferecer. Sem
 * nenhum caminho de escrita direta restante, não há mais contador a manter:
 * `deleteCustomFoodV1` recalcula a dependência sob demanda, direto das
 * receitas reais, dentro da própria transação de exclusão (`foods.ts`).
 *
 * Este módulo preserva `validateRecipeInput` apenas como validação rápida
 * de UX (feedback imediato antes de qualquer chamada de rede) — a validação
 * AUTORITATIVA agora vive em `functions/src/nutrition/library/recipes.ts`.
 */

export { deleteCustomFoodWithDependencyCheck, type DeleteCustomFoodResult, type RecipeUsingFood } from './nutritionFoods';

export interface RecipeInput {
  name: string; description?: string; ingredients: NutritionRecipeIngredient[];
  finalWeightG?: number; servings?: number;
}

const RECIPE_FIELDS = ['name', 'description', 'ingredients', 'finalWeightG', 'servings'];

export function validateRecipeInput(input: unknown): asserts input is RecipeInput {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('INVALID_RECIPE');
  const value = input as Record<string, unknown>;
  if (Object.keys(value).some((key) => !RECIPE_FIELDS.includes(key))) throw new Error('INVALID_RECIPE');
  normalizeFoodName(value.name as string);
  if (value.description !== undefined && (typeof value.description !== 'string' || value.description.length > 1000)) throw new Error('INVALID_RECIPE');
  if (!Array.isArray(value.ingredients) || value.ingredients.length < 1 || value.ingredients.length > MAX_RECIPE_INGREDIENTS) throw new Error('INVALID_RECIPE');
  for (const ingredient of value.ingredients) {
    if (!ingredient || typeof ingredient !== 'object' || Array.isArray(ingredient)
      || Object.keys(ingredient).length !== 2 || typeof ingredient.foodId !== 'string'
      || ingredient.foodId.length < 1 || ingredient.foodId.length > 120
      || typeof ingredient.grams !== 'number' || !Number.isFinite(ingredient.grams)
      || ingredient.grams <= 0 || ingredient.grams > 10000) throw new Error('INVALID_RECIPE');
  }
  // Water loss/gain during preparation (round brief §5) — any positive weight is plausible, same upper bound as a single ingredient.
  if (value.finalWeightG !== undefined && (typeof value.finalWeightG !== 'number' || !Number.isFinite(value.finalWeightG)
    || value.finalWeightG <= 0 || value.finalWeightG > 10000)) throw new Error('INVALID_RECIPE');
  if (value.servings !== undefined && (typeof value.servings !== 'number' || !Number.isInteger(value.servings)
    || value.servings <= 0 || value.servings > 100)) throw new Error('INVALID_RECIPE');
}

function recipeRef(uid: string, recipeId: string) { return doc(db, 'users', uid, 'nutritionRecipes', recipeId); }

function isCallableError(error: unknown, code: string): boolean {
  return !!error && typeof error === 'object' && (error as { code?: unknown }).code === `functions/${code}`;
}
function rethrowIngredientNotFound(error: unknown): never {
  if (isCallableError(error, 'not-found') && typeof (error as { message?: unknown }).message === 'string'
    && (error as { message: string }).message.startsWith('RECIPE_INGREDIENT_NOT_FOUND:')) throw new Error((error as { message: string }).message);
  if (isCallableError(error, 'not-found') && (error as { message?: unknown }).message === 'RECIPE_NOT_FOUND') throw new Error('RECIPE_NOT_FOUND');
  throw error;
}

/**
 * Ajuste pontual #4 (auditoria 2026-12) — `updateNutritionRecipeV1` rejects
 * a stale/delayed edit (`aborted`/`RECIPE_CHANGED`) instead of silently
 * overwriting a newer one. The UI uses this to show a distinct "this
 * recipe changed elsewhere" message instead of a generic save error.
 */
export function isRecipeChangedError(error: unknown): boolean {
  return isCallableError(error, 'aborted') && (error as { message?: unknown }).message === 'RECIPE_CHANGED';
}

/** The ONLY write path for a recipe — calls `createNutritionRecipeV1` (Cloud Function); see this file's module doc comment. */
export async function createNutritionRecipe(uid: string, input: RecipeInput): Promise<string> {
  validateRecipeInput(input);
  const [{ httpsCallable }, { functions }, { randomUUID }] = await Promise.all([
    import('firebase/functions'), import('../lib/firebaseFunctions'), import('expo-crypto'),
  ]);
  const callable = httpsCallable<RecipeInput & { requestId: string }, { recipeId: string; replayed: boolean }>(functions, 'createNutritionRecipeV1');
  try {
    const result = await callable({ ...input, requestId: randomUUID() });
    invalidateRecipesCache(uid);
    return result.data.recipeId;
  } catch (error) { rethrowIngredientNotFound(error); }
}

/**
 * The ONLY write path for a recipe edit — calls `updateNutritionRecipeV1`
 * (Cloud Function). `expectedUpdatedAtMs` MUST be the `updatedAt` the
 * caller read immediately before opening the edit form (ajuste pontual #4,
 * auditoria 2026-12) — the server rejects the write with
 * `isRecipeChangedError` if the recipe was edited again since then,
 * instead of silently overwriting that newer edit.
 *
 * `requestId` is DETERMINISTIC — derived from `(recipeId, expectedUpdatedAtMs)`,
 * never a fresh random id — so EVERY retry of editing the SAME base version
 * (a dropped response, a delayed delivery, a user-triggered "try again")
 * carries the identical id and hits the server's idempotent-replay path
 * instead of a false "changed elsewhere" conflict. Only a genuinely
 * DIFFERENT edit of that same base version (different name/ingredients,
 * never reloaded in between) would collide on this id with a different
 * fingerprint — the server then fails closed (`RECIPE_REQUEST_CONFLICT`)
 * rather than guessing which one should win.
 */
export async function updateNutritionRecipe(uid: string, recipeId: string, input: RecipeInput, expectedUpdatedAtMs: number): Promise<void> {
  validateRecipeInput(input);
  const [{ httpsCallable }, { functions }] = await Promise.all([import('firebase/functions'), import('../lib/firebaseFunctions')]);
  const callable = httpsCallable<RecipeInput & { recipeId: string; requestId: string; expectedUpdatedAtMs: number }, { recipeId: string; replayed: boolean }>(functions, 'updateNutritionRecipeV1');
  const requestId = `edit_${recipeId}_${expectedUpdatedAtMs}`;
  try {
    await callable({ ...input, recipeId, requestId, expectedUpdatedAtMs });
    invalidateRecipesCache(uid);
    void invalidateFavoriteRecipesCache(uid); // the edit may have changed a favorited recipe's ingredients/name
  } catch (error) { rethrowIngredientNotFound(error); }
}

/**
 * The ONLY delete path for a recipe — calls `deleteNutritionRecipeV1`
 * (Cloud Function). Idempotent (deleting an already-deleted recipe is a
 * no-op server-side). Atomically removes the recipe's id from
 * `favoriteRecipeIds` server-side when present. Never touches
 * `nutritionDailyLogs` — every diary item already froze its own
 * `snapshot`/`snapshotPer100g` at log time, so deleting a recipe can never
 * alter diary history.
 */
export async function deleteNutritionRecipe(uid: string, recipeId: string): Promise<void> {
  const [{ httpsCallable }, { functions }] = await Promise.all([import('firebase/functions'), import('../lib/firebaseFunctions')]);
  const callable = httpsCallable<{ recipeId: string }, { status: 'deleted' }>(functions, 'deleteNutritionRecipeV1');
  await callable({ recipeId });
  invalidateRecipesCache(uid);
  void invalidateFavoriteRecipesCache(uid); // a deleted recipe can no longer resolve for any favorite entry still referencing it
}

export async function loadNutritionRecipe(uid: string, recipeId: string): Promise<NutritionRecipe<Timestamp> | null> {
  const snap = await getDoc(recipeRef(uid, recipeId));
  return snap.exists() ? snap.data() as NutritionRecipe<Timestamp> : null;
}

/** Cursor-paginated listing (Minha Biblioteca, etapa 5) — see `listCustomFoodsPage`'s doc comment; same shape, same reasoning, applied to the user's own recipes subcollection. */
export async function listNutritionRecipesPage(
  uid: string, options: { pageSize?: number; cursor?: string } = {},
): Promise<{ recipes: NutritionRecipe<Timestamp>[]; nextCursor: string | null }> {
  const pageSize = options.pageSize ?? 50;
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) throw new Error('INVALID_PAGE_SIZE');
  const coll = collection(db, 'users', uid, 'nutritionRecipes');
  const parts: QueryConstraint[] = [orderBy(documentId()), limit(pageSize)];
  if (options.cursor) {
    const cursorDoc = await getDoc(doc(coll, options.cursor));
    if (!cursorDoc.exists()) throw new Error('INVALID_CATALOG_CURSOR');
    parts.push(startAfter(cursorDoc));
  }
  const snap = await getDocs(query(coll, ...parts));
  return { recipes: snap.docs.map((item) => item.data() as NutritionRecipe<Timestamp>),
    nextCursor: snap.size === pageSize ? snap.docs[snap.docs.length - 1].id : null };
}

/** Etapa 8 — resolves the 200-item silent cap `listNutritionRecipes` had; see `listAllCustomFoods`'s doc comment (same bounded-pagination reasoning, same `MAX_PAGES` ceiling). */
export async function listAllRecipes(uid: string): Promise<NutritionRecipe<Timestamp>[]> {
  const MAX_PAGES = 20;
  const all: NutritionRecipe<Timestamp>[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const result = await listNutritionRecipesPage(uid, { pageSize: 100, cursor });
    all.push(...result.recipes);
    if (!result.nextCursor) break;
    cursor = result.nextCursor;
  }
  return all;
}

/**
 * Etapa 10 (auditoria final, Bloco 3) — resolves the UNION of ingredient
 * ids across every given recipe with exactly one read per DISTINCT id,
 * even when several recipes share the same ingredient (e.g. ten recipes
 * all using `custom_arroz` previously read that same document ten times —
 * once per recipe's own, independent `resolveRecipeFoodValues` call).
 * `NutritionLibraryScreen`'s Receitas tab is the real consumer: it already
 * resolves every recipe on a page in parallel, so batching the ingredient
 * reads across that same page is a straightforward, safe reduction.
 *
 * Per-id failure isolation is deliberate: an id that fails to resolve (not
 * found, or an unrecognized namespace) is simply left OUT of the returned
 * map — never causes the whole batch to reject. `calculateRecipeNutrition`
 * already throws `MISSING_RECIPE_FOOD:<id>` for exactly this case, scoped
 * to only the recipe(s) that actually reference the missing id — every
 * other recipe in the same batch, whose ingredients all resolved, is
 * entirely unaffected.
 */
export async function resolveRecipeFoodValuesBatch(
  uid: string, recipes: readonly Pick<NutritionRecipe, 'ingredients'>[],
): Promise<Map<string, NutritionFoodNutritionValues>> {
  const ids = [...new Set(recipes.flatMap((recipe) => recipe.ingredients.map((item) => item.foodId)))];
  const values = new Map<string, NutritionFoodNutritionValues>();
  await Promise.all(ids.map(async (id) => {
    try {
      const food = id.startsWith('custom_') ? await loadCustomFood(uid, id)
        : id.startsWith('flc_') ? await loadFoodLogEntry(id)
          : id.startsWith('nf_') ? await loadCatalogFood(id) : null;
      if (food) values.set(id, food.nutritionPer100g);
    } catch { /* left unresolved — isolated per-id, see doc comment above */ }
  }));
  return values;
}

export async function resolveRecipeFoodValues(
  uid: string, recipe: Pick<NutritionRecipe, 'ingredients'>,
): Promise<Map<string, NutritionFoodNutritionValues>> {
  return resolveRecipeFoodValuesBatch(uid, [recipe]);
}

/** No stored client macro is read. Re-resolve current ingredient records on every calculation. */
export async function calculateStoredRecipeNutrition(uid: string, recipeId: string): Promise<NutritionFoodNutritionValues> {
  const recipe = await loadNutritionRecipe(uid, recipeId);
  if (!recipe) throw new Error('RECIPE_NOT_FOUND');
  const values = await resolveRecipeFoodValues(uid, recipe);
  return calculateRecipeNutrition(recipe.ingredients, values);
}

/**
 * The full total/per100g/perServing derivation (`calculateRecipeBreakdown`)
 * against CURRENT ingredient records — the same never-trust-a-stored-macro
 * rule `calculateStoredRecipeNutrition` already follows, just returning the
 * richer breakdown instead of only the total.
 */
export async function calculateStoredRecipeBreakdown(uid: string, recipeId: string): Promise<RecipeNutritionBreakdown> {
  const recipe = await loadNutritionRecipe(uid, recipeId);
  if (!recipe) throw new Error('RECIPE_NOT_FOUND');
  const values = await resolveRecipeFoodValues(uid, recipe);
  return calculateRecipeBreakdown(recipe, values);
}
