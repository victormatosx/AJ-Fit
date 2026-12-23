import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Animated, Easing, Keyboard, Modal, Platform, Pressable, ScrollView, Text, TextInput, TouchableWithoutFeedback, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import type { Timestamp } from 'firebase/firestore';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ScreenBg } from '../../components/ui/ScreenBg';
import { Display } from '../../components/ui/Display';
import { CtaButton } from '../../components/ui/CtaButton';
import { Icon } from '../../components/ui/Icon';
import { FoodRow } from '../../components/nutrition/FoodRow';
import { SkeletonBlock } from '../../components/nutrition/NutritionPrimitives';
import { NU, NuButton, NuPanel, NuSheetHeader, NuToast, useNuToast } from '../../components/nutrition/NuKit';
import { useTheme } from '../../theme';
import { useAuth } from '../../state/AuthContext';
import { searchNutritionCatalog } from '../../services/nutritionFoods';
import { createLocalFoodLogSearchProvider, ensureFoodLogEntryMaterialized, loadFoodLogEntry } from '../../services/foodLogCatalog';
import { createFatSecretSearchProvider } from '../../nutrition/foodLog/fatsecretProvider';
import { createFederatedFoodLogSearchProvider } from '../../nutrition/foodLog/federatedSearchProvider';
import { resolveDefaultServingUnit, nutrientsForServing } from '../../nutrition/catalog/servings';
import { calculateStoredRecipeBreakdown } from '../../services/nutritionRecipes';
import { getAllCustomFoodsCached, getAllRecipesCached } from '../../services/nutritionOwnItemsCache';
import { loadFavoriteFoodsCached, loadFavoriteRecipesCached, type FavoriteFoodView, type FavoriteRecipeView } from '../../services/nutritionFavorites';
import { matchesAllQueryWords, sortFavoritesFirst } from '../../nutrition/ui/searchMatch';
import type { FoodLogSuggestion } from '../../nutrition/foodLog/recent';
import type {
  FoodLogEntry, FoodLogServingUnit, FoodLogSourceType, NutritionCustomFood, NutritionFood, NutritionFoodNutritionValues, NutritionFoodSourceType,
  NutritionRecipe,
} from '../../types/nutrition';
import { countBucket, durationBucket, trackNutritionEvent } from '../../nutrition/analytics';
import { CreateCustomFoodScreen } from './CreateCustomFoodScreen';

export interface NutritionFoodPick {
  foodId: string;
  name: string;
  origin: 'catalog' | 'custom' | 'recipe' | 'food_log';
  nutritionPer100g: NutritionFoodNutritionValues;
  /** The resolved item's `source.type` (taco/off/tbca/.../manual) — closed-vocabulary, analytics-only (Fase C3 "search_source_selected"); never shown to the user (round brief Part 17). */
  sourceType?: FoodLogSourceType | NutritionFoodSourceType;
  /** Fase C8 — carried through from the resolved `FoodLogEntry` so a caller logging straight from this picked result (no own grams/serving step, unlike `RegisterMealScreen`) can still resolve the food's natural unit instead of defaulting to grams. Absent for custom foods/recipes, which have no `FoodLogServingUnit`. */
  servings?: FoodLogServingUnit[];
  defaultServingId?: string | null;
}

/** Shared shape both `searchNutritionCatalog` (NutritionFood) and `searchFoodLogCatalog` (FoodLogEntry) results are mapped into for rendering — only the fields this screen actually displays. */
interface CatalogSearchResult {
  id: string;
  name: string;
  brandName?: string | null;
  nutritionPer100g: NutritionFoodNutritionValues;
  sourceType?: FoodLogSourceType | NutritionFoodSourceType;
}

const DEBOUNCE_MS = 350;

/**
 * `FoodSearchProvider` (Fase C3 Part 10) — swapping/federating with an
 * external provider later is a change here, not in this screen's render
 * logic. Fase C5: now the local-first federated provider (local +
 * FatSecret fallback), same interface as the plain local provider it
 * replaces.
 */
const localFoodLogSearchProvider = createFederatedFoodLogSearchProvider({
  localProvider: createLocalFoodLogSearchProvider(), externalProvider: createFatSecretSearchProvider(),
});

/**
 * Reusable full-screen picker (`08_frontend/screens.md` §7) — opened as a
 * modal from Nutrition Profile (preferred/usual/excluded) and the Diary.
 *
 * `catalog` picks which global catalog backs the search (Fase C2,
 * `docs/nutrition/catalog-expansion/03_canonical_model.md`):
 * - `'generation'` (default): the small curated `nutritionFoods` catalog —
 *   REQUIRED for Nutrition Profile's preferred/usual/excluded pickers,
 *   since those ids feed the Nutrition Engine directly. Never change this
 *   default for that caller.
 * - `'logging'`: the amplo `foodLogCatalog` (TACO + Open Food Facts) — only
 *   for diary/food-logging contexts, never read by generation.
 *
 * Also lists the user's own custom foods client-side (bounded, no server
 * text index needed for a small personal list).
 */
/**
 * The acquisition design's chrome for the funnel's food steps.
 *
 * Local to this file on purpose: the shared `FoodRow`/`SelectableRow`
 * primitives are used by fourteen nutrition screens outside the funnel, so
 * restyling them would have redesigned all of those too. These three pieces
 * carry no state and no handlers — `FoodSearchScreen` passes its own in.
 */
function OnboardingSearchField({
  inputRef, value, placeholder, onChangeText, onClear, clearLabel, onSubmit,
}: {
  inputRef: React.RefObject<TextInput | null>;
  value: string;
  placeholder: string;
  onChangeText: (value: string) => void;
  onClear: () => void;
  clearLabel: string;
  onSubmit: () => void;
}) {
  const { theme } = useTheme();
  const [focused, setFocused] = useState(false);
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
        borderBottomWidth: 1,
        borderBottomColor: focused ? theme.colors.primaryEmphasis : theme.colors.fieldBorderStrong,
      }}
    >
      <Icon name="search" size={18} color={theme.colors.textSubtleStrong} stroke={2} />
      <TextInput
        ref={inputRef}
        value={value}
        onChangeText={onChangeText}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        accessibilityLabel={placeholder}
        placeholder={placeholder}
        placeholderTextColor={theme.colors.inputPlaceholder}
        selectionColor={theme.colors.primaryEmphasis}
        autoCorrect={false}
        returnKeyType="done"
        onSubmitEditing={onSubmit}
        style={{
          flex: 1,
          paddingVertical: 12,
          paddingHorizontal: 0,
          fontFamily: theme.fonts.uiMed,
          fontSize: 18,
          color: theme.colors.inputText,
        }}
      />
      {value.length > 0 ? (
        <Pressable onPress={onClear} accessibilityRole="button" accessibilityLabel={clearLabel} hitSlop={10}>
          <Icon name="x" size={16} color={theme.colors.textFaint} />
        </Pressable>
      ) : null}
    </View>
  );
}

export function FoodSearchScreen({
  visible, onClose, onSelect, excludeIds = [], includeRecipes = false, catalog = 'generation', variant = 'profile',
  favoriteFoodIds, recentFoodIds, favoriteRecipeIds, onToggleFavoriteFood, onToggleFavoriteRecipe, overlay, presentation = 'modal', onRequestCreateFood, catalogSearch, localFoods,
  inlineBelowField, fieldAccessory, foodLogSuggestions,
}: {
  catalogSearch?: (text: string, options: { cursor?: string }) => Promise<{
    foods: Pick<NutritionFood<Timestamp>, 'id' | 'name' | 'brand' | 'nutritionPer100g' | 'source'>[];
    nextCursor: string | null;
  }>;
  localFoods?: readonly Pick<NutritionCustomFood<Timestamp>, 'id' | 'name' | 'nutritionPer100g'>[];
  visible: boolean;
  /** Modal search, diary sheet, or an inline field/results within the caller's page. */
  presentation?: 'modal' | 'sheet' | 'inline';
  /** Inline callers own the custom-food overlay outside their page's ScrollView. */
  onRequestCreateFood?: () => void;
  /**
   * Rendered between the search field and the results, inline only. The
   * funnel puts the already-chosen foods there, which is where the approved
   * design places them; the picker itself still owns neither that list nor
   * its removal handler.
   */
  inlineBelowField?: React.ReactNode;
  /** Rendered beside the inline search field (e.g. `RegisterMealScreen`'s barcode-scan button) — inline presentation only; ignored otherwise. */
  fieldAccessory?: React.ReactNode;
  onClose: () => void;
  onSelect: (food: NutritionFoodPick) => void;
  excludeIds?: readonly string[];
  /** Diary context only (round brief §8) — a recipe can never be a plan/recipe ingredient. */
  includeRecipes?: boolean;
  /** `'generation'` (default) searches the curated AI-generation catalog; `'logging'` searches the Fase C2 amplo food-log catalog. See doc comment above — never pass `'logging'` for the Nutrition Profile food pickers. */
  catalog?: 'generation' | 'logging';
  /**
   * Purely visual switch (2026-10 Nutrição redesign). `'profile'` (default)
   * keeps this screen's original theme-driven look — required for
   * `NutritionProfileScreen.tsx`'s preferred/usual/excluded pickers, which
   * are OUTSIDE that redesign's scope and must render exactly as before.
   * `'nutrition'` is the new fixed dark palette, used only by the Diary's
   * "+ Adicionar alimento" call site. `'onboarding'` is the acquisition
   * design's underlined field and ruled result rows, used only by the funnel's
   * food steps — the standalone profile wizard keeps `'profile'`. No behavior
   * differs between any of them.
   */
  variant?: 'profile' | 'nutrition' | 'onboarding';
  /** Heart toggles on each row — omit either pair to render that row type without a heart (e.g. the Profile preferred/usual/excluded pickers). */
  favoriteFoodIds?: readonly string[];
  /** Derived from diary data already subscribed by the shell; never causes a search-path read. */
  recentFoodIds?: readonly string[];
  favoriteRecipeIds?: readonly string[];
  onToggleFavoriteFood?: (foodId: string) => void;
  onToggleFavoriteRecipe?: (recipeId: string) => void;
  /**
   * Etapa 8 — "priorizar alimentos recentes e frequentemente consumidos
   * quando a busca estiver vazia." Derived by the caller from diary data
   * it already has subscribed (`buildFoodLogSuggestions`,
   * `nutrition/foodLog/recent.ts`) — this screen never fetches anything to
   * produce it, and never shows it for `catalog === 'generation'` (recent
   * CONSUMPTION has no bearing on the Nutrition Profile's preferred/usual/
   * excluded pickers).
   */
  foodLogSuggestions?: readonly FoodLogSuggestion[];
  /**
   * A caller-owned overlay (e.g. the Diary's `RecipeQuantityModal`) that
   * needs to appear on top of this screen while it stays open — rendered
   * as a plain View alongside `CreateCustomFoodScreen` inside this
   * screen's single `Modal`, never as the caller's own separate
   * `<Modal>`. Two independent native Modals both `visible` at once is
   * unreliable; see the comment on `CreateCustomFoodScreen` for the
   * concrete failure this avoids.
   */
  overlay?: React.ReactNode;
}) {
  const { theme } = useTheme();
  const { t } = useTranslation('nutrition');
  const { user } = useAuth();
  // Plain `useSafeAreaInsets()` + explicit padding, deliberately not
  // `<SafeAreaView>` — this screen mounts fresh every time it opens, and the
  // native `<SafeAreaView>` host component performs its own native-side
  // inset measurement on every MOUNT, independent of the already-warm root
  // `SafeAreaProvider`, which could paint one frame with stale/zero insets.
  const insets = useSafeAreaInsets();
  const [text, setText] = useState('');
  const [searchExpanded, setSearchExpanded] = useState(false);
  const searchInputRef = useRef<TextInput>(null);
  const sheetHeight = useRef(new Animated.Value(45)).current;
  const [results, setResults] = useState<CatalogSearchResult[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState(false);
  const [lastSearchHadZeroResults, setLastSearchHadZeroResults] = useState(false);
  const [customFoods, setCustomFoods] = useState<Pick<NutritionCustomFood<Timestamp>, 'id' | 'name' | 'nutritionPer100g'>[]>([]);
  const [recipes, setRecipes] = useState<NutritionRecipe<Timestamp>[]>([]);
  const [selectingRecipeId, setSelectingRecipeId] = useState<string | null>(null);
  const [creatingFood, setCreatingFood] = useState(false);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const searchRequestRef = useRef(0);
  const excluded = useMemo(() => new Set(excludeIds), [excludeIds]);
  /** Fase C5 — `results` only keeps the slim render projection; this holds the full `FoodLogEntry` per id so selecting a row can materialize a fresh external result before resolving `foodId`. */
  const foodLogEntriesRef = useRef<Map<string, FoodLogEntry<Timestamp>>>(new Map());
  const [materializingId, setMaterializingId] = useState<string | null>(null);
  /** Etapa 9 (pendência #5) — a recent/frequent suggestion that failed its fresh-availability check on selection; removed from view instead of risking a stale/unavailable log. */
  const [unavailableSuggestionIds, setUnavailableSuggestionIds] = useState<Set<string>>(new Set());
  const [favoriteFoodViews, setFavoriteFoodViews] = useState<FavoriteFoodView[]>([]);
  const [favoriteRecipeViews, setFavoriteRecipeViews] = useState<FavoriteRecipeView[]>([]);
  const { toast, show: showToast } = useNuToast();

  useEffect(() => {
    if (localFoods) { setCustomFoods([...localFoods]); return; }
    if (!visible || !user) return;
    // Etapa 9 (pendência #6) — reuses an in-memory, per-uid cache instead of
    // re-paginating the user's ENTIRE custom-food/recipe collection every
    // single time this picker opens; still pages through everything (never
    // a truncated/incomplete list) the first time it's needed in a session,
    // or after the cache's TTL/an edit invalidates it. See
    // `nutritionOwnItemsCache.ts`'s doc comment for the full reasoning.
    getAllCustomFoodsCached(user.uid).then(setCustomFoods).catch(() => setCustomFoods([]));
    if (includeRecipes) getAllRecipesCached(user.uid).then(setRecipes).catch(() => setRecipes([]));
  }, [visible, user, includeRecipes, localFoods]);

  // Etapa 9 (pendência #1) — resolves the user's favorited foods/recipes so
  // the empty-query browse can offer them directly, same bounded (≤20 ids
  // total) resolution `NutritionLibraryScreen` already uses — never a scan,
  // one `getDoc` per favorited id. Only for the logging catalog (recent
  // CONSUMPTION/favorites have no bearing on the generation-catalog pickers).
  useEffect(() => {
    if (!visible || !user || catalog !== 'logging') { setFavoriteFoodViews([]); setFavoriteRecipeViews([]); return; }
    if (favoriteFoodIds && favoriteFoodIds.length > 0) loadFavoriteFoodsCached(user.uid, favoriteFoodIds).then(setFavoriteFoodViews).catch(() => setFavoriteFoodViews([]));
    else setFavoriteFoodViews([]);
    if (includeRecipes && favoriteRecipeIds && favoriteRecipeIds.length > 0) loadFavoriteRecipesCached(user.uid, favoriteRecipeIds).then(setFavoriteRecipeViews).catch(() => setFavoriteRecipeViews([]));
    else setFavoriteRecipeViews([]);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- re-resolve whenever the id lists themselves change, not on every render
  }, [visible, user, catalog, includeRecipes, favoriteFoodIds?.join(','), favoriteRecipeIds?.join(',')]);

  useEffect(() => {
    if (presentation === 'sheet') {
      setSearchExpanded(false);
      if (visible) Keyboard.dismiss();
    }
    if (!visible) {
      searchRequestRef.current++;
      setText(''); setResults([]); setCursor(null); setError(false); setLoading(false); setLoadingMore(false); setCreatingFood(false);
    }
  }, [visible, presentation]);

  const dismissSearchKeyboard = useCallback(() => {
    searchInputRef.current?.blur();
    Keyboard.dismiss();
    setSearchExpanded(false);
  }, []);

  useEffect(() => {
    if (presentation !== 'sheet' || !visible) return;
    const subscription = Keyboard.addListener(Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide', () => {
      searchInputRef.current?.blur();
      setSearchExpanded(false);
    });
    return () => subscription.remove();
  }, [presentation, visible]);

  useEffect(() => {
    if (presentation !== 'sheet' || !visible) {
      sheetHeight.setValue(45);
      return;
    }
    const transition = Animated.timing(sheetHeight, {
      toValue: searchExpanded ? 90 : 45,
      duration: 320,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: false, // Height changes the available space for the scrollable results.
    });
    transition.start();
    return () => transition.stop();
  }, [presentation, visible, searchExpanded, sheetHeight]);

  const favoriteIdSet = useMemo(() => (favoriteFoodIds ? new Set(favoriteFoodIds) : undefined), [favoriteFoodIds]);
  const recentIdSet = useMemo(() => (recentFoodIds ? new Set(recentFoodIds) : undefined), [recentFoodIds]);

  const runCatalogSearch = useCallback((query: string, cursorId?: string) => (catalog === 'logging'
    ? localFoodLogSearchProvider.search(query, { cursor: cursorId, favoriteIds: favoriteIdSet, recentIds: recentIdSet }).then(({ foods, nextCursor }) => {
      foods.forEach((food) => foodLogEntriesRef.current.set(food.id, food));
      return {
        results: foods.map((food): CatalogSearchResult => ({ id: food.id, name: food.name, brandName: food.brand?.name, nutritionPer100g: food.nutritionPer100g, sourceType: food.source.type })),
        nextCursor,
      };
    })
    : (catalogSearch ?? searchNutritionCatalog)(query, { cursor: cursorId }).then(({ foods, nextCursor }) => ({
      results: foods.map((food): CatalogSearchResult => ({ id: food.id, name: food.name, brandName: food.brand?.name, nutritionPer100g: food.nutritionPer100g, sourceType: food.source.type })),
      nextCursor,
    }))), [catalog, favoriteIdSet, recentIdSet, catalogSearch]);

  const runSearch = useCallback((query: string) => {
    const requestId = ++searchRequestRef.current;
    if (query.trim().length < 2) { setResults([]); setCursor(null); setLastSearchHadZeroResults(false); return; }
    setLoading(true);
    setError(false);
    const startedAt = Date.now();
    runCatalogSearch(query)
      .then(({ results: found, nextCursor }) => {
        if (requestId !== searchRequestRef.current) return;
        setResults(found); setCursor(nextCursor);
        // Fase C2/C3 observability (round brief Part 17/19) — bucketed
        // count/latency and closed-vocabulary catalog mode only, never the
        // raw query text.
        trackNutritionEvent({ name: 'nutrition_catalog_search_performed', properties: {
          catalogMode: catalog, resultCountBucket: countBucket(found.length), latencyBucket: durationBucket(Date.now() - startedAt),
        } });
        setLastSearchHadZeroResults(found.length === 0);
        if (found.length === 0) trackNutritionEvent({ name: 'nutrition_catalog_search_zero_results', properties: { catalogMode: catalog } });
      })
      .catch(() => { if (requestId === searchRequestRef.current) setError(true); })
      .finally(() => { if (requestId === searchRequestRef.current) setLoading(false); });
  }, [runCatalogSearch, catalog]);

  useEffect(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    if (!visible) return;
    debounceRef.current = setTimeout(() => runSearch(text), DEBOUNCE_MS);
    return () => { if (debounceRef.current) clearTimeout(debounceRef.current); };
  }, [visible, text, runSearch]);

  const loadMore = () => {
    if (!cursor || loadingMore) return;
    const requestId = searchRequestRef.current;
    setLoadingMore(true);
    runCatalogSearch(text, cursor)
      .then(({ results: found, nextCursor }) => {
        if (requestId !== searchRequestRef.current) return;
        setResults((prev) => {
          const ids = new Set(prev.map((food) => food.id));
          return [...prev, ...found.filter((food) => !ids.has(food.id))];
        }); setCursor(nextCursor);
      })
      .catch(() => { if (requestId === searchRequestRef.current) setError(true); })
      .finally(() => { if (requestId === searchRequestRef.current) setLoadingMore(false); });
  };

  // Etapa 8 — multi-word/accent-consistent matching (`matchesAllQueryWords`),
  // favorites as a complementary (tie-break only) signal — textual
  // relevance (match or not) stays primary, never overridden.
  const matchingCustom = useMemo(() => {
    if (text.trim().length < 2) return [];
    const matched = customFoods.filter((food) => matchesAllQueryWords(food.name, text));
    return sortFavoritesFirst(matched, (food) => favoriteFoodIds?.includes(food.id) ?? false);
  }, [customFoods, text, favoriteFoodIds]);
  const matchingRecipes = useMemo(() => {
    if (text.trim().length < 2) return [];
    const matched = recipes.filter((recipe) => matchesAllQueryWords(recipe.name, text));
    return sortFavoritesFirst(matched, (recipe) => favoriteRecipeIds?.includes(recipe.id) ?? false);
  }, [recipes, text, favoriteRecipeIds]);

  const visibleCustom = matchingCustom.filter((food) => !excluded.has(food.id));
  const visibleRecipes = matchingRecipes.filter((recipe) => !excluded.has(recipe.id));
  // Etapa 9 (pendência #4) — etapa 8 used to suppress any catalog/food-log
  // result sharing the exact normalized NAME of one of the user's own
  // custom foods, on the assumption a name match meant the same food. It
  // doesn't: two DIFFERENT foods (different brand, different preparation)
  // can share a name, and the suppressed catalog entry simply disappeared
  // with no way to reach it. Both now stay visible, distinguished by the
  // "Meu alimento" badge `FoodRow` already renders for the custom one —
  // real identity-level dedup (same source/barcode within the catalog
  // itself) is unrelated and untouched.
  const visibleResults = results.filter((food) => !excluded.has(food.id));
  const showEmpty = !loading && text.trim().length >= 2
    && visibleResults.length === 0 && visibleCustom.length === 0 && visibleRecipes.length === 0 && !error;

  const trackedSelect = useCallback((pick: NutritionFoodPick) => {
    trackNutritionEvent({ name: 'nutrition_catalog_item_selected',
      properties: { catalogMode: catalog, origin: pick.origin, ...(pick.sourceType ? { source: pick.sourceType } : {}) } });
    if (presentation === 'inline') {
      searchRequestRef.current++;
      setText(''); setResults([]); setCursor(null); setError(false); setLoading(false); setLoadingMore(false);
    } else Keyboard.dismiss();
    onSelect(pick);
  }, [catalog, onSelect, presentation]);

  /** Materializes a possibly-fresh external (`fatsecret`) result into `foodLogCatalog` before resolving its final id — a no-op read for every local-sourced result. */
  const selectFoodLogResult = async (result: CatalogSearchResult) => {
    const origin: 'catalog' | 'food_log' = catalog === 'logging' ? 'food_log' : 'catalog';
    const raw = foodLogEntriesRef.current.get(result.id);
    if (!raw) { trackedSelect({ foodId: result.id, name: result.name, origin, nutritionPer100g: result.nutritionPer100g, sourceType: result.sourceType }); return; }
    setMaterializingId(result.id);
    try {
      const materialized = await ensureFoodLogEntryMaterialized(raw);
      trackedSelect({
        foodId: materialized.id, name: materialized.name, origin, nutritionPer100g: materialized.nutritionPer100g,
        sourceType: materialized.source.type, servings: materialized.servings, defaultServingId: materialized.defaultServingId,
      });
    } catch {
      setError(true);
    } finally {
      setMaterializingId(null);
    }
  };

  /**
   * Etapa 10 (auditoria final, achado A5) — `calculateStoredRecipeNutrition`
   * returns the recipe's TOTAL (sum of every ingredient, at whatever total
   * weight the recipe happens to have), not a per-100g value. Passing that
   * total straight through as `nutritionPer100g` made every downstream
   * grams/portion preview (`RecipeQuantityModal`'s `NuStepper`, etapa 9)
   * multiply the WHOLE recipe's nutrition by `grams/100` instead of the
   * correct per-100g slice — for an 850 g recipe, requesting 150 g showed
   * roughly 8.5× the real calories. `calculateStoredRecipeBreakdown(...)
   * .per100g` is the value this call site always needed; the eventual
   * diary write was never affected (the server always re-resolves fresh,
   * correctly, via the same breakdown function) — this only fixes what the
   * user sees before confirming.
   */
  const selectRecipe = async (recipe: NutritionRecipe<Timestamp>) => {
    if (!user) return;
    setSelectingRecipeId(recipe.id);
    try {
      const { per100g } = await calculateStoredRecipeBreakdown(user.uid, recipe.id);
      trackedSelect({ foodId: recipe.id, name: recipe.name, origin: 'recipe', nutritionPer100g: per100g });
    } catch {
      setError(true);
    } finally {
      setSelectingRecipeId(null);
    }
  };

  /**
   * Etapa 9 (pendência #5) — `foodLogSuggestions` is built from the diary's
   * own FROZEN historical snapshot (`buildFoodLogSuggestions`'s doc
   * comment) — correct for DISPLAYING what was eaten before, wrong for
   * logging it again: the food may have been corrected in the catalog, or
   * marked inactive, since. Selecting a suggestion now re-reads the
   * CURRENT `foodLogCatalog` entry (one cheap `getDoc`, same cost class as
   * `ensureFoodLogEntryMaterialized`'s own cache-hit path) and logs THAT —
   * never the frozen value — exactly mirroring what `selectFoodLogResult`
   * already does for a normal search result. The frozen snapshot itself is
   * never touched; it keeps backing the diary's own past-day display.
   */
  const selectSuggestion = async (suggestion: FoodLogSuggestion) => {
    setMaterializingId(suggestion.foodId);
    try {
      const fresh = await loadFoodLogEntry(suggestion.foodId);
      if (!fresh || ('status' in fresh && fresh.status !== 'active')) {
        setUnavailableSuggestionIds((prev) => new Set(prev).add(suggestion.foodId));
        showToast(t('foodSearch.suggestionUnavailable'));
        return;
      }
      trackedSelect({
        foodId: fresh.id, name: fresh.name, origin: 'food_log', nutritionPer100g: fresh.nutritionPer100g,
        sourceType: fresh.source.type, servings: fresh.servings, defaultServingId: fresh.defaultServingId,
      });
    } catch {
      showToast(t('foodSearch.suggestionUnavailable'));
    } finally {
      setMaterializingId(null);
    }
  };

  // Purely visual branch (see `variant` doc comment above) — every handler,
  // state value and piece of logic below this point is shared identically
  // by both render paths.
  const resultsList = (nu: boolean) => (
    <View style={nu || presentation === 'inline' ? undefined : { paddingHorizontal: 12 }}>
      {visibleCustom.map((food) => (
        <FoodRow key={food.id} name={food.name} origin="custom"
          kcal={food.nutritionPer100g.kcal} proteinG={food.nutritionPer100g.proteinG} per100g
          favorited={favoriteFoodIds?.includes(food.id)}
          onToggleFavorite={onToggleFavoriteFood ? () => onToggleFavoriteFood(food.id) : undefined}
          onPress={() => trackedSelect({ foodId: food.id, name: food.name, origin: 'custom', nutritionPer100g: food.nutritionPer100g })} />
      ))}
      {visibleRecipes.map((recipe) => (
        <FoodRow key={recipe.id} name={recipe.name} origin="recipe"
          favorited={favoriteRecipeIds?.includes(recipe.id)}
          onToggleFavorite={onToggleFavoriteRecipe ? () => onToggleFavoriteRecipe(recipe.id) : undefined}
          trailing={selectingRecipeId === recipe.id ? <ActivityIndicator size="small" color={nu ? NU.faint : theme.colors.textFaint} /> : undefined}
          onPress={() => { void selectRecipe(recipe); }} />
      ))}
      {visibleResults.map((food) => {
        const origin: 'catalog' | 'food_log' = catalog === 'logging' ? 'food_log' : 'catalog';
        // Fase C7 — shows the food's default natural unit (ovo -> "1 unidade", mussarela -> "1 fatia") instead of always "por 100 g", when one exists.
        const raw = origin === 'food_log' ? foodLogEntriesRef.current.get(food.id) : undefined;
        const defaultUnit = raw ? resolveDefaultServingUnit(raw.servings, raw.defaultServingId) : null;
        const servingNutrients = defaultUnit ? nutrientsForServing(food.nutritionPer100g, defaultUnit) : null;
        return (
          <FoodRow key={food.id} name={food.name} brandName={food.brandName} origin={origin}
            kcal={servingNutrients?.kcal ?? food.nutritionPer100g.kcal} proteinG={servingNutrients?.proteinG ?? food.nutritionPer100g.proteinG}
            per100g={!servingNutrients} servingLabel={defaultUnit?.label}
            favorited={favoriteFoodIds?.includes(food.id)}
            onToggleFavorite={onToggleFavoriteFood ? () => onToggleFavoriteFood(food.id) : undefined}
            trailing={materializingId === food.id ? <ActivityIndicator size="small" color={nu ? NU.faint : theme.colors.textFaint} /> : undefined}
            onPress={() => { void selectFoodLogResult(food); }} />
        );
      })}
      {cursor ? (
        <Pressable onPress={loadMore} disabled={loadingMore} style={{ paddingVertical: 14, alignItems: 'center' }}>
          {loadingMore ? <ActivityIndicator color={nu ? NU.blueHi : theme.colors.primaryEmphasis} /> : (
            <Text style={{ fontFamily: nu ? 'Archivo_600SemiBold' : theme.fonts.uiSemi, fontSize: 13, color: nu ? NU.secondary : theme.colors.primaryEmphasis }}>
              {t('foodSearch.loadMore')}
            </Text>
          )}
        </Pressable>
      ) : null}
    </View>
  );

  /**
   * Etapa 8 — empty-query browse: recent/frequent consumption first
   * (`foodLogSuggestions`, zero extra reads — see its doc comment), then
   * the user's own custom foods/recipes (already loaded, zero extra
   * reads) as quick access, capped so this stays a lightweight shortcut
   * rather than a second full library browser (`NutritionLibraryScreen`
   * already owns that job). Only for `catalog === 'logging'` — recent
   * CONSUMPTION has no bearing on the Nutrition Profile's generation-catalog pickers.
   */
  const QUICK_ACCESS_CAP = 8;
  const visibleSuggestions = (foodLogSuggestions ?? []).filter((food) => !excluded.has(food.foodId) && !unavailableSuggestionIds.has(food.foodId));
  const quickAccessCustom = customFoods.filter((food) => !excluded.has(food.id)).slice(0, QUICK_ACCESS_CAP);
  const quickAccessRecipes = recipes.filter((recipe) => !excluded.has(recipe.id)).slice(0, QUICK_ACCESS_CAP);
  // Etapa 9 (pendência #1) — never repeats an item already shown above in
  // Recentes/Meus/Minhas receitas; favorites fill the gap those sections
  // leave (a favorited catalog item that was never logged/created by hand).
  const shownIds = useMemo(() => new Set([
    ...visibleSuggestions.map((food) => food.foodId), ...quickAccessCustom.map((food) => food.id), ...quickAccessRecipes.map((recipe) => recipe.id),
  ]), [visibleSuggestions, quickAccessCustom, quickAccessRecipes]);
  const favoriteFoodsToShow = favoriteFoodViews.filter((food) => !excluded.has(food.foodId) && !shownIds.has(food.foodId));
  const favoriteRecipesToShow = favoriteRecipeViews.filter((recipe) => !excluded.has(recipe.recipeId) && !shownIds.has(recipe.recipeId));
  const hasBrowseContent = catalog === 'logging'
    && (visibleSuggestions.length > 0 || quickAccessCustom.length > 0 || quickAccessRecipes.length > 0
      || favoriteFoodsToShow.length > 0 || favoriteRecipesToShow.length > 0);
  const browseSuggestions = (nu: boolean) => (
    <View style={{ gap: 18 }}>
      {visibleSuggestions.length > 0 ? (
        <View style={{ gap: 4 }}>
          <Text style={{ fontFamily: nu ? 'Archivo_600SemiBold' : theme.fonts.uiSemi, fontSize: 12, color: nu ? NU.faint : theme.colors.textFaint, textTransform: 'uppercase' }}>
            {t('foodSearch.recentAndFrequent')}
          </Text>
          {visibleSuggestions.map((food) => (
            <FoodRow key={food.foodId} name={food.name} origin="food_log"
              kcal={food.nutritionPer100g.kcal} proteinG={food.nutritionPer100g.proteinG} per100g
              favorited={favoriteFoodIds?.includes(food.foodId)}
              onToggleFavorite={onToggleFavoriteFood ? () => onToggleFavoriteFood(food.foodId) : undefined}
              trailing={materializingId === food.foodId ? <ActivityIndicator size="small" color={nu ? NU.faint : theme.colors.textFaint} /> : undefined}
              onPress={() => { void selectSuggestion(food); }} />
          ))}
        </View>
      ) : null}
      {favoriteFoodsToShow.length > 0 || favoriteRecipesToShow.length > 0 ? (
        <View style={{ gap: 4 }}>
          <Text style={{ fontFamily: nu ? 'Archivo_600SemiBold' : theme.fonts.uiSemi, fontSize: 12, color: nu ? NU.faint : theme.colors.textFaint, textTransform: 'uppercase' }}>
            {t('foodSearch.favorites')}
          </Text>
          {favoriteFoodsToShow.filter((food) => food.available && food.nutritionPer100g).map((food) => (
            <FoodRow key={food.foodId} name={food.name} origin={food.origin}
              kcal={food.nutritionPer100g!.kcal} proteinG={food.nutritionPer100g!.proteinG} per100g
              favorited
              onToggleFavorite={onToggleFavoriteFood ? () => onToggleFavoriteFood(food.foodId) : undefined}
              onPress={() => trackedSelect({ foodId: food.foodId, name: food.name, origin: food.origin, nutritionPer100g: food.nutritionPer100g! })} />
          ))}
          {favoriteRecipesToShow.filter((recipe) => recipe.available && recipe.breakdown).map((recipe) => (
            <FoodRow key={recipe.recipeId} name={recipe.name} origin="recipe" favorited
              onToggleFavorite={onToggleFavoriteRecipe ? () => onToggleFavoriteRecipe(recipe.recipeId) : undefined}
              trailing={selectingRecipeId === recipe.recipeId ? <ActivityIndicator size="small" color={nu ? NU.faint : theme.colors.textFaint} /> : undefined}
              onPress={() => trackedSelect({ foodId: recipe.recipeId, name: recipe.name, origin: 'recipe', nutritionPer100g: recipe.breakdown!.per100g })} />
          ))}
        </View>
      ) : null}
      {quickAccessCustom.length > 0 ? (
        <View style={{ gap: 4 }}>
          <Text style={{ fontFamily: nu ? 'Archivo_600SemiBold' : theme.fonts.uiSemi, fontSize: 12, color: nu ? NU.faint : theme.colors.textFaint, textTransform: 'uppercase' }}>
            {t('foodSearch.mine')}
          </Text>
          {quickAccessCustom.map((food) => (
            <FoodRow key={food.id} name={food.name} origin="custom"
              kcal={food.nutritionPer100g.kcal} proteinG={food.nutritionPer100g.proteinG} per100g
              favorited={favoriteFoodIds?.includes(food.id)}
              onToggleFavorite={onToggleFavoriteFood ? () => onToggleFavoriteFood(food.id) : undefined}
              onPress={() => trackedSelect({ foodId: food.id, name: food.name, origin: 'custom', nutritionPer100g: food.nutritionPer100g })} />
          ))}
        </View>
      ) : null}
      {quickAccessRecipes.length > 0 ? (
        <View style={{ gap: 4 }}>
          <Text style={{ fontFamily: nu ? 'Archivo_600SemiBold' : theme.fonts.uiSemi, fontSize: 12, color: nu ? NU.faint : theme.colors.textFaint, textTransform: 'uppercase' }}>
            {t('foodSearch.myRecipes')}
          </Text>
          {quickAccessRecipes.map((recipe) => (
            <FoodRow key={recipe.id} name={recipe.name} origin="recipe"
              favorited={favoriteRecipeIds?.includes(recipe.id)}
              onToggleFavorite={onToggleFavoriteRecipe ? () => onToggleFavoriteRecipe(recipe.id) : undefined}
              trailing={selectingRecipeId === recipe.id ? <ActivityIndicator size="small" color={nu ? NU.faint : theme.colors.textFaint} /> : undefined}
              onPress={() => { void selectRecipe(recipe); }} />
          ))}
        </View>
      ) : null}
    </View>
  );

  const createCustomFoodOverlay = (
    <CreateCustomFoodScreen
      visible={creatingFood}
      onClose={() => setCreatingFood(false)}
      onCreated={(food) => {
        setCreatingFood(false);
        setCustomFoods((prev) => [...prev, food]);
        trackNutritionEvent({ name: 'nutrition_custom_item_created_after_search',
          properties: { catalogMode: catalog, afterZeroResults: lastSearchHadZeroResults } });
        trackedSelect({ foodId: food.id, name: food.name, origin: 'custom', nutritionPer100g: food.nutritionPer100g });
      }}
    />
  );

  if (presentation === 'inline') {
    if (!visible) return null;
    // Dark NU chrome (RegisterMealScreen's embedded search) vs the profile/onboarding
    // theme-driven look — same search/select/results logic either way, see below.
    const inlineNu = variant === 'nutrition';
    const clearSearch = () => {
      searchRequestRef.current++;
      setText(''); setResults([]); setCursor(null); setError(false); setLoading(false); setLoadingMore(false);
      searchInputRef.current?.focus();
    };
    return (
      <View style={{ gap: 10 }}>
        <View style={{ flexDirection: 'row', gap: 10 }}>
          <View style={{ flex: 1 }}>
            {/* The ONLY thing the acquisition design changes down here is the
                field itself. Results, the empty state and the error state are
                shared with the profile wizard verbatim — they were reverted to
                exactly that on request, and keeping one branch is what keeps them
                from drifting apart again. `inlineNu` adds a third, dark-palette
                field for `RegisterMealScreen`'s embedded search, same shape. */}
            {variant === 'onboarding' ? (
              <OnboardingSearchField
                inputRef={searchInputRef}
                value={text}
                placeholder={t('foodSearch.placeholder')}
                onChangeText={(value) => {
                  searchRequestRef.current++;
                  setText(value); setResults([]); setCursor(null); setError(false); setLoading(value.trim().length >= 2); setLoadingMore(false);
                }}
                onClear={clearSearch}
                clearLabel={t('foodSearch.clearSearch')}
                onSubmit={() => runSearch(text)}
              />
            ) : inlineNu ? (
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16,
                height: 50, borderRadius: 12, backgroundColor: NU.surfaceSubtleStrong }}>
                <Icon name="search" size={16} color={NU.faint} />
                <TextInput
                  ref={searchInputRef} value={text}
                  onChangeText={(value) => {
                    searchRequestRef.current++;
                    setText(value); setResults([]); setCursor(null); setError(false); setLoading(value.trim().length >= 2); setLoadingMore(false);
                  }}
                  accessibilityLabel={t('foodSearch.placeholder')}
                  placeholder={t('foodSearch.placeholder')} placeholderTextColor={NU.faint}
                  style={{ flex: 1, fontFamily: 'Archivo_400Regular', fontSize: 15, color: NU.white }}
                  autoCorrect={false} returnKeyType="search" onSubmitEditing={() => runSearch(text)}
                />
                {text.length > 0 ? (
                  <Pressable onPress={clearSearch} accessibilityRole="button" accessibilityLabel={t('foodSearch.clearSearch')} hitSlop={8}>
                    <Icon name="x" size={15} color={NU.faint} />
                  </Pressable>
                ) : null}
              </View>
            ) : (
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 14,
                minHeight: 52, borderRadius: theme.radii.lg, backgroundColor: theme.colors.inputBackground,
                borderWidth: 1, borderColor: theme.colors.inputBorder }}>
                <Icon name="search" size={18} color={theme.colors.inputIcon} />
                <TextInput
                  ref={searchInputRef} value={text}
                  onChangeText={(value) => {
                    searchRequestRef.current++;
                    setText(value); setResults([]); setCursor(null); setError(false); setLoading(value.trim().length >= 2); setLoadingMore(false);
                  }}
                  accessibilityLabel={t('foodSearch.placeholder')}
                  placeholder={t('foodSearch.placeholder')} placeholderTextColor={theme.colors.inputPlaceholder}
                  style={{ flex: 1, minHeight: 50, fontFamily: theme.fonts.ui, fontSize: 15, color: theme.colors.inputText }}
                  autoCorrect={false} returnKeyType="search" onSubmitEditing={() => runSearch(text)}
                />
                {text.length > 0 ? <Pressable onPress={clearSearch} accessibilityRole="button" accessibilityLabel={t('foodSearch.clearSearch')} hitSlop={8}>
                  <Icon name="x" size={16} color={theme.colors.textFaint} />
                </Pressable> : null}
              </View>
            )}
          </View>
          {fieldAccessory}
        </View>
        {/* Search feedback (typing hint, loading, error, empty state, results)
            renders ABOVE the selected-foods card below, not after it — typing
            should surface matches right under the field, not push them below
            whatever is already picked. */}
        {text.length > 0 && text.trim().length < 2 ? (
          <Text style={{ fontFamily: inlineNu ? 'Archivo_400Regular' : theme.fonts.ui, fontSize: 13, color: inlineNu ? NU.faint : theme.colors.textFaint }}>{t('foodSearch.typeMore')}</Text>
        ) : loading ? (
          <ActivityIndicator accessibilityLabel={t('foodSearch.title')} color={inlineNu ? NU.blueHi : theme.colors.primaryEmphasis} />
        ) : error ? (
          <View style={{ gap: 8 }}>
            <Text style={{ fontFamily: inlineNu ? 'Archivo_400Regular' : theme.fonts.ui, fontSize: 13, color: inlineNu ? NU.danger : theme.colors.feedbackErrorTextStrong }}>{t('foodSearch.error')}</Text>
            {inlineNu ? (
              <NuButton ghost onPress={() => runSearch(text)}>{t('foodSearch.retry')}</NuButton>
            ) : (
              <CtaButton onPress={() => runSearch(text)}>{t('foodSearch.retry')}</CtaButton>
            )}
          </View>
        ) : showEmpty ? (
          <View style={{ gap: 10 }}>
            <Text style={{ fontFamily: inlineNu ? 'Archivo_400Regular' : theme.fonts.ui, fontSize: 13, color: inlineNu ? NU.faint : theme.colors.textFaint }}>{t('foodSearch.empty')}</Text>
            {onRequestCreateFood ? (
              <Pressable
                onPress={() => { Keyboard.dismiss(); onRequestCreateFood(); }}
                accessibilityRole="button"
                accessibilityLabel={t('foodSearch.emptyCta')}
                style={({ pressed }) => ({
                  alignSelf: 'center', paddingHorizontal: 12, paddingVertical: 12,
                  marginBottom: 8, opacity: pressed ? 0.6 : 1,
                })}
              >
                <Text style={{ fontFamily: inlineNu ? 'Archivo_600SemiBold' : theme.fonts.uiSemi, fontSize: 14,
                  lineHeight: 20, color: inlineNu ? NU.secondary : theme.colors.primaryEmphasis,
                  textDecorationLine: 'underline', textAlign: 'center' }}>
                  {t('foodSearch.emptyCta')}
                </Text>
              </Pressable>
            ) : null}
          </View>
        ) : text.trim().length >= 2 ? resultsList(inlineNu) : hasBrowseContent ? browseSuggestions(inlineNu) : null}
        {inlineBelowField}
      </View>
    );
  }

  // Share search content between the standalone picker and the Diary's
  // embedded sheet. Sheet presentation never creates another native Modal.
  const body = variant === 'nutrition' ? (
    <View style={{ flex: 1, backgroundColor: presentation === 'sheet' ? NU.panel : NU.bg }}>
      <View style={{
        flex: 1,
        paddingTop: presentation === 'sheet' ? 0 : insets.top,
        paddingBottom: presentation === 'sheet' ? 0 : insets.bottom,
      }}>
        <NuSheetHeader title={t('foodSearch.title')} onBack={onClose} />

        <View
          style={{
            marginHorizontal: 24, marginTop: 6, flexDirection: 'row', alignItems: 'center', gap: 10,
            paddingHorizontal: 16, height: 50, borderRadius: 12, backgroundColor: NU.surfaceSubtleStrong,
          }}
        >
          <Icon name="search" size={17} color={NU.faint} />
          <TextInput
            ref={searchInputRef}
            value={text}
            onChangeText={setText}
            placeholder={t('foodSearch.placeholder')}
            placeholderTextColor={NU.faint}
            style={{ flex: 1, fontFamily: 'Archivo_400Regular', fontSize: 15.5, color: NU.white }}
            autoFocus={presentation !== 'sheet'}
            onFocus={() => setSearchExpanded(true)}
            returnKeyType="search"
          />
          {text.length > 0 ? (
            <Pressable onPress={() => setText('')} accessibilityRole="button" accessibilityLabel={t('profile.actions.cancel')} hitSlop={8}>
              <Icon name="x" size={15} color={NU.faint} />
            </Pressable>
          ) : null}
        </View>

        <ScrollView style={{ flex: 1, marginTop: 12 }} contentContainerStyle={{ paddingHorizontal: 24, paddingBottom: 24 }} keyboardShouldPersistTaps="handled">
          {text.trim().length === 0 && hasBrowseContent ? browseSuggestions(true) : text.trim().length < 2 ? (
            <Text style={{ fontFamily: 'Archivo_400Regular', fontSize: 13, color: NU.faint, textAlign: 'center', marginTop: 24 }}>
              {t('foodSearch.typeMore')}
            </Text>
          ) : loading ? (
            <View style={{ gap: 8, marginTop: 8 }}>
              <SkeletonBlock height={52} /><SkeletonBlock height={52} /><SkeletonBlock height={52} />
            </View>
          ) : error ? (
            <View style={{ alignItems: 'center', gap: 14, marginTop: 24 }}>
              <Text style={{ fontFamily: 'Archivo_400Regular', fontSize: 13, color: NU.danger, textAlign: 'center' }}>
                {t('foodSearch.error')}
              </Text>
              <NuButton ghost onPress={() => runSearch(text)} style={{ width: '70%' }}>{t('foodSearch.retry')}</NuButton>
            </View>
          ) : showEmpty ? (
            <View style={{ alignItems: 'center', gap: 14, marginTop: 24 }}>
              <Text style={{ fontFamily: 'Archivo_400Regular', fontSize: 13, color: NU.faint, textAlign: 'center' }}>
                {t('foodSearch.empty')}
              </Text>
              <NuButton ghost onPress={() => setCreatingFood(true)} style={{ width: '70%' }}>{t('foodSearch.emptyCta')}</NuButton>
            </View>
          ) : resultsList(true)}
        </ScrollView>
      </View>
    </View>
  ) : (
    <ScreenBg>
      <View style={{ flex: 1, paddingTop: insets.top, paddingBottom: insets.bottom }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 22, paddingTop: 10 }}>
          <Display size={20}>{t('foodSearch.title')}</Display>
          <Pressable accessibilityRole="button" accessibilityLabel={t('profile.actions.cancel')} onPress={onClose} style={{ padding: 6 }}>
            <Icon name="x" size={20} color={theme.colors.textFaint} />
          </Pressable>
        </View>

        <View
          style={{
            marginHorizontal: 22, marginTop: 14, flexDirection: 'row', alignItems: 'center', gap: 10,
            paddingHorizontal: 14, height: 48, borderRadius: theme.radii.lg,
            backgroundColor: theme.colors.inputBackground, borderWidth: 1, borderColor: theme.colors.inputBorder,
          }}
        >
          <Icon name="search" size={16} color={theme.colors.inputIcon} />
          <TextInput
            value={text}
            onChangeText={setText}
            placeholder={t('foodSearch.placeholder')}
            placeholderTextColor={theme.colors.inputPlaceholder}
            style={{ flex: 1, fontFamily: theme.fonts.ui, fontSize: 15, color: theme.colors.inputText }}
            autoFocus={presentation !== 'sheet'}
            onFocus={() => setSearchExpanded(true)}
            returnKeyType="search"
          />
        </View>

        <ScrollView style={{ flex: 1, marginTop: 10 }} contentContainerStyle={{ paddingBottom: 24 }} keyboardShouldPersistTaps="handled">
          {text.trim().length < 2 ? (
            <Text style={{ fontFamily: theme.fonts.ui, fontSize: 13, color: theme.colors.textFaint, textAlign: 'center', marginTop: 24 }}>
              {t('foodSearch.typeMore')}
            </Text>
          ) : loading ? (
            <View style={{ paddingHorizontal: 22, gap: 8, marginTop: 8 }}>
              <SkeletonBlock height={52} /><SkeletonBlock height={52} /><SkeletonBlock height={52} />
            </View>
          ) : error ? (
            <View style={{ alignItems: 'center', gap: 14, marginTop: 24 }}>
              <Text style={{ fontFamily: theme.fonts.ui, fontSize: 13, color: theme.colors.feedbackErrorTextStrong, textAlign: 'center' }}>
                {t('foodSearch.error')}
              </Text>
              <CtaButton onPress={() => runSearch(text)} style={{ width: '70%' }}>{t('foodSearch.retry')}</CtaButton>
            </View>
          ) : showEmpty ? (
            <View style={{ alignItems: 'center', gap: 14, marginTop: 24 }}>
              <Text style={{ fontFamily: theme.fonts.ui, fontSize: 13, color: theme.colors.textFaint, textAlign: 'center' }}>
                {t('foodSearch.empty')}
              </Text>
              <CtaButton onPress={() => setCreatingFood(true)} style={{ width: '70%' }}>{t('foodSearch.emptyCta')}</CtaButton>
            </View>
          ) : resultsList(false)}
        </ScrollView>
      </View>
    </ScreenBg>
  );

  if (presentation === 'sheet') {
    return (
      <>
        <NuPanel visible={visible} onClose={searchExpanded ? dismissSearchKeyboard : onClose} avoidKeyboard
          animatedHeight={sheetHeight.interpolate({ inputRange: [45, 90], outputRange: ['45%', '90%'] })}
          contentStyle={{ paddingHorizontal: 0, paddingBottom: 16 }}>
          <TouchableWithoutFeedback onPress={dismissSearchKeyboard} accessible={false}>
            {body}
          </TouchableWithoutFeedback>
        </NuPanel>
        {visible ? createCustomFoodOverlay : null}
        {visible ? overlay : null}
        {visible ? <NuToast toast={toast} /> : null}
      </>
    );
  }

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose} presentationStyle="pageSheet">
      {body}
      {createCustomFoodOverlay}
      {overlay}
      <NuToast toast={toast} />
    </Modal>
  );
}
