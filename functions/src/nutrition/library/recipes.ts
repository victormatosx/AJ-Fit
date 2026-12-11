import { createHash } from 'node:crypto';
import { Timestamp, type Firestore, type Transaction } from 'firebase-admin/firestore';
import { HttpsError, onCall, type CallableRequest, type FunctionsErrorCode } from 'firebase-functions/v2/https';
import { db as defaultDb } from '../../lib/firebaseAdmin';
import { requireAuth } from '../../lib/auth';
import { normalizeFoodName } from '../shared/nutrition/catalog/normalize';
import { MAX_RECIPE_INGREDIENTS } from '../shared/nutrition/catalog/math';
import type { NutritionRecipeIngredient } from '../shared/types/nutrition';
import { assertLibraryWritesUnlocked } from './rolloutLock';

/**
 * Minha Biblioteca — receitas (auditoria de integridade referencial, 2026-12).
 *
 * `createNutritionRecipeV1`/`updateNutritionRecipeV1`/`deleteNutritionRecipeV1`
 * são o ÚNICO caminho de escrita para `users/{uid}/nutritionRecipes/{id}` —
 * `firestore.rules` nega toda escrita direta (`allow create, update, delete:
 * if false`). Isso substitui a geração anterior (contador
 * `recipeReferenceCount` + flag `countersApplied`), que a auditoria
 * confirmou, com testes reproduzíveis contra o Emulador, ser inerentemente
 * incapaz de garantir integridade referencial sob clientes antigos e escrita
 * direta — ver `docs/audits/` para o relatório completo.
 *
 * Nenhum contador é mais mantido em `nutritionFoods`: a verificação "este
 * alimento está em uso" é recomputada sob demanda, direto de `ingredients`,
 * dentro da MESMA transação que executa a exclusão (`deleteCustomFoodV1`,
 * em `foods.ts`) — nunca confiada a um valor escrito por qualquer cliente.
 */

const RECIPE_ID_PREFIX = 'recipe_';
/** Etapa 7 — raised from 6; see the doc comment on `MAX_RECIPE_INGREDIENTS` (shared math module) for the rationale. */
const MAX_INGREDIENTS = MAX_RECIPE_INGREDIENTS;

function fail(code: FunctionsErrorCode, message: string): never {
  throw new HttpsError(code, message);
}

function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.entries(v).sort(([a], [b]) => a.localeCompare(b)).map(([k, x]) => `${JSON.stringify(k)}:${canonical(x)}`).join(',')}}`;
  return JSON.stringify(v);
}
const hash = (v: unknown) => createHash('sha256').update(canonical(v)).digest('hex');

interface ParsedRecipeInput {
  name: string; description?: string; ingredients: NutritionRecipeIngredient[];
  finalWeightG?: number; servings?: number;
}

function validIngredient(value: unknown): value is NutritionRecipeIngredient {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const ingredient = value as Record<string, unknown>;
  return Object.keys(ingredient).length === 2 && typeof ingredient.foodId === 'string'
    && ingredient.foodId.length >= 1 && ingredient.foodId.length <= 120
    && typeof ingredient.grams === 'number' && Number.isFinite(ingredient.grams)
    && ingredient.grams > 0 && ingredient.grams <= 10000;
}

/** Mirrors the client's `validateRecipeInput` (src/services/nutritionRecipes.ts) — authoritative here, that copy is now UX-only pre-validation. */
function parseRecipeInput(data: unknown): ParsedRecipeInput {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return fail('invalid-argument', 'INVALID_RECIPE');
  const value = data as Record<string, unknown>;
  const allowed = ['recipeId', 'requestId', 'expectedUpdatedAtMs', 'name', 'description', 'ingredients', 'finalWeightG', 'servings'];
  if (Object.keys(value).some((key) => !allowed.includes(key))) return fail('invalid-argument', 'INVALID_RECIPE');
  if (typeof value.name !== 'string') return fail('invalid-argument', 'INVALID_RECIPE');
  let name: string;
  try { name = normalizeFoodName(value.name); } catch { return fail('invalid-argument', 'INVALID_RECIPE'); }
  if (value.description !== undefined && (typeof value.description !== 'string' || value.description.length > 1000)) return fail('invalid-argument', 'INVALID_RECIPE');
  if (!Array.isArray(value.ingredients) || value.ingredients.length < 1 || value.ingredients.length > MAX_INGREDIENTS
    || !value.ingredients.every(validIngredient)) return fail('invalid-argument', 'INVALID_RECIPE');
  if (value.finalWeightG !== undefined && (typeof value.finalWeightG !== 'number' || !Number.isFinite(value.finalWeightG)
    || value.finalWeightG <= 0 || value.finalWeightG > 10000)) return fail('invalid-argument', 'INVALID_RECIPE');
  if (value.servings !== undefined && (typeof value.servings !== 'number' || !Number.isInteger(value.servings)
    || value.servings <= 0 || value.servings > 100)) return fail('invalid-argument', 'INVALID_RECIPE');
  return {
    name, ingredients: value.ingredients as NutritionRecipeIngredient[],
    ...(value.description ? { description: (value.description as string).trim() } : {}),
    ...(value.finalWeightG != null ? { finalWeightG: value.finalWeightG as number } : {}),
    ...(value.servings != null ? { servings: value.servings as number } : {}),
  };
}

/**
 * Etapa 10 (auditoria final, achado M1) — a verificação anterior
 * (`verifyCustomFoodsExist`) só confirmava a existência real de
 * ingredientes `custom_` (o alimento personalizado do próprio usuário);
 * ingredientes `nf_` (catálogo global de geração, `nutritionFoods` raiz) e
 * `flc_` (catálogo de registro alimentar, `foodLogCatalog`) eram aceitos só
 * por FORMATO do id, sem nenhuma leitura que confirmasse que o documento
 * realmente existe. Isso fecha a lacuna: os três namespaces são agora
 * verificados dentro da MESMA transação, com o mesmo código de erro
 * (`RECIPE_INGREDIENT_NOT_FOUND:<id>`) que o cliente já trata como
 * "ingrediente indisponível" — nenhuma mudança de contrato, só de cobertura.
 *
 * `flc_` também respeita a regra de disponibilidade já usada em todo o
 * resto do app (`status === 'active'`) — um item `hidden`/`deprecated` do
 * catálogo de registro é tratado como inexistente para fins de receita,
 * igual ao que `loadFavoriteFoods`/`FoodRow` já fazem na UI. `nf_` não tem
 * conceito de disponibilidade equivalente (`generationStatus` é uma
 * elegibilidade DIFERENTE, para geração de dieta por IA — nunca usada aqui,
 * nunca tocada por esta verificação) — só existência.
 *
 * Qualquer `foodId` fora destes 3 namespaces (nunca um `recipe_...` — uma
 * receita nunca pode ser ingrediente de outra, round brief §8) é rejeitado
 * pelo mesmo motivo — espelha exatamente o `UNKNOWN_RECIPE_FOOD_NAMESPACE`
 * que `resolveRecipeFoodValues` (cliente) já lança para o mesmo caso.
 */
async function verifyIngredientsExist(tx: Transaction, db: Firestore, uid: string, ingredients: readonly NutritionRecipeIngredient[]): Promise<void> {
  const customIds = [...new Set(ingredients.map((i) => i.foodId).filter((id) => id.startsWith('custom_')))];
  const catalogIds = [...new Set(ingredients.map((i) => i.foodId).filter((id) => id.startsWith('nf_')))];
  const foodLogIds = [...new Set(ingredients.map((i) => i.foodId).filter((id) => id.startsWith('flc_')))];
  const unknown = ingredients.map((i) => i.foodId).find((id) => !id.startsWith('custom_') && !id.startsWith('nf_') && !id.startsWith('flc_'));
  if (unknown) fail('not-found', `RECIPE_INGREDIENT_NOT_FOUND:${unknown}`);
  const user = db.collection('users').doc(uid);
  const [customSnaps, catalogSnaps, foodLogSnaps] = await Promise.all([
    Promise.all(customIds.map((foodId) => tx.get(user.collection('nutritionFoods').doc(foodId)))),
    Promise.all(catalogIds.map((foodId) => tx.get(db.collection('nutritionFoods').doc(foodId)))),
    Promise.all(foodLogIds.map((foodId) => tx.get(db.collection('foodLogCatalog').doc(foodId)))),
  ]);
  customSnaps.forEach((snap, index) => { if (!snap.exists) fail('not-found', `RECIPE_INGREDIENT_NOT_FOUND:${customIds[index]}`); });
  catalogSnaps.forEach((snap, index) => { if (!snap.exists) fail('not-found', `RECIPE_INGREDIENT_NOT_FOUND:${catalogIds[index]}`); });
  foodLogSnaps.forEach((snap, index) => {
    if (!snap.exists || snap.get('status') !== 'active') fail('not-found', `RECIPE_INGREDIENT_NOT_FOUND:${foodLogIds[index]}`);
  });
}

const id = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_-]{1,120}$/.test(v);

/**
 * Deterministic per-(uid, requestId) id — a retried call (same requestId)
 * always targets the SAME document, so re-running this handler after a
 * dropped response is naturally idempotent without a separate receipts
 * collection: the recipe document itself is the idempotency witness (see
 * `createRequestFingerprint` below).
 */
function deterministicRecipeId(uid: string, requestId: string): string {
  return `${RECIPE_ID_PREFIX}${hash(`${uid}:${requestId}`).slice(0, 32)}`;
}

export async function createNutritionRecipeV1Handler(request: CallableRequest, db: Firestore = defaultDb) {
  const uid = requireAuth(request);
  const raw = request.data as { requestId?: unknown };
  if (!id(raw?.requestId)) fail('invalid-argument', 'INVALID_RECIPE');
  const requestId = raw.requestId as string;
  const input = parseRecipeInput(request.data);
  const recipeId = deterministicRecipeId(uid, requestId);
  const fingerprint = hash({ ...input, requestId });
  const user = db.collection('users').doc(uid);
  const ref = user.collection('nutritionRecipes').doc(recipeId);
  return db.runTransaction(async (tx) => {
    await assertLibraryWritesUnlocked(tx, db);
    const [accountLock, account, existing] = await Promise.all([
      tx.get(db.collection('accountDeletionLocks').doc(uid)), tx.get(user), tx.get(ref),
    ]);
    if (accountLock.exists || !account.exists) fail('failed-precondition', 'ACCOUNT_INACTIVE');
    if (existing.exists) {
      if (existing.get('createRequestFingerprint') !== fingerprint) throw new HttpsError('already-exists', 'RECIPE_REQUEST_CONFLICT');
      return { recipeId, replayed: true };
    }
    await verifyIngredientsExist(tx, db, uid, input.ingredients);
    const now = Timestamp.now();
    tx.create(ref, {
      id: recipeId, name: input.name,
      ...(input.description ? { description: input.description } : {}),
      ...(input.finalWeightG != null ? { finalWeightG: input.finalWeightG } : {}),
      ...(input.servings != null ? { servings: input.servings } : {}),
      ingredients: input.ingredients, createRequestFingerprint: fingerprint, createdAt: now, updatedAt: now,
    });
    return { recipeId, replayed: false };
  });
}

/**
 * Ajuste pontual #4 (auditoria 2026-12): edição exige `expectedUpdatedAtMs`
 * — o `updatedAt` (epoch ms) que o cliente leu IMEDIATAMENTE antes de abrir
 * o formulário (o mesmo valor que `openEditRecipe`'s "busca fresca" já
 * resolve). Combinado com `requestId` (idempotência por repetição), isto
 * cobre os dois casos de uma requisição de update atrasada/repetida:
 *   - Repetição GENUÍNA da MESMA edição (ex.: retry de rede após resposta
 *     perdida): `requestId` bate com `lastUpdateRequestId` já persistido —
 *     retorna o resultado em cache (`replayed: true`), nunca reaplica nem
 *     rejeita, mesmo que o relógio tenha avançado muito.
 *   - Requisição atrasada de uma edição JÁ SUPERADA por uma edição mais
 *     recente (de outro dispositivo, ou uma nova tentativa do mesmo
 *     usuário): `requestId` não bate (o documento já tem o
 *     `lastUpdateRequestId` da edição mais nova) — `expectedUpdatedAtMs`
 *     também não bate (o `updatedAt` já avançou) — rejeitada com `aborted`/
 *     `RECIPE_CHANGED`, NUNCA sobrescrevendo a edição mais recente.
 */
export async function updateNutritionRecipeV1Handler(request: CallableRequest, db: Firestore = defaultDb) {
  const uid = requireAuth(request);
  const raw = request.data as { recipeId?: unknown; requestId?: unknown; expectedUpdatedAtMs?: unknown };
  if (!id(raw?.recipeId)) fail('invalid-argument', 'INVALID_RECIPE');
  if (!id(raw?.requestId)) fail('invalid-argument', 'INVALID_RECIPE');
  if (typeof raw?.expectedUpdatedAtMs !== 'number' || !Number.isFinite(raw.expectedUpdatedAtMs) || raw.expectedUpdatedAtMs < 0) fail('invalid-argument', 'INVALID_RECIPE');
  const recipeId = raw.recipeId as string;
  const requestId = raw.requestId as string;
  const expectedUpdatedAtMs = raw.expectedUpdatedAtMs;
  const input = parseRecipeInput(request.data);
  const fingerprint = hash({ ...input, recipeId, requestId });
  const user = db.collection('users').doc(uid);
  const ref = user.collection('nutritionRecipes').doc(recipeId);
  return db.runTransaction(async (tx) => {
    await assertLibraryWritesUnlocked(tx, db);
    const [accountLock, account, current] = await Promise.all([
      tx.get(db.collection('accountDeletionLocks').doc(uid)), tx.get(user), tx.get(ref),
    ]);
    if (accountLock.exists || !account.exists) fail('failed-precondition', 'ACCOUNT_INACTIVE');
    if (!current.exists) fail('not-found', 'RECIPE_NOT_FOUND');
    if (current.get('lastUpdateRequestId') === requestId) {
      if (current.get('lastUpdateFingerprint') !== fingerprint) throw new HttpsError('already-exists', 'RECIPE_REQUEST_CONFLICT');
      return { recipeId, replayed: true };
    }
    const currentUpdatedAtMs = (current.get('updatedAt') as Timestamp).toMillis();
    if (currentUpdatedAtMs !== expectedUpdatedAtMs) throw new HttpsError('aborted', 'RECIPE_CHANGED');
    await verifyIngredientsExist(tx, db, uid, input.ingredients);
    const now = Timestamp.now();
    // `tx.set` (full overwrite, never `update`/merge) — a legacy document
    // carrying the earlier generation's `countersApplied` field, or this
    // generation's own `createRequestFingerprint`, is stripped automatically
    // the first time it is touched; no separate migration.
    tx.set(ref, {
      id: recipeId, name: input.name,
      ...(input.description ? { description: input.description } : {}),
      ...(input.finalWeightG != null ? { finalWeightG: input.finalWeightG } : {}),
      ...(input.servings != null ? { servings: input.servings } : {}),
      ingredients: input.ingredients, lastUpdateRequestId: requestId, lastUpdateFingerprint: fingerprint,
      createdAt: current.get('createdAt'), updatedAt: now,
    });
    return { recipeId, replayed: false };
  });
}

export async function deleteNutritionRecipeV1Handler(request: CallableRequest, db: Firestore = defaultDb) {
  const uid = requireAuth(request);
  const raw = request.data as { recipeId?: unknown };
  if (!id(raw?.recipeId)) fail('invalid-argument', 'INVALID_RECIPE');
  const recipeId = raw.recipeId as string;
  const user = db.collection('users').doc(uid);
  const ref = user.collection('nutritionRecipes').doc(recipeId);
  const preferencesRef = user.collection('nutritionPreferences').doc('current');
  return db.runTransaction(async (tx) => {
    await assertLibraryWritesUnlocked(tx, db);
    const [accountLock, account, current, preferences] = await Promise.all([
      tx.get(db.collection('accountDeletionLocks').doc(uid)), tx.get(user), tx.get(ref), tx.get(preferencesRef),
    ]);
    if (accountLock.exists || !account.exists) fail('failed-precondition', 'ACCOUNT_INACTIVE');
    // Idempotent: deleting an already-deleted/non-existent recipe is a no-op, never an error.
    if (!current.exists) return { status: 'deleted' as const };
    tx.delete(ref);
    // Never touches `nutritionDailyLogs` — every diary item already froze its
    // own `snapshot`/`snapshotPer100g` at log time, so this can never alter history.
    if (preferences.exists) {
      const favoriteRecipeIds = (preferences.get('favoriteRecipeIds') as string[] | undefined) ?? [];
      if (favoriteRecipeIds.includes(recipeId)) {
        tx.update(preferencesRef, { favoriteRecipeIds: favoriteRecipeIds.filter((v) => v !== recipeId), updatedAt: Timestamp.now() });
      }
    }
    return { status: 'deleted' as const };
  });
}

export const createNutritionRecipeV1 = onCall({ enforceAppCheck: true, timeoutSeconds: 30, maxInstances: 3 }, (request) => createNutritionRecipeV1Handler(request));
export const updateNutritionRecipeV1 = onCall({ enforceAppCheck: true, timeoutSeconds: 30, maxInstances: 3 }, (request) => updateNutritionRecipeV1Handler(request));
export const deleteNutritionRecipeV1 = onCall({ enforceAppCheck: true, timeoutSeconds: 30, maxInstances: 3 }, (request) => deleteNutritionRecipeV1Handler(request));
