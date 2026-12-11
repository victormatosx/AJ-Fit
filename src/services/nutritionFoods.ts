import { collection, doc, documentId, getDoc, getDocs, limit, orderBy,
  query, serverTimestamp, setDoc, startAfter, updateDoc, where, type Firestore, type QueryConstraint, type Timestamp } from 'firebase/firestore';
import { db } from '../lib/firebase';
import type { NutritionCatalogMeta, NutritionCustomFood, NutritionFood, NutritionFoodNutritionValues } from '../types/nutrition';
import { normalizeFoodName } from '../nutrition/catalog/normalize';
import { validateNutritionValues } from '../nutrition/catalog/math';
import { rankNutritionCatalogResults } from '../nutrition/catalog/rank';
import { buildFoodLogSearchPlan, matchesRefineWords } from '../nutrition/foodLog/search';
import { invalidateCustomFoodsCache } from './nutritionOwnItemsCache';

// Deferred, not a top-level import — `nutritionFavorites.ts` itself imports
// from this file (and from `nutritionRecipes.ts`, which imports from this
// file too), so a static import here would be a 3-way circular import
// between the three modules. A dynamic import resolves after every module
// involved has already finished loading, so it never risks an
// undefined/partial binding — same deferred-import technique already used
// a few lines below for the `deleteCustomFoodV1` callable.
async function invalidateFavoriteFoodsCache(uid: string): Promise<void> {
  const { invalidateFavoriteFoodsCache: invalidate } = await import('./nutritionFavorites');
  invalidate(uid);
}

export interface RecipeUsingFood { id: string; name: string }
export interface DeleteCustomFoodResult { blocked: boolean; recipes: RecipeUsingFood[] }

function isCallableError(error: unknown, code: string): boolean {
  return !!error && typeof error === 'object' && (error as { code?: unknown }).code === `functions/${code}`;
}
function callableRecipeDetails(error: unknown): RecipeUsingFood[] {
  const details = (error as { details?: unknown } | null)?.details;
  if (!details || typeof details !== 'object' || !Array.isArray((details as { recipes?: unknown }).recipes)) return [];
  return (details as { recipes: RecipeUsingFood[] }).recipes;
}

export interface CustomFoodInput { name: string; nutritionPer100g: NutritionFoodNutritionValues }

export function validateCustomFoodInput(input: unknown): asserts input is CustomFoodInput {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('INVALID_CUSTOM_FOOD');
  const value = input as Record<string, unknown>;
  if (Object.keys(value).length !== 2 || !('name' in value) || !('nutritionPer100g' in value)) throw new Error('INVALID_CUSTOM_FOOD');
  normalizeFoodName(value.name as string);
  validateNutritionValues(value.nutritionPer100g);
}

export function customFoodRef(uid: string, foodId: string) { return doc(db, 'users', uid, 'nutritionFoods', foodId); }

export async function createCustomFood(uid: string, input: CustomFoodInput): Promise<string> {
  validateCustomFoodInput(input);
  const id = `custom_${doc(collection(db, 'users', uid, 'nutritionFoods')).id}`;
  await setDoc(customFoodRef(uid, id), { id, name: normalizeFoodName(input.name),
    nutritionPer100g: input.nutritionPer100g, createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
  invalidateCustomFoodsCache(uid);
  return id;
}

export async function loadCustomFood(uid: string, foodId: string): Promise<NutritionCustomFood<Timestamp> | null> {
  const snap = await getDoc(customFoodRef(uid, foodId));
  return snap.exists() ? snap.data() as NutritionCustomFood<Timestamp> : null;
}

/**
 * Cursor-paginated listing (Minha Biblioteca, etapa 5) — unlike
 * `listCustomFoods` above, never silently truncates at 200: a caller that
 * keeps following `nextCursor` eventually sees every one of the user's own
 * foods, no matter how many. Same `orderBy(documentId())` + `startAfter`
 * cursor shape `searchNutritionCatalog` already uses against the root
 * catalog — proven pattern, just pointed at this per-user subcollection.
 */
export async function listCustomFoodsPage(
  uid: string, options: { pageSize?: number; cursor?: string } = {},
): Promise<{ foods: NutritionCustomFood<Timestamp>[]; nextCursor: string | null }> {
  const pageSize = options.pageSize ?? 50;
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) throw new Error('INVALID_PAGE_SIZE');
  const coll = collection(db, 'users', uid, 'nutritionFoods');
  const parts: QueryConstraint[] = [orderBy(documentId()), limit(pageSize)];
  if (options.cursor) {
    const cursorDoc = await getDoc(doc(coll, options.cursor));
    if (!cursorDoc.exists()) throw new Error('INVALID_CATALOG_CURSOR');
    parts.push(startAfter(cursorDoc));
  }
  const snap = await getDocs(query(coll, ...parts));
  return { foods: snap.docs.map((item) => item.data() as NutritionCustomFood<Timestamp>),
    nextCursor: snap.size === pageSize ? snap.docs[snap.docs.length - 1].id : null };
}

/**
 * Etapa 8 — resolves the 200-item silent cap `listCustomFoods` had: every
 * caller that needs the user's FULL custom-food list for client-side
 * search/matching (previously `listCustomFoods`, capped at 200) now pages
 * through `listCustomFoodsPage` until exhausted. Same cost as before for
 * the common case (one user, one page, one read) — only an account with
 * more than `pageSize` custom foods now pays the extra reads it always
 * should have, instead of silently losing results past the 200th. Capped
 * at `MAX_PAGES` as a defensive ceiling (same bounded-pagination pattern
 * `findRecipesUsingFood` used in etapa 6), never an unbounded loop.
 */
export async function listAllCustomFoods(uid: string): Promise<NutritionCustomFood<Timestamp>[]> {
  const MAX_PAGES = 20;
  const all: NutritionCustomFood<Timestamp>[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const result = await listCustomFoodsPage(uid, { pageSize: 100, cursor });
    all.push(...result.foods);
    if (!result.nextCursor) break;
    cursor = result.nextCursor;
  }
  return all;
}

export async function updateCustomFood(uid: string, foodId: string, input: CustomFoodInput): Promise<void> {
  validateCustomFoodInput(input);
  await updateDoc(customFoodRef(uid, foodId), { name: normalizeFoodName(input.name),
    nutritionPer100g: input.nutritionPer100g, updatedAt: serverTimestamp() });
  invalidateCustomFoodsCache(uid);
  // Etapa 10 — a edição pode ter alterado nome/nutrição de um alimento JÁ
  // favoritado; o cache de favoritos (nutritionFavorites.ts) nunca saberia
  // disso por conta própria (sua chave é a lista de ids, não o conteúdo).
  void invalidateFavoriteFoodsCache(uid);
}

/**
 * Auditoria de integridade referencial (2026-12): exclusão move-se
 * INTEIRAMENTE para o backend (`deleteCustomFoodV1`, Cloud Function). A
 * geração anterior mantinha um contador (`recipeReferenceCount`) em cada
 * alimento, incrementado/decrementado pelas transações de receita do
 * cliente — testes reproduzíveis contra o Emulador confirmaram que esse
 * contador podia ser desincronizado por um cliente antigo (que nunca o
 * tocava) ou manipulado diretamente, permitindo excluir um alimento ainda
 * referenciado por uma receita real. `firestore.rules` agora nega
 * `delete` direto neste documento (`allow delete: if false`) — a função
 * é o único caminho, e recalcula a dependência sob demanda a partir das
 * receitas reais do usuário, dentro da mesma transação que executa a
 * exclusão. Idempotente: excluir um alimento já excluído é um no-op.
 *
 * Mantém o contrato anterior para quem só precisa saber se a exclusão foi
 * bem-sucedida: lança `Error('FOOD_IN_USE')` quando bloqueada. Quem precisa
 * da lista de receitas dependentes usa `deleteCustomFoodWithDependencyCheck`
 * abaixo (mesma chamada de rede, resultado estruturado).
 */
export async function deleteCustomFood(uid: string, foodId: string): Promise<void> {
  const result = await deleteCustomFoodWithDependencyCheck(uid, foodId);
  if (result.blocked) throw new Error('FOOD_IN_USE');
}

/**
 * Orquestração completa de exclusão (etapa 6): uma única chamada à função
 * `deleteCustomFoodV1` tenta a exclusão; se o backend encontrar receitas
 * dependentes, a própria resposta de erro já traz a lista (`error.details.
 * recipes`) — nunca uma varredura prévia separada, nunca um self-heal
 * client-side (ambos desnecessários agora que a verificação acontece
 * atomicamente no servidor, sempre a partir dos dados reais).
 */
export async function deleteCustomFoodWithDependencyCheck(uid: string, foodId: string): Promise<DeleteCustomFoodResult> {
  const [{ httpsCallable }, { functions }] = await Promise.all([import('firebase/functions'), import('../lib/firebaseFunctions')]);
  const callable = httpsCallable<{ foodId: string }, { status: 'deleted' }>(functions, 'deleteCustomFoodV1');
  try {
    await callable({ foodId });
    invalidateCustomFoodsCache(uid);
    void invalidateFavoriteFoodsCache(uid); // a deleted food can no longer resolve for any favorite entry still referencing it
    return { blocked: false, recipes: [] };
  } catch (error) {
    if (isCallableError(error, 'failed-precondition')) return { blocked: true, recipes: callableRecipeDetails(error) };
    throw error;
  }
}

export async function loadCatalogFood(foodId: string): Promise<NutritionFood<Timestamp> | null> {
  const snap = await getDoc(doc(db, 'nutritionFoods', foodId));
  return snap.exists() ? snap.data() as NutritionFood<Timestamp> : null;
}

export async function loadNutritionCatalogMeta(): Promise<NutritionCatalogMeta<Timestamp> | null> {
  const snap = await getDoc(doc(db, 'nutritionCatalogMeta', 'current'));
  return snap.exists() ? snap.data() as NutritionCatalogMeta<Timestamp> : null;
}

/**
 * Etapa 8 — "avaliar o reaproveitamento da lógica lexical do catálogo
 * logging no catálogo generation, sem alterar sua elegibilidade
 * nutricional nem as regras de geração de dieta." Reused exactly:
 * `buildFoodLogSearchPlan` (anchor word + synonym-expanded
 * `array-contains-any` terms + remaining refine words), `matchesRefineWords`
 * (client-side refinement over the candidate pool), and
 * `rankNutritionCatalogResults` (same lexical tier ladder, generation-catalog
 * flavored). This closes two real gaps the single-literal-prefix query had:
 * word-order dependence (a multi-word query only matched if it was itself a
 * literal prefix of the stored phrase) and the complete absence of the
 * logging catalog's curated synonym groups (e.g. "mussarela" never found
 * "muçarela" here before).
 *
 * NEVER touches `generationStatus` — the `where('generationStatus', '==',
 * 'approved')` filter is unchanged, still the only gate on what this
 * function can return, and diet-generation (`nutrition/generation/`) never
 * reads result ORDER, only the approved set — so eligibility and
 * diet-generation rules are untouched by this change.
 *
 * Same accepted tradeoff the logging catalog already documents: the cursor
 * walks the RAW `array-contains-any` query, not the ranked/refined view —
 * "load more" may re-rank/re-filter across pages.
 */
const GENERATION_CATALOG_CANDIDATE_POOL_SIZE = 40;

export async function searchNutritionCatalog(
  text: string, options: { pageSize?: number; cursor?: string; firestore?: Firestore } = {},
): Promise<{ foods: NutritionFood<Timestamp>[]; nextCursor: string | null }> {
  const firestore = options.firestore ?? db;
  const plan = buildFoodLogSearchPlan(text);
  if (plan.anchorWord.length < 2 || plan.anchorWord.length > 32) throw new Error('INVALID_CATALOG_SEARCH');
  const pageSize = options.pageSize ?? 20;
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 30) throw new Error('INVALID_PAGE_SIZE');
  const poolSize = Math.max(pageSize, GENERATION_CATALOG_CANDIDATE_POOL_SIZE);
  const parts: QueryConstraint[] = [where('generationStatus', '==', 'approved'),
    where('searchPrefixes', 'array-contains-any', plan.anchorTerms.map((term) => term.slice(0, 32))), orderBy(documentId()), limit(poolSize)];
  if (options.cursor) {
    const cursor = await getDoc(doc(firestore, 'nutritionFoods', options.cursor));
    if (!cursor.exists()) throw new Error('INVALID_CATALOG_CURSOR');
    parts.push(startAfter(cursor));
  }
  const snap = await getDocs(query(collection(firestore, 'nutritionFoods'), ...parts));
  const candidates = snap.docs.map((item) => item.data() as NutritionFood<Timestamp>);
  const refined = candidates.filter((food) => matchesRefineWords(food, plan.refineWords));
  // Etapa 10 (auditoria final, achado A4) — the doc comment above claims
  // this reuses `searchFoodLogCatalog`'s logic "exactly", but this fallback
  // was dropped in the etapa 8 port: if the anchor-word pool (ordered by
  // `documentId()`, not relevance) happens to contain zero candidates that
  // also satisfy the remaining words, `refined` goes empty and the
  // function returned NO results — even though candidates matching the
  // anchor word alone (e.g. "frango grelhado" -> anchor "grelhado" ->
  // candidates that just don't happen to also contain "frango" in this
  // pool) are a reasonable, non-empty answer. Never show zero when a
  // broader match exists.
  const pool = refined.length > 0 ? refined : candidates;
  const ranked = rankNutritionCatalogResults(pool, text);
  return { foods: ranked.slice(0, pageSize),
    nextCursor: snap.size === poolSize ? snap.docs[snap.docs.length - 1].id : null };
}
