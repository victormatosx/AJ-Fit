import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const strip = (path: string) => readFileSync(path, 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\/\/.*$/gm, '');

const librarySource = strip('src/screens/nutrition/NutritionLibraryScreen.tsx');
const shellSource = strip('src/screens/nutrition/NutritionShell.tsx');

/**
 * Minha Biblioteca (etapa 5) introduces three new ways to leave/re-enter
 * this screen while ANOTHER full-screen native Modal opens — the exact
 * class of bug `stackedModalAuditRegression.test.ts`/
 * `registerMealStackedModalRegression.test.ts` already guard elsewhere in
 * Nutrição: two independent native `<Modal>`s visible at once corrupts the
 * outer one's native presentation/touch chain.
 *
 *   1. Tapping "Criar alimento" on the Alimentos tab — safe by construction:
 *      `CreateCustomFoodScreen` owns no native Modal of its own (confirmed
 *      by `stackedModalAuditRegression.test.ts`), so it is embedded as a
 *      plain overlay INSIDE this screen's one Modal, same as
 *      `FoodSearchScreen` already does.
 *   2. Tapping "Criar receita" on the Receitas tab — `CreateRecipeScreen`
 *      DOES own its own native Modal, so Library must close ITSELF first
 *      (same `openRegisterMealForOption` precedent), and the Shell must
 *      reopen it afterward instead of leaving the user stranded.
 *   3. Tapping "Registrar no diário" on a saved meal (Refeições tab) —
 *      opens `RegisterMealScreen` (its own native Modal) through
 *      `openRegisterMealForOption`; Library must close itself first, same
 *      precedent `NutritionFavoritesScreen.onUse` already followed.
 */
describe('Minha Biblioteca: no stacked native Modals', () => {
  it('has exactly one native Modal in the whole file; CreateCustomFoodScreen is a plain embedded overlay, never a second Modal', () => {
    // Only one `<Modal` tag exists anywhere in this file (inside the small
    // local `NuSheetHeaderModal` helper) — `CreateCustomFoodScreen` itself
    // owns none (confirmed by `stackedModalAuditRegression.test.ts`), so
    // regardless of where it renders relative to that helper, there is
    // categorically nothing left for it to stack with.
    expect(librarySource.match(/<Modal\b/g)?.length).toBe(1);
    expect(librarySource).toContain('<CreateCustomFoodScreen');
  });

  it('closes itself before requesting recipe creation, since CreateRecipeScreen owns its own native Modal', () => {
    expect(librarySource).toMatch(/onPress=\{\(\) => \{ onClose\(\); onCreateRecipe\(\); \}\}/);
  });

  it('closes itself before using a saved meal, since RegisterMealScreen owns its own native Modal', () => {
    expect(librarySource).toMatch(/onPress=\{\(\) => \{ onClose\(\); onUseMealFavorite\(favorite\); \}\}/);
  });

  it('the Shell reopens Minha Biblioteca after a recipe created FROM Library closes/completes, via a dedicated return flag — never for Home\'s own "Criar receita" quick access', () => {
    const refStart = shellSource.indexOf('const recipeCreationReturnsToLibrary = useRef(false);');
    expect(refStart).toBeGreaterThan(-1);
    // Only Library's own trigger sets the flag true.
    expect(shellSource).toMatch(/onCreateRecipe=\{\(\) => \{ recipeCreationReturnsToLibrary\.current = true; setCreatingRecipe\(true\); \}\}/);
    // CreateRecipeScreen's onClose AND onCreated both check and consume the flag, reopening Library.
    const createRecipeStart = shellSource.indexOf('<CreateRecipeScreen');
    const createRecipeEnd = shellSource.indexOf('/>', shellSource.indexOf('onToggleFavoriteFood={handleToggleFavoriteFood}', createRecipeStart));
    const createRecipeBody = shellSource.slice(createRecipeStart, createRecipeEnd);
    expect(createRecipeBody.match(/if \(recipeCreationReturnsToLibrary\.current\) \{ recipeCreationReturnsToLibrary\.current = false; setLibraryVisible\(true\); \}/g)?.length).toBe(2);
  });

  it('NutritionShell mounts exactly one NutritionLibraryScreen, with no leftover top-level mount of the old favorites/saved-meals screens', () => {
    expect(shellSource.match(/<NutritionLibraryScreen/g)?.length).toBe(1);
    expect(shellSource).not.toContain('NutritionFoodFavoritesScreen');
    expect(shellSource).not.toContain('<NutritionFavoritesScreen');
  });

  // Etapa 6 — the discreet item menu and the delete-blocked recipe list are
  // both new overlay surfaces inside this screen; neither may introduce a
  // second native Modal, and BOTH ways of reaching recipe editing
  // (the item's own "Editar" and a blocked-deletion's "Abrir para editar")
  // must close Library first, exactly like recipe CREATION already does.
  it('etapa 6 — the item menu and delete-blocked panels add zero new native Modals (still exactly one in the whole file)', () => {
    expect(librarySource.match(/<Modal\b/g)?.length).toBe(1);
    expect(librarySource).toMatch(/<NuPanel visible=\{foodMenuTarget != null \|\| recipeMenuTarget != null\}/);
    expect(librarySource).toMatch(/<NuPanel visible=\{blockedDelete != null\}/);
  });

  it('etapa 6 — opening recipe edit (from the item menu, or from the delete-blocked list) closes Library FIRST, same precedent as recipe creation', () => {
    const openEditRecipeStart = librarySource.indexOf('const openEditRecipe =');
    const openEditRecipeEnd = librarySource.indexOf('};', openEditRecipeStart);
    expect(librarySource.slice(openEditRecipeStart, openEditRecipeEnd)).toMatch(/if \(fresh\) \{ onClose\(\); onEditRecipe\(fresh\); \}/);
    const openBlockedStart = librarySource.indexOf('const openBlockedRecipe =');
    const openBlockedEnd = librarySource.indexOf('};', openBlockedStart);
    expect(librarySource.slice(openBlockedStart, openBlockedEnd)).toMatch(/if \(fresh\) \{ onClose\(\); onEditRecipe\(fresh\); \}/);
  });

  it('etapa 6 — the Shell reopens Minha Biblioteca after an EDITED recipe closes/completes too, via the SAME return flag editing shares with creation', () => {
    expect(shellSource).toMatch(/onEditRecipe=\{\(recipe\) => \{ recipeCreationReturnsToLibrary\.current = true; setEditingRecipeForCreateScreen\(recipe\); setCreatingRecipe\(true\); \}\}/);
    const createRecipeStart = shellSource.indexOf('<CreateRecipeScreen');
    const createRecipeEnd = shellSource.indexOf('/>', shellSource.indexOf('onToggleFavoriteFood={handleToggleFavoriteFood}', createRecipeStart));
    const createRecipeBody = shellSource.slice(createRecipeStart, createRecipeEnd);
    // Both onClose and onCreated must ALSO clear the editing payload, not just the return flag — otherwise a stale recipe would reappear the next time "Criar receita" opens a blank form.
    expect(createRecipeBody.match(/setEditingRecipeForCreateScreen\(null\);/g)?.length).toBe(2);
    expect(createRecipeBody).toMatch(/editingRecipe=\{editingRecipeForCreateScreen\}/);
  });
});
