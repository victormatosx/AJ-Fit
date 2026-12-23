import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const source = readFileSync('src/screens/nutrition/NutritionLibraryScreen.tsx', 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');

describe('NutritionLibraryScreen — etapa 9', () => {
  it('P0-3: the Recipes tab no longer renders the redundant "Meus" filter pill', () => {
    const recipesFilterRow = source.match(/<View style=\{\{ flexDirection: 'row', gap: 6, marginBottom: 16 \}\}>\s*<NuSelectPill on=\{recipesFilter[\s\S]*?<\/View>/)?.[0];
    expect(recipesFilterRow).toBeDefined();
    expect(recipesFilterRow).not.toMatch(/filterMine/);
    expect(recipesFilterRow).toMatch(/filterAll/);
    expect(recipesFilterRow).toMatch(/filterFavorites/);
    // the Foods tab keeps all three — "Mine" is NOT redundant there (a favorited catalog food is never "mine")
    const foodsFilterRow = source.match(/<View style=\{\{ flexDirection: 'row', gap: 6, marginBottom: 16 \}\}>\s*<NuSelectPill on=\{foodsFilter[\s\S]*?<\/View>/)?.[0];
    expect(foodsFilterRow).toMatch(/filterMine/);
  });

  it('P0-2: a partial source failure under "Tudo" never silently hides the data that DID load', () => {
    // previously: AND-only — only blocked when BOTH failed; a single-side
    // failure both escaped `foodsSourceError` AND was never surfaced any other way
    expect(source).toMatch(/const foodsPartialError = foodsFilter === 'all' && \(myFoodsError \|\| favFoodsError\) && !\(myFoodsError && favFoodsError\);/);
    expect(source).toMatch(/const recipesPartialError = recipesFilter !== 'favorites' && \(myRecipesError \|\| favRecipesError\) && !\(myRecipesError && favRecipesError\);/);
    expect(source).toMatch(/recipesSourceError = recipesFilter === 'favorites' \? favRecipesError : myRecipesError && favRecipesError;/);
    expect(source).toMatch(/t\('library\.partialLoadError'\)/);
  });

  it('P2-14: the recipe list row shows only the total macros, not total + per-100g', () => {
    const recipeRow = source.match(/\{recipe\.breakdown \? \([\s\S]*?\) : \(/)?.[0];
    expect(recipeRow).toBeDefined();
    expect(recipeRow).not.toMatch(/per100g/);
    expect(recipeRow).toMatch(/breakdown\.total\.kcal/);
  });

  it('P2-15: a successful delete shows a toast instead of staying silent', () => {
    expect(source).toMatch(/showToast\(t\('library\.deleteFoodSuccess'\)\);/);
    expect(source).toMatch(/showToast\(t\('library\.deleteRecipeSuccess'\)\);/);
  });

  it('Etapa 3: the Foods/Recipes "mine" source loading condition goes through the pure, independently-tested librarySourceLoading, not an inline re-derivation', () => {
    // Regression for a confirmed Etapa 3 finding (`docs/audits/
    // visual-integrity-foundation-hardening.md` §27) — behavioral coverage
    // of the decision itself lives in
    // `src/nutrition/ui/__tests__/libraryModel.test.ts` (`librarySourceLoading`);
    // this only checks the wiring.
    expect(source).toMatch(/const foodsSourceLoading = librarySourceLoading\(\{ loaded: myFoodsLoaded, error: myFoodsError, itemCount: myFoods\.length \}\)/);
    expect(source).toMatch(/const recipesSourceLoading = librarySourceLoading\(\{ loaded: myRecipesLoaded, error: myRecipesError, itemCount: myRecipes\.length \}\)/);
  });
});
