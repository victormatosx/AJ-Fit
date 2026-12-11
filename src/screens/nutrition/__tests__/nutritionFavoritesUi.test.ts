import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (path: string) => readFileSync(path, 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\/\/.*$/gm, '');

const foodRow = read('src/components/nutrition/FoodRow.tsx');
const foodSearch = read('src/screens/nutrition/FoodSearchScreen.tsx');
const registerMeal = read('src/screens/nutrition/RegisterMealScreen.tsx');
const createRecipe = read('src/screens/nutrition/CreateRecipeScreen.tsx');
const library = read('src/screens/nutrition/NutritionLibraryScreen.tsx');
const shell = read('src/screens/nutrition/NutritionShell.tsx');

describe('food and recipe favorites UI', () => {
  it('renders an accessible empty/filled heart as a separate action from the row press', () => {
    expect(foodRow).toMatch(/filled=\{Boolean\(favorited\)\}/);
    expect(foodRow).toMatch(/accessibilityLabel=\{favorited \? t\('favorites\.remove'\) : t\('favorites\.add'\)\}/);
    expect(foodRow).toMatch(/accessibilityState=\{\{ selected: Boolean\(favorited\) \}\}/);
    expect(foodRow).toMatch(/\{onPress \? \(\s*<Pressable[\s\S]*?\{details\}[\s\S]*?<\/Pressable>\s*\) : details\}/);
    expect(foodRow).toMatch(/\{heart\}\s*\{trailing \?\?/);
  });

  it('shows independent food and recipe hearts in FoodSearch', () => {
    expect(foodSearch).toMatch(/favorited=\{favoriteFoodIds\?\.includes\(food\.id\)\}/);
    expect(foodSearch).toMatch(/favorited=\{favoriteRecipeIds\?\.includes\(recipe\.id\)\}/);
    expect(foodSearch).toMatch(/onToggleFavoriteRecipe\(recipe\.id\)/);
  });

  it('Register Meal threads favorite food/recipe hearts through to the shared FoodSearchScreen (etapa 4 — row-level heart logic lives there now, see "shows independent food and recipe hearts in FoodSearch")', () => {
    expect(registerMeal).toMatch(/favoriteFoodIds=\{favoriteFoodIds\}/);
    expect(registerMeal).toMatch(/favoriteRecipeIds=\{favoriteRecipeIds\}/);
    expect(registerMeal).toMatch(/onToggleFavoriteFood=\{onToggleFavoriteFood\}/);
    expect(registerMeal).toMatch(/onToggleFavoriteRecipe=\{onToggleFavoriteRecipe\}/);
    // The grams-quantity step keeps its own favorite toggle for the item being confirmed.
    expect(registerMeal).toMatch(/onPress=\{\(\) => onToggleFavoriteFood\(stepFoodId\)\}/);
    // Etapa 7 — CreateRecipeScreen now reuses the SAME shared FoodSearchScreen (inline) for
    // ingredient search, threading favorite food hearts through it exactly like RegisterMealScreen does.
    expect(createRecipe).toMatch(/favoriteFoodIds=\{favoriteFoodIds\}/);
    expect(createRecipe).toMatch(/onToggleFavoriteFood=\{onToggleFavoriteFood\}/);
    // The grams-quantity step (adding an ingredient) keeps its own favorite toggle too.
    expect(createRecipe).toMatch(/onPress=\{\(\) => onToggleFavoriteFood\(gramsStep\.foodId\)\}/);
  });

  it('Minha Biblioteca (etapa 5) has Foods, Recipes AND Meals tabs, each with its own complete empty states', () => {
    expect(library).toContain("type Tab = 'foods' | 'recipes' | 'meals'");
    expect(library).toContain("t('favoriteItems.tabFoods')");
    expect(library).toContain("t('favoriteItems.tabRecipes')");
    expect(library).toContain("t('library.tabMeals')");
    expect(library).toContain("t('library.emptyFoodsAllBody')");
    expect(library).toContain("favoriteItems.emptyFoodsBody");
    expect(library).toContain("t('library.emptyRecipesMineBody')");
    expect(library).toContain("favoriteItems.emptyRecipesBody");
    expect(library).toContain("t('favorites.emptyBody')");
  });

  it('Alimentos/Receitas tabs expose the All/Mine/Favorites filters', () => {
    expect(library).toContain("t('library.filterAll')");
    expect(library).toContain("t('library.filterMine')");
    expect(library).toContain("t('library.filterFavorites')");
    expect(library.match(/filterAll/g)?.length).toBeGreaterThanOrEqual(2); // rendered on both tabs
  });

  it('removes a food or recipe row immediately before persisting the toggle, only while the Favorites filter is active', () => {
    const toggleFoodStart = library.indexOf('const handleToggleFood');
    const toggleFoodEnd = library.indexOf('};', toggleFoodStart);
    expect(library.slice(toggleFoodStart, toggleFoodEnd)).toMatch(/if \(foodsFilter === 'favorites'\) setFavFoods\(\(current\) => current\.filter\(\(food\) => food\.foodId !== foodId\)\);/);
    const toggleRecipeStart = library.indexOf('const handleToggleRecipe');
    const toggleRecipeEnd = library.indexOf('};', toggleRecipeStart);
    expect(library.slice(toggleRecipeStart, toggleRecipeEnd)).toMatch(/if \(recipesFilter === 'favorites'\) setFavRecipes\(\(current\) => current\.filter\(\(recipe\) => recipe\.recipeId !== recipeId\)\);/);
  });

  it('keeps an unavailable favorite food visible and removable without rendering suspect macros', () => {
    expect(library).toContain("t('favoriteItems.unavailable')");
    expect(library).toMatch(/kcal=\{food\.nutritionPer100g\?\.kcal\}/);
    expect(library).toMatch(/per100g=\{food\.available\}/);
  });

  it('never shows a custom food/recipe twice when it is also favorited (merge happens through the shared libraryModel, not re-implemented here)', () => {
    expect(library).toContain('mergeLibraryFoods(myFoods, favoriteFoodIdSet, favFoods)');
    expect(library).toContain('mergeLibraryRecipes(myRecipes,');
  });

  it('resolves every custom food/recipe beyond the old silent 200-document cap through cursor pagination', () => {
    expect(library).toContain('listCustomFoodsPage(uid');
    expect(library).toContain('listNutritionRecipesPage(uid');
    expect(library).toContain('loadMoreMyFoods');
    expect(library).toContain('loadMoreMyRecipes');
  });

  it('wires optimistic state and rollback through every relevant screen', () => {
    expect(shell).toMatch(/setFavoriteFoodIds\(next\);\s*void toggleFavoriteFoodId/);
    expect(shell).toMatch(/setFavoriteRecipeIds\(next\);\s*void toggleFavoriteRecipeId/);
    expect(shell).toContain('favoriteFoodIds={favoriteFoodIds}');
    expect(shell).toContain('favoriteRecipeIds={favoriteRecipeIds}');
    expect(shell).toContain('<NutritionLibraryScreen');
  });

  it('Home exposes exactly one "Minha Biblioteca" quick access, replacing the old separate favorites/saved-meals entries', () => {
    const home = read('src/screens/nutrition/NutritionHomeScreen.tsx');
    expect(home).toContain("t('home.quickAccess.library')");
    expect(home).not.toMatch(/quickAccess\.favorites\b/);
    expect(home).not.toMatch(/quickAccess\.savedMeals\b/);
    expect(home).toContain('onOpenLibrary');
  });
});
