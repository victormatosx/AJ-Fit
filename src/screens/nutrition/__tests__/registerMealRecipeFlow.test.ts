import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import { describe, expect, it, vi } from 'vitest';

/**
 * Etapa 4 — integration test for the behavior RegisterMealScreen gained by
 * switching to the shared `FoodSearchScreen` (presentation="inline"): a
 * recipe picked from that shared search now opens the SAME
 * `RecipeQuantityModal` flow the Diary's own "+" already uses (grams or
 * portions), instead of being unselectable (pre-etapa-4) or falling through
 * to the plain grams-only step.
 *
 * Same technique as `diaryAddFoodFlow.test.ts`: parse the REAL
 * `RegisterMealScreen.tsx` source, extract the handler declarations and the
 * `<FoodSearchScreen onSelect=...>` dispatch verbatim, and execute them in a
 * sandboxed `vm` context with mocked externals — no Firebase, no native
 * renderer, but the actual production logic.
 */
const source = ts.createSourceFile('registerMealScreen.tsx', readFileSync('src/screens/nutrition/RegisterMealScreen.tsx', 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const HANDLER_NAMES = ['openAddGrams', 'openRecipeQuantity', 'confirmRecipeQuantity'];
const handlers: string[] = [];
let onSelectExpr = '';
function visit(node: ts.Node) {
  if (ts.isVariableDeclaration(node) && HANDLER_NAMES.includes(node.name.getText(source))) handlers.push(`const ${node.getText(source)};`);
  if (ts.isJsxSelfClosingElement(node) && node.tagName.getText(source) === 'FoodSearchScreen') {
    const onSelectAttr = node.attributes.properties.find((p) => ts.isJsxAttribute(p) && p.name.getText(source) === 'onSelect') as ts.JsxAttribute;
    const initializer = onSelectAttr.initializer;
    if (initializer && ts.isJsxExpression(initializer) && initializer.expression) onSelectExpr = initializer.expression.getText(source);
  }
  ts.forEachChild(node, visit);
}
visit(source);
function compile(code: string) {
  return ts.transpileModule(code, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React } }).outputText;
}

function flow() {
  let resolveWrite!: () => void, rejectWrite!: (reason?: unknown) => void;
  const onAddFood = vi.fn(() => new Promise<void>((resolve, reject) => { resolveWrite = resolve; rejectWrite = reject; }));
  const values = {
    slot: 'lunch', busy: false,
    gramsStep: null as unknown, selectedServingId: null as string | null, gramsText: '100',
    recipeQuantityPick: null as { foodId: string; name: string } | null,
    recipeQuantityRecipe: null as unknown,
    user: { uid: 'user-1' },
    onAddFood, onEditGrams: vi.fn(),
    Keyboard: { dismiss: vi.fn() }, Alert: { alert: vi.fn() }, t: (key: string) => key,
    trackNutritionEvent: vi.fn(),
    loadNutritionRecipe: vi.fn(async () => ({ servings: 4 })),
    resolveDefaultServingUnit: vi.fn(() => null), servingGrams: vi.fn(() => null),
    setGramsStep: (v: unknown) => { values.gramsStep = v; },
    setSelectedServingId: (v: string | null) => { values.selectedServingId = v; },
    setGramsText: (v: string) => { values.gramsText = v; },
    setRecipeQuantityPick: (v: { foodId: string; name: string } | null) => { values.recipeQuantityPick = v; },
    setRecipeQuantityRecipe: (v: unknown) => { values.recipeQuantityRecipe = v; },
    setBusy: (v: boolean) => { values.busy = v; },
  };
  const context = vm.createContext(values);
  // `const openAddGrams/openRecipeQuantity/confirmRecipeQuantity` all land in this
  // SAME context's persistent top-level lexical scope (same mechanism
  // `diaryAddFoodFlow.test.ts` relies on) — every later `runInContext` call below,
  // including `onSelect`'s own compiled body, resolves them from there.
  vm.runInContext(compile(handlers.join('\n')), context);
  const onSelect = vm.runInContext(compile(`(${onSelectExpr})`), context) as (pick: { origin: string; foodId: string; name: string }) => void;
  const openRecipeQuantity = vm.runInContext('openRecipeQuantity', context) as (pick: unknown) => void;
  const confirmRecipeQuantity = vm.runInContext('confirmRecipeQuantity', context) as (grams: number) => Promise<void>;
  return { values, onSelect, openRecipeQuantity, confirmRecipeQuantity, resolve: () => resolveWrite(), reject: () => rejectWrite(new Error('offline')) };
}
const flush = async () => { await new Promise((resolve) => setImmediate(resolve)); };

describe('RegisterMealScreen x FoodSearchScreen: recipe quantity integration (etapa 4)', () => {
  it('extracted exactly one onSelect dispatcher and the three recipe-quantity handlers from the real source', () => {
    expect(onSelectExpr).not.toBe('');
    expect(handlers).toHaveLength(3);
  });

  it('routes a recipe pick to the recipe-quantity state, never to the plain grams step', () => {
    // Inspects the REAL handlers' observable side effects (no spying across the vm
    // realm boundary, where a reassigned property would be shadowed by the
    // lexically-bound `const` of the same name — see `flow()`'s comment).
    const f = flow();
    f.onSelect({ origin: 'recipe', foodId: 'recipe-1', name: 'Receita de teste' });
    expect(f.values.recipeQuantityPick).toEqual({ origin: 'recipe', foodId: 'recipe-1', name: 'Receita de teste' });
    expect(f.values.gramsStep).toBeNull();
    expect(f.values.loadNutritionRecipe).toHaveBeenCalledWith('user-1', 'recipe-1');
  });

  it.each(['food_log', 'custom', 'catalog'])('routes a %s pick to the plain grams step, never to the recipe-quantity state', (origin) => {
    const f = flow();
    const pick = { origin, foodId: 'food-1', name: 'Arroz', nutritionPer100g: { kcal: 130 } };
    f.onSelect(pick);
    expect(f.values.gramsStep).toEqual({ mode: 'add',
      food: { foodId: 'food-1', name: 'Arroz', origin, nutritionPer100g: { kcal: 130 }, sourceType: undefined, servings: undefined, defaultServingId: undefined } });
    expect(f.values.recipeQuantityPick).toBeNull();
  });

  it('openRecipeQuantity opens the quantity step immediately and resolves the full recipe asynchronously (grams OR portions, never gramsStep)', async () => {
    const f = flow();
    f.openRecipeQuantity({ origin: 'recipe', foodId: 'recipe-1', name: 'Receita de teste', nutritionPer100g: { kcal: 300 } });
    expect(f.values.Keyboard.dismiss).toHaveBeenCalled();
    expect(f.values.trackNutritionEvent).toHaveBeenCalledWith({ name: 'nutrition_catalog_item_selected', properties: { catalogMode: 'logging', origin: 'recipe' } });
    expect(f.values.recipeQuantityPick).toEqual({ origin: 'recipe', foodId: 'recipe-1', name: 'Receita de teste', nutritionPer100g: { kcal: 300 } });
    expect(f.values.recipeQuantityRecipe).toBeNull();
    expect(f.values.gramsStep).toBeNull(); // never falls through to the plain grams-only step
    expect(f.values.loadNutritionRecipe).toHaveBeenCalledWith('user-1', 'recipe-1');
    await flush();
    expect(f.values.recipeQuantityRecipe).toEqual({ servings: 4 });
  });

  it('confirmRecipeQuantity logs the resolved grams through the SAME addDiaryFood path, with source "recipe"', async () => {
    const f = flow();
    f.values.recipeQuantityPick = { foodId: 'recipe-1', name: 'Receita de teste' };
    const confirming = f.confirmRecipeQuantity(250);
    await flush();
    expect(f.values.busy).toBe(true);
    expect(f.values.onAddFood).toHaveBeenCalledExactlyOnceWith('lunch', 'recipe', 'recipe-1', 250);
    f.resolve(); await confirming;
    expect(f.values.trackNutritionEvent).toHaveBeenCalledWith({ name: 'nutrition_diary_item_added', properties: { mealSlot: 'lunch', operation: 'recipe' } });
    expect(f.values.recipeQuantityPick).toBeNull();
    expect(f.values.recipeQuantityRecipe).toBeNull();
    expect(f.values.busy).toBe(false);
  });

  it('retains the recipe selection after a save failure and allows retrying, same as the Diary flow', async () => {
    const f = flow();
    f.values.recipeQuantityPick = { foodId: 'recipe-1', name: 'Receita de teste' };
    const firstConfirm = f.confirmRecipeQuantity(90);
    f.reject(); await firstConfirm.catch(() => {}); await flush();
    expect(f.values.Alert.alert).toHaveBeenCalledWith('diary.operationFailed');
    expect(f.values.recipeQuantityPick).toEqual({ foodId: 'recipe-1', name: 'Receita de teste' });
    expect(f.values.busy).toBe(false);
  });

  it('is a no-op without a selected recipe or while already busy (never double-submits)', async () => {
    const f = flow();
    await f.confirmRecipeQuantity(100);
    expect(f.values.onAddFood).not.toHaveBeenCalled();
    f.values.recipeQuantityPick = { foodId: 'recipe-1', name: 'x' }; f.values.busy = true;
    await f.confirmRecipeQuantity(100);
    expect(f.values.onAddFood).not.toHaveBeenCalled();
  });
});
