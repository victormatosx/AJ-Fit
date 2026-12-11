/**
 * Minha Biblioteca — receitas/alimentos personalizados (auditoria de
 * integridade referencial, 2026-12). OPT-IN integration proof against the
 * REAL Firestore Emulator — same pattern as
 * `workoutLifecycle/__tests__/completeWorkoutCardio.integration.test.ts`: a
 * separate named Admin app auto-connects via `FIRESTORE_EMULATOR_HOST`,
 * exercising the actual, unmodified handlers — never a reimplementation of
 * them.
 *
 * This is the DEFINITIVE architecture the audit required after
 * `nutritionFoodRecipeIntegrity*.integration.test.ts` (client-side,
 * counter-based) proved the previous generation could not guarantee
 * referential integrity under old clients, direct writes, or concurrency.
 * Every write that can create or break the food<->recipe link now happens
 * EXCLUSIVELY here — no counter, no self-heal, no client transaction.
 *
 * Skipped by default — only runs when NUTRITION_LIBRARY_INTEGRATION=1.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { deleteApp, initializeApp, type App } from 'firebase-admin/app';
import { getFirestore, Timestamp, type Firestore } from 'firebase-admin/firestore';
import type { CallableRequest } from 'firebase-functions/v2/https';

import { createNutritionRecipeV1Handler, deleteNutritionRecipeV1Handler, updateNutritionRecipeV1Handler } from '../recipes';
import { deleteCustomFoodV1Handler } from '../foods';

const enabled = process.env.NUTRITION_LIBRARY_INTEGRATION === '1';
const UID = 'library-alice';

function callableRequest(uid: string | null, data: unknown): CallableRequest {
  return (uid ? { auth: { uid }, data } : { data }) as never;
}

async function createCustomFood(db: Firestore, uid: string, foodId: string, name = 'Alimento') {
  await db.collection('users').doc(uid).collection('nutritionFoods').doc(foodId).set({
    id: foodId, name, nutritionPer100g: { kcal: 1, proteinG: 1, carbsG: 1, fatG: 1, fiberG: 1 },
    createdAt: Timestamp.now(), updatedAt: Timestamp.now(),
  });
}

async function recipeUpdatedAtMs(db: Firestore, uid: string, recipeId: string): Promise<number> {
  const snap = await db.collection('users').doc(uid).collection('nutritionRecipes').doc(recipeId).get();
  return (snap.data()!.updatedAt as Timestamp).toMillis();
}

async function createCatalogFood(db: Firestore, foodId: string) {
  await db.collection('nutritionFoods').doc(foodId).set({
    id: foodId, name: 'Catálogo', nutritionPer100g: { kcal: 1, proteinG: 1, carbsG: 1, fatG: 1, fiberG: 1 }, generationStatus: 'approved',
  });
}

async function createFoodLogEntry(db: Firestore, foodId: string, status: 'active' | 'hidden' | 'deprecated' = 'active') {
  await db.collection('foodLogCatalog').doc(foodId).set({
    id: foodId, name: 'Catálogo de registro', nutritionPer100g: { kcal: 1, proteinG: 1, carbsG: 1, fatG: 1, fiberG: 1 }, status,
  });
}

describe.skipIf(!enabled)('nutrition library (recipes/foods) — real Firestore Emulator integration', () => {
  let app: App;
  let db: Firestore;

  beforeAll(() => {
    app = initializeApp({ projectId: 'ajfit-rules-test' }, 'nutrition-library-integration');
    db = getFirestore(app);
  });

  afterAll(async () => {
    await deleteApp(app);
  });

  beforeEach(async () => {
    await db.recursiveDelete(db.collection('users').doc(UID)).catch(() => {});
    // `accountDeletionLocks`/`nutritionRolloutConfig` are TOP-LEVEL collections, not nested under `users/{uid}` — never swept by the recursiveDelete above.
    await db.collection('accountDeletionLocks').doc(UID).delete().catch(() => {});
    // Etapa 10 (auditoria final) — fail-closed: a operação SÓ é autorizada com
    // `locked: false` EXPLÍCITO numa configuração existente. Todo teste que não
    // for especificamente sobre o próprio kill switch precisa deste seed —
    // os testes que exercitam o kill switch (ausente/mal-formado/true) o
    // sobrescrevem/removem explicitamente nos seus próprios cenários.
    await db.collection('nutritionRolloutConfig').doc('libraryIntegrityLock').set({ locked: false });
    await db.collection('users').doc(UID).set({ profile: { name: 'Alice', email: 'a@example.com' } }, { merge: true });
  });

  describe('createNutritionRecipeV1', () => {
    it('happy path: creates the recipe and returns its id', async () => {
      await createCustomFood(db, UID, 'custom_a');
      const result = await createNutritionRecipeV1Handler(callableRequest(UID, {
        requestId: 'req-create-1', name: 'Receita', ingredients: [{ foodId: 'custom_a', grams: 100 }],
      }), db);
      expect(result.replayed).toBe(false);
      const snap = await db.collection('users').doc(UID).collection('nutritionRecipes').doc(result.recipeId).get();
      expect(snap.exists).toBe(true);
      expect(snap.data()?.name).toBe('Receita');
      // No counter/flag of the previous generation is ever written.
      expect(snap.data()).not.toHaveProperty('countersApplied');
    });

    it('unauthenticated: DENIED', async () => {
      await expect(createNutritionRecipeV1Handler(callableRequest(null, { requestId: 'r', name: 'R', ingredients: [{ foodId: 'custom_a', grams: 100 }] }), db))
        .rejects.toMatchObject({ code: 'unauthenticated' });
    });

    it('invalid payload (no ingredients): DENIED as invalid-argument', async () => {
      await expect(createNutritionRecipeV1Handler(callableRequest(UID, { requestId: 'r', name: 'R', ingredients: [] }), db))
        .rejects.toMatchObject({ code: 'invalid-argument' });
    });

    it('validates finalWeightG/servings bounds (moved here from firestore.rules — etapa 6 audit)', async () => {
      await createCustomFood(db, UID, 'custom_a');
      const base = { requestId: 'r', name: 'Soup', ingredients: [{ foodId: 'custom_a', grams: 300 }] };
      await expect(createNutritionRecipeV1Handler(callableRequest(UID, { ...base, requestId: 'r1', finalWeightG: 250, servings: 2 }), db)).resolves.toMatchObject({ replayed: false });
      await expect(createNutritionRecipeV1Handler(callableRequest(UID, { ...base, requestId: 'r2', finalWeightG: 0 }), db)).rejects.toMatchObject({ code: 'invalid-argument' });
      await expect(createNutritionRecipeV1Handler(callableRequest(UID, { ...base, requestId: 'r3', finalWeightG: 10001 }), db)).rejects.toMatchObject({ code: 'invalid-argument' });
      await expect(createNutritionRecipeV1Handler(callableRequest(UID, { ...base, requestId: 'r4', servings: 0 }), db)).rejects.toMatchObject({ code: 'invalid-argument' });
      await expect(createNutritionRecipeV1Handler(callableRequest(UID, { ...base, requestId: 'r5', servings: 2.5 }), db)).rejects.toMatchObject({ code: 'invalid-argument' });
      await expect(createNutritionRecipeV1Handler(callableRequest(UID, { ...base, requestId: 'r6', servings: 101 }), db)).rejects.toMatchObject({ code: 'invalid-argument' });
      // Not an allow-listed field at all.
      await expect(createNutritionRecipeV1Handler(callableRequest(UID, { ...base, requestId: 'r7', caloriesPerGram: 1 }), db)).rejects.toMatchObject({ code: 'invalid-argument' });
    });

    it('etapa 7 — accepts up to MAX_RECIPE_INGREDIENTS (raised from 6 to 12) and rejects one past it, atomically', async () => {
      const foodIds = await Promise.all(Array.from({ length: 13 }, (_, i) => `custom_cap_${i}`).map(async (foodId) => {
        await createCustomFood(db, UID, foodId); return foodId;
      }));
      const atCap = foodIds.slice(0, 12).map((foodId) => ({ foodId, grams: 10 }));
      const overCap = foodIds.map((foodId) => ({ foodId, grams: 10 }));
      await expect(createNutritionRecipeV1Handler(callableRequest(UID, { requestId: 'cap-ok', name: 'No limite', ingredients: atCap }), db))
        .resolves.toMatchObject({ replayed: false });
      await expect(createNutritionRecipeV1Handler(callableRequest(UID, { requestId: 'cap-over', name: 'Acima do limite', ingredients: overCap }), db))
        .rejects.toMatchObject({ code: 'invalid-argument', message: 'INVALID_RECIPE' });
      const list = await db.collection('users').doc(UID).collection('nutritionRecipes').where('name', '==', 'Acima do limite').get();
      expect(list.size).toBe(0);
    });

    it('a referenced custom_ food that does not exist: DENIED atomically — nothing is written (not even for a SECOND, existing ingredient)', async () => {
      await createCustomFood(db, UID, 'custom_a');
      await expect(createNutritionRecipeV1Handler(callableRequest(UID, {
        requestId: 'req-ghost', name: 'Receita', ingredients: [{ foodId: 'custom_a', grams: 100 }, { foodId: 'custom_ghost', grams: 50 }],
      }), db)).rejects.toMatchObject({ code: 'not-found', message: 'RECIPE_INGREDIENT_NOT_FOUND:custom_ghost' });
      const list = await db.collection('users').doc(UID).collection('nutritionRecipes').get();
      expect(list.size).toBe(0);
    });

    // Etapa 10 (auditoria final, achado M1) — a verificação de existência
    // real agora cobre os 3 namespaces de ingrediente, não só `custom_`.
    it('nf_ (catálogo de geração): um ingrediente inexistente é NEGADO; um existente é ACEITO', async () => {
      await expect(createNutritionRecipeV1Handler(callableRequest(UID, {
        requestId: 'req-nf-ghost', name: 'Receita', ingredients: [{ foodId: 'nf_inventado123', grams: 100 }],
      }), db)).rejects.toMatchObject({ code: 'not-found', message: 'RECIPE_INGREDIENT_NOT_FOUND:nf_inventado123' });
      await createCatalogFood(db, 'nf_real_123');
      await expect(createNutritionRecipeV1Handler(callableRequest(UID, {
        requestId: 'req-nf-real', name: 'Receita', ingredients: [{ foodId: 'nf_real_123', grams: 100 }],
      }), db)).resolves.toMatchObject({ replayed: false });
    });

    it('flc_ (catálogo de registro alimentar): inexistente é NEGADO; status "deprecated" é tratado como indisponível (NEGADO); status "active" é ACEITO', async () => {
      await expect(createNutritionRecipeV1Handler(callableRequest(UID, {
        requestId: 'req-flc-ghost', name: 'Receita', ingredients: [{ foodId: 'flc_inventado123', grams: 100 }],
      }), db)).rejects.toMatchObject({ code: 'not-found', message: 'RECIPE_INGREDIENT_NOT_FOUND:flc_inventado123' });
      await createFoodLogEntry(db, 'flc_deprecated_1', 'deprecated');
      await expect(createNutritionRecipeV1Handler(callableRequest(UID, {
        requestId: 'req-flc-deprecated', name: 'Receita', ingredients: [{ foodId: 'flc_deprecated_1', grams: 100 }],
      }), db)).rejects.toMatchObject({ code: 'not-found', message: 'RECIPE_INGREDIENT_NOT_FOUND:flc_deprecated_1' });
      await createFoodLogEntry(db, 'flc_active_1', 'active');
      await expect(createNutritionRecipeV1Handler(callableRequest(UID, {
        requestId: 'req-flc-active', name: 'Receita', ingredients: [{ foodId: 'flc_active_1', grams: 100 }],
      }), db)).resolves.toMatchObject({ replayed: false });
    });

    it('namespace de ingrediente desconhecido (nem custom_/nf_/flc_): NEGADO', async () => {
      await expect(createNutritionRecipeV1Handler(callableRequest(UID, {
        requestId: 'req-unknown-ns', name: 'Receita', ingredients: [{ foodId: 'weird_namespace_123', grams: 100 }],
      }), db)).rejects.toMatchObject({ code: 'not-found', message: 'RECIPE_INGREDIENT_NOT_FOUND:weird_namespace_123' });
    });

    it('IDEMPOTENT: the same requestId replayed returns the SAME recipeId, never creates a duplicate', async () => {
      await createCustomFood(db, UID, 'custom_a');
      const input = { requestId: 'req-idem-1', name: 'Receita', ingredients: [{ foodId: 'custom_a', grams: 100 }] };
      const first = await createNutritionRecipeV1Handler(callableRequest(UID, input), db);
      const second = await createNutritionRecipeV1Handler(callableRequest(UID, input), db);
      expect(second.recipeId).toBe(first.recipeId);
      expect(second.replayed).toBe(true);
      const list = await db.collection('users').doc(UID).collection('nutritionRecipes').get();
      expect(list.size).toBe(1);
    });

    it('a REUSED requestId with a DIFFERENT payload is rejected (already-exists), never silently overwrites the original', async () => {
      await createCustomFood(db, UID, 'custom_a');
      await createNutritionRecipeV1Handler(callableRequest(UID, { requestId: 'req-conflict', name: 'Original', ingredients: [{ foodId: 'custom_a', grams: 100 }] }), db);
      await expect(createNutritionRecipeV1Handler(callableRequest(UID, { requestId: 'req-conflict', name: 'Outra', ingredients: [{ foodId: 'custom_a', grams: 100 }] }), db))
        .rejects.toMatchObject({ code: 'already-exists' });
    });

    it('CONCURRENCY: two concurrent creates with the SAME requestId never produce two documents', async () => {
      await createCustomFood(db, UID, 'custom_a');
      const input = { requestId: 'req-concurrent-create', name: 'Receita', ingredients: [{ foodId: 'custom_a', grams: 100 }] };
      const [a, b] = await Promise.all([
        createNutritionRecipeV1Handler(callableRequest(UID, input), db),
        createNutritionRecipeV1Handler(callableRequest(UID, input), db),
      ]);
      expect(a.recipeId).toBe(b.recipeId);
      const list = await db.collection('users').doc(UID).collection('nutritionRecipes').get();
      expect(list.size).toBe(1);
    });

    it('ACCOUNT_INACTIVE: a locked account is denied', async () => {
      await db.collection('accountDeletionLocks').doc(UID).set({ lockedAt: Timestamp.now() });
      await createCustomFood(db, UID, 'custom_a');
      await expect(createNutritionRecipeV1Handler(callableRequest(UID, { requestId: 'r', name: 'R', ingredients: [{ foodId: 'custom_a', grams: 100 }] }), db))
        .rejects.toMatchObject({ code: 'failed-precondition', message: 'ACCOUNT_INACTIVE' });
    });

    it('KILL SWITCH: libraryIntegrityLock.locked=true denies creation too (ajuste pontual #2 — todas as 4 operações respeitam o mesmo switch)', async () => {
      await createCustomFood(db, UID, 'custom_a');
      await db.collection('nutritionRolloutConfig').doc('libraryIntegrityLock').set({ locked: true });
      await expect(createNutritionRecipeV1Handler(callableRequest(UID, { requestId: 'r', name: 'R', ingredients: [{ foodId: 'custom_a', grams: 100 }] }), db))
        .rejects.toMatchObject({ code: 'unavailable', message: 'NUTRITION_LIBRARY_WRITES_LOCKED' });
      const list = await db.collection('users').doc(UID).collection('nutritionRecipes').get();
      expect(list.size).toBe(0);
    });
  });

  describe('updateNutritionRecipeV1', () => {
    it('happy path: adds/removes ingredients', async () => {
      await createCustomFood(db, UID, 'custom_a');
      await createCustomFood(db, UID, 'custom_b');
      const created = await createNutritionRecipeV1Handler(callableRequest(UID, { requestId: 'r1', name: 'R', ingredients: [{ foodId: 'custom_a', grams: 100 }] }), db);
      const expectedUpdatedAtMs = await recipeUpdatedAtMs(db, UID, created.recipeId);
      await updateNutritionRecipeV1Handler(callableRequest(UID, { recipeId: created.recipeId, requestId: 'u1', expectedUpdatedAtMs, name: 'R2', ingredients: [{ foodId: 'custom_b', grams: 50 }] }), db);
      const snap = await db.collection('users').doc(UID).collection('nutritionRecipes').doc(created.recipeId).get();
      expect(snap.data()?.name).toBe('R2');
      expect(snap.data()?.ingredients).toEqual([{ foodId: 'custom_b', grams: 50 }]);
    });

    it('recipe does not exist: DENIED as not-found', async () => {
      await createCustomFood(db, UID, 'custom_a');
      await expect(updateNutritionRecipeV1Handler(callableRequest(UID, { recipeId: 'recipe_ghost', requestId: 'u1', expectedUpdatedAtMs: 0, name: 'R', ingredients: [{ foodId: 'custom_a', grams: 100 }] }), db))
        .rejects.toMatchObject({ code: 'not-found', message: 'RECIPE_NOT_FOUND' });
    });

    it('invalid payload (missing expectedUpdatedAtMs): DENIED as invalid-argument', async () => {
      await createCustomFood(db, UID, 'custom_a');
      const created = await createNutritionRecipeV1Handler(callableRequest(UID, { requestId: 'r1', name: 'R', ingredients: [{ foodId: 'custom_a', grams: 100 }] }), db);
      await expect(updateNutritionRecipeV1Handler(callableRequest(UID, { recipeId: created.recipeId, requestId: 'u1', name: 'R2', ingredients: [{ foodId: 'custom_a', grams: 100 }] }), db))
        .rejects.toMatchObject({ code: 'invalid-argument' });
    });

    it('a NEWLY referenced custom_ food that does not exist: DENIED atomically — the recipe keeps its OLD ingredients', async () => {
      await createCustomFood(db, UID, 'custom_a');
      const created = await createNutritionRecipeV1Handler(callableRequest(UID, { requestId: 'r1', name: 'R', ingredients: [{ foodId: 'custom_a', grams: 100 }] }), db);
      const expectedUpdatedAtMs = await recipeUpdatedAtMs(db, UID, created.recipeId);
      await expect(updateNutritionRecipeV1Handler(callableRequest(UID, { recipeId: created.recipeId, requestId: 'u1', expectedUpdatedAtMs, name: 'R', ingredients: [{ foodId: 'custom_ghost', grams: 100 }] }), db))
        .rejects.toMatchObject({ code: 'not-found', message: 'RECIPE_INGREDIENT_NOT_FOUND:custom_ghost' });
      const snap = await db.collection('users').doc(UID).collection('nutritionRecipes').doc(created.recipeId).get();
      expect(snap.data()?.ingredients).toEqual([{ foodId: 'custom_a', grams: 100 }]);
    });

    it('DADOS LEGADOS: editing a recipe seeded with the PREVIOUS generation\'s shape (countersApplied: true, no createRequestFingerprint) succeeds and strips the stale field', async () => {
      await createCustomFood(db, UID, 'custom_a');
      await createCustomFood(db, UID, 'custom_b');
      const ref = db.collection('users').doc(UID).collection('nutritionRecipes').doc('recipe_legacy');
      await ref.set({ id: 'recipe_legacy', name: 'Legado', ingredients: [{ foodId: 'custom_a', grams: 100 }], countersApplied: true, createdAt: Timestamp.now(), updatedAt: Timestamp.now() });
      const expectedUpdatedAtMs = await recipeUpdatedAtMs(db, UID, 'recipe_legacy');
      await updateNutritionRecipeV1Handler(callableRequest(UID, { recipeId: 'recipe_legacy', requestId: 'u1', expectedUpdatedAtMs, name: 'Legado editado', ingredients: [{ foodId: 'custom_b', grams: 50 }] }), db);
      const snap = await ref.get();
      expect(snap.data()?.name).toBe('Legado editado');
      expect(snap.data()).not.toHaveProperty('countersApplied');
    });

    // Ajuste pontual #4 (auditoria 2026-12): idempotência de update, especialmente
    // requisições repetidas/atrasadas após uma edição mais recente.
    it('IDEMPOTENT: a repeated/delayed update with the SAME requestId replays the cached result — never reapplies, never errors', async () => {
      await createCustomFood(db, UID, 'custom_a');
      const created = await createNutritionRecipeV1Handler(callableRequest(UID, { requestId: 'r1', name: 'R', ingredients: [{ foodId: 'custom_a', grams: 100 }] }), db);
      const expectedUpdatedAtMs = await recipeUpdatedAtMs(db, UID, created.recipeId);
      const payload = { recipeId: created.recipeId, requestId: 'u1', expectedUpdatedAtMs, name: 'R2', ingredients: [{ foodId: 'custom_a', grams: 100 }] };
      const first = await updateNutritionRecipeV1Handler(callableRequest(UID, payload), db);
      const secondUpdatedAtMs = await recipeUpdatedAtMs(db, UID, created.recipeId);
      // The delayed/repeated call still carries the OLD expectedUpdatedAtMs (the base version it was built from) —
      // it is recognized as the SAME request and replayed, never rejected for being "stale".
      const second = await updateNutritionRecipeV1Handler(callableRequest(UID, payload), db);
      expect(first.replayed).toBe(false);
      expect(second.replayed).toBe(true);
      expect(second.recipeId).toBe(first.recipeId);
      expect(await recipeUpdatedAtMs(db, UID, created.recipeId)).toBe(secondUpdatedAtMs); // no second write happened
    });

    it('CONCURRENCY: two concurrent updates with the SAME requestId never apply twice', async () => {
      await createCustomFood(db, UID, 'custom_a');
      const created = await createNutritionRecipeV1Handler(callableRequest(UID, { requestId: 'r1', name: 'R', ingredients: [{ foodId: 'custom_a', grams: 100 }] }), db);
      const expectedUpdatedAtMs = await recipeUpdatedAtMs(db, UID, created.recipeId);
      const payload = { recipeId: created.recipeId, requestId: 'u1', expectedUpdatedAtMs, name: 'R2', ingredients: [{ foodId: 'custom_a', grams: 100 }] };
      const [a, b] = await Promise.all([
        updateNutritionRecipeV1Handler(callableRequest(UID, payload), db),
        updateNutritionRecipeV1Handler(callableRequest(UID, payload), db),
      ]);
      expect([a.replayed, b.replayed].sort()).toEqual([false, true]);
    });

    it('DELAYED/STALE UPDATE NEVER REVERTS A NEWER EDIT: a late request built from an OLD version is rejected (aborted/RECIPE_CHANGED), the newer edit survives untouched', async () => {
      await createCustomFood(db, UID, 'custom_a');
      await createCustomFood(db, UID, 'custom_b');
      const created = await createNutritionRecipeV1Handler(callableRequest(UID, { requestId: 'r1', name: 'Original', ingredients: [{ foodId: 'custom_a', grams: 100 }] }), db);
      const staleExpectedUpdatedAtMs = await recipeUpdatedAtMs(db, UID, created.recipeId);
      // A NEWER edit lands first (e.g. the user tried again from a fresh load, or another device).
      await updateNutritionRecipeV1Handler(callableRequest(UID, {
        recipeId: created.recipeId, requestId: 'u-new', expectedUpdatedAtMs: staleExpectedUpdatedAtMs, name: 'Edição recente', ingredients: [{ foodId: 'custom_b', grams: 80 }],
      }), db);
      // The DELAYED request — built from the version BEFORE the newer edit, with a DIFFERENT requestId
      // (simulating a genuinely separate, late-arriving attempt) — must never silently win.
      await expect(updateNutritionRecipeV1Handler(callableRequest(UID, {
        recipeId: created.recipeId, requestId: 'u-delayed', expectedUpdatedAtMs: staleExpectedUpdatedAtMs, name: 'Edição atrasada e obsoleta', ingredients: [{ foodId: 'custom_a', grams: 999 }],
      }), db)).rejects.toMatchObject({ code: 'aborted', message: 'RECIPE_CHANGED' });
      const snap = await db.collection('users').doc(UID).collection('nutritionRecipes').doc(created.recipeId).get();
      expect(snap.data()?.name).toBe('Edição recente'); // the newer edit is intact — never overwritten by the stale one
      expect(snap.data()?.ingredients).toEqual([{ foodId: 'custom_b', grams: 80 }]);
    });

    it('a reused requestId with a DIFFERENT payload at the same base version is rejected (already-exists), never applies either version ambiguously', async () => {
      await createCustomFood(db, UID, 'custom_a');
      await createCustomFood(db, UID, 'custom_b');
      const created = await createNutritionRecipeV1Handler(callableRequest(UID, { requestId: 'r1', name: 'R', ingredients: [{ foodId: 'custom_a', grams: 100 }] }), db);
      const expectedUpdatedAtMs = await recipeUpdatedAtMs(db, UID, created.recipeId);
      await updateNutritionRecipeV1Handler(callableRequest(UID, { recipeId: created.recipeId, requestId: 'u-conflict', expectedUpdatedAtMs, name: 'Versão A', ingredients: [{ foodId: 'custom_a', grams: 100 }] }), db);
      await expect(updateNutritionRecipeV1Handler(callableRequest(UID, { recipeId: created.recipeId, requestId: 'u-conflict', expectedUpdatedAtMs, name: 'Versão B', ingredients: [{ foodId: 'custom_b', grams: 50 }] }), db))
        .rejects.toMatchObject({ code: 'already-exists', message: 'RECIPE_REQUEST_CONFLICT' });
      const snap = await db.collection('users').doc(UID).collection('nutritionRecipes').doc(created.recipeId).get();
      expect(snap.data()?.name).toBe('Versão A'); // the first, successfully-applied write is never silently replaced
    });

    it('ACCOUNT_INACTIVE: a locked account is denied', async () => {
      await createCustomFood(db, UID, 'custom_a');
      const created = await createNutritionRecipeV1Handler(callableRequest(UID, { requestId: 'r1', name: 'R', ingredients: [{ foodId: 'custom_a', grams: 100 }] }), db);
      const expectedUpdatedAtMs = await recipeUpdatedAtMs(db, UID, created.recipeId);
      await db.collection('accountDeletionLocks').doc(UID).set({ lockedAt: Timestamp.now() });
      await expect(updateNutritionRecipeV1Handler(callableRequest(UID, { recipeId: created.recipeId, requestId: 'u1', expectedUpdatedAtMs, name: 'R2', ingredients: [{ foodId: 'custom_a', grams: 100 }] }), db))
        .rejects.toMatchObject({ code: 'failed-precondition', message: 'ACCOUNT_INACTIVE' });
    });

    it('KILL SWITCH: libraryIntegrityLock.locked=true denies the edit too — the recipe keeps its old content', async () => {
      await createCustomFood(db, UID, 'custom_a');
      const created = await createNutritionRecipeV1Handler(callableRequest(UID, { requestId: 'r1', name: 'R', ingredients: [{ foodId: 'custom_a', grams: 100 }] }), db);
      const expectedUpdatedAtMs = await recipeUpdatedAtMs(db, UID, created.recipeId);
      await db.collection('nutritionRolloutConfig').doc('libraryIntegrityLock').set({ locked: true });
      await expect(updateNutritionRecipeV1Handler(callableRequest(UID, { recipeId: created.recipeId, requestId: 'u1', expectedUpdatedAtMs, name: 'R2', ingredients: [{ foodId: 'custom_a', grams: 100 }] }), db))
        .rejects.toMatchObject({ code: 'unavailable', message: 'NUTRITION_LIBRARY_WRITES_LOCKED' });
      const snap = await db.collection('users').doc(UID).collection('nutritionRecipes').doc(created.recipeId).get();
      expect(snap.data()?.name).toBe('R');
    });
  });

  describe('deleteNutritionRecipeV1', () => {
    it('happy path: deletes the recipe and atomically removes it from favoriteRecipeIds', async () => {
      await createCustomFood(db, UID, 'custom_a');
      const created = await createNutritionRecipeV1Handler(callableRequest(UID, { requestId: 'r1', name: 'R', ingredients: [{ foodId: 'custom_a', grams: 100 }] }), db);
      await db.collection('users').doc(UID).collection('nutritionPreferences').doc('current').set({ favoriteFoodIds: [], favoriteRecipeIds: [created.recipeId], updatedAt: Timestamp.now() });
      await deleteNutritionRecipeV1Handler(callableRequest(UID, { recipeId: created.recipeId }), db);
      expect((await db.collection('users').doc(UID).collection('nutritionRecipes').doc(created.recipeId).get()).exists).toBe(false);
      const prefs = await db.collection('users').doc(UID).collection('nutritionPreferences').doc('current').get();
      expect(prefs.data()?.favoriteRecipeIds).not.toContain(created.recipeId);
    });

    it('IDEMPOTENT: deleting an already-deleted/non-existent recipe is a no-op, never an error', async () => {
      await expect(deleteNutritionRecipeV1Handler(callableRequest(UID, { recipeId: 'recipe_never_existed' }), db)).resolves.toEqual({ status: 'deleted' });
    });

    it('never alters an already-logged diary item\'s frozen snapshot (history preservation)', async () => {
      await createCustomFood(db, UID, 'custom_a');
      const created = await createNutritionRecipeV1Handler(callableRequest(UID, { requestId: 'r1', name: 'R', ingredients: [{ foodId: 'custom_a', grams: 100 }] }), db);
      const itemRef = db.collection('users').doc(UID).collection('nutritionDailyLogs').doc('2026-12-01').collection('meals').doc('lunch').collection('items').doc('di_test');
      await itemRef.set({
        id: 'di_test', source: 'recipe', foodId: created.recipeId, grams: 100,
        snapshot: { name: 'R', kcal: 300, proteinG: 10, carbsG: 30, fatG: 6 }, loggedAt: Timestamp.now(), revision: 0,
      });
      await deleteNutritionRecipeV1Handler(callableRequest(UID, { recipeId: created.recipeId }), db);
      const after = await itemRef.get();
      expect(after.data()?.snapshot.kcal).toBe(300); // byte-for-byte unchanged — diary history is fully decoupled from the recipe's own lifecycle
    });

    it('KILL SWITCH: libraryIntegrityLock.locked=true denies recipe deletion too — the recipe is never removed', async () => {
      await createCustomFood(db, UID, 'custom_a');
      const created = await createNutritionRecipeV1Handler(callableRequest(UID, { requestId: 'r1', name: 'R', ingredients: [{ foodId: 'custom_a', grams: 100 }] }), db);
      await db.collection('nutritionRolloutConfig').doc('libraryIntegrityLock').set({ locked: true });
      await expect(deleteNutritionRecipeV1Handler(callableRequest(UID, { recipeId: created.recipeId }), db))
        .rejects.toMatchObject({ code: 'unavailable', message: 'NUTRITION_LIBRARY_WRITES_LOCKED' });
      expect((await db.collection('users').doc(UID).collection('nutritionRecipes').doc(created.recipeId).get()).exists).toBe(true);
    });
  });

  describe('deleteCustomFoodV1', () => {
    it('happy path: deletes an unreferenced food and atomically removes it from favoriteFoodIds', async () => {
      await createCustomFood(db, UID, 'custom_a');
      await db.collection('users').doc(UID).collection('nutritionPreferences').doc('current').set({ favoriteFoodIds: ['custom_a'], favoriteRecipeIds: [], updatedAt: Timestamp.now() });
      await deleteCustomFoodV1Handler(callableRequest(UID, { foodId: 'custom_a' }), db);
      expect((await db.collection('users').doc(UID).collection('nutritionFoods').doc('custom_a').get()).exists).toBe(false);
      const prefs = await db.collection('users').doc(UID).collection('nutritionPreferences').doc('current').get();
      expect(prefs.data()?.favoriteFoodIds).not.toContain('custom_a');
    });

    it('IDEMPOTENT: deleting an already-deleted/non-existent food is a no-op, never an error', async () => {
      await expect(deleteCustomFoodV1Handler(callableRequest(UID, { foodId: 'custom_never_existed' }), db)).resolves.toEqual({ status: 'deleted' });
    });

    it('CENÁRIO CENTRAL DA AUDITORIA: a food referenced by a real recipe is BLOCKED, and the error carries the dependent recipe list', async () => {
      await createCustomFood(db, UID, 'custom_a');
      const created = await createNutritionRecipeV1Handler(callableRequest(UID, { requestId: 'r1', name: 'Sopa de teste', ingredients: [{ foodId: 'custom_a', grams: 100 }] }), db);
      await expect(deleteCustomFoodV1Handler(callableRequest(UID, { foodId: 'custom_a' }), db))
        .rejects.toMatchObject({ code: 'failed-precondition', message: 'FOOD_IN_USE', details: { recipes: [{ id: created.recipeId, name: 'Sopa de teste' }] } });
      expect((await db.collection('users').doc(UID).collection('nutritionFoods').doc('custom_a').get()).exists).toBe(true);
    });

    it('DADOS LEGADOS: a food seeded with a STALE recipeReferenceCount: 0 from the previous generation, but genuinely referenced by a real recipe, is STILL correctly blocked — the stale field is never consulted', async () => {
      const ref = db.collection('users').doc(UID).collection('nutritionFoods').doc('custom_legacy');
      await ref.set({ id: 'custom_legacy', name: 'Legado', nutritionPer100g: { kcal: 1, proteinG: 1, carbsG: 1, fatG: 1, fiberG: 1 }, recipeReferenceCount: 0, createdAt: Timestamp.now(), updatedAt: Timestamp.now() });
      await db.collection('users').doc(UID).collection('nutritionRecipes').doc('recipe_legacy_user').set({
        id: 'recipe_legacy_user', name: 'Receita legada', ingredients: [{ foodId: 'custom_legacy', grams: 100 }], createdAt: Timestamp.now(), updatedAt: Timestamp.now(),
      });
      await expect(deleteCustomFoodV1Handler(callableRequest(UID, { foodId: 'custom_legacy' }), db))
        .rejects.toMatchObject({ code: 'failed-precondition', message: 'FOOD_IN_USE' });
    });

    it('DADOS LEGADOS (sentido inverso): a food seeded with a STALE recipeReferenceCount: 99 but genuinely UNreferenced deletes successfully — the stale field never blocks a safe deletion either', async () => {
      const ref = db.collection('users').doc(UID).collection('nutritionFoods').doc('custom_legacy2');
      await ref.set({ id: 'custom_legacy2', name: 'Legado2', nutritionPer100g: { kcal: 1, proteinG: 1, carbsG: 1, fatG: 1, fiberG: 1 }, recipeReferenceCount: 99, createdAt: Timestamp.now(), updatedAt: Timestamp.now() });
      await deleteCustomFoodV1Handler(callableRequest(UID, { foodId: 'custom_legacy2' }), db);
      expect((await ref.get()).exists).toBe(false);
    });

    it('unaffected by a historical diary log (never a current recipe ingredient)', async () => {
      await createCustomFood(db, UID, 'custom_simple');
      const itemRef = db.collection('users').doc(UID).collection('nutritionDailyLogs').doc('2026-12-01').collection('meals').doc('dinner').collection('items').doc('di_simple');
      await itemRef.set({ id: 'di_simple', source: 'custom_food', foodId: 'custom_simple', grams: 100, snapshot: { name: 'Simples', kcal: 200, proteinG: 8, carbsG: 20, fatG: 4 }, loggedAt: Timestamp.now(), revision: 0 });
      await deleteCustomFoodV1Handler(callableRequest(UID, { foodId: 'custom_simple' }), db);
      expect((await db.collection('users').doc(UID).collection('nutritionFoods').doc('custom_simple').get()).exists).toBe(false);
      expect((await itemRef.get()).data()?.snapshot.kcal).toBe(200); // untouched
    });

    it('CONCORRÊNCIA — CENÁRIO 1 DA AUDITORIA, agora corrigido: criar uma receita e excluir o alimento que ela usa, disparados ao mesmo tempo, SEMPRE serializam para um estado final consistente (nunca uma referência pendurada)', async () => {
      await createCustomFood(db, UID, 'custom_race');
      const createCall = createNutritionRecipeV1Handler(callableRequest(UID, { requestId: 'req-race', name: 'Nova receita', ingredients: [{ foodId: 'custom_race', grams: 100 }] }), db);
      const deleteCall = deleteCustomFoodV1Handler(callableRequest(UID, { foodId: 'custom_race' }), db);
      const [createResult, deleteResult] = await Promise.allSettled([createCall, deleteCall]);
      const foodSnap = await db.collection('users').doc(UID).collection('nutritionFoods').doc('custom_race').get();
      if (createResult.status === 'fulfilled') {
        // The recipe won: the food must still exist, and the delete must have been rejected as FOOD_IN_USE.
        expect(foodSnap.exists).toBe(true);
        expect(deleteResult.status).toBe('rejected');
        if (deleteResult.status === 'rejected') expect(deleteResult.reason).toMatchObject({ code: 'failed-precondition', message: 'FOOD_IN_USE' });
      } else {
        // The deletion won: the food is gone, and the recipe creation must have failed (ingredient no longer exists).
        expect(foodSnap.exists).toBe(false);
        expect(deleteResult.status).toBe('fulfilled');
      }
      // Whichever won, there is NEVER a recipe left pointing at a deleted food —
      // the exact dangling reference the original audit (Achado 1) reproduced.
      const recipes = await db.collection('users').doc(UID).collection('nutritionRecipes').get();
      for (const recipe of recipes.docs) {
        for (const ingredient of (recipe.data().ingredients as { foodId: string }[])) {
          if (ingredient.foodId === 'custom_race') expect(foodSnap.exists).toBe(true);
        }
      }
    });

    it('unauthenticated: DENIED', async () => {
      await expect(deleteCustomFoodV1Handler(callableRequest(null, { foodId: 'custom_a' }), db)).rejects.toMatchObject({ code: 'unauthenticated' });
    });

    it('ACCOUNT_INACTIVE: a locked account is denied', async () => {
      await createCustomFood(db, UID, 'custom_a');
      await db.collection('accountDeletionLocks').doc(UID).set({ lockedAt: Timestamp.now() });
      await expect(deleteCustomFoodV1Handler(callableRequest(UID, { foodId: 'custom_a' }), db))
        .rejects.toMatchObject({ code: 'failed-precondition', message: 'ACCOUNT_INACTIVE' });
    });

    // Ajuste pontual #2 (auditoria 2026-12) — JANELA DE ROLLOUT/ROLLBACK:
    // `deleteCustomFoodV1` NUNCA confia em nada que uma Rules version
    // (antiga ou nova) tenha permitido ou impedido — ele relê as receitas
    // reais a cada chamada. Isto prova que, mesmo num cenário em que as
    // Rules antigas (contador) ainda estivessem ativas e um cliente
    // antigo tivesse acabado de escrever uma receita diretamente (sem
    // tocar em nenhum contador), a exclusão seguinte via Cloud Function
    // AINDA bloqueia corretamente — a integridade nunca depende de QUAL
    // Rules está publicada no momento, nem antes nem depois de um rollback.
    it('JANELA DE TRANSIÇÃO/ROLLBACK: uma receita escrita diretamente (simulando um cliente antigo sob as Rules antigas, ou uma reversão das Rules novas) ainda bloqueia a exclusão corretamente', async () => {
      await createCustomFood(db, UID, 'custom_transition');
      // Escrita direta via Admin SDK, bypass total de Rules — exatamente o que
      // um cliente antigo faria sob as Rules antigas (ou um cliente sob Rules
      // revertidas num rollback), sem tocar em nenhum contador/flag.
      await db.collection('users').doc(UID).collection('nutritionRecipes').doc('recipe_old_client_direct').set({
        id: 'recipe_old_client_direct', name: 'Receita de cliente antigo',
        ingredients: [{ foodId: 'custom_transition', grams: 100 }],
        createdAt: Timestamp.now(), updatedAt: Timestamp.now(),
      });
      await expect(deleteCustomFoodV1Handler(callableRequest(UID, { foodId: 'custom_transition' }), db))
        .rejects.toMatchObject({ code: 'failed-precondition', message: 'FOOD_IN_USE', details: { recipes: [{ id: 'recipe_old_client_direct', name: 'Receita de cliente antigo' }] } });
      expect((await db.collection('users').doc(UID).collection('nutritionFoods').doc('custom_transition').get()).exists).toBe(true);
    });

    // Cenário exato apontado na revisão do relatório: a receita legada NÃO
    // existe ainda no momento da exclusão — ela é escrita pelo cliente
    // antigo DEPOIS que a transação de `deleteCustomFoodV1` já concluiu.
    // Isto reproduz, sem o kill switch, o limite estrutural da função: ela
    // só pode verificar o que existe NO MOMENTO em que roda, nunca uma
    // escrita futura. Prova que a única defesa real é impedir que esta
    // exclusão aconteça enquanto escritas diretas legadas ainda forem
    // possíveis — exatamente o que `libraryIntegrityLock` (ver próximo
    // teste) existe para garantir.
    it('CENÁRIO EXATO REPRODUZIDO: delete bem-sucedido SEGUIDO de escrita direta legada cria uma referência pendurada — nada na própria função pode impedir isto', async () => {
      await createCustomFood(db, UID, 'custom_after_delete');
      // 1) Cliente antigo "seleciona um alimento" — nenhuma receita o usa ainda.
      // 2) `deleteCustomFoodV1` verifica dependências (nenhuma) e exclui.
      await expect(deleteCustomFoodV1Handler(callableRequest(UID, { foodId: 'custom_after_delete' }), db)).resolves.toEqual({ status: 'deleted' });
      expect((await db.collection('users').doc(UID).collection('nutritionFoods').doc('custom_after_delete').get()).exists).toBe(false);
      // 3) DEPOIS da conclusão da transação, o cliente antigo grava diretamente uma
      // receita referenciando o alimento já excluído — exatamente como as Rules
      // antigas permitiriam (escrita direta via Admin SDK aqui simula isso).
      await db.collection('users').doc(UID).collection('nutritionRecipes').doc('recipe_dangling_after_delete').set({
        id: 'recipe_dangling_after_delete', name: 'Receita pendurada',
        ingredients: [{ foodId: 'custom_after_delete', grams: 100 }],
        createdAt: Timestamp.now(), updatedAt: Timestamp.now(),
      });
      // A referência pendurada agora existe de fato — nenhuma leitura feita DENTRO
      // da transação de exclusão (já concluída) poderia jamais ter visto isto.
      const dangling = await db.collection('users').doc(UID).collection('nutritionRecipes').doc('recipe_dangling_after_delete').get();
      expect(dangling.exists).toBe(true);
      expect(dangling.data()?.ingredients[0].foodId).toBe('custom_after_delete');
    });

    // Ajuste pontual #2 — ESTRATÉGIA DE ATIVAÇÃO/DESATIVAÇÃO: o kill switch
    // `nutritionRolloutConfig/libraryIntegrityLock.locked` fecha o cenário
    // acima na raiz — ao impedir a PRÓPRIA EXCLUSÃO de acontecer enquanto
    // escritas diretas legadas ainda forem possíveis (Rules antigas ainda
    // ativas, ou um rollback das Rules novas em andamento), nunca chega a
    // existir um alimento excluído para a escrita direta legada apontar.
    it('KILL SWITCH ENGAJADO: com libraryIntegrityLock.locked=true, a exclusão é recusada ANTES de qualquer escrita — o alimento nunca é excluído, e a escrita direta legada subsequente aponta para um alimento que ainda existe', async () => {
      await createCustomFood(db, UID, 'custom_locked');
      await db.collection('nutritionRolloutConfig').doc('libraryIntegrityLock').set({ locked: true });
      await expect(deleteCustomFoodV1Handler(callableRequest(UID, { foodId: 'custom_locked' }), db))
        .rejects.toMatchObject({ code: 'unavailable', message: 'NUTRITION_LIBRARY_WRITES_LOCKED' });
      // O alimento NUNCA foi excluído — a escrita direta legada subsequente (que as
      // Rules antigas permitiriam) referencia um alimento real, nunca uma referência pendurada.
      expect((await db.collection('users').doc(UID).collection('nutritionFoods').doc('custom_locked').get()).exists).toBe(true);
      await db.collection('users').doc(UID).collection('nutritionRecipes').doc('recipe_still_valid').set({
        id: 'recipe_still_valid', name: 'Receita de cliente antigo', ingredients: [{ foodId: 'custom_locked', grams: 100 }],
        createdAt: Timestamp.now(), updatedAt: Timestamp.now(),
      });
      const recipe = await db.collection('users').doc(UID).collection('nutritionRecipes').doc('recipe_still_valid').get();
      expect(recipe.exists).toBe(true); // referencia um alimento que ainda existe — nunca pendurada
    });

    it('KILL SWITCH DESTRAVADO (locked=false explícito): a operação prossegue normalmente', async () => {
      await createCustomFood(db, UID, 'custom_unlocked');
      // `beforeEach` já semeia `{ locked: false }` — este teste só confirma o caminho feliz padrão.
      await expect(deleteCustomFoodV1Handler(callableRequest(UID, { foodId: 'custom_unlocked' }), db)).resolves.toEqual({ status: 'deleted' });
    });

    // Etapa 10 (auditoria final) — INVERSÃO DELIBERADA da semântica anterior:
    // a versão antiga tratava "documento ausente" como "destravado por
    // padrão" (exatamente o oposto do que um kill switch de segurança deve
    // fazer). Agora a AUSÊNCIA do documento bloqueia por padrão — a operação
    // só é autorizada com um `locked: false` EXPLÍCITO numa configuração
    // existente.
    it('FAIL-CLOSED — AUSÊNCIA do documento de configuração BLOQUEIA a operação (nunca assume destravado)', async () => {
      await createCustomFood(db, UID, 'custom_no_config');
      await db.collection('nutritionRolloutConfig').doc('libraryIntegrityLock').delete();
      await expect(deleteCustomFoodV1Handler(callableRequest(UID, { foodId: 'custom_no_config' }), db))
        .rejects.toMatchObject({ code: 'unavailable', message: 'NUTRITION_LIBRARY_WRITES_LOCKED' });
      expect((await db.collection('users').doc(UID).collection('nutritionFoods').doc('custom_no_config').get()).exists).toBe(true);
    });

    it('FAIL-CLOSED — valor MAL-FORMADO de locked (string "false", não booleano) BLOQUEIA, nunca é tratado como destravado', async () => {
      await createCustomFood(db, UID, 'custom_malformed');
      await db.collection('nutritionRolloutConfig').doc('libraryIntegrityLock').set({ locked: 'false' });
      await expect(deleteCustomFoodV1Handler(callableRequest(UID, { foodId: 'custom_malformed' }), db))
        .rejects.toMatchObject({ code: 'unavailable', message: 'NUTRITION_LIBRARY_WRITES_LOCKED' });
      expect((await db.collection('users').doc(UID).collection('nutritionFoods').doc('custom_malformed').get()).exists).toBe(true);
    });

    it('CONCORRÊNCIA COM O KILL SWITCH ATIVO: duas chamadas concorrentes (create + delete) nunca escrevem nada enquanto locked=true', async () => {
      await createCustomFood(db, UID, 'custom_concurrent_locked');
      await db.collection('nutritionRolloutConfig').doc('libraryIntegrityLock').set({ locked: true });
      const [createResult, deleteResult] = await Promise.allSettled([
        createNutritionRecipeV1Handler(callableRequest(UID, { requestId: 'req-locked-race', name: 'R', ingredients: [{ foodId: 'custom_concurrent_locked', grams: 100 }] }), db),
        deleteCustomFoodV1Handler(callableRequest(UID, { foodId: 'custom_concurrent_locked' }), db),
      ]);
      expect(createResult.status).toBe('rejected');
      expect(deleteResult.status).toBe('rejected');
      if (createResult.status === 'rejected') expect(createResult.reason).toMatchObject({ code: 'unavailable', message: 'NUTRITION_LIBRARY_WRITES_LOCKED' });
      if (deleteResult.status === 'rejected') expect(deleteResult.reason).toMatchObject({ code: 'unavailable', message: 'NUTRITION_LIBRARY_WRITES_LOCKED' });
      expect((await db.collection('users').doc(UID).collection('nutritionFoods').doc('custom_concurrent_locked').get()).exists).toBe(true);
      const recipes = await db.collection('users').doc(UID).collection('nutritionRecipes').get();
      expect(recipes.size).toBe(0);
    });

    // Ajuste pontual #5 (auditoria 2026-12) — o limite defensivo de 1000
    // receitas NUNCA permite uma exclusão incorreta: mesmo que NENHUMA das
    // 1000 receitas lidas referencie o alimento, atingir o limite por si só
    // já significa "não é possível garantir que não existe uma 1001ª
    // dependente" — a exclusão falha fechada (`resource-exhausted`), nunca
    // prossegue como se estivesse confirmado que o alimento está livre.
    it('LIMITE DEFENSIVO DE 1000 RECEITAS: atingir o limite bloqueia a exclusão com um erro compreensível, mesmo que nenhuma das 1000 referencie o alimento', async () => {
      await createCustomFood(db, UID, 'custom_capped');
      const recipesCollection = db.collection('users').doc(UID).collection('nutritionRecipes');
      // 1000 receitas SEM qualquer relação com o alimento sendo excluído — se o limite
      // fosse ignorado, a exclusão (incorretamente) teria sucesso.
      for (let batchStart = 0; batchStart < 1000; batchStart += 500) {
        const batch = db.batch();
        for (let i = batchStart; i < batchStart + 500; i += 1) {
          batch.set(recipesCollection.doc(`recipe_filler_${i}`), {
            id: `recipe_filler_${i}`, name: `Receita ${i}`, ingredients: [{ foodId: 'custom_a', grams: 100 }],
            createdAt: Timestamp.now(), updatedAt: Timestamp.now(),
          });
        }
        await batch.commit();
      }
      await expect(deleteCustomFoodV1Handler(callableRequest(UID, { foodId: 'custom_capped' }), db))
        .rejects.toMatchObject({ code: 'resource-exhausted', message: 'TOO_MANY_RECIPES_TO_VERIFY' });
      // Nunca excluído — o erro é compreensível (código dedicado, nunca um crash/stack trace)
      // e o cliente (`deleteCustomFoodWithDependencyCheck`) o repassa para o catch genérico
      // da UI (`library.deleteError`), que já trata qualquer erro inesperado de forma amigável.
      expect((await db.collection('users').doc(UID).collection('nutritionFoods').doc('custom_capped').get()).exists).toBe(true);
    }, 30000);
  });
});
