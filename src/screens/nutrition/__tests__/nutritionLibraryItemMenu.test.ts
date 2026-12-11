import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const source = readFileSync('src/screens/nutrition/NutritionLibraryScreen.tsx', 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\/\/.*$/gm, '');

/**
 * Etapa 6 — discreet contextual menu (Editar/Excluir) for owned items,
 * confirmation before deletion, dependency-blocked deletion with a
 * tappable recipe list, and atomic favorite-state mirroring back into the
 * Shell. Source-level checks of the REAL component (same convention as
 * `registerMealScreen.test.ts`/`nutritionFavoritesUi.test.ts`); the
 * underlying Firestore transactions/Rules this UI calls into are proven
 * separately against the real emulator in
 * `nutritionFoodRecipeIntegrity.integration.test.ts`.
 */
describe('NutritionLibraryScreen — etapa 6 item menu, confirmations, dependency block', () => {
  it('shows the item menu trigger ONLY for owned foods (never for a pure favorite that is not mine), and always for recipes (always owned)', () => {
    const foodRowStart = source.indexOf('{visibleFoods.map((food: LibraryFoodItem, index: number) =>');
    const foodRowEnd = source.indexOf('{tab === \'recipes\'', foodRowStart) === -1 ? source.indexOf(') : tab === \'recipes\'', foodRowStart) : -1;
    const foodRowBody = source.slice(foodRowStart, foodRowEnd === -1 ? source.length : foodRowEnd);
    expect(foodRowBody).toMatch(/food\.isMine \? <ItemMenuButton accessibilityLabel=\{t\('library\.itemMenu'\)\} onPress=\{\(\) => setFoodMenuTarget\(food\)\} \/> : undefined/);
    // The recipe row's menu button has no `isMine` guard — every recipe is inherently owned (libraryModel's own documented invariant).
    const recipeMenuStart = source.indexOf("<ItemMenuButton accessibilityLabel={t('library.itemMenu')} onPress={() => setRecipeMenuTarget(recipe)} />");
    expect(recipeMenuStart).toBeGreaterThan(-1);
  });

  it('the shared item menu renders Editar/Excluir for whichever target (food xor recipe) is set, never both at once', () => {
    expect(source).toMatch(/<NuPanel visible=\{foodMenuTarget != null \|\| recipeMenuTarget != null\} onClose=\{closeItemMenus\}>/);
    expect(source).toMatch(/\{foodMenuTarget \? \(/);
    expect(source).toMatch(/\) : recipeMenuTarget \? \(/);
  });

  it('deleting EITHER a food or a recipe requires a confirmation (Alert.alert) before any Firestore write', () => {
    expect(source).toMatch(/const confirmDeleteFood = \(item: LibraryFoodItem\) => \{[\s\S]*?Alert\.alert\(t\('library\.deleteFoodConfirmTitle'\), t\('library\.deleteFoodConfirmBody'\)/);
    expect(source).toMatch(/const confirmDeleteRecipe = \(item: LibraryRecipeItem\) => \{[\s\S]*?Alert\.alert\(t\('library\.deleteRecipeConfirmTitle'\), t\('library\.deleteRecipeConfirmBody'\)/);
    // Both confirmations use the destructive style and only call the actual delete from the confirm button's onPress.
    expect(source).toMatch(/style: 'destructive', onPress: \(\) => \{ void deleteFood\(item\); \}/);
    expect(source).toMatch(/style: 'destructive', onPress: \(\) => \{ void deleteRecipe\(item\); \}/);
  });

  it('deleteFood calls the dependency-checked orchestration, never the low-level primitive directly', () => {
    const start = source.indexOf('const deleteFood = async');
    const end = source.indexOf('};', start);
    const body = source.slice(start, end);
    expect(body).toMatch(/const result = await deleteCustomFoodWithDependencyCheck\(uid, item\.foodId\);/);
    expect(body).toMatch(/if \(result\.blocked\) \{\s*setBlockedDelete\(\{ foodId: item\.foodId, foodName: item\.name, recipes: result\.recipes \}\);\s*return;\s*\}/);
  });

  it('a successful food deletion removes it from BOTH local lists and mirrors the favorite removal into the Shell only if it was actually favorited', () => {
    const start = source.indexOf('const deleteFood = async');
    const end = source.indexOf('};', start);
    const body = source.slice(start, end);
    expect(body).toMatch(/setMyFoods\(\(prev\) => prev\.filter\(\(food\) => food\.id !== item\.foodId\)\);/);
    expect(body).toMatch(/setFavFoods\(\(prev\) => prev\.filter\(\(food\) => food\.foodId !== item\.foodId\)\);/);
    expect(body).toMatch(/if \(favoriteFoodIdSet\.has\(item\.foodId\)\) onFavoriteFoodIdRemoved\(item\.foodId\);/);
  });

  it('a successful recipe deletion removes it from BOTH local lists and mirrors the favorite removal into the Shell only if it was actually favorited', () => {
    const start = source.indexOf('const deleteRecipe = async');
    const end = source.indexOf('};', start);
    const body = source.slice(start, end);
    expect(body).toMatch(/await deleteNutritionRecipe\(uid, item\.recipeId\);/);
    expect(body).toMatch(/setMyRecipes\(\(prev\) => prev\.filter\(\(recipe\) => recipe\.recipeId !== item\.recipeId\)\);/);
    expect(body).toMatch(/if \(favoriteRecipeIdSet\.has\(item\.recipeId\)\) onFavoriteRecipeIdRemoved\(item\.recipeId\);/);
  });

  it('an unexpected delete failure shows a generic error and never crashes or leaves a stuck spinner (busy state always clears in `finally`)', () => {
    const foodStart = source.indexOf('const deleteFood = async');
    const foodEnd = source.indexOf('};', foodStart);
    const foodBody = source.slice(foodStart, foodEnd);
    expect(foodBody).toMatch(/catch \{\s*Alert\.alert\(t\('library\.deleteError'\)\);\s*\} finally \{\s*setBusyFoodId\(null\);\s*\}/);
    const recipeStart = source.indexOf('const deleteRecipe = async');
    const recipeEnd = source.indexOf('};', recipeStart);
    const recipeBody = source.slice(recipeStart, recipeEnd);
    expect(recipeBody).toMatch(/catch \{\s*Alert\.alert\(t\('library\.deleteError'\)\);\s*\} finally \{\s*setBusyRecipeId\(null\);\s*\}/);
  });

  it('the delete-blocked panel lists every dependent recipe, each tappable to resolve the FULL current recipe before opening it for editing', () => {
    expect(source).toMatch(/<NuPanel visible=\{blockedDelete != null\} onClose=\{\(\) => setBlockedDelete\(null\)\}>/);
    expect(source).toMatch(/blockedDelete\.recipes\.map\(\(recipe, index\) =>/);
    expect(source).toMatch(/onPress=\{\(\) => \{ void openBlockedRecipe\(recipe\); \}\}/);
    const start = source.indexOf('const openBlockedRecipe = async');
    const end = source.indexOf('};', start);
    expect(source.slice(start, end)).toMatch(/const fresh = await loadNutritionRecipe\(uid, target\.id\)\.catch\(\(\) => null\);/);
  });

  it('editing a food fetches the CURRENT document fresh (never a possibly-stale list row) before opening the form', () => {
    const start = source.indexOf('const openEditFood = async');
    const end = source.indexOf('};', start);
    const body = source.slice(start, end);
    expect(body).toMatch(/const fresh = await loadCustomFood\(uid, item\.foodId\)\.catch\(\(\) => null\);/);
    expect(body).toMatch(/if \(fresh\) setFoodForm\(\{ mode: 'edit', food: fresh \}\);/);
  });

  it('CreateCustomFoodScreen is driven by a single foodForm state covering both create and edit, never two separate visibility flags', () => {
    expect(source).toMatch(/type FoodForm = \{ mode: 'create' \} \| \{ mode: 'edit'; food: NutritionCustomFood<Timestamp> \} \| null;/);
    expect(source).toMatch(/visible=\{foodForm != null\}/);
    expect(source).toMatch(/editingFood=\{foodForm\?\.mode === 'edit' \? foodForm\.food : undefined\}/);
  });

  it('on a successful EDIT (not create), the local myFoods list is updated in place — never duplicated by prepending', () => {
    const start = source.indexOf('onCreated={(food) => {');
    const end = source.indexOf('}}', source.indexOf('}}', start) + 2); // skip past the inner if/else block's own closing
    const body = source.slice(start, start + 600);
    expect(body).toMatch(/const wasEditing = foodForm\?\.mode === 'edit';/);
    expect(body).toMatch(/setMyFoods\(\(prev\) => prev\.map\(\(item\) => \(item\.id === food\.id \? \{ \.\.\.item, name: food\.name, nutritionPer100g: food\.nutritionPer100g \} : item\)\)\);/);
    expect(body).toMatch(/setMyFoods\(\(prev\) => \[food, \.\.\.prev\]\);/); // still used for the CREATE branch
    void end;
  });
});
