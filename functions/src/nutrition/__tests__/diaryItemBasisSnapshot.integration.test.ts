/**
 * Diary data-integrity fix, step 1 (round brief: "a edição da quantidade de
 * um item já registrado no diário deve preservar a composição nutricional
 * original, independentemente de alterações ou exclusões posteriores do
 * alimento ou receita de origem").
 *
 * Proves `mutateNutritionDiaryV1Handler`'s `edit` action rescales a logged
 * item from its OWN frozen `snapshot`/`snapshotPer100g` instead of
 * re-reading `nutritionFoods`/`nutritionRecipes` — so editing quantity:
 *   - is unaffected by the source being edited afterward (no retroactive change),
 *   - keeps working even after the source is deleted (no DIARY_FOOD_NOT_FOUND),
 *   - never compounds rounding drift across repeated edits,
 *   - transparently upgrades a legacy item (logged before `snapshotPer100g`
 *     existed) in place, with no separate migration.
 *
 * Emulator-only, same harness as `planSnapshotDiary.integration.test.ts`.
 */
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FieldValue } from 'firebase-admin/firestore';
import type { CallableRequest } from 'firebase-functions/v2/https';
import { db } from '../../lib/firebaseAdmin';
import { mutateNutritionDiaryV1Handler } from '../diary/mutate';
import type { NutritionLoggedFoodItem } from '../shared/types/nutrition';

const nutrients = ['kcal', 'proteinG', 'carbsG', 'fatG', 'fiberG'] as const;
const date = '2026-10-18';
let uid: string;
const user = () => db.collection('users').doc(uid);
function call(extra: Record<string, unknown>, requestId: string = randomUUID()) {
  return mutateNutritionDiaryV1Handler({ auth: { uid }, data: { requestId, expectedUid: uid, localDate: date,
    timezone: 'America/Sao_Paulo', slot: 'lunch', ...extra } } as CallableRequest, db);
}
async function items(slot = 'lunch') {
  return (await user().collection('nutritionDailyLogs').doc(date).collection('meals').doc(slot).collection('items').get())
    .docs.map(d => d.data() as NutritionLoggedFoodItem<never> & { snapshotPer100g?: Record<string, number> });
}
/** Scoped to one meal: its stored items' snapshots must sum exactly to its own `totals`. */
async function assertConsistent(expectedCount: number, slot = 'lunch') {
  const meal = await user().collection('nutritionDailyLogs').doc(date).collection('meals').doc(slot).get();
  const entries = await meal.ref.collection('items').get();
  expect(entries.size).toBe(expectedCount);
  for (const k of nutrients) {
    const sum = Math.round(entries.docs.reduce((s, d) => s + (d.get(`snapshot.${k}`) ?? 0), 0) * 100) / 100;
    expect(meal.get(`totals.${k}`)).toBeCloseTo(sum, 8);
  }
}
/** Day-level aggregate must equal the sum of every meal's own (already-verified) totals. */
async function assertDayConsistent(expectedCount: number) {
  const day = await user().collection('nutritionDailyLogs').doc(date).get();
  expect(day.get('loggedItemCount')).toBe(expectedCount);
  const meals = await user().collection('nutritionDailyLogs').doc(date).collection('meals').get();
  for (const k of nutrients) {
    const sum = Math.round(meals.docs.reduce((s, m) => s + (m.get(`totals.${k}`) ?? 0), 0) * 100) / 100;
    expect(day.get(`totals.${k}`)).toBeCloseTo(sum, 8);
  }
}
async function seedCustomFood(id: string, per100g: Record<string, number | null>) {
  await user().collection('nutritionFoods').doc(id).set({ id, name: `Synthetic custom ${id}`, nutritionPer100g: per100g,
    createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
}
async function seedRecipe(id: string, ingredients: { foodId: string; grams: number }[]) {
  await user().collection('nutritionRecipes').doc(id).set({ id, name: `Synthetic recipe ${id}`, ingredients,
    createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
}
// Global, admin-curated collections — not under users/{uid}, so recursiveDelete(user()) never
// touches them; tracked here and cleaned up explicitly in afterEach.
const createdCatalogFoodIds: string[] = [];
const createdFoodLogCatalogIds: string[] = [];
async function seedCatalogFood(id: string, per100g: Record<string, number | null>) {
  await db.collection('nutritionFoods').doc(id).set({ id, name: `Synthetic catalog ${id}`, nutritionPer100g: per100g,
    createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
  createdCatalogFoodIds.push(id);
}
async function seedFoodLogEntry(id: string, per100g: Record<string, number | null>, status: 'active' | 'hidden' | 'deprecated' = 'active') {
  await db.collection('foodLogCatalog').doc(id).set({ id, name: `Synthetic food-log ${id}`, nutritionPer100g: per100g, status });
  createdFoodLogCatalogIds.push(id);
}

describe.skipIf(!process.env.FIRESTORE_EMULATOR_HOST)('diary item edit rescales from its own frozen basis — emulator only', () => {
  beforeEach(async () => {
    if (!process.env.GCLOUD_PROJECT?.startsWith('demo-') || !process.env.FIRESTORE_EMULATOR_HOST?.startsWith('127.0.0.1:')) throw new Error('EMULATOR_DEMO_REQUIRED');
    vi.stubEnv('NUTRITION_PLAN_SNAPSHOT_ENABLED', 'true');
    uid = `diary-basis-it-${randomUUID()}`;
    await user().set({ synthetic: true });
  });
  afterEach(async () => {
    await db.recursiveDelete(user());
    await db.collection('accountDeletionLocks').doc(uid).delete();
    await Promise.all(createdCatalogFoodIds.map(id => db.collection('nutritionFoods').doc(id).delete()));
    await Promise.all(createdFoodLogCatalogIds.map(id => db.collection('foodLogCatalog').doc(id).delete()));
    createdCatalogFoodIds.length = 0; createdFoodLogCatalogIds.length = 0;
    vi.unstubAllEnvs();
  });

  it('add writes a frozen snapshotPer100g alongside snapshot', async () => {
    await seedCustomFood('custom_a', { kcal: 100, proteinG: 5, carbsG: 10, fatG: 2, fiberG: 1 });
    await call({ action: 'add', source: 'custom_food', foodId: 'custom_a', quantity: 100 });
    const [item] = await items();
    expect(item.snapshot).toMatchObject({ name: 'Synthetic custom custom_a', kcal: 100, proteinG: 5, carbsG: 10, fatG: 2, fiberG: 1 });
    expect(item.snapshotPer100g).toEqual({ kcal: 100, proteinG: 5, carbsG: 10, fatG: 2, fiberG: 1 });
    await assertConsistent(1);
    await assertDayConsistent(1);
  });

  it('editing quantity after the source food is EDITED keeps the original composition, not the updated one', async () => {
    await seedCustomFood('custom_a', { kcal: 100, proteinG: 5, carbsG: 10, fatG: 2, fiberG: 1 });
    await call({ action: 'add', source: 'custom_food', foodId: 'custom_a', quantity: 100 }); // 100 kcal @ 100g
    const [entry] = await items();
    await user().collection('nutritionFoods').doc('custom_a').update({ nutritionPer100g: { kcal: 999, proteinG: 99, carbsG: 99, fatG: 99, fiberG: 99 } });
    await call({ action: 'edit', itemId: entry.id, quantity: 50, expectedRevision: 0 });
    const [updated] = await items();
    // Had the edit re-resolved the (now edited) source, this would be 999*0.5=499.5 kcal — it must still be 50.
    expect(updated.snapshot.kcal).toBe(50);
    expect(updated.snapshotPer100g).toEqual({ kcal: 100, proteinG: 5, carbsG: 10, fatG: 2, fiberG: 1 });
    await assertConsistent(1);
    await assertDayConsistent(1);
  });

  it('editing quantity after the source custom food is DELETED still succeeds, from the frozen basis', async () => {
    await seedCustomFood('custom_b', { kcal: 200, proteinG: 8, carbsG: 20, fatG: 4, fiberG: null });
    await call({ action: 'add', source: 'custom_food', foodId: 'custom_b', quantity: 100 });
    const [entry] = await items();
    await user().collection('nutritionFoods').doc('custom_b').delete();
    await call({ action: 'edit', itemId: entry.id, quantity: 250, expectedRevision: 0 });
    const [updated] = await items();
    expect(updated.snapshot.kcal).toBe(500); // 200/100g * 250g
    expect(updated.snapshot.fiberG).toBeUndefined(); // unknown fiber stays unknown, never fabricated
    await assertConsistent(1);
    await assertDayConsistent(1);
  });

  it('editing quantity after the source RECIPE is deleted still succeeds, from the frozen basis', async () => {
    await seedCustomFood('custom_c', { kcal: 300, proteinG: 10, carbsG: 30, fatG: 6, fiberG: 2 });
    await seedRecipe('recipe_a', [{ foodId: 'custom_c', grams: 100 }]);
    await call({ action: 'add', source: 'recipe', foodId: 'recipe_a', quantity: 100 }); // 300 kcal @ 100g recipe
    const [entry] = await items();
    await user().collection('nutritionRecipes').doc('recipe_a').delete();
    await call({ action: 'edit', itemId: entry.id, quantity: 50, expectedRevision: 0 });
    const [updated] = await items();
    expect(updated.snapshot.kcal).toBe(150); // 300/100g * 50g, from the frozen basis — never touches nutritionRecipes again
    await assertConsistent(1);
    await assertDayConsistent(1);
  });

  it('five successive edits never compound rounding drift beyond a single rounding step', async () => {
    await seedCustomFood('custom_d', { kcal: 83.33, proteinG: 7.77, carbsG: 11.11, fatG: 2.22, fiberG: 1.11 });
    await call({ action: 'add', source: 'custom_food', foodId: 'custom_d', quantity: 37 });
    let entry = (await items())[0];
    const targets = [91, 203, 48, 177, 62];
    for (const [i, grams] of targets.entries()) {
      await call({ action: 'edit', itemId: entry.id, quantity: grams, expectedRevision: i });
      entry = (await items())[0];
    }
    const last = targets[targets.length - 1];
    const expectedKcal = Math.round((83.33 * last / 100) * 100) / 100;
    expect(entry.snapshot.kcal).toBeCloseTo(expectedKcal, 1);
    // The basis itself never drifts — it is carried forward unchanged, not re-derived from the previous rounded snapshot.
    expect(entry.snapshotPer100g!.kcal).toBeCloseTo(83.33, 1);
    await assertConsistent(1);
    await assertDayConsistent(1);
  });

  it('a legacy item (logged before snapshotPer100g existed) is upgraded in place on first edit, with no migration', async () => {
    await seedCustomFood('custom_e', { kcal: 120, proteinG: 6, carbsG: 15, fatG: 3, fiberG: 1.5 });
    await call({ action: 'add', source: 'custom_food', foodId: 'custom_e', quantity: 100 });
    const [entry] = await items();
    // Simulate a pre-fix write: strip the new field, as a client that predates this change would never have set it.
    const itemRef = user().collection('nutritionDailyLogs').doc(date).collection('meals').doc('lunch').collection('items').doc(entry.id);
    await itemRef.update({ snapshotPer100g: FieldValue.delete() });
    expect((await itemRef.get()).data()?.snapshotPer100g).toBeUndefined();
    // Delete the source too — a legacy edit must derive the basis from the stored snapshot/grams alone, never from the source.
    await user().collection('nutritionFoods').doc('custom_e').delete();
    await call({ action: 'edit', itemId: entry.id, quantity: 50, expectedRevision: 0 });
    const upgraded = (await itemRef.get()).data() as NutritionLoggedFoodItem<never> & { snapshotPer100g: Record<string, number> };
    expect(upgraded.snapshot.kcal).toBe(60); // 120/100g * 50g, recovered from the original 100g/120kcal amount
    expect(upgraded.snapshotPer100g).toEqual({ kcal: 120, proteinG: 6, carbsG: 15, fatG: 3, fiberG: 1.5 });
    // Second edit, source still absent: now reuses the upgraded basis rather than re-deriving it.
    await call({ action: 'edit', itemId: entry.id, quantity: 25, expectedRevision: 1 });
    const second = (await itemRef.get()).data() as NutritionLoggedFoodItem<never> & { snapshotPer100g: Record<string, number> };
    expect(second.snapshot.kcal).toBe(30);
    expect(second.snapshotPer100g).toEqual({ kcal: 120, proteinG: 6, carbsG: 15, fatG: 3, fiberG: 1.5 });
    await assertConsistent(1);
    await assertDayConsistent(1);
  });

  it('still rejects invalid/out-of-range quantities on edit, same as before this fix', async () => {
    await seedCustomFood('custom_f', { kcal: 100, proteinG: 5, carbsG: 10, fatG: 2, fiberG: 1 });
    await call({ action: 'add', source: 'custom_food', foodId: 'custom_f', quantity: 100 });
    const [entry] = await items();
    await expect(call({ action: 'edit', itemId: entry.id, quantity: 0, expectedRevision: 0 })).rejects.toThrow('INVALID_DIARY_REQUEST');
    await expect(call({ action: 'edit', itemId: entry.id, quantity: 20000, expectedRevision: 0 })).rejects.toThrow('INVALID_DIARY_REQUEST');
    await assertConsistent(1);
    await assertDayConsistent(1);
  });

  it('adding a brand-new item still resolves the live source (unchanged "add" behavior) and fails when it is missing', async () => {
    await expect(call({ action: 'add', source: 'custom_food', foodId: 'custom_never_created', quantity: 50 })).rejects.toThrow('DIARY_FOOD_NOT_FOUND');
    expect(await items()).toHaveLength(0);
  });

  it('editing quantity after the global CATALOG_FOOD source is EDITED keeps the original composition, not the updated one', async () => {
    await seedCatalogFood('catalog_a', { kcal: 130, proteinG: 2.7, carbsG: 28, fatG: 0.3, fiberG: null });
    await call({ action: 'add', source: 'catalog_food', foodId: 'catalog_a', quantity: 100 });
    const [entry] = await items();
    await db.collection('nutritionFoods').doc('catalog_a').update({ nutritionPer100g: { kcal: 777, proteinG: 77, carbsG: 77, fatG: 77, fiberG: 77 } });
    await call({ action: 'edit', itemId: entry.id, quantity: 50, expectedRevision: 0 });
    const [updated] = await items();
    expect(updated.snapshot.kcal).toBe(65); // 130/100g * 50g — not 777*0.5=388.5
    expect(updated.snapshotPer100g).toEqual({ kcal: 130, proteinG: 2.7, carbsG: 28, fatG: 0.3 });
    await assertConsistent(1);
    await assertDayConsistent(1);
  });

  it('editing quantity after the global CATALOG_FOOD source is DELETED still succeeds, from the frozen basis', async () => {
    await seedCatalogFood('catalog_b', { kcal: 200, proteinG: 10, carbsG: 20, fatG: 5, fiberG: 3 });
    await call({ action: 'add', source: 'catalog_food', foodId: 'catalog_b', quantity: 100 });
    const [entry] = await items();
    await db.collection('nutritionFoods').doc('catalog_b').delete();
    createdCatalogFoodIds.length = 0; // already gone — nothing left for afterEach to delete
    await call({ action: 'edit', itemId: entry.id, quantity: 300, expectedRevision: 0 });
    const [updated] = await items();
    expect(updated.snapshot.kcal).toBe(600); // 200/100g * 300g
    await assertConsistent(1);
    await assertDayConsistent(1);
  });

  it('editing quantity after a FOOD_LOG_CATALOG source is EDITED keeps the original composition, not the updated one', async () => {
    await seedFoodLogEntry('flc_a', { kcal: 159, proteinG: 32, carbsG: 0, fatG: 3, fiberG: null });
    await call({ action: 'add', source: 'food_log_catalog', foodId: 'flc_a', quantity: 100 });
    const [entry] = await items();
    await db.collection('foodLogCatalog').doc('flc_a').update({ nutritionPer100g: { kcal: 500, proteinG: 50, carbsG: 50, fatG: 50, fiberG: 50 } });
    await call({ action: 'edit', itemId: entry.id, quantity: 50, expectedRevision: 0 });
    const [updated] = await items();
    expect(updated.snapshot.kcal).toBe(79.5); // 159/100g * 50g — not the now-edited 500/100g
    expect(updated.snapshotPer100g).toEqual({ kcal: 159, proteinG: 32, carbsG: 0, fatG: 3 });
    await assertConsistent(1);
    await assertDayConsistent(1);
  });

  it('editing quantity after a FOOD_LOG_CATALOG source becomes UNAVAILABLE (status -> hidden) still succeeds, even though a brand-new add would now fail', async () => {
    await seedFoodLogEntry('flc_b', { kcal: 220, proteinG: 15, carbsG: 25, fatG: 6, fiberG: 2 });
    await call({ action: 'add', source: 'food_log_catalog', foodId: 'flc_b', quantity: 100 });
    const [entry] = await items();
    await db.collection('foodLogCatalog').doc('flc_b').update({ status: 'hidden' });
    // Asymmetry check: a brand-new log of the now-hidden entry is correctly refused...
    await expect(call({ action: 'add', source: 'food_log_catalog', foodId: 'flc_b', quantity: 10 })).rejects.toThrow('DIARY_FOOD_NOT_FOUND');
    // ...but editing the ALREADY-logged item never needed the entry to still be active.
    await call({ action: 'edit', itemId: entry.id, quantity: 40, expectedRevision: 0 });
    const [updated] = await items();
    expect(updated.snapshot.kcal).toBe(88); // 220/100g * 40g
    await assertConsistent(1); // the rejected add never wrote anything — only the edited original item survives
    await assertDayConsistent(1);
  });

  it('editing quantity after a FOOD_LOG_CATALOG source is DELETED still succeeds, from the frozen basis', async () => {
    await seedFoodLogEntry('flc_c', { kcal: 340, proteinG: 20, carbsG: 30, fatG: 10, fiberG: 4 });
    await call({ action: 'add', source: 'food_log_catalog', foodId: 'flc_c', quantity: 100 });
    const [entry] = await items();
    await db.collection('foodLogCatalog').doc('flc_c').delete();
    createdFoodLogCatalogIds.length = 0; // already gone — nothing left for afterEach to delete
    await call({ action: 'edit', itemId: entry.id, quantity: 25, expectedRevision: 0 });
    const [updated] = await items();
    expect(updated.snapshot.kcal).toBe(85); // 340/100g * 25g
    await assertConsistent(1);
    await assertDayConsistent(1);
  });

  it('meal and day totals stay consistent across add, several edits (including a legacy upgrade) and a final read', async () => {
    await seedCustomFood('custom_g', { kcal: 150, proteinG: 7, carbsG: 18, fatG: 3, fiberG: 2 });
    await seedCustomFood('custom_h', { kcal: 250, proteinG: 12, carbsG: 28, fatG: 5, fiberG: 4 });
    await call({ action: 'add', source: 'custom_food', foodId: 'custom_g', quantity: 100 });
    await call({ action: 'add', source: 'custom_food', foodId: 'custom_h', quantity: 100, slot: 'dinner' });
    const [lunchEntry] = await items('lunch');
    const [dinnerEntry] = await items('dinner');
    await call({ action: 'edit', itemId: lunchEntry.id, quantity: 200, expectedRevision: 0 });
    await call({ action: 'edit', itemId: dinnerEntry.id, quantity: 40, expectedRevision: 0, slot: 'dinner' });
    await assertConsistent(1, 'lunch');
    await assertConsistent(1, 'dinner');
    await assertDayConsistent(2); // 150*2 + 250*0.4 = 400 kcal, verified against the sum of both meals' own totals
  });
});
