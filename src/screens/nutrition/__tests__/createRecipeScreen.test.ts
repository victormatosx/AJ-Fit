import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const source = readFileSync('src/screens/nutrition/CreateRecipeScreen.tsx', 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\/\/.*$/gm, '');

describe('CreateRecipeScreen', () => {
  it('etapa 7 — reuses the SAME shared FoodSearchScreen (inline) RegisterMealScreen/the Diary already use, never a second duplicated search', () => {
    expect(source).toMatch(/import \{ FoodSearchScreen, type NutritionFoodPick \} from '\.\/FoodSearchScreen'/);
    expect(source).toMatch(/<FoodSearchScreen[\s\S]*?presentation="inline"[\s\S]*?variant="nutrition"[\s\S]*?catalog="logging"/);
    // Avoids a redundant listCustomFoods read inside FoodSearchScreen — this screen's own already-loaded list is passed straight through.
    expect(source).toMatch(/localFoods=\{customFoods\}/);
    // Already-added ingredients are excluded via the shared picker's own prop, not a second ad-hoc filter.
    expect(source).toMatch(/excludeIds=\{addedFoodIds\}/);
    expect(source).toMatch(/onSelect=\{openAddIngredient\}/);
    // No second, independently duplicated search implementation remains.
    expect(source).not.toMatch(/createLocalFoodLogSearchProvider/);
    expect(source).not.toMatch(/searchNutritionCatalog\(/);
  });

  it('offers creating a custom food on the spot from the shared search, same pattern RegisterMealScreen uses', () => {
    expect(source).toMatch(/onRequestCreateFood=\{\(\) => setCreatingFood\(true\)\}/);
    expect(source).toMatch(/<CreateCustomFoodScreen[\s\S]*?visible=\{creatingFood\}/);
    expect(source).toMatch(/onCreated=\{\(food\) => \{[\s\S]*?setCreatingFood\(false\);[\s\S]*?openAddIngredient\(\{ foodId: food\.id, name: food\.name, origin: 'custom', nutritionPer100g: food\.nutritionPer100g \}\);/);
  });

  it('opens the same add-grams quantity step for a picked ingredient', () => {
    expect(source).toMatch(/const openAddIngredient = \(food: NutritionFoodPick\) => \{[\s\S]*?setGramsStep\(food\);/);
    expect(source).toMatch(/const confirmAddIngredient = \(\) => \{[\s\S]*?setIngredients\(\(prev\) => \[\.\.\.prev, \{ \.\.\.gramsStep, grams: gramsText \}\]\);/);
    expect(source).toMatch(/<NuPanel visible=\{gramsStep != null\} avoidKeyboard/);
    expect(source).toMatch(/servableUnits\.length > 0/);
    // The shared picker already tracks `nutrition_catalog_item_selected` on selection — never fired a second time here.
    expect(source).not.toMatch(/trackNutritionEvent/);
  });

  it('etapa 7 — raises and surfaces the ingredient cap (MAX_RECIPE_INGREDIENTS, imported from the shared math module via the service, never a local literal)', () => {
    expect(source).toMatch(/import \{ createNutritionRecipe, isRecipeChangedError, MAX_RECIPE_INGREDIENTS, updateNutritionRecipe \} from '\.\.\/\.\.\/services\/nutritionRecipes'/);
    expect(source).not.toMatch(/MAX_INGREDIENTS\s*=\s*\d/);
    // Count badge and the client-side cap message both use the shared constant, not a hardcoded number.
    expect(source).toMatch(/\{ingredients\.length\}\/\{MAX_RECIPE_INGREDIENTS\}/);
    expect(source).toMatch(/ingredients\.length >= MAX_RECIPE_INGREDIENTS/);
    expect(source).toMatch(/t\('recipe\.maxIngredients', \{ count: MAX_RECIPE_INGREDIENTS \}\)/);
    // The picker itself is hidden once the cap is reached, instead of letting the user search then fail on save.
    expect(source).toMatch(/ingredients\.length >= MAX_RECIPE_INGREDIENTS \? \(/);
  });

  it('derives the whole breakdown from calculateRecipeBreakdown — never a client-typed macro field', () => {
    expect(source).toMatch(/calculateRecipeBreakdown\(\{/);
    expect(source).not.toMatch(/onChangeText=\{setKcal\}|onChangeText=\{setProtein/);
  });

  it('lets each ingredient\'s grams be edited inline and removed, without a separate edit mode', () => {
    expect(source).toMatch(
      /onChangeText=\{\(v\) => setIngredients\(\(prev\) => prev\.map\(\(ing, i\) => \(i === index \? \{ \.\.\.ing, grams: v \} : ing\)\)\)\}/,
    );
    expect(source).toMatch(/onPress=\{\(\) => setIngredients\(\(prev\) => prev\.filter\(\(_, i\) => i !== index\)\)\}/);
  });

  it('labels the name and description fields and keeps their placeholders', () => {
    expect(source).toMatch(/value=\{name\}\s*onChangeText=\{setName\}\s*placeholder=\{t\('recipe\.namePlaceholder'\)\}/);
    expect(source).toMatch(/value=\{description\}\s*onChangeText=\{setDescription\}\s*placeholder=\{t\('recipe\.descriptionPlaceholder'\)\}/);
    expect(source).toContain("<Text style={styles.fieldLabel}>{t('recipe.name')}</Text>");
    expect(source).toContain("<Text style={styles.fieldLabel}>{t('recipe.description')}</Text>");
  });

  it('etapa 7 — exposes the optional final-weight field (round brief §5 is superseded: it is now surfaced in the UI)', () => {
    expect(source).toMatch(/value=\{finalWeightText\}/);
    expect(source).toMatch(/onChangeText=\{setFinalWeightText\}/);
    expect(source).toMatch(/t\('recipe\.finalWeightLabel'\)/);
    expect(source).toMatch(/hasFinalWeight \? t\('recipe\.finalWeightHint'\) : t\('recipe\.finalWeightFallback', \{ grams: Math\.round\(breakdown\.totalIngredientWeightG\) \}\)/);
    const breakdownStart = source.indexOf('const breakdown = useMemo');
    const breakdownEnd = source.indexOf('}, [ingredients, hasServings, servingsValue, hasFinalWeight, finalWeightValue]);');
    expect(breakdownEnd).toBeGreaterThan(breakdownStart);
    expect(source.slice(breakdownStart, breakdownEnd)).toMatch(/\.\.\.\(hasFinalWeight \? \{ finalWeightG: finalWeightValue \} : \{\}\)/);
  });

  it('etapa 7 — shows a per-100g summary alongside the total (both derived from the SAME breakdown, never a duplicated calculation)', () => {
    expect(source).toMatch(/t\('recipe\.per100g'\)/);
    expect(source).toMatch(/per100gChips/);
    expect(source).toMatch(/breakdown\.per100g\.kcal/);
    // Both the total and per-100g rows render through the same shared chip-row component.
    expect(source.match(/<MacroChipsRow chips=\{/g)?.length).toBe(2);
  });

  it('shows per-serving macros only when the breakdown actually has them (servings was valid), and lets servings be adjusted with a stepper', () => {
    expect(source).toMatch(/\{breakdown\?\.perServing \? \(/);
    expect(source).toMatch(/<NuCap>\{t\('recipe\.perServing'\)\}<\/NuCap>/);
    expect(source).toMatch(/Math\.round\(breakdown\.perServing\.kcal\)/);
    expect(source).toMatch(/breakdown\.perServing\.proteinG\.toFixed\(1\)/);
    // Etapa 7 — "melhorar o preenchimento do rendimento": a stepper (+/-), not a bare numeric field alone.
    const yieldStart = source.indexOf("t('recipe.servingsLabel')");
    const yieldEnd = source.indexOf("t('recipe.servingsHint')");
    const yieldBody = source.slice(yieldStart, yieldEnd);
    expect(yieldBody).toMatch(/<NuStepper/);
    expect(yieldBody).toMatch(/onMinus=\{\(\) => setServingsText/);
    expect(yieldBody).toMatch(/onPlus=\{\(\) => setServingsText/);
    expect(yieldBody).toMatch(/plusDisabled=\{servingsValue >= 100\}/);
  });

  it('etapa 7 — flags an ingredient whose underlying food no longer resolves as unavailable, excludes it from the breakdown, and blocks saving until it is removed or replaced', () => {
    const prefillStart = source.indexOf('Promise.all(editingRecipe.ingredients.map');
    expect(prefillStart).toBeGreaterThan(-1);
    const prefillBody = source.slice(prefillStart, source.indexOf('}, [visible, editingRecipe?.id]);'));
    expect(prefillBody).toMatch(/unavailable: food == null/);
    const breakdownStart = source.indexOf('const breakdown = useMemo');
    const breakdownEnd = source.indexOf('}, [ingredients, hasServings, servingsValue, hasFinalWeight, finalWeightValue]);');
    expect(source.slice(breakdownStart, breakdownEnd)).toMatch(/ingredients\.filter\(\(item\) => !item\.unavailable && Number\(item\.grams\) > 0\)/);
    const saveStart = source.indexOf('const handleSave');
    const saveEnd = source.indexOf('};', source.indexOf('};', saveStart) + 1);
    const saveBody = source.slice(saveStart, saveEnd);
    expect(saveBody).toMatch(/if \(hasUnavailableIngredient\) \{ setError\(t\('recipe\.errors\.ingredientUnavailable'\)\); return; \}/);
    // A distinct message for the server rejecting an ingredient it can no longer find, never the generic fallback.
    expect(saveBody).toMatch(/saveError\.message\.startsWith\('RECIPE_INGREDIENT_NOT_FOUND:'\)/);
    expect(saveBody).toMatch(/setError\(t\('recipe\.errors\.ingredientUnavailable'\)\)/);
    expect(source).toMatch(/t\('recipe\.unavailableIngredientsWarning'\)/);
    expect(source).toMatch(/t\('favoriteItems\.unavailableName'\)/);
    expect(source).toMatch(/t\('recipe\.ingredientUnavailable'\)/);
  });

  it('saves recipes with ingredient-based weight, optional final weight, and optional servings', () => {
    const saveStart = source.indexOf('const handleSave');
    const recipeInputStart = source.indexOf('const recipeInput', saveStart);
    const recipeInputEnd = source.indexOf('};', recipeInputStart);
    const recipeInputBody = source.slice(recipeInputStart, recipeInputEnd);
    expect(recipeInputBody).toMatch(/\.\.\.\(hasFinalWeight \? \{ finalWeightG: finalWeightValue \} : \{\}\)/);
    expect(recipeInputBody).toMatch(/\.\.\.\(hasServings \? \{ servings: servingsValue \} : \{\}\)/);
  });

  it('etapa 6 — reuses this SAME screen for editing: prefills from editingRecipe, calls updateNutritionRecipe instead of createNutritionRecipe, and swaps title/button copy', () => {
    const saveStart = source.indexOf('const handleSave');
    const saveEnd = source.indexOf('};', source.indexOf('};', saveStart) + 1);
    const saveBody = source.slice(saveStart, saveEnd);
    // Ajuste pontual #4 (auditoria 2026-12) — the server's optimistic-concurrency guard
    // needs the `updatedAt` this screen read BEFORE the edit, never a value re-read at save time.
    expect(saveBody).toMatch(/if \(editingRecipe\) await updateNutritionRecipe\(user\.uid, editingRecipe\.id, recipeInput, editingRecipe\.updatedAt\.toMillis\(\)\);/);
    expect(saveBody).toMatch(/else await createNutritionRecipe\(user\.uid, recipeInput\);/);
    expect(saveBody).toMatch(/isRecipeChangedError\(saveError\)\) setError\(t\('recipe\.errors\.changed'\)\)/);
    // Prefill effect resolves each ingredient's CURRENT name/macros — never a stale/stored value.
    const prefillStart = source.indexOf('Promise.all(editingRecipe.ingredients.map');
    expect(prefillStart).toBeGreaterThan(-1);
    const prefillBody = source.slice(prefillStart, source.indexOf('}, [visible, editingRecipe?.id]);'));
    expect(prefillBody).toMatch(/loadCustomFood\(user!\.uid, ingredient\.foodId\)/);
    expect(prefillBody).toMatch(/loadFoodLogEntry\(ingredient\.foodId\)/);
    expect(prefillBody).toMatch(/loadCatalogFood\(ingredient\.foodId\)/);
    // Title/button copy switches, never a second screen/form.
    expect(source).toMatch(/\{editingRecipe \? t\('recipe\.editTitle'\) : t\('recipe\.title'\)\}/);
    expect(source).toMatch(/editingRecipe \? t\('recipe\.saveEdit'\) : t\('recipe\.save'\)/);
  });

  it('etapa 7 — editingRecipe\'s Pick now includes finalWeightG (superseding the earlier round-brief decision to never read/save it)', () => {
    expect(source).toMatch(/editingRecipe\?: Pick<NutritionRecipe<Timestamp>, 'id' \| 'name' \| 'description' \| 'ingredients' \| 'servings' \| 'finalWeightG' \| 'updatedAt'> \| null;/);
    expect(source).toMatch(/setFinalWeightText\(editingRecipe\.finalWeightG != null \? String\(editingRecipe\.finalWeightG\) : ''\);/);
  });

  // Etapa 3.1 — regression for a confirmed bug: dismissing via the Android
  // back button or iOS swipe (both hide `visible` directly, bypassing the X
  // button's own `reset()` call) used to leave `name`/`description`/
  // `ingredients`/`servingsText`/`finalWeightText` behind — the NEXT "Criar
  // receita" open showed the abandoned draft instead of a blank form. The
  // `!visible` effect now calls the SAME `reset()` the X button uses,
  // instead of a second, incomplete copy of it
  // (`docs/audits/visual-integrity-global-adoption.md`, Etapa 3.1).
  it('fully resets the form (via the same reset() the X button uses) whenever visible turns false, not just a subset of fields', () => {
    const effectStart = source.indexOf("useEffect(() => {\n    if (!visible) {");
    expect(effectStart).toBeGreaterThan(-1);
    const effectEnd = source.indexOf('}, [visible, user]);');
    const effectBody = source.slice(effectStart, effectEnd);
    expect(effectBody).toMatch(/if \(!visible\) \{\s*reset\(\);\s*return;\s*\}/);
    // The old, incomplete inline reset (only gramsStep-related fields) must be gone.
    expect(effectBody).not.toMatch(/setGramsStep\(null\); setGramsText\('100'\); setSelectedServingId\(null\);\s*return;/);
  });
});
