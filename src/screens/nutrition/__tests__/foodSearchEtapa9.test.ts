import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const source = readFileSync('src/screens/nutrition/FoodSearchScreen.tsx', 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');

/**
 * Etapa 9 — source-level checks for the 4 pendências resolved inside
 * `FoodSearchScreen.tsx` (favoritos, deduplicação, sugestões frescas,
 * carregamento sob demanda). Mirrors the existing `foodSearchPer100g.test.ts`
 * convention: this screen's heavy native/Firebase surface makes a full
 * render expensive to set up for a handful of structural guarantees, so
 * these assert directly on the wiring instead.
 */
describe('FoodSearchScreen — etapa 9', () => {
  it('P0-4: never suppresses a catalog/food-log result just because it shares a name with an owned food', () => {
    expect(source).not.toMatch(/ownFoodNames/);
    expect(source).not.toMatch(/excludeDuplicatesOfOwnFoods/);
    // the only filter left on `results` is the caller's own exclude-list
    expect(source).toMatch(/const visibleResults = results\.filter\(\(food\) => !excluded\.has\(food\.id\)\);/);
  });

  it('P0-6: loads the user\'s own foods/recipes through the session cache, never the raw unbounded pagination directly', () => {
    expect(source).not.toMatch(/import \{ [^}]*listAllCustomFoods[^}]* \} from '\.\.\/\.\.\/services\/nutritionFoods'/);
    expect(source).toMatch(/getAllCustomFoodsCached\(user\.uid\)/);
    expect(source).toMatch(/getAllRecipesCached\(user\.uid\)/);
  });

  it('P0-7: resolves favorited foods/recipes for the empty-query browse, bounded to the ids already on nutritionPreferences', () => {
    expect(source).toMatch(/loadFavoriteFoodsCached\(user\.uid, favoriteFoodIds\)/);
    expect(source).toMatch(/loadFavoriteRecipesCached\(user\.uid, favoriteRecipeIds\)/);
    expect(source).toMatch(/t\('foodSearch\.favorites'\)/);
    // only for the logging catalog — never for the generation-catalog (Nutrition Profile) pickers
    expect(source).toMatch(/catalog !== 'logging'\) \{ setFavoriteFoodViews\(\[\]\); setFavoriteRecipeViews\(\[\]\); return; \}/);
  });

  it('P0-5: selecting a recent/frequent suggestion re-resolves the CURRENT catalog entry instead of logging the frozen snapshot directly', () => {
    expect(source).toMatch(/const selectSuggestion = async \(suggestion: FoodLogSuggestion\) => \{/);
    expect(source).toMatch(/const fresh = await loadFoodLogEntry\(suggestion\.foodId\);/);
    // an unresolvable/inactive suggestion is never selected
    expect(source).toMatch(/if \(!fresh \|\| \('status' in fresh && fresh\.status !== 'active'\)\) \{/);
    expect(source).toMatch(/setUnavailableSuggestionIds/);
    // the row's onPress calls the fresh-resolution path, not a direct trackedSelect with the suggestion's own snapshot value
    expect(source).toMatch(/onPress=\{\(\) => \{ void selectSuggestion\(food\); \}\}/);
  });
});
