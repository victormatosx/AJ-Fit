/**
 * Minha Biblioteca (etapa 5) — "resolva a limitação de listagem silenciosa
 * de 200 documentos mediante uma estratégia eficiente de paginação".
 *
 * Proves `listCustomFoodsPage`/`listNutritionRecipesPage` retrieve EVERY
 * one of the user's own foods/recipes across pages, with no duplicates and
 * no gaps, against the REAL Firestore Emulator and `firestore.rules` —
 * same `orderBy(documentId())` + `startAfter` cursor shape
 * `searchNutritionCatalog` already uses, now proven against a per-user
 * subcollection instead of the root catalog.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve as resolvePath } from 'node:path';
import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { serverTimestamp, setDoc, doc } from 'firebase/firestore';

const PROJECT_ID = 'ajfit-rules-test';
const UID = 'library-pagination-it';

const enabled = process.env.NUTRITION_LIBRARY_PAGINATION_INTEGRATION === '1';

let testEnv: RulesTestEnvironment;

const mocks = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock('../../lib/firebase', () => ({
  get db() {
    return mocks.db;
  },
}));

// eslint-disable-next-line import/first
import { listAllCustomFoods, listCustomFoodsPage, createCustomFood } from '../nutritionFoods';
// eslint-disable-next-line import/first
import { listAllRecipes, listNutritionRecipesPage } from '../nutritionRecipes';

async function seedCustomFoods(count: number) {
  const ids: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const id = await createCustomFood(UID, { name: `Synthetic food ${i}`, nutritionPer100g: { kcal: 100 + i, proteinG: 1, carbsG: 1, fatG: 1, fiberG: 1 } });
    ids.push(id);
  }
  return ids;
}

async function seedCustomFoodsRaw(count: number) {
  // Bypasses `createCustomFood`'s own id generation only to seed ingredient
  // foods a synthetic recipe can reference — never used to assert pagination itself.
  const ids: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const id = `custom_ingredient_${i}`;
    await setDoc(doc(mocks.db as never, 'users', UID, 'nutritionFoods', id), {
      id, name: `Synthetic ingredient ${i}`, nutritionPer100g: { kcal: 50, proteinG: 1, carbsG: 1, fatG: 1, fiberG: 1 },
      createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
    });
    ids.push(id);
  }
  return ids;
}

/**
 * Etapa 8 — bypasses `firestore.rules` via `withSecurityRulesDisabled`
 * (never a direct client `setDoc` through `mocks.db` — etapa 6 denies ALL
 * direct writes to `nutritionRecipes`) AND bypasses
 * `createNutritionRecipeV1` (the real write path) entirely. Only
 * `listAllRecipes`/`listNutritionRecipesPage` (pure READS) are under test
 * here; how the documents got there is irrelevant to pagination
 * correctness, and this avoids needing a Functions emulator just to seed
 * fixture data.
 */
async function seedRecipesRaw(count: number, ingredientId: string) {
  const ids: string[] = [];
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    for (let i = 0; i < count; i += 1) {
      const id = `recipe_synthetic_${i}`;
      await setDoc(doc(ctx.firestore(), 'users', UID, 'nutritionRecipes', id), {
        id, name: `Synthetic recipe raw ${i}`, ingredients: [{ foodId: ingredientId, grams: 100 }],
        createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
      });
      ids.push(id);
    }
  });
  return ids;
}

describe.skipIf(!enabled)('listCustomFoodsPage / listNutritionRecipesPage — real Emulator + Rules', () => {
  beforeAll(async () => {
    testEnv = await initializeTestEnvironment({
      projectId: PROJECT_ID,
      firestore: { rules: readFileSync(resolvePath(__dirname, '../../../firestore.rules'), 'utf8') },
    });
    mocks.db = testEnv.authenticatedContext(UID, { email: 'library-pagination-it@example.com', email_verified: true }).firestore();
  });

  afterAll(async () => {
    await testEnv.cleanup();
  });

  beforeEach(async () => {
    await testEnv.clearFirestore();
  });

  it('returns an empty first page with no cursor when the user has no custom foods yet', async () => {
    const page = await listCustomFoodsPage(UID, { pageSize: 10 });
    expect(page).toEqual({ foods: [], nextCursor: null });
  });

  it('pages through every custom food exactly once, beyond a single page, with no duplicates and no gaps', async () => {
    const ids = await seedCustomFoods(7);
    const seen = new Set<string>();
    let cursor: string | undefined;
    let pages = 0;
    for (;;) {
      const page = await listCustomFoodsPage(UID, { pageSize: 3, cursor });
      pages += 1;
      expect(page.foods.length).toBeGreaterThan(0);
      for (const food of page.foods) {
        expect(seen.has(food.id)).toBe(false); // no duplicate across pages
        seen.add(food.id);
      }
      if (!page.nextCursor) break;
      cursor = page.nextCursor;
      expect(pages).toBeLessThan(10); // guards against an infinite loop if nextCursor ever misbehaves
    }
    expect(pages).toBe(3); // 3 + 3 + 1
    expect(seen).toEqual(new Set(ids)); // every seeded food was retrieved, nothing missing, nothing extra
  });

  it('nextCursor is null exactly when the page is not full, even on the very first page', async () => {
    await seedCustomFoods(2);
    const page = await listCustomFoodsPage(UID, { pageSize: 5 });
    expect(page.foods).toHaveLength(2);
    expect(page.nextCursor).toBeNull();
  });

  it('a full-sized page without a cursor correctly reports a cursor to continue from', async () => {
    await seedCustomFoods(5);
    const page = await listCustomFoodsPage(UID, { pageSize: 5 });
    expect(page.foods).toHaveLength(5);
    expect(page.nextCursor).not.toBeNull();
    const next = await listCustomFoodsPage(UID, { pageSize: 5, cursor: page.nextCursor! });
    expect(next.foods).toHaveLength(0);
    expect(next.nextCursor).toBeNull();
  });

  it('rejects an invalid cursor instead of silently returning an unrelated page', async () => {
    await seedCustomFoods(1);
    await expect(listCustomFoodsPage(UID, { cursor: 'custom_does_not_exist' })).rejects.toThrow('INVALID_CATALOG_CURSOR');
  });

  it('rejects an out-of-range pageSize', async () => {
    await expect(listCustomFoodsPage(UID, { pageSize: 0 })).rejects.toThrow('INVALID_PAGE_SIZE');
    await expect(listCustomFoodsPage(UID, { pageSize: 101 })).rejects.toThrow('INVALID_PAGE_SIZE');
  });

  it('one user never sees another user\'s custom foods through pagination', async () => {
    await seedCustomFoods(2);
    const otherUid = 'library-pagination-it-other';
    const otherDb = testEnv.authenticatedContext(otherUid, { email: 'other@example.com', email_verified: true }).firestore();
    const originalDb = mocks.db;
    mocks.db = otherDb;
    try {
      const page = await listCustomFoodsPage(otherUid, { pageSize: 10 });
      expect(page.foods).toHaveLength(0);
    } finally {
      mocks.db = originalDb;
    }
  });

  it('pages through every recipe exactly once, beyond a single page, with no duplicates and no gaps', async () => {
    const [ingredientId] = await seedCustomFoodsRaw(1);
    // Etapa 8 fix — this previously called the real `createNutritionRecipeV1`
    // callable (`seedRecipes`), which cannot succeed here: this suite mocks
    // `../../lib/firebase` down to just `{ db }`, so `firebaseFunctions.ts`'s
    // `getFunctions(app, ...)` sees `app === undefined` and throws before any
    // emulator is even reached. `seedRecipesRaw` (Rules bypass) tests the
    // same pagination behavior without that unrelated dependency.
    const ids = await seedRecipesRaw(7, ingredientId);
    const seen = new Set<string>();
    let cursor: string | undefined;
    let pages = 0;
    for (;;) {
      const page = await listNutritionRecipesPage(UID, { pageSize: 3, cursor });
      pages += 1;
      for (const recipe of page.recipes) {
        expect(seen.has(recipe.id)).toBe(false);
        seen.add(recipe.id);
      }
      if (!page.nextCursor) break;
      cursor = page.nextCursor;
      expect(pages).toBeLessThan(10);
    }
    expect(pages).toBe(3);
    expect(seen).toEqual(new Set(ids));
  });

  it('returns an empty first page with no cursor when the user has no recipes yet', async () => {
    const page = await listNutritionRecipesPage(UID, { pageSize: 10 });
    expect(page).toEqual({ recipes: [], nextCursor: null });
  });

  // Etapa 8 — "resolver a limitação silenciosa de 200 alimentos
  // personalizados e receitas na busca, não apenas na Minha Biblioteca."
  // `listAllCustomFoods`/`listAllRecipes` are what `FoodSearchScreen`/
  // `CreateRecipeScreen` now call instead of the removed, 200-capped
  // `listCustomFoods`/`listNutritionRecipes`.
  it('listAllCustomFoods pages through every custom food, well beyond the old 200-doc single-page cap', async () => {
    const ids = await seedCustomFoods(205);
    const all = await listAllCustomFoods(UID);
    expect(all).toHaveLength(205);
    expect(new Set(all.map((food) => food.id))).toEqual(new Set(ids));
  });

  it('listAllCustomFoods returns an empty array (not an error) when the user has none', async () => {
    expect(await listAllCustomFoods(UID)).toEqual([]);
  });

  it('listAllRecipes pages through every recipe, well beyond the old 200-doc single-page cap', async () => {
    const [ingredientId] = await seedCustomFoodsRaw(1);
    const ids = await seedRecipesRaw(205, ingredientId);
    const all = await listAllRecipes(UID);
    expect(all).toHaveLength(205);
    expect(new Set(all.map((recipe) => recipe.id))).toEqual(new Set(ids));
  });

  it('listAllRecipes returns an empty array (not an error) when the user has none', async () => {
    expect(await listAllRecipes(UID)).toEqual([]);
  });
});
