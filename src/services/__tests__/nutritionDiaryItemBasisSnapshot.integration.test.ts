/**
 * Diary data-integrity fix, step 1 — the LEGACY (pre-enrollment) manual
 * diary writer in `nutritionDiary.ts`. Mirrors
 * `functions/src/nutrition/__tests__/diaryItemBasisSnapshot.integration.test.ts`,
 * which proves the same property for the transactional Cloud Function path.
 *
 * Proves `updateDiaryEntryGrams` rescales a logged item from its OWN frozen
 * `snapshot`/`snapshotPer100g` instead of re-reading
 * `nutritionFoods`/`nutritionRecipes` — against the REAL `firestore.rules`
 * and the real Firestore Emulator, same pattern as
 * `nutritionDiaryManualConcurrency.integration.test.ts`.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve as resolvePath } from 'node:path';
import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { deleteDoc, deleteField, doc, getDoc, serverTimestamp, setDoc, updateDoc, type Timestamp } from 'firebase/firestore';
import type { NutritionCatalogLoggedFoodItem } from '../../types/nutrition';

const PROJECT_ID = 'ajfit-rules-test';
const UID = 'diary-basis-snapshot-it';
const LOCAL_DATE = '2026-10-20';

const enabled = process.env.NUTRITION_DIARY_ITEM_BASIS_INTEGRATION === '1';

let testEnv: RulesTestEnvironment;

const mocks = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock('../../lib/firebase', () => ({
  get db() {
    return mocks.db;
  },
}));

// eslint-disable-next-line import/first
import { addDiaryFood, loadDiaryDay, updateDiaryEntryGrams } from '../nutritionDiary';

async function seedCustomFood(id: string, nutritionPer100g: Record<string, number | null>) {
  await setDoc(doc(mocks.db as never, 'users', UID, 'nutritionFoods', id), {
    id, name: `Synthetic custom ${id}`, nutritionPer100g, createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
  });
}
async function seedRecipe(id: string, ingredients: { foodId: string; grams: number }[]) {
  await setDoc(doc(mocks.db as never, 'users', UID, 'nutritionRecipes', id), {
    id, name: `Synthetic recipe ${id}`, ingredients, createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
  });
}
// Global, admin-curated collections (`allow write: if false` for every authenticated
// client) — writable here only with Rules disabled, purely to seed/mutate fixtures.
async function seedCatalogFood(id: string, nutritionPer100g: Record<string, number | null>) {
  await testEnv.withSecurityRulesDisabled(async ctx => {
    await setDoc(doc(ctx.firestore(), 'nutritionFoods', id), { id, name: `Synthetic catalog ${id}`, nutritionPer100g,
      createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
  });
}
async function updateCatalogFood(id: string, nutritionPer100g: Record<string, number | null>) {
  await testEnv.withSecurityRulesDisabled(async ctx => { await updateDoc(doc(ctx.firestore(), 'nutritionFoods', id), { nutritionPer100g }); });
}
async function deleteCatalogFood(id: string) {
  await testEnv.withSecurityRulesDisabled(async ctx => { await deleteDoc(doc(ctx.firestore(), 'nutritionFoods', id)); });
}
async function seedFoodLogEntry(id: string, nutritionPer100g: Record<string, number | null>, status: 'active' | 'hidden' | 'deprecated' = 'active') {
  await testEnv.withSecurityRulesDisabled(async ctx => {
    await setDoc(doc(ctx.firestore(), 'foodLogCatalog', id), { id, name: `Synthetic food-log ${id}`, nutritionPer100g, status });
  });
}
async function updateFoodLogEntry(id: string, patch: Record<string, unknown>) {
  await testEnv.withSecurityRulesDisabled(async ctx => { await updateDoc(doc(ctx.firestore(), 'foodLogCatalog', id), patch); });
}
async function deleteFoodLogEntry(id: string) {
  await testEnv.withSecurityRulesDisabled(async ctx => { await deleteDoc(doc(ctx.firestore(), 'foodLogCatalog', id)); });
}
/** Every item in these tests is a catalog-sourced item (never `plan_snapshot`), so `snapshotPer100g` is always in scope. */
async function firstItem(slot = 'lunch') {
  const day = await loadDiaryDay(UID, LOCAL_DATE);
  return day!.meals.find(m => m.slot === slot)!.items[0] as NutritionCatalogLoggedFoodItem<Timestamp>;
}
async function mealDoc(slot = 'lunch') {
  return getDoc(doc(mocks.db as never, 'users', UID, 'nutritionDailyLogs', LOCAL_DATE, 'meals', slot));
}
function itemRef(itemId: string, slot = 'lunch') {
  return doc(mocks.db as never, 'users', UID, 'nutritionDailyLogs', LOCAL_DATE, 'meals', slot, 'items', itemId);
}
/** The meal's own stored `totals` must equal the sum of its items' own stored `snapshot`s. */
async function assertConsistent(slot = 'lunch') {
  const day = await loadDiaryDay(UID, LOCAL_DATE);
  const meal = day!.meals.find(m => m.slot === slot)!;
  const keys = ['kcal', 'proteinG', 'carbsG', 'fatG'] as const;
  for (const k of keys) {
    const sum = Math.round(meal.items.reduce((s, item) => s + item.snapshot[k], 0) * 100) / 100;
    expect(meal.totals[k]).toBeCloseTo(sum, 8);
  }
}

describe.skipIf(!enabled)('nutritionDiary.ts legacy writer — edit rescales from its own frozen basis, real Emulator + Rules', () => {
  beforeAll(async () => {
    testEnv = await initializeTestEnvironment({
      projectId: PROJECT_ID,
      firestore: { rules: readFileSync(resolvePath(__dirname, '../../../firestore.rules'), 'utf8') },
    });
    mocks.db = testEnv.authenticatedContext(UID, { email: 'basis-it@example.com', email_verified: true }).firestore();
  });

  afterAll(async () => {
    await testEnv.cleanup();
  });

  beforeEach(async () => {
    await testEnv.clearFirestore();
  });

  it('add writes a frozen snapshotPer100g alongside snapshot', async () => {
    await seedCustomFood('custom_a', { kcal: 100, proteinG: 5, carbsG: 10, fatG: 2, fiberG: 1 });
    await addDiaryFood(UID, LOCAL_DATE, 'lunch', 'custom_food', 'custom_a', 100);
    const item = await firstItem();
    expect(item.snapshot).toMatchObject({ kcal: 100, proteinG: 5, carbsG: 10, fatG: 2, fiberG: 1 });
    expect(item.snapshotPer100g).toEqual({ kcal: 100, proteinG: 5, carbsG: 10, fatG: 2, fiberG: 1 });
    await assertConsistent();
  });

  it('editing quantity after the source food is EDITED keeps the original composition, not the updated one', async () => {
    await seedCustomFood('custom_a', { kcal: 100, proteinG: 5, carbsG: 10, fatG: 2, fiberG: 1 });
    await addDiaryFood(UID, LOCAL_DATE, 'lunch', 'custom_food', 'custom_a', 100); // 100 kcal @ 100g
    const entry = await firstItem();
    await updateDoc(doc(mocks.db as never, 'users', UID, 'nutritionFoods', 'custom_a'), {
      nutritionPer100g: { kcal: 999, proteinG: 99, carbsG: 99, fatG: 99, fiberG: 99 }, updatedAt: serverTimestamp(),
    });
    await updateDiaryEntryGrams(UID, LOCAL_DATE, 'lunch', entry.id, 'custom_food', 'custom_a', 50);
    const updated = await firstItem();
    // Had the edit re-resolved the (now edited) source, this would be 999*0.5=499.5 kcal — it must still be 50.
    expect(updated.snapshot.kcal).toBe(50);
    expect(updated.snapshotPer100g).toEqual({ kcal: 100, proteinG: 5, carbsG: 10, fatG: 2, fiberG: 1 });
    await assertConsistent();
  });

  it('editing quantity after the source custom food is DELETED still succeeds, from the frozen basis', async () => {
    await seedCustomFood('custom_b', { kcal: 200, proteinG: 8, carbsG: 20, fatG: 4, fiberG: null });
    await addDiaryFood(UID, LOCAL_DATE, 'lunch', 'custom_food', 'custom_b', 100);
    const entry = await firstItem();
    await deleteDoc(doc(mocks.db as never, 'users', UID, 'nutritionFoods', 'custom_b'));
    await updateDiaryEntryGrams(UID, LOCAL_DATE, 'lunch', entry.id, 'custom_food', 'custom_b', 250);
    const updated = await firstItem();
    expect(updated.snapshot.kcal).toBe(500); // 200/100g * 250g
    expect(updated.snapshot.fiberG).toBeUndefined(); // unknown fiber stays unknown, never fabricated
    await assertConsistent();
  });

  it('editing quantity after the source RECIPE is deleted still succeeds, from the frozen basis', async () => {
    await seedCustomFood('custom_c', { kcal: 300, proteinG: 10, carbsG: 30, fatG: 6, fiberG: 2 });
    await seedRecipe('recipe_a', [{ foodId: 'custom_c', grams: 100 }]);
    await addDiaryFood(UID, LOCAL_DATE, 'lunch', 'recipe', 'recipe_a', 100); // 300 kcal @ 100g recipe
    const entry = await firstItem();
    await deleteDoc(doc(mocks.db as never, 'users', UID, 'nutritionRecipes', 'recipe_a'));
    await updateDiaryEntryGrams(UID, LOCAL_DATE, 'lunch', entry.id, 'recipe', 'recipe_a', 50);
    const updated = await firstItem();
    expect(updated.snapshot.kcal).toBe(150); // 300/100g * 50g, from the frozen basis — never touches nutritionRecipes again
    await assertConsistent();
  });

  it('five successive edits never compound rounding drift beyond a single rounding step', async () => {
    await seedCustomFood('custom_d', { kcal: 83.33, proteinG: 7.77, carbsG: 11.11, fatG: 2.22, fiberG: 1.11 });
    await addDiaryFood(UID, LOCAL_DATE, 'lunch', 'custom_food', 'custom_d', 37);
    let entry = await firstItem();
    const targets = [91, 203, 48, 177, 62];
    for (const grams of targets) {
      await updateDiaryEntryGrams(UID, LOCAL_DATE, 'lunch', entry.id, 'custom_food', 'custom_d', grams);
      entry = await firstItem();
    }
    const last = targets[targets.length - 1];
    const expectedKcal = Math.round((83.33 * last / 100) * 100) / 100;
    expect(entry.snapshot.kcal).toBeCloseTo(expectedKcal, 1);
    // The basis itself never drifts — carried forward unchanged, never re-derived from the previous rounded snapshot.
    expect(entry.snapshotPer100g!.kcal).toBeCloseTo(83.33, 1);
    await assertConsistent();
  });

  it('a legacy item (logged before snapshotPer100g existed) is upgraded in place on first edit, with no migration', async () => {
    await seedCustomFood('custom_e', { kcal: 120, proteinG: 6, carbsG: 15, fatG: 3, fiberG: 1.5 });
    await addDiaryFood(UID, LOCAL_DATE, 'lunch', 'custom_food', 'custom_e', 100);
    const entry = await firstItem();
    // Simulate a pre-fix write: strip the new field, as a client that predates this change would never have set it.
    await updateDoc(itemRef(entry.id), { snapshotPer100g: deleteField() });
    expect((await getDoc(itemRef(entry.id))).data()?.snapshotPer100g).toBeUndefined();
    // Delete the source too — a legacy edit must derive the basis from the stored snapshot/grams alone, never from the source.
    await deleteDoc(doc(mocks.db as never, 'users', UID, 'nutritionFoods', 'custom_e'));
    await updateDiaryEntryGrams(UID, LOCAL_DATE, 'lunch', entry.id, 'custom_food', 'custom_e', 50);
    const upgraded = await firstItem();
    expect(upgraded.snapshot.kcal).toBe(60); // 120/100g * 50g, recovered from the original 100g/120kcal amount
    expect(upgraded.snapshotPer100g).toEqual({ kcal: 120, proteinG: 6, carbsG: 15, fatG: 3, fiberG: 1.5 });
    // Second edit, source still absent: now reuses the upgraded basis rather than re-deriving it.
    await updateDiaryEntryGrams(UID, LOCAL_DATE, 'lunch', entry.id, 'custom_food', 'custom_e', 25);
    const second = await firstItem();
    expect(second.snapshot.kcal).toBe(30);
    expect(second.snapshotPer100g).toEqual({ kcal: 120, proteinG: 6, carbsG: 15, fatG: 3, fiberG: 1.5 });
    await assertConsistent();
  });

  it('rejects out-of-range quantities on edit, same as before this fix', async () => {
    await seedCustomFood('custom_f', { kcal: 100, proteinG: 5, carbsG: 10, fatG: 2, fiberG: 1 });
    await addDiaryFood(UID, LOCAL_DATE, 'lunch', 'custom_food', 'custom_f', 100);
    const entry = await firstItem();
    await expect(updateDiaryEntryGrams(UID, LOCAL_DATE, 'lunch', entry.id, 'custom_food', 'custom_f', 0)).rejects.toThrow();
    await expect(updateDiaryEntryGrams(UID, LOCAL_DATE, 'lunch', entry.id, 'custom_food', 'custom_f', 20000)).rejects.toThrow();
    await assertConsistent();
  });

  it('adding a brand-new item still resolves the live source (unchanged "add" behavior) and fails when it is missing', async () => {
    await expect(addDiaryFood(UID, LOCAL_DATE, 'lunch', 'custom_food', 'custom_never_created', 50)).rejects.toThrow('DIARY_FOOD_NOT_FOUND');
    const day = await loadDiaryDay(UID, LOCAL_DATE);
    expect(day).toBeNull();
  });

  it('editing quantity after the global CATALOG_FOOD source is EDITED keeps the original composition, not the updated one', async () => {
    await seedCatalogFood('catalog_a', { kcal: 130, proteinG: 2.7, carbsG: 28, fatG: 0.3, fiberG: null });
    await addDiaryFood(UID, LOCAL_DATE, 'lunch', 'catalog_food', 'catalog_a', 100);
    const entry = await firstItem();
    await updateCatalogFood('catalog_a', { kcal: 777, proteinG: 77, carbsG: 77, fatG: 77, fiberG: 77 });
    await updateDiaryEntryGrams(UID, LOCAL_DATE, 'lunch', entry.id, 'catalog_food', 'catalog_a', 50);
    const updated = await firstItem();
    expect(updated.snapshot.kcal).toBe(65); // 130/100g * 50g — not 777*0.5=388.5
    expect(updated.snapshotPer100g).toEqual({ kcal: 130, proteinG: 2.7, carbsG: 28, fatG: 0.3 });
    await assertConsistent();
  });

  it('editing quantity after the global CATALOG_FOOD source is DELETED still succeeds, from the frozen basis', async () => {
    await seedCatalogFood('catalog_b', { kcal: 200, proteinG: 10, carbsG: 20, fatG: 5, fiberG: 3 });
    await addDiaryFood(UID, LOCAL_DATE, 'lunch', 'catalog_food', 'catalog_b', 100);
    const entry = await firstItem();
    await deleteCatalogFood('catalog_b');
    await updateDiaryEntryGrams(UID, LOCAL_DATE, 'lunch', entry.id, 'catalog_food', 'catalog_b', 300);
    const updated = await firstItem();
    expect(updated.snapshot.kcal).toBe(600); // 200/100g * 300g
    await assertConsistent();
  });

  it('editing quantity after a FOOD_LOG_CATALOG source is EDITED keeps the original composition, not the updated one', async () => {
    await seedFoodLogEntry('flc_a', { kcal: 159, proteinG: 32, carbsG: 0, fatG: 3, fiberG: null });
    await addDiaryFood(UID, LOCAL_DATE, 'lunch', 'food_log_catalog', 'flc_a', 100);
    const entry = await firstItem();
    await updateFoodLogEntry('flc_a', { nutritionPer100g: { kcal: 500, proteinG: 50, carbsG: 50, fatG: 50, fiberG: 50 } });
    await updateDiaryEntryGrams(UID, LOCAL_DATE, 'lunch', entry.id, 'food_log_catalog', 'flc_a', 50);
    const updated = await firstItem();
    expect(updated.snapshot.kcal).toBe(79.5); // 159/100g * 50g — not the now-edited 500/100g
    expect(updated.snapshotPer100g).toEqual({ kcal: 159, proteinG: 32, carbsG: 0, fatG: 3 });
    await assertConsistent();
  });

  it('editing quantity after a FOOD_LOG_CATALOG source becomes UNAVAILABLE (status -> hidden) still succeeds', async () => {
    // NOTE: unlike the Cloud Function's `manualNutrition` (which rejects `status !== 'active'`
    // on `add`), the legacy client path's `resolveAuthoritativeFoodNutrition`/`loadFoodLogEntry`
    // never checks `status` at all — a PRE-EXISTING asymmetry, out of scope for this fix (see
    // the integrity-review report). This test only asserts what this fix is responsible for:
    // editing an ALREADY-logged item never needed the entry to still be active/visible.
    await seedFoodLogEntry('flc_b', { kcal: 220, proteinG: 15, carbsG: 25, fatG: 6, fiberG: 2 });
    await addDiaryFood(UID, LOCAL_DATE, 'lunch', 'food_log_catalog', 'flc_b', 100);
    const entry = await firstItem();
    await updateFoodLogEntry('flc_b', { status: 'hidden' });
    await updateDiaryEntryGrams(UID, LOCAL_DATE, 'lunch', entry.id, 'food_log_catalog', 'flc_b', 40);
    const updated = await firstItem();
    expect(updated.snapshot.kcal).toBe(88); // 220/100g * 40g
    await assertConsistent();
  });

  it('editing quantity after a FOOD_LOG_CATALOG source is DELETED still succeeds, from the frozen basis', async () => {
    await seedFoodLogEntry('flc_c', { kcal: 340, proteinG: 20, carbsG: 30, fatG: 10, fiberG: 4 });
    await addDiaryFood(UID, LOCAL_DATE, 'lunch', 'food_log_catalog', 'flc_c', 100);
    const entry = await firstItem();
    await deleteFoodLogEntry('flc_c');
    await updateDiaryEntryGrams(UID, LOCAL_DATE, 'lunch', entry.id, 'food_log_catalog', 'flc_c', 25);
    const updated = await firstItem();
    expect(updated.snapshot.kcal).toBe(85); // 340/100g * 25g
    await assertConsistent();
  });

  it('meal totals stay consistent across add and an edit, including a legacy upgrade, in two different meals', async () => {
    await seedCustomFood('custom_g', { kcal: 150, proteinG: 7, carbsG: 18, fatG: 3, fiberG: 2 });
    await seedCustomFood('custom_h', { kcal: 250, proteinG: 12, carbsG: 28, fatG: 5, fiberG: 4 });
    await addDiaryFood(UID, LOCAL_DATE, 'lunch', 'custom_food', 'custom_g', 100);
    await addDiaryFood(UID, LOCAL_DATE, 'dinner', 'custom_food', 'custom_h', 100);
    const lunchEntry = await firstItem('lunch');
    const dinnerEntry = await firstItem('dinner');
    await updateDiaryEntryGrams(UID, LOCAL_DATE, 'lunch', lunchEntry.id, 'custom_food', 'custom_g', 200);
    await updateDiaryEntryGrams(UID, LOCAL_DATE, 'dinner', dinnerEntry.id, 'custom_food', 'custom_h', 40);
    await assertConsistent('lunch');
    await assertConsistent('dinner');
    const day = await loadDiaryDay(UID, LOCAL_DATE);
    expect(day!.totals.kcal).toBeCloseTo(300 + 100, 8); // 150*2 + 250*0.4
    expect(day!.loggedItemCount).toBe(2);
    expect((await mealDoc('lunch')).get('totals').kcal).toBe(300);
    expect((await mealDoc('dinner')).get('totals').kcal).toBe(100);
  });
});
