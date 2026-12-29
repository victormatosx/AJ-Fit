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
import { logDebug } from '../../lib/logger';
import { searchNutritionCatalog } from '../../services/nutritionFoods';
import { createLocalFoodLogSearchProvider, ensureFoodLogEntryMaterialized, loadFoodLogEntry } from '../../services/foodLogCatalog';
import { createFatSecretSearchProvider } from '../../nutrition/foodLog/fatsecretProvider';
import { createFederatedFoodLogSearchProvider } from '../../nutrition/foodLog/federatedSearchProvider';
import { createPersonalizedFoodLogSearchProvider } from '../../nutrition/foodLog/personalizedSearchProvider';
import { resolveDefaultServingUnit, nutrientsForServing } from '../../nutrition/catalog/servings';
import { calculateStoredRecipeBreakdown } from '../../services/nutritionRecipes';
import { getAllCustomFoodsCached, getAllRecipesCached } from '../../services/nutritionOwnItemsCache';
import { loadFavoriteFoodsCached, loadFavoriteRecipesCached, type FavoriteFoodView, type FavoriteRecipeView } from '../../services/nutritionFavorites';
import { matchesAllQueryWords, sortFavoritesFirst } from '../../nutrition/ui/searchMatch';
import { shouldShowBrowseSuggestions } from '../../nutrition/ui/foodSearchBrowseVisibility';
import type { FoodLogSuggestion } from '../../nutrition/foodLog/recent';
import {
  getFoodUsageIndexSnapshot, rankFoodsByFrecency, recordFoodUsageMetadata, subscribeToFoodUsageIndexChanges,
  type FoodFrecencyRanking, type FoodUsageMetadataRecord,
} from '../../nutrition/foodLog/foodUsageIndex';
import { getCommonFoodLogCatalog } from '../../nutrition/catalog/commonFoodLogCatalog';
import { buildPersonalizedFoodLogSuggestions, INITIAL_SUGGESTIONS_LIMIT } from '../../nutrition/foodLog/personalizedSuggestions';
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
/** Etapa 5 — editorial priority per `foodId`, built ONCE from the static catalog (module scope, not per-render — the 40-item catalog never changes at runtime). */
const commonFoodLogPriorityById = new Map(getCommonFoodLogCatalog().map((entry) => [entry.id, entry.priority]));

/**
 * `FoodSearchProvider` (Fase C3 Part 10) — swapping/federating with an
 * external provider later is a change here, not in this screen's render
 * logic. Fase C5: now the local-first federated provider (local +
 * FatSecret fallback), same interface as the plain local provider it
 * replaces.
 */
const federatedFoodLogSearchProvider = createFederatedFoodLogSearchProvider({
  localProvider: createLocalFoodLogSearchProvider(), externalProvider: createFatSecretSearchProvider(),
});
/**
 * Etapa 5 — wraps the federated provider above with local candidate
 * augmentation (static common-food catalog) and the final personalized
 * ranking pass (frecency + editorial priority). Deliberately wraps it
 * rather than modifying it: the federated provider's own FatSecret
 * fallback decision keeps seeing EXACTLY the same candidates/criteria as
 * before — see `personalizedSearchProvider.ts`'s own doc comment and
 * `docs/audits/food-search-personalization-integration-implementation.md`
 * §8 for the regression tests proving this.
 */
const localFoodLogSearchProvider = createPersonalizedFoodLogSearchProvider({ baseProvider: federatedFoodLogSearchProvider });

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
  /**
   * Etapa 12 — latches `true` the first time the search field receives
   * focus and stays `true` for the rest of this search session, regardless
   * of any later blur (keyboard closing, scrolling the results, tapping a
   * row, or any other reason the field stops being focused). Drives
   * exclusively whether the empty-query "Recentes e Frequentes" browse
   * list is shown — see `hasBrowseContent` consumption below. Starts
   * `false` on every mount/reopen and is reset back to `false` only when
   * the session genuinely ends (alongside the rest of this screen's
   * transient state when `visible` goes false), so reopening the screen
   * without interacting with the field never shows recommendations ahead
   * of time, and so a later open of the same screen never inherits a
   * previous session's interaction.
   */
  const [hasInteractedWithSearch, setHasInteractedWithSearch] = useState(false);
  /**
   * Etapa 13 — drives the "Cancelar" button's width/opacity, mirroring the
   * existing `sheetHeight` `Animated.timing` pattern in this same
   * component (same easing/duration family). Snaps instantly (no
   * animation) back to 0 on session end so a reopen never shows a
   * leftover transition from the previous session.
   */
  const cancelButtonAnim = useRef(new Animated.Value(0)).current;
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
  /** Etapa 5 — local frecency ranking (Etapa 3 index), loaded once per open/account, never blocking the screen's first paint (starts empty — the static catalog below already covers that gap). */
  const [usageFrecencyRanking, setUsageFrecencyRanking] = useState<readonly FoodFrecencyRanking[]>([]);
  /** Etapa 7 (F-04) — this uid's `food_log_catalog` metadata dictionary, resolved from the SAME index snapshot as `usageFrecencyRanking` above (zero extra reads). */
  const [historicalMetadataById, setHistoricalMetadataById] = useState<ReadonlyMap<string, FoodUsageMetadataRecord>>(new Map());
  /** Etapa 7 (F-01) — ids whose currently-displayed row came from an injected (static-catalog or historical) candidate rather than a fresh/cached remote read — must be revalidated before a selection built from them is confirmed. Never reset mid-session, same accumulate-for-the-session choice `foodLogEntriesRef` already makes. */
  const needsRevalidationRef = useRef<Set<string>>(new Set());
  /** Etapa 7 (F-01) — guards a selection in flight against a repeated tap on the same row, a stale resolution after the screen closes, and a stale resolution after the account changes mid-flight (final-audit §2: "toques repetidos, respostas assíncronas obsoletas, fechamento da tela e troca de conta durante a seleção"). */
  const selectionRequestRef = useRef(0);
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

  /**
   * Etapa 8 (runtime-failure audit, Opção B) — loads the local
   * usage-frecency ranking and historical-metadata dictionary (Etapa
   * 3/7's `foodUsageIndex.ts`, AsyncStorage) on mount/account change, AND
   * stays subscribed to that uid's index for as long as this component is
   * mounted — deliberately NOT gated on `visible`. Zero Firestore reads,
   * zero new remote calls, zero new persistence: `getFoodUsageIndexSnapshot`
   * resolves from the module's own in-memory cache once loaded, and
   * `subscribeToFoodUsageIndexChanges` is a purely local, in-process
   * observer list — never a Firebase listener.
   *
   * This replaces the previous design (re-run only on a `visible`
   * `false->true` transition), which silently never refreshed for a
   * caller that keeps this component continuously visible across an
   * entire usage session — `RegisterMealScreen`'s embedded, inline
   * `FoodSearchScreen` does exactly that, which is the CONFIRMED root
   * cause documented in
   * `docs/audits/food-search-personalization-runtime-failure-audit.md`:
   * a food registered while that screen stayed open never influenced its
   * own suggestions/ranking for the rest of that session. Subscribing
   * once per mount/account instead means every confirmed registration,
   * removal, metadata capture, or reconciliation — the only things that
   * ever call `mutate()` inside `foodUsageIndex.ts`, which is the single
   * choke point the notification fires from — refreshes this state
   * immediately, regardless of whether this screen happens to be visible
   * at that exact moment. `cancelled` guards the async resolution (both
   * the initial load and every subsequent notification-triggered reload)
   * against applying after the uid changes mid-flight (account switch) —
   * same owner-tag spirit as `AGENTS.md` §2; `unsubscribe()` on cleanup
   * additionally guarantees a listener registered for a PREVIOUS uid can
   * never fire into this component's state after that uid stops being
   * the active account (structural isolation, not just a flag check —
   * the old uid's listener set never contains this callback anymore).
   */
  useEffect(() => {
    if (!user || catalog !== 'logging') { setUsageFrecencyRanking([]); setHistoricalMetadataById(new Map()); return; }
    let cancelled = false;
    const uid = user.uid;
    const refreshFromIndex = () => {
      getFoodUsageIndexSnapshot(uid)
        .then((index) => {
          if (cancelled) return;
          const ranking = rankFoodsByFrecency(index, { now: new Date() });
          setUsageFrecencyRanking(ranking);
          setHistoricalMetadataById(new Map(Object.entries(index?.metadataByFoodId ?? {})));
          // Temporary dev-only diagnostic for the runtime-failure audit
          // (`docs/audits/food-search-personalization-runtime-failure-audit.md`)
          // — confirms, from inside the actual screen, that a refresh
          // happened and with what data, independent of `visible`.
          logDebug('food-usage-index', 'FoodSearchScreen refreshed from index', {
            uid, topScores: ranking.slice(0, 5).map((r) => ({ foodId: r.foodId, score: Number(r.score.toFixed(3)) })),
            rankingSize: ranking.length, historicalMetadataSize: Object.keys(index?.metadataByFoodId ?? {}).length,
          });
        })
        .catch(() => { if (!cancelled) { setUsageFrecencyRanking([]); setHistoricalMetadataById(new Map()); } });
    };
    refreshFromIndex();
    const unsubscribe = subscribeToFoodUsageIndexChanges(uid, refreshFromIndex);
    return () => { cancelled = true; unsubscribe(); };
  }, [user, catalog]);

  useEffect(() => {
    if (presentation === 'sheet') {
      setSearchExpanded(false);
      if (visible) Keyboard.dismiss();
    }
    if (!visible) {
      searchRequestRef.current++;
      // Etapa 7 (F-01) — any selection already in flight becomes stale the
      // moment the screen closes; its eventual resolution must never apply
      // (trackedSelect/onSelect/setError/setUnavailable) once the screen is
      // gone, same "respostas assíncronas obsoletas... fechamento da tela"
      // guard already applied to selection below.
      selectionRequestRef.current++;
      setText(''); setResults([]); setCursor(null); setError(false); setLoading(false); setLoadingMore(false); setCreatingFood(false);
      setHasInteractedWithSearch(false);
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

  useEffect(() => {
    if (!visible) { cancelButtonAnim.setValue(0); return; }
    const transition = Animated.timing(cancelButtonAnim, {
      toValue: hasInteractedWithSearch ? 1 : 0,
      duration: 220,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: false, // Drives width/margin, which `useNativeDriver` can't animate.
    });
    transition.start();
    return () => transition.stop();
  }, [visible, hasInteractedWithSearch, cancelButtonAnim]);
  const cancelButtonWidth = cancelButtonAnim.interpolate({ inputRange: [0, 1], outputRange: [0, 72] });
  const cancelButtonMarginLeft = cancelButtonAnim.interpolate({ inputRange: [0, 1], outputRange: [0, 10] });

  /**
   * Etapa 13 — "Cancelar" ends the search INTERACTION only, never the
   * caller's screen: clears the query, blurs the field and dismisses the
   * keyboard, and relatches `hasInteractedWithSearch` back to `false` —
   * which alone makes `shouldShowBrowseSuggestions` hide the browse list
   * and collapses this same button, exactly like every other
   * "apagar o texto" path already does. Reuses the exact same
   * supersession mechanism every other query-changing action in this
   * component already relies on (`searchRequestRef.current++`, which
   * every `runCatalogSearch` resolution checks before applying its
   * result) — a response still in flight when the user cancels is
   * discarded, never applied after the fact.
   */
  const cancelSearchInteraction = useCallback(() => {
    searchRequestRef.current++;
    setText(''); setResults([]); setCursor(null); setError(false); setLoading(false); setLoadingMore(false);
    setHasInteractedWithSearch(false);
    setSearchExpanded(false);
    searchInputRef.current?.blur();
    Keyboard.dismiss();
  }, []);

  const favoriteIdSet = useMemo(() => (favoriteFoodIds ? new Set(favoriteFoodIds) : undefined), [favoriteFoodIds]);
  const recentIdSet = useMemo(() => (recentFoodIds ? new Set(recentFoodIds) : undefined), [recentFoodIds]);
  /** Etapa 5 — real numeric frecency per `foodId`, recomputed only when the underlying ranking changes (screen open/account change), never per keystroke. */
  const frecencyScoreById = useMemo(() => new Map(usageFrecencyRanking.map((ranked) => [ranked.foodId, ranked.score])), [usageFrecencyRanking]);

  const runCatalogSearch = useCallback((query: string, cursorId?: string) => (catalog === 'logging'
    ? localFoodLogSearchProvider.search(query, {
      cursor: cursorId, favoriteIds: favoriteIdSet, recentIds: recentIdSet,
      frecencyScores: frecencyScoreById, commonPriorities: commonFoodLogPriorityById,
      historicalFoodMetadata: historicalMetadataById,
    }).then(({ foods, nextCursor, needsRevalidationIds }) => {
      foods.forEach((food) => foodLogEntriesRef.current.set(food.id, food));
      if (needsRevalidationIds) for (const id of needsRevalidationIds) needsRevalidationRef.current.add(id);
      return {
        results: foods.map((food): CatalogSearchResult => ({ id: food.id, name: food.name, brandName: food.brand?.name, nutritionPer100g: food.nutritionPer100g, sourceType: food.source.type })),
        nextCursor,
      };
    })
    : (catalogSearch ?? searchNutritionCatalog)(query, { cursor: cursorId }).then(({ foods, nextCursor }) => ({
      results: foods.map((food): CatalogSearchResult => ({ id: food.id, name: food.name, brandName: food.brand?.name, nutritionPer100g: food.nutritionPer100g, sourceType: food.source.type })),
      nextCursor,
    }))), [catalog, favoriteIdSet, recentIdSet, frecencyScoreById, historicalMetadataById, catalogSearch]);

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

  /** Etapa 7 (F-04) — records/enriches this uid's historical metadata dictionary from a `FoodLogEntry` already resolved for display, zero extra reads. Scoped to the broad `food_log_catalog` search context only (never the small generation catalog) — `resolved.source.type` is always present on a real `FoodLogEntry`. */
  const captureFoodUsageMetadata = useCallback((resolved: FoodLogEntry<Timestamp>) => {
    if (catalog !== 'logging' || !user) return;
    void recordFoodUsageMetadata(user.uid, {
      foodId: resolved.id, name: resolved.name, nutritionPer100g: resolved.nutritionPer100g,
      aliases: resolved.aliases, sourceType: resolved.source.type, sourceId: resolved.source.sourceId,
      sourceName: resolved.source.sourceName, ...(resolved.brand?.name ? { brandName: resolved.brand.name } : {}), category: resolved.category,
    }).catch(() => undefined);
  }, [catalog, user]);

  /**
   * Materializes a possibly-fresh external (`fatsecret`) result into
   * `foodLogCatalog` before resolving its final id — a no-op read for every
   * local-sourced result UNLESS `needsRevalidationRef` flags this exact id
   * (Etapa 7, F-01): a candidate the personalized provider INJECTED
   * (static-catalog or historical) rather than returned fresh from this
   * exact search call, which must be revalidated against the live catalog
   * the same way `selectSuggestion` already revalidates every suggestion —
   * its displayed nutrition can be weeks/months old (catalog build time or
   * a prior session's selection), unlike a normal result (at most the
   * ~60s remote search cache). Guarded against a repeated tap on the same
   * row, a stale resolution after the screen closes, and a stale
   * resolution after the account changes mid-flight.
   */
  const selectFoodLogResult = async (result: CatalogSearchResult) => {
    if (materializingId === result.id) return;
    const origin: 'catalog' | 'food_log' = catalog === 'logging' ? 'food_log' : 'catalog';
    const raw = foodLogEntriesRef.current.get(result.id);
    if (!raw) { trackedSelect({ foodId: result.id, name: result.name, origin, nutritionPer100g: result.nutritionPer100g, sourceType: result.sourceType }); return; }
    const requestId = ++selectionRequestRef.current;
    const uidAtStart = user?.uid;
    const stillCurrent = () => requestId === selectionRequestRef.current && user?.uid === uidAtStart;
    setMaterializingId(result.id);
    try {
      let resolved: FoodLogEntry<Timestamp>;
      if (catalog === 'logging' && needsRevalidationRef.current.has(result.id)) {
        const fresh = await loadFoodLogEntry(result.id);
        if (!stillCurrent()) return;
        if (!fresh || ('status' in fresh && fresh.status !== 'active')) {
          // Etapa 9 (pendência #5)'s mechanism, reused: never offered again
          // this session instead of risking a stale/unavailable log.
          setUnavailableSuggestionIds((prev) => new Set(prev).add(result.id));
          showToast(t('foodSearch.suggestionUnavailable'));
          return;
        }
        resolved = fresh;
      } else {
        resolved = await ensureFoodLogEntryMaterialized(raw);
        if (!stillCurrent()) return;
      }
      captureFoodUsageMetadata(resolved);
      trackedSelect({
        foodId: resolved.id, name: resolved.name, origin, nutritionPer100g: resolved.nutritionPer100g,
        sourceType: resolved.source.type, servings: resolved.servings, defaultServingId: resolved.defaultServingId,
      });
    } catch {
      if (stillCurrent()) setError(true);
    } finally {
      if (requestId === selectionRequestRef.current) setMaterializingId(null);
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
    if (materializingId === suggestion.foodId) return;
    const requestId = ++selectionRequestRef.current;
    const uidAtStart = user?.uid;
    const stillCurrent = () => requestId === selectionRequestRef.current && user?.uid === uidAtStart;
    setMaterializingId(suggestion.foodId);
    try {
      const fresh = await loadFoodLogEntry(suggestion.foodId);
      if (!stillCurrent()) return;
      if (!fresh || ('status' in fresh && fresh.status !== 'active')) {
        setUnavailableSuggestionIds((prev) => new Set(prev).add(suggestion.foodId));
        showToast(t('foodSearch.suggestionUnavailable'));
        return;
      }
      captureFoodUsageMetadata(fresh);
      trackedSelect({
        foodId: fresh.id, name: fresh.name, origin: 'food_log', nutritionPer100g: fresh.nutritionPer100g,
        sourceType: fresh.source.type, servings: fresh.servings, defaultServingId: fresh.defaultServingId,
      });
    } catch {
      if (stillCurrent()) showToast(t('foodSearch.suggestionUnavailable'));
    } finally {
      if (requestId === selectionRequestRef.current) setMaterializingId(null);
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
  /**
   * Etapa 5 — zero-query personalization (pure logic lives in
   * `personalizedSuggestions.ts`, unit-tested independently of this
   * component — see its own doc comment for the exact combination rules).
   * Never computed for `catalog === 'generation'` — recent CONSUMPTION has
   * no bearing on the Nutrition Profile's pickers.
   */
  /**
   * Etapa 7 (F-04 §3.5) — widens `knownMetadata` beyond the diary's own
   * loaded week (`foodLogSuggestions`) with this uid's full `food_log_catalog`
   * metadata dictionary (zero extra reads — same snapshot as
   * `usageFrecencyRanking`), so a historical food ranked by frecency but
   * outside the currently-loaded week can still resolve a name/nutrition
   * for the zero-query list instead of being silently dropped. Only
   * records with a real `nutritionPer100g` are included — never a
   * fabricated/zero value (same rule `personalizedSuggestions.ts` already
   * enforces for any other unresolved `foodId`). Listed FIRST so
   * `foodLogSuggestions` (the diary's own fresher week-window data) wins
   * any id collision — `buildPersonalizedFoodLogSuggestions`'s internal
   * `Map` construction keeps the LAST value for a duplicate key.
   */
  const historicalSuggestionMetadata = useMemo((): FoodLogSuggestion[] => [...historicalMetadataById.values()]
    .filter((record): record is FoodUsageMetadataRecord & { nutritionPer100g: NutritionFoodNutritionValues } => !!record.nutritionPer100g)
    .map((record) => ({ foodId: record.foodId, name: record.name, nutritionPer100g: record.nutritionPer100g })),
  [historicalMetadataById]);
  const personalizedSuggestions = useMemo((): FoodLogSuggestion[] => {
    if (catalog !== 'logging') return [];
    const result = buildPersonalizedFoodLogSuggestions({
      usageFrecencyRanking, knownMetadata: [...historicalSuggestionMetadata, ...(foodLogSuggestions ?? [])], limit: INITIAL_SUGGESTIONS_LIMIT,
    });
    // Temporary dev-only diagnostic for the runtime-failure audit — the
    // final, post-personalization order actually handed to the suggestion
    // list rendering below.
    logDebug('food-usage-index', 'personalizedSuggestions recomputed', { order: result.slice(0, 8).map((s) => s.foodId) });
    return result;
  }, [catalog, usageFrecencyRanking, foodLogSuggestions, historicalSuggestionMetadata]);
  const visibleSuggestions = personalizedSuggestions.filter((food) => !excluded.has(food.foodId) && !unavailableSuggestionIds.has(food.foodId));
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
        <View style={{ flexDirection: 'row', alignItems: 'center' }}>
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
                  onFocus={() => setHasInteractedWithSearch(true)}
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
                  onFocus={() => setHasInteractedWithSearch(true)}
                />
                {text.length > 0 ? <Pressable onPress={clearSearch} accessibilityRole="button" accessibilityLabel={t('foodSearch.clearSearch')} hitSlop={8}>
                  <Icon name="x" size={16} color={theme.colors.textFaint} />
                </Pressable> : null}
              </View>
            )}
          </View>
          {fieldAccessory ? <View style={{ marginLeft: 10 }}>{fieldAccessory}</View> : null}
          {inlineNu ? (
            <Animated.View style={{ width: cancelButtonWidth, marginLeft: cancelButtonMarginLeft, opacity: cancelButtonAnim, overflow: 'hidden' }}>
              <Pressable
                onPress={cancelSearchInteraction}
                disabled={!hasInteractedWithSearch}
                accessibilityRole="button"
                accessibilityLabel={t('foodSearch.cancel')}
                hitSlop={8}
              >
                <Text numberOfLines={1} style={{ fontFamily: 'Archivo_600SemiBold', fontSize: 14, color: NU.blueHi }}>
                  {t('foodSearch.cancel')}
                </Text>
              </Pressable>
            </Animated.View>
          ) : null}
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
        ) : text.trim().length >= 2 ? resultsList(inlineNu)
          : shouldShowBrowseSuggestions({ trimmedTextLength: text.trim().length, hasInteractedWithSearch, hasBrowseContent }) ? browseSuggestions(inlineNu) : null}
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

        <View style={{ marginHorizontal: 24, marginTop: 6, flexDirection: 'row', alignItems: 'center' }}>
          <View
            style={{
              flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10,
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
              onFocus={() => { setSearchExpanded(true); setHasInteractedWithSearch(true); }}
              returnKeyType="search"
            />
            {text.length > 0 ? (
              <Pressable onPress={() => setText('')} accessibilityRole="button" accessibilityLabel={t('profile.actions.cancel')} hitSlop={8}>
                <Icon name="x" size={15} color={NU.faint} />
              </Pressable>
            ) : null}
          </View>
          <Animated.View style={{ width: cancelButtonWidth, marginLeft: cancelButtonMarginLeft, opacity: cancelButtonAnim, overflow: 'hidden' }}>
            <Pressable
              onPress={cancelSearchInteraction}
              disabled={!hasInteractedWithSearch}
              accessibilityRole="button"
              accessibilityLabel={t('foodSearch.cancel')}
              hitSlop={8}
            >
              <Text numberOfLines={1} style={{ fontFamily: 'Archivo_600SemiBold', fontSize: 14, color: NU.blueHi }}>
                {t('foodSearch.cancel')}
              </Text>
            </Pressable>
          </Animated.View>
        </View>

        <ScrollView style={{ flex: 1, marginTop: 12 }} contentContainerStyle={{ paddingHorizontal: 24, paddingBottom: 24 }} keyboardShouldPersistTaps="handled">
          {shouldShowBrowseSuggestions({ trimmedTextLength: text.trim().length, hasInteractedWithSearch, hasBrowseContent }) ? browseSuggestions(true) : text.trim().length < 2 ? (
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
