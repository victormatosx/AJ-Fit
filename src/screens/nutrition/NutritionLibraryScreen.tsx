import React, { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Alert, Modal, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import type { Timestamp } from 'firebase/firestore';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Icon } from '../../components/ui/Icon';
import { FoodRow } from '../../components/nutrition/FoodRow';
import { EmptyNutritionState, NutritionErrorState } from '../../components/nutrition/NutritionStates';
import { NU, NuButton, NuCap, NuHairline, NuIconButton, NuPanel, NuSelectPill, NuSheetHeader, NuToast, useNuToast } from '../../components/nutrition/NuKit';
import { useAuth } from '../../state/AuthContext';
import { listCustomFoodsPage, loadCustomFood } from '../../services/nutritionFoods';
import {
  deleteCustomFoodWithDependencyCheck, deleteNutritionRecipe, listNutritionRecipesPage, loadNutritionRecipe,
  resolveRecipeFoodValuesBatch, type RecipeUsingFood,
} from '../../services/nutritionRecipes';
import { loadFavoriteFoodsCached, loadFavoriteRecipesCached, type FavoriteFoodView, type FavoriteRecipeView } from '../../services/nutritionFavorites';
import { calculateRecipeBreakdown } from '../../nutrition/catalog/math';
import { planItemKcal } from '../../nutrition/ui/planView';
import {
  filterLibraryFoods, filterLibraryRecipes, librarySourceLoading, mergeLibraryFoods, mergeLibraryRecipes, searchByName, searchLibraryMeals,
  type LibraryFilter, type LibraryFoodItem, type LibraryRecipeItem, type LibraryRecipeSource,
} from '../../nutrition/ui/libraryModel';
import { CreateCustomFoodScreen } from './CreateCustomFoodScreen';
import type { NutritionCustomFood, NutritionFavoriteMealOption, NutritionFoodNutritionValues, NutritionRecipe } from '../../types/nutrition';

type Tab = 'foods' | 'recipes' | 'meals';
const PAGE_SIZE = 50;
/**
 * Etapa 10 (auditoria final, Bloco 3) — a aba Receitas resolve os
 * ingredientes de CADA receita da página (até `MAX_RECIPE_INGREDIENTS`
 * cada), bem mais caro por item que a aba Alimentos (que não resolve nada
 * extra) — uma página de 50 receitas no pior caso custava até 600+
 * leituras de ingrediente. Reduzido para 20: o botão "carregar mais"
 * continua dando acesso a todos os documentos, só em páginas menores.
 */
const RECIPES_PAGE_SIZE = 20;

/** Dark, screen-local search field — same chrome `FoodSearchScreen`'s `inlineNu` variant uses, kept local since nothing else needs this exact shape. */
function LibrarySearchField({ value, onChangeText, placeholder }: { value: string; onChangeText: (value: string) => void; placeholder: string }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16, height: 46, borderRadius: 12, backgroundColor: NU.surfaceSubtleStrong }}>
      <Icon name="search" size={15} color={NU.faint} />
      <TextInput
        value={value} onChangeText={onChangeText} placeholder={placeholder} placeholderTextColor={NU.faint}
        style={{ flex: 1, fontFamily: 'Archivo_400Regular', fontSize: 14.5, color: NU.white }}
        autoCorrect={false} returnKeyType="search"
      />
      {value.length > 0 ? (
        <Pressable onPress={() => onChangeText('')} accessibilityRole="button" hitSlop={8}>
          <Icon name="x" size={14} color={NU.faint} />
        </Pressable>
      ) : null}
    </View>
  );
}

/** Discreet "more options" trigger — only ever rendered for an item the user actually owns (etapa 6: never shown for a non-owned favorite). */
function ItemMenuButton({ onPress, accessibilityLabel }: { onPress: () => void; accessibilityLabel: string }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={accessibilityLabel} hitSlop={8} style={{ padding: 4 }}>
      <Icon name="more-vertical" size={16} color={NU.faint} />
    </Pressable>
  );
}

type FoodForm = { mode: 'create' } | { mode: 'edit'; food: NutritionCustomFood<Timestamp> } | null;
type BlockedDelete = { foodId: string; foodName: string; recipes: RecipeUsingFood[] };

/**
 * "Minha Biblioteca" (etapas 5-6) — single entry point replacing the
 * Home's two separate "Meus favoritos"/"Refeições salvas" quick-access
 * rows. Unifies ONLY presentation: each tab still reads from exactly the
 * persistence model that already backed it —
 * `users/{uid}/nutritionFoods`/`nutritionRecipes` (own items, cursor-
 * paginated, never silently capped at 200) and
 * `nutritionPreferences.favoriteFoodIds`/`favoriteRecipeIds` (favorites,
 * resolved live, never a stored snapshot) for Alimentos/Receitas; the
 * SAME bounded `favoriteMealOptions` for Refeições. Etapa 6 adds a
 * discreet per-item menu (Editar/Excluir) for every OWNED item — editing
 * reuses `CreateCustomFoodScreen`/`CreateRecipeScreen` verbatim (never a
 * second form); deleting confirms first, and a food in use by any recipe
 * is blocked with the dependent recipes listed and tappable to edit.
 * The REAL integrity guarantee against concurrent/legacy data is
 * `nutritionFoods.ts`/`nutritionRecipes.ts`'s transactions + Firestore
 * Rules — this screen only surfaces their result.
 *
 * One native `<Modal>` (via `NuSheetHeader`'s caller convention) —
 * `CreateCustomFoodScreen` renders inline as a plain overlay inside it
 * (no native Modal of its own). `CreateRecipeScreen` DOES own its own
 * native Modal, so creating/editing a recipe closes THIS screen first
 * (`onClose()`) and the Shell reopens it afterward — same
 * close-then-reopen precedent `openRegisterMealForOption` already uses
 * for `MealDetailsScreen` -> `RegisterMealScreen`.
 */
export function NutritionLibraryScreen({
  visible, onClose, favoriteFoodIds, favoriteRecipeIds, onToggleFavoriteFood, onToggleFavoriteRecipe, onCreateRecipe, onEditRecipe,
  onFavoriteFoodIdRemoved, onFavoriteRecipeIdRemoved,
  favoriteMealOptions, mealFavoritesLoading, removingMealFavoriteId, usingMealFavoriteId, onUseMealFavorite, onRemoveMealFavorite,
}: {
  visible: boolean;
  onClose: () => void;
  favoriteFoodIds: readonly string[];
  favoriteRecipeIds: readonly string[];
  onToggleFavoriteFood: (foodId: string) => void;
  onToggleFavoriteRecipe: (recipeId: string) => void;
  /** Closes this screen and opens recipe creation; the caller reopens this screen afterward (mirrors `openRegisterMealForOption`'s close-then-reopen precedent). */
  onCreateRecipe: () => void;
  /** Etapa 6 — same close-then-reopen precedent as `onCreateRecipe`, pre-filling `CreateRecipeScreen` with the given recipe instead of a blank form. */
  onEditRecipe: (recipe: NutritionRecipe<Timestamp>) => void;
  /** Etapa 6 — a food/recipe deletion already atomically removed the id server-side; these mirror that into the Shell's own optimistic `favoriteFoodIds`/`favoriteRecipeIds` state so it never lingers as a ghost entry until the next full reload. */
  onFavoriteFoodIdRemoved: (foodId: string) => void;
  onFavoriteRecipeIdRemoved: (recipeId: string) => void;
  favoriteMealOptions: readonly NutritionFavoriteMealOption<unknown>[];
  mealFavoritesLoading: boolean;
  removingMealFavoriteId: string | null;
  usingMealFavoriteId: string | null;
  onUseMealFavorite: (favorite: NutritionFavoriteMealOption<unknown>) => void;
  onRemoveMealFavorite: (favoriteId: string) => void;
}) {
  const { t } = useTranslation('nutrition');
  const { user } = useAuth();
  const uid = user?.uid ?? null;
  /** Etapa 9 (P2-15) — a successful delete used to be completely silent (only a FAILED one got feedback, via `Alert.alert`); this gives the success case the same lightweight confirmation `FoodSearchScreen` already uses. */
  const { toast, show: showToast } = useNuToast();

  const [tab, setTab] = useState<Tab>('foods');
  const [foodsFilter, setFoodsFilter] = useState<LibraryFilter>('all');
  const [recipesFilter, setRecipesFilter] = useState<LibraryFilter>('all');
  const [foodsSearch, setFoodsSearch] = useState('');
  const [recipesSearch, setRecipesSearch] = useState('');
  const [mealsSearch, setMealsSearch] = useState('');
  const [foodForm, setFoodForm] = useState<FoodForm>(null);

  const [myFoods, setMyFoods] = useState<NutritionCustomFood<Timestamp>[]>([]);
  const [myFoodsCursor, setMyFoodsCursor] = useState<string | null>(null);
  const [myFoodsLoaded, setMyFoodsLoaded] = useState(false);
  const [myFoodsLoading, setMyFoodsLoading] = useState(false);
  const [myFoodsLoadingMore, setMyFoodsLoadingMore] = useState(false);
  const [myFoodsError, setMyFoodsError] = useState(false);

  const [favFoods, setFavFoods] = useState<FavoriteFoodView[]>([]);
  const [favFoodsLoading, setFavFoodsLoading] = useState(false);
  const [favFoodsError, setFavFoodsError] = useState(false);

  const [myRecipes, setMyRecipes] = useState<LibraryRecipeSource[]>([]);
  const [myRecipesCursor, setMyRecipesCursor] = useState<string | null>(null);
  const [myRecipesLoaded, setMyRecipesLoaded] = useState(false);
  const [myRecipesLoading, setMyRecipesLoading] = useState(false);
  const [myRecipesLoadingMore, setMyRecipesLoadingMore] = useState(false);
  const [myRecipesError, setMyRecipesError] = useState(false);

  const [favRecipes, setFavRecipes] = useState<FavoriteRecipeView[]>([]);
  const [favRecipesLoading, setFavRecipesLoading] = useState(false);
  const [favRecipesError, setFavRecipesError] = useState(false);

  // Etapa 6 — discreet per-item menu and its follow-on states. At most one
  // of `foodMenuTarget`/`recipeMenuTarget` is ever set; `blockedDelete`
  // renders a SEPARATE NuPanel (never a second native Modal) listing the
  // recipes that block a food's deletion, each tappable to edit it.
  const [foodMenuTarget, setFoodMenuTarget] = useState<LibraryFoodItem | null>(null);
  const [recipeMenuTarget, setRecipeMenuTarget] = useState<LibraryRecipeItem | null>(null);
  const [blockedDelete, setBlockedDelete] = useState<BlockedDelete | null>(null);
  const [busyFoodId, setBusyFoodId] = useState<string | null>(null);
  const [busyRecipeId, setBusyRecipeId] = useState<string | null>(null);

  // Reset every per-open bit of state when the sheet closes — same convention `RegisterMealScreen`/`FoodSearchScreen` already use, so reopening never shows stale data from a previous session.
  useEffect(() => {
    if (visible) return;
    setTab('foods'); setFoodsFilter('all'); setRecipesFilter('all');
    setFoodsSearch(''); setRecipesSearch(''); setMealsSearch(''); setFoodForm(null);
    setMyFoods([]); setMyFoodsCursor(null); setMyFoodsLoaded(false); setMyFoodsError(false);
    setFavFoods([]); setFavFoodsError(false);
    setMyRecipes([]); setMyRecipesCursor(null); setMyRecipesLoaded(false); setMyRecipesError(false);
    setFavRecipes([]); setFavRecipesError(false);
    setFoodMenuTarget(null); setRecipeMenuTarget(null); setBlockedDelete(null); setBusyFoodId(null); setBusyRecipeId(null);
  }, [visible]);

  // Lazy per-tab load: visiting the Foods tab never fetches Recipes data, and vice versa — no upfront reads for tabs the user never opens.
  useEffect(() => {
    if (!visible || !uid || tab !== 'foods' || myFoodsLoaded || myFoodsLoading) return;
    setMyFoodsLoading(true); setMyFoodsError(false);
    listCustomFoodsPage(uid, { pageSize: PAGE_SIZE })
      .then((page) => { setMyFoods(page.foods); setMyFoodsCursor(page.nextCursor); setMyFoodsLoaded(true); })
      .catch(() => setMyFoodsError(true))
      .finally(() => setMyFoodsLoading(false));
  }, [visible, uid, tab, myFoodsLoaded, myFoodsLoading]);

  const loadMoreMyFoods = () => {
    if (!uid || !myFoodsCursor || myFoodsLoadingMore) return;
    setMyFoodsLoadingMore(true);
    listCustomFoodsPage(uid, { pageSize: PAGE_SIZE, cursor: myFoodsCursor })
      .then((page) => {
        setMyFoods((prev) => { const ids = new Set(prev.map((f) => f.id)); return [...prev, ...page.foods.filter((f) => !ids.has(f.id))]; });
        setMyFoodsCursor(page.nextCursor);
      })
      .catch(() => setMyFoodsError(true))
      .finally(() => setMyFoodsLoadingMore(false));
  };

  useEffect(() => {
    if (!visible || !uid || tab !== 'foods') return;
    setFavFoodsLoading(true); setFavFoodsError(false);
    loadFavoriteFoodsCached(uid, favoriteFoodIds)
      .then((next) => setFavFoods(next))
      .catch(() => setFavFoodsError(true))
      .finally(() => setFavFoodsLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- re-resolve whenever the id list itself changes, not on every render
  }, [visible, uid, tab, favoriteFoodIds.join(',')]);

  function resolveLibraryRecipeSource(recipe: NutritionRecipe<Timestamp>, values: Map<string, NutritionFoodNutritionValues>): LibraryRecipeSource {
    try {
      return { recipeId: recipe.id, name: recipe.name, breakdown: calculateRecipeBreakdown(recipe, values) };
    } catch { return { recipeId: recipe.id, name: recipe.name, breakdown: null }; }
  }

  useEffect(() => {
    if (!visible || !uid || tab !== 'recipes' || myRecipesLoaded || myRecipesLoading) return;
    setMyRecipesLoading(true); setMyRecipesError(false);
    listNutritionRecipesPage(uid, { pageSize: RECIPES_PAGE_SIZE })
      .then(async (page) => {
        // Etapa 10 — one shared ingredient resolution for the WHOLE page
        // (deduplicated across recipes), not one independent resolution
        // per recipe.
        const values = await resolveRecipeFoodValuesBatch(uid, page.recipes);
        const resolved = page.recipes.map((recipe) => resolveLibraryRecipeSource(recipe, values));
        setMyRecipes(resolved); setMyRecipesCursor(page.nextCursor); setMyRecipesLoaded(true);
      })
      .catch(() => setMyRecipesError(true))
      .finally(() => setMyRecipesLoading(false));
  }, [visible, uid, tab, myRecipesLoaded, myRecipesLoading]);

  const loadMoreMyRecipes = () => {
    if (!uid || !myRecipesCursor || myRecipesLoadingMore) return;
    setMyRecipesLoadingMore(true);
    listNutritionRecipesPage(uid, { pageSize: RECIPES_PAGE_SIZE, cursor: myRecipesCursor })
      .then(async (page) => {
        const values = await resolveRecipeFoodValuesBatch(uid, page.recipes);
        const resolved = page.recipes.map((recipe) => resolveLibraryRecipeSource(recipe, values));
        setMyRecipes((prev) => { const ids = new Set(prev.map((r) => r.recipeId)); return [...prev, ...resolved.filter((r) => !ids.has(r.recipeId))]; });
        setMyRecipesCursor(page.nextCursor);
      })
      .catch(() => setMyRecipesError(true))
      .finally(() => setMyRecipesLoadingMore(false));
  };

  useEffect(() => {
    if (!visible || !uid || tab !== 'recipes') return;
    setFavRecipesLoading(true); setFavRecipesError(false);
    loadFavoriteRecipesCached(uid, favoriteRecipeIds)
      .then((next) => setFavRecipes(next))
      .catch(() => setFavRecipesError(true))
      .finally(() => setFavRecipesLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- re-resolve whenever the id list itself changes, not on every render
  }, [visible, uid, tab, favoriteRecipeIds.join(',')]);

  const favoriteFoodIdSet = useMemo(() => new Set(favoriteFoodIds), [favoriteFoodIds]);
  const favoriteRecipeIdSet = useMemo(() => new Set(favoriteRecipeIds), [favoriteRecipeIds]);

  const mergedFoods = useMemo(() => mergeLibraryFoods(myFoods, favoriteFoodIdSet, favFoods), [myFoods, favoriteFoodIdSet, favFoods]);
  const visibleFoods = useMemo(
    () => searchByName(filterLibraryFoods(mergedFoods, foodsFilter), foodsSearch),
    [mergedFoods, foodsFilter, foodsSearch],
  );

  const mergedRecipes = useMemo(() => mergeLibraryRecipes(myRecipes, favoriteRecipeIdSet, favRecipes.map((r): LibraryRecipeSource => ({ recipeId: r.recipeId, name: r.name, breakdown: r.breakdown }))), [myRecipes, favoriteRecipeIdSet, favRecipes]);
  const visibleRecipes = useMemo(
    () => searchByName(filterLibraryRecipes(mergedRecipes, recipesFilter), recipesSearch),
    [mergedRecipes, recipesFilter, recipesSearch],
  );

  const visibleMeals = useMemo(
    () => searchLibraryMeals(favoriteMealOptions, mealsSearch, (slot) => t(`mealSlots.${slot}`)),
    [favoriteMealOptions, mealsSearch, t],
  );

  const handleToggleFood = (foodId: string) => {
    if (foodsFilter === 'favorites') setFavFoods((current) => current.filter((food) => food.foodId !== foodId));
    onToggleFavoriteFood(foodId);
  };
  const handleToggleRecipe = (recipeId: string) => {
    if (recipesFilter === 'favorites') setFavRecipes((current) => current.filter((recipe) => recipe.recipeId !== recipeId));
    onToggleFavoriteRecipe(recipeId);
  };

  // --- Etapa 6: discreet per-item menu actions ------------------------------
  const closeItemMenus = () => { setFoodMenuTarget(null); setRecipeMenuTarget(null); };

  const openEditFood = async (item: LibraryFoodItem) => {
    if (!uid) return;
    closeItemMenus();
    const fresh = await loadCustomFood(uid, item.foodId).catch(() => null);
    if (fresh) setFoodForm({ mode: 'edit', food: fresh });
    else Alert.alert(t('diary.operationFailed'));
  };

  const openEditRecipe = async (item: LibraryRecipeItem) => {
    if (!uid) return;
    closeItemMenus();
    const fresh = await loadNutritionRecipe(uid, item.recipeId).catch(() => null);
    if (fresh) { onClose(); onEditRecipe(fresh); }
    else Alert.alert(t('diary.operationFailed'));
  };

  const confirmDeleteFood = (item: LibraryFoodItem) => {
    closeItemMenus();
    Alert.alert(t('library.deleteFoodConfirmTitle'), t('library.deleteFoodConfirmBody'), [
      { text: t('diary.cancel'), style: 'cancel' },
      { text: t('library.delete'), style: 'destructive', onPress: () => { void deleteFood(item); } },
    ]);
  };

  const deleteFood = async (item: LibraryFoodItem) => {
    if (!uid) return;
    setBusyFoodId(item.foodId);
    try {
      const result = await deleteCustomFoodWithDependencyCheck(uid, item.foodId);
      if (result.blocked) {
        setBlockedDelete({ foodId: item.foodId, foodName: item.name, recipes: result.recipes });
        return;
      }
      setMyFoods((prev) => prev.filter((food) => food.id !== item.foodId));
      setFavFoods((prev) => prev.filter((food) => food.foodId !== item.foodId));
      if (favoriteFoodIdSet.has(item.foodId)) onFavoriteFoodIdRemoved(item.foodId);
      showToast(t('library.deleteFoodSuccess'));
    } catch {
      Alert.alert(t('library.deleteError'));
    } finally {
      setBusyFoodId(null);
    }
  };

  const confirmDeleteRecipe = (item: LibraryRecipeItem) => {
    closeItemMenus();
    Alert.alert(t('library.deleteRecipeConfirmTitle'), t('library.deleteRecipeConfirmBody'), [
      { text: t('diary.cancel'), style: 'cancel' },
      { text: t('library.delete'), style: 'destructive', onPress: () => { void deleteRecipe(item); } },
    ]);
  };

  const deleteRecipe = async (item: LibraryRecipeItem) => {
    if (!uid) return;
    setBusyRecipeId(item.recipeId);
    try {
      await deleteNutritionRecipe(uid, item.recipeId);
      setMyRecipes((prev) => prev.filter((recipe) => recipe.recipeId !== item.recipeId));
      setFavRecipes((prev) => prev.filter((recipe) => recipe.recipeId !== item.recipeId));
      if (favoriteRecipeIdSet.has(item.recipeId)) onFavoriteRecipeIdRemoved(item.recipeId);
      showToast(t('library.deleteRecipeSuccess'));
    } catch {
      Alert.alert(t('library.deleteError'));
    } finally {
      setBusyRecipeId(null);
    }
  };

  const openBlockedRecipe = async (recipe: RecipeUsingFood) => {
    if (!uid) return;
    const target = recipe;
    setBlockedDelete(null);
    const fresh = await loadNutritionRecipe(uid, target.id).catch(() => null);
    if (fresh) { onClose(); onEditRecipe(fresh); }
    else Alert.alert(t('diary.operationFailed'));
  };

  // Etapa 9 (pendência #3) — a full-screen error only when EVERY source the
  // active filter depends on failed (nothing usable to show at all). When
  // only ONE side fails under "Tudo", the list below still renders
  // whatever DID load — `foodsPartialError`/`recipesPartialError` surface a
  // small inline notice instead of either hiding the failure (the previous
  // AND-only check) or discarding data that loaded fine.
  const foodsSourceLoading = librarySourceLoading({ loaded: myFoodsLoaded, error: myFoodsError, itemCount: myFoods.length }) || (favFoodsLoading && favFoods.length === 0 && foodsFilter !== 'mine');
  const foodsSourceError = foodsFilter === 'mine' ? myFoodsError : foodsFilter === 'favorites' ? favFoodsError : myFoodsError && favFoodsError;
  const foodsPartialError = foodsFilter === 'all' && (myFoodsError || favFoodsError) && !(myFoodsError && favFoodsError);
  const recipesSourceLoading = librarySourceLoading({ loaded: myRecipesLoaded, error: myRecipesError, itemCount: myRecipes.length }) || (favRecipesLoading && favRecipes.length === 0 && recipesFilter !== 'mine');
  const recipesSourceError = recipesFilter === 'favorites' ? favRecipesError : myRecipesError && favRecipesError;
  const recipesPartialError = recipesFilter !== 'favorites' && (myRecipesError || favRecipesError) && !(myRecipesError && favRecipesError);

  const foodsEmptyCopy = foodsSearch.trim().length > 0
    ? { icon: 'search' as const, title: t('library.searchEmpty'), body: '' }
    : foodsFilter === 'mine' ? { icon: 'apple' as const, title: t('library.emptyFoodsMine'), body: t('library.emptyFoodsMineBody') }
      : foodsFilter === 'favorites' ? { icon: 'heart' as const, title: t('favoriteItems.emptyFoods'), body: t('favoriteItems.emptyFoodsBody') }
        : { icon: 'apple' as const, title: t('library.emptyFoodsAll'), body: t('library.emptyFoodsAllBody') };

  const recipesEmptyCopy = recipesSearch.trim().length > 0
    ? { icon: 'search' as const, title: t('library.searchEmpty'), body: '' }
    : recipesFilter === 'favorites' ? { icon: 'heart' as const, title: t('favoriteItems.emptyRecipes'), body: t('favoriteItems.emptyRecipesBody') }
      : { icon: 'utensils' as const, title: t('library.emptyRecipesMine'), body: t('library.emptyRecipesMineBody') };

  const mealsEmptyCopy = mealsSearch.trim().length > 0
    ? { icon: 'search' as const, title: t('library.searchEmpty'), body: '' }
    : { icon: 'star' as const, title: t('favorites.empty'), body: t('favorites.emptyBody') };

  return (
    <>
      <NuSheetHeaderModal visible={visible} onClose={onClose} title={t('library.title')}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 24, marginTop: 4 }}>
          <NuSelectPill on={tab === 'foods'} onPress={() => setTab('foods')}>{t('favoriteItems.tabFoods')}</NuSelectPill>
          <NuSelectPill on={tab === 'recipes'} onPress={() => setTab('recipes')}>{t('favoriteItems.tabRecipes')}</NuSelectPill>
          <NuSelectPill on={tab === 'meals'} onPress={() => setTab('meals')}>{t('library.tabMeals')}</NuSelectPill>
        </View>

        {tab === 'foods' ? (
          <ScrollView contentContainerStyle={{ paddingHorizontal: 24, paddingTop: 16, paddingBottom: 32 }} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 14 }}>
              <View style={{ flex: 1 }}><LibrarySearchField value={foodsSearch} onChangeText={setFoodsSearch} placeholder={t('foodSearch.placeholder')} /></View>
              <NuIconButton icon="plus" accessibilityLabel={t('home.quickAccess.customFood')} onPress={() => setFoodForm({ mode: 'create' })} />
            </View>
            <View style={{ flexDirection: 'row', gap: 6, marginBottom: 16 }}>
              <NuSelectPill on={foodsFilter === 'all'} onPress={() => setFoodsFilter('all')}>{t('library.filterAll')}</NuSelectPill>
              <NuSelectPill on={foodsFilter === 'mine'} onPress={() => setFoodsFilter('mine')}>{t('library.filterMine')}</NuSelectPill>
              <NuSelectPill on={foodsFilter === 'favorites'} onPress={() => setFoodsFilter('favorites')}>{t('library.filterFavorites')}</NuSelectPill>
            </View>

            {foodsSourceLoading ? (
              <View style={{ paddingTop: 30, alignItems: 'center' }}><ActivityIndicator color={NU.blueHi} /></View>
            ) : foodsSourceError ? (
              <NutritionErrorState title={t('library.loadError')} retryLabel={t('foodSearch.retry')} onRetry={() => { setMyFoodsLoaded(false); setFavFoodsError(false); }} />
            ) : (
              <>
                {foodsPartialError ? (
                  <Pressable onPress={() => { setMyFoodsLoaded(false); setFavFoodsError(false); }}
                    accessibilityRole="button" accessibilityLabel={`${t('library.partialLoadError')} ${t('foodSearch.retry')}`}
                    style={{ flexDirection: 'row', alignItems: 'center', gap: 8, borderRadius: 10, backgroundColor: 'rgba(255,180,84,0.12)', padding: 10, marginBottom: 14 }}>
                    <Icon name="alert-triangle" size={14} color={NU.warn} />
                    <Text style={{ flex: 1, fontFamily: 'Archivo_400Regular', fontSize: 12, color: NU.warn }}>{t('library.partialLoadError')}</Text>
                    <Text style={{ fontFamily: 'Archivo_600SemiBold', fontSize: 12, color: NU.warn }}>{t('foodSearch.retry')}</Text>
                  </Pressable>
                ) : null}
                {visibleFoods.length === 0 ? (
                  <EmptyNutritionState icon={foodsEmptyCopy.icon} title={foodsEmptyCopy.title} body={foodsEmptyCopy.body} />
                ) : (
                  <View>
                    {visibleFoods.map((food: LibraryFoodItem, index: number) => (
                      <View key={food.foodId} style={index ? { borderTopWidth: 1, borderTopColor: NU.hairline } : undefined}>
                        <FoodRow
                          name={food.name || t('favoriteItems.unavailableName')}
                          brandName={food.available ? undefined : t('favoriteItems.unavailable')}
                          origin={food.isMine ? 'custom' : food.origin}
                          kcal={food.nutritionPer100g?.kcal} proteinG={food.nutritionPer100g?.proteinG} per100g={food.available}
                          favorited={food.isFavorite}
                          onToggleFavorite={() => handleToggleFood(food.foodId)}
                          trailing={busyFoodId === food.foodId ? <ActivityIndicator size="small" color={NU.faint} />
                            : food.isMine ? <ItemMenuButton accessibilityLabel={t('library.itemMenu')} onPress={() => setFoodMenuTarget(food)} /> : undefined}
                        />
                      </View>
                    ))}
                    {myFoodsCursor && foodsFilter !== 'favorites' ? (
                      <Pressable onPress={loadMoreMyFoods} disabled={myFoodsLoadingMore} style={{ paddingVertical: 14, alignItems: 'center' }}>
                        {myFoodsLoadingMore ? <ActivityIndicator color={NU.blueHi} /> : (
                          <Text style={{ fontFamily: 'Archivo_600SemiBold', fontSize: 13, color: NU.blueHi }}>{t('foodSearch.loadMore')}</Text>
                        )}
                      </Pressable>
                    ) : null}
                  </View>
                )}
              </>
            )}
          </ScrollView>
        ) : tab === 'recipes' ? (
          <ScrollView contentContainerStyle={{ paddingHorizontal: 24, paddingTop: 16, paddingBottom: 32 }} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 14 }}>
              <View style={{ flex: 1 }}><LibrarySearchField value={recipesSearch} onChangeText={setRecipesSearch} placeholder={t('foodSearch.placeholder')} /></View>
              <NuIconButton icon="plus" accessibilityLabel={t('home.quickAccess.recipe')} onPress={() => { onClose(); onCreateRecipe(); }} />
            </View>
            {/* Etapa 9 (P0-3) — "Meus" removido desta aba: toda receita já é
                inerentemente do próprio usuário (não existe receita de
                catálogo), então "Tudo" e "Meus" sempre mostravam a mesma
                lista — o pill era um no-op que só confundia. */}
            <View style={{ flexDirection: 'row', gap: 6, marginBottom: 16 }}>
              <NuSelectPill on={recipesFilter === 'all'} onPress={() => setRecipesFilter('all')}>{t('library.filterAll')}</NuSelectPill>
              <NuSelectPill on={recipesFilter === 'favorites'} onPress={() => setRecipesFilter('favorites')}>{t('library.filterFavorites')}</NuSelectPill>
            </View>

            {recipesSourceLoading ? (
              <View style={{ paddingTop: 30, alignItems: 'center' }}><ActivityIndicator color={NU.blueHi} /></View>
            ) : recipesSourceError ? (
              <NutritionErrorState title={t('library.loadError')} retryLabel={t('foodSearch.retry')} onRetry={() => { setMyRecipesLoaded(false); setFavRecipesError(false); }} />
            ) : (
              <>
                {recipesPartialError ? (
                  <Pressable onPress={() => { setMyRecipesLoaded(false); setFavRecipesError(false); }}
                    accessibilityRole="button" accessibilityLabel={`${t('library.partialLoadError')} ${t('foodSearch.retry')}`}
                    style={{ flexDirection: 'row', alignItems: 'center', gap: 8, borderRadius: 10, backgroundColor: 'rgba(255,180,84,0.12)', padding: 10, marginBottom: 14 }}>
                    <Icon name="alert-triangle" size={14} color={NU.warn} />
                    <Text style={{ flex: 1, fontFamily: 'Archivo_400Regular', fontSize: 12, color: NU.warn }}>{t('library.partialLoadError')}</Text>
                    <Text style={{ fontFamily: 'Archivo_600SemiBold', fontSize: 12, color: NU.warn }}>{t('foodSearch.retry')}</Text>
                  </Pressable>
                ) : null}
                {visibleRecipes.length === 0 ? (
                  <EmptyNutritionState icon={recipesEmptyCopy.icon} title={recipesEmptyCopy.title} body={recipesEmptyCopy.body} />
                ) : (
                  <View style={{ gap: 18 }}>
                    {visibleRecipes.map((recipe: LibraryRecipeItem, index: number) => (
                      <View key={recipe.recipeId} style={index ? { borderTopWidth: 1, borderTopColor: NU.hairline, paddingTop: 18 } : undefined}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                          <Text style={{ fontFamily: 'Archivo_600SemiBold', fontSize: 15, color: NU.white, flex: 1 }} numberOfLines={1}>{recipe.name || t('favoriteItems.unavailableName')}</Text>
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
                            <Pressable
                              onPress={() => handleToggleRecipe(recipe.recipeId)} accessibilityRole="button" hitSlop={8}
                              accessibilityLabel={recipe.isFavorite ? t('favorites.remove') : t('favorites.add')}
                              accessibilityState={{ selected: recipe.isFavorite }}
                            >
                              <Icon name="heart" filled={recipe.isFavorite} size={18} color={recipe.isFavorite ? NU.white : NU.faint} />
                            </Pressable>
                            {busyRecipeId === recipe.recipeId ? <ActivityIndicator size="small" color={NU.faint} />
                              : <ItemMenuButton accessibilityLabel={t('library.itemMenu')} onPress={() => setRecipeMenuTarget(recipe)} />}
                          </View>
                        </View>
                        {/* Etapa 9 (P2-14) — só o total na lista; "por 100 g" é
                            informação de detalhe/edição, não de navegação/busca. */}
                        {recipe.breakdown ? (
                          <Text style={{ fontFamily: 'Archivo_400Regular', fontSize: 13, color: NU.secondary, marginTop: 6 }}>
                            {Math.round(recipe.breakdown.total.kcal)} {t('units.kcal')} · P {recipe.breakdown.total.proteinG.toFixed(1)}{t('units.gramsShort')} ·
                            {' '}C {recipe.breakdown.total.carbsG.toFixed(1)}{t('units.gramsShort')} · G {recipe.breakdown.total.fatG.toFixed(1)}{t('units.gramsShort')}
                          </Text>
                        ) : (
                          <Text style={{ fontFamily: 'Archivo_400Regular', fontSize: 13, color: NU.faint, marginTop: 6 }}>{t('favoriteItems.unavailable')}</Text>
                        )}
                      </View>
                    ))}
                    {myRecipesCursor && recipesFilter !== 'favorites' ? (
                      <Pressable onPress={loadMoreMyRecipes} disabled={myRecipesLoadingMore} style={{ paddingVertical: 14, alignItems: 'center' }}>
                        {myRecipesLoadingMore ? <ActivityIndicator color={NU.blueHi} /> : (
                          <Text style={{ fontFamily: 'Archivo_600SemiBold', fontSize: 13, color: NU.blueHi }}>{t('foodSearch.loadMore')}</Text>
                        )}
                      </Pressable>
                    ) : null}
                  </View>
                )}
              </>
            )}
          </ScrollView>
        ) : (
          <ScrollView contentContainerStyle={{ paddingHorizontal: 24, paddingTop: 16, paddingBottom: 32 }} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
            <View style={{ marginBottom: 16 }}>
              <LibrarySearchField value={mealsSearch} onChangeText={setMealsSearch} placeholder={t('foodSearch.placeholder')} />
            </View>

            {mealFavoritesLoading ? (
              <View style={{ paddingTop: 30, alignItems: 'center' }}><ActivityIndicator color={NU.blueHi} /></View>
            ) : visibleMeals.length === 0 ? (
              <EmptyNutritionState icon={mealsEmptyCopy.icon} title={mealsEmptyCopy.title} body={mealsEmptyCopy.body} />
            ) : (
              visibleMeals.map((favorite, index) => (
                <View key={favorite.id} style={[{ paddingVertical: 20 }, index ? { borderTopWidth: 1, borderTopColor: NU.hairline } : null]}>
                  <NuCap>{t(`mealSlots.${favorite.slot}`)}</NuCap>
                  <Text style={{ fontFamily: 'Archivo_400Regular', fontSize: 13, color: NU.faint, marginTop: 8 }}>
                    {favorite.foods.map((food) => food.name).join(', ')}
                  </Text>
                  <Text style={{ fontFamily: 'Archivo_400Regular', fontSize: 13, color: NU.secondary, marginTop: 5 }}>
                    {Math.round(favorite.totals.kcal)} {t('units.kcal')} · P {Math.round(favorite.totals.proteinG)}{t('units.gramsShort')} ·
                    {' '}C {Math.round(favorite.totals.carbsG)}{t('units.gramsShort')} · G {Math.round(favorite.totals.fatG)}{t('units.gramsShort')}
                  </Text>
                  <View style={{ marginTop: 10 }}>
                    {favorite.foods.map((food, foodIndex) => (
                      <View key={`${food.name}-${foodIndex}`} style={{ borderTopWidth: 1, borderTopColor: NU.hairline }}>
                        <FoodRow name={`${food.name}${food.catalogBinding?.brandName ? ` (${food.catalogBinding.brandName})` : ''} — ${food.quantity} ${food.unit}`} raw kcal={planItemKcal(food)} />
                      </View>
                    ))}
                  </View>
                  <View style={{ flexDirection: 'row', gap: 8, marginTop: 16 }}>
                    <View style={{ flex: 1 }}>
                      <NuButton ghost onPress={() => { onClose(); onUseMealFavorite(favorite); }} disabled={usingMealFavoriteId === favorite.id}>
                        {usingMealFavoriteId === favorite.id ? <ActivityIndicator size="small" color={NU.white} /> : t('favorites.use')}
                      </NuButton>
                    </View>
                    <NuIconButton icon="trash" accessibilityLabel={t('favorites.remove')} onPress={() => onRemoveMealFavorite(favorite.id)} />
                  </View>
                  {removingMealFavoriteId === favorite.id ? <ActivityIndicator size="small" color={NU.faint} style={{ marginTop: 8 }} /> : null}
                </View>
              ))
            )}
          </ScrollView>
        )}
        <NuToast toast={toast} />
      </NuSheetHeaderModal>

      {visible ? (
        <>
          <CreateCustomFoodScreen
            visible={foodForm != null}
            editingFood={foodForm?.mode === 'edit' ? foodForm.food : undefined}
            onClose={() => setFoodForm(null)}
            onCreated={(food) => {
              const wasEditing = foodForm?.mode === 'edit';
              setFoodForm(null);
              if (wasEditing) {
                setMyFoods((prev) => prev.map((item) => (item.id === food.id ? { ...item, name: food.name, nutritionPer100g: food.nutritionPer100g } : item)));
              } else {
                setMyFoods((prev) => [food, ...prev]);
              }
            }}
          />

          {/* Etapa 6 — discreet item menu. A plain `NuPanel` overlay (never a
              second native Modal), same chrome every other Nutrição action
              sheet already uses. */}
          <NuPanel visible={foodMenuTarget != null || recipeMenuTarget != null} onClose={closeItemMenus}>
            {foodMenuTarget ? (
              <View>
                <Pressable onPress={() => { void openEditFood(foodMenuTarget); }} accessibilityRole="button" style={{ paddingVertical: 16 }}>
                  <Text style={{ fontFamily: 'Archivo_600SemiBold', fontSize: 15, color: NU.white }}>{t('library.edit')}</Text>
                </Pressable>
                <NuHairline />
                <Pressable onPress={() => confirmDeleteFood(foodMenuTarget)} accessibilityRole="button" style={{ paddingVertical: 16 }}>
                  <Text style={{ fontFamily: 'Archivo_600SemiBold', fontSize: 15, color: NU.danger }}>{t('library.delete')}</Text>
                </Pressable>
              </View>
            ) : recipeMenuTarget ? (
              <View>
                <Pressable onPress={() => { void openEditRecipe(recipeMenuTarget); }} accessibilityRole="button" style={{ paddingVertical: 16 }}>
                  <Text style={{ fontFamily: 'Archivo_600SemiBold', fontSize: 15, color: NU.white }}>{t('library.edit')}</Text>
                </Pressable>
                <NuHairline />
                <Pressable onPress={() => confirmDeleteRecipe(recipeMenuTarget)} accessibilityRole="button" style={{ paddingVertical: 16 }}>
                  <Text style={{ fontFamily: 'Archivo_600SemiBold', fontSize: 15, color: NU.danger }}>{t('library.delete')}</Text>
                </Pressable>
              </View>
            ) : null}
          </NuPanel>

          {/* Etapa 6 — "bloquear a exclusão de alimentos utilizados em
              receitas, identificando as receitas dependentes e permitindo
              acessá-las para edição." Each listed recipe is tappable. */}
          <NuPanel visible={blockedDelete != null} onClose={() => setBlockedDelete(null)}>
            {blockedDelete ? (
              <View>
                <Text style={{ fontFamily: 'Archivo_700Bold', fontSize: 17, color: NU.white }}>{t('library.deleteBlockedTitle')}</Text>
                <Text style={{ fontFamily: 'Archivo_400Regular', fontSize: 13, lineHeight: 18, color: NU.secondary, marginTop: 8 }}>
                  {t('library.deleteBlockedBody', { count: blockedDelete.recipes.length })}
                </Text>
                <View style={{ marginTop: 16 }}>
                  {blockedDelete.recipes.map((recipe, index) => (
                    <View key={recipe.id} style={index ? { borderTopWidth: 1, borderTopColor: NU.hairline } : undefined}>
                      <Pressable onPress={() => { void openBlockedRecipe(recipe); }} accessibilityRole="button"
                        style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 14 }}>
                        <Text style={{ fontFamily: 'Archivo_600SemiBold', fontSize: 14.5, color: NU.white, flex: 1 }} numberOfLines={1}>{recipe.name}</Text>
                        <Text style={{ fontFamily: 'Archivo_400Regular', fontSize: 12.5, color: NU.blueHi }}>{t('library.deleteBlockedOpenRecipe')}</Text>
                      </Pressable>
                    </View>
                  ))}
                </View>
                <NuButton ghost onPress={() => setBlockedDelete(null)} style={{ marginTop: 20 }}>{t('library.close')}</NuButton>
              </View>
            ) : null}
          </NuPanel>
        </>
      ) : null}
    </>
  );
}

/**
 * The exact Modal/SafeAreaView/NuSheetHeader shell `NutritionFoodFavoritesScreen`/
 * `NutritionFavoritesScreen` each repeated independently — factored out here
 * since this screen is now the only caller, not duplicated a third time.
 */
function NuSheetHeaderModal({ visible, onClose, title, children }: { visible: boolean; onClose: () => void; title: string; children: React.ReactNode }) {
  const insets = useSafeAreaInsets();
  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose} presentationStyle="pageSheet">
      <View style={{ flex: 1, backgroundColor: NU.bg }}>
        <View style={{ flex: 1, paddingTop: insets.top, paddingBottom: insets.bottom }}>
          <NuSheetHeader title={title} onBack={onClose} />
          {children}
        </View>
      </View>
    </Modal>
  );
}
