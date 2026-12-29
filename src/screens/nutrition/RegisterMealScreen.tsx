import { diaryItemQuantity, diaryItemUnit, planSnapshotNutrition } from '../../nutrition/diary/snapshot';
import React, { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator, Alert, InputAccessoryView, Keyboard, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, Text, TextInput, View,
} from 'react-native';
import { useTranslation } from 'react-i18next';
import type { Timestamp } from 'firebase/firestore';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Icon } from '../../components/ui/Icon';
import { FoodRow } from '../../components/nutrition/FoodRow';
import { NU, NuButton, NuCap, NuHairline, NuPanel, NuSelectPill, NuStepper } from '../../components/nutrition/NuKit';
import { useAuth } from '../../state/AuthContext';
import { loadNutritionRecipe } from '../../services/nutritionRecipes';
import { nutrientsForGrams } from '../../nutrition/catalog/math';
import { resolveDefaultServingUnit, servingGrams, servingUnitSuffix } from '../../nutrition/catalog/servings';
import { emptyTotals, foodPickOriginToDiarySource, isPositiveGrams } from '../../nutrition/ui/diaryModel';
import { trackNutritionEvent } from '../../nutrition/analytics';
import { formatFoodDisplayName } from '../../nutrition/ui/formatFoodDisplayName';
import type { FoodLogSuggestion } from '../../nutrition/foodLog/recent';
import { BarcodeScannerModal } from './BarcodeScannerModal';
import { CreateCustomFoodScreen } from './CreateCustomFoodScreen';
import { FoodSearchScreen, type NutritionFoodPick } from './FoodSearchScreen';
import { RecipeQuantityModal } from './RecipeQuantityModal';
import {
  NUTRITION_MEAL_SLOTS, type FoodLogEntry, type FoodLogServingUnit, type FoodLogSourceType,
  type NutritionFoodNutritionValues, type NutritionFoodSourceType, type NutritionLoggedFoodItem, type NutritionLoggedFoodSource,
  type NutritionMealSlot, type NutritionPlanFoodItem, type NutritionRecipe,
} from '../../types/nutrition';
import type { NutritionDailyLogDoc } from '../../services/nutritionDiary';

interface FoodPick {
  foodId: string;
  name: string;
  origin: 'food_log' | 'custom' | 'catalog';
  nutritionPer100g: NutritionFoodNutritionValues;
  sourceType?: FoodLogSourceType | NutritionFoodSourceType;
  /** Fase C6 ("serving units") — absent for custom foods/anything with no confidently-sourced natural unit; grams stays the only input then. */
  servings?: FoodLogServingUnit[];
  defaultServingId?: string | null;
}

type GramsStep = { mode: 'add'; food: FoodPick } | { mode: 'edit'; item: NutritionLoggedFoodItem };

/**
 * ONE screen for "Nutrição → registrar refeição manualmente" (round brief
 * part 3): meal-slot dropdown, a live-updating totals summary for whatever
 * slot is selected, a search embedded via `FoodSearchScreen`'s own
 * `presentation="inline"` (etapa 4 — same shared search/selection the
 * Diary's "+" uses, no second implementation), and the slot's
 * already-logged items — all on one surface, no wizard steps.
 *
 * Every mutation (add/edit/remove) is delegated to `NutritionShell`, which
 * calls the EXISTING `addDiaryFood`/`updateDiaryEntryGrams`/
 * `removeDiaryEntry` (same functions the per-slot Diary "+" already uses —
 * no second diary-write path). `day` is the live `todayDiary` subscription
 * already running in `NutritionShell` for Home's own summary, so every
 * write reflects back here immediately without this screen holding any
 * client-side copy of the meal's items/totals — nothing to go stale.
 *
 * `addDiaryFood` -> `replaceMealItemsOnMeal` always defaults
 * `followedRecommendedOptionId` to `null` for a manual add, so
 * `recommendedPlan != actualIntake` holds with no extra logic here.
 */
export function RegisterMealScreen({
  visible, day, dayPending, dayError, onRetryDay, initialSlot, referenceItems, mealSlots, onClose, onAddFood, onEditGrams, onRemove,
  favoriteFoodIds, recentFoodIds, foodLogSuggestions, favoriteRecipeIds, onToggleFavoriteFood, onToggleFavoriteRecipe,
}: {
  visible: boolean;
  day: NutritionDailyLogDoc | null;
  /**
   * `true` while `day` is `null` only because today's diary hasn't resolved
   * yet for the current identity — NOT because the slot is confirmed empty.
   * Distinguishes the two so this screen never claims "no foods yet" for a
   * slot it simply hasn't heard from yet
   * (`docs/audits/visual-integrity-foundation-hardening.md` §2, Etapa 2.2).
   * Mutually exclusive with `dayError` — exactly one of `dayPending`/
   * `dayError` is set while `day` hasn't resolved, never both, mirroring
   * `TodayDiarySource`'s own `'pending' | 'error' | 'resolved'` tri-state
   * (Etapa 2.3 — previously `dayPending` alone covered both pending AND a
   * terminally-failed subscription, so a definitive error showed an
   * indefinitely-"loading" line with no recovery).
   */
  dayPending?: boolean;
  /** `true` once today's diary subscription has failed with no resolved value yet — renders a retry affordance instead of an indefinite loading line. */
  dayError?: boolean;
  /** Creates a fresh subscription for today's diary. Present only alongside `dayError`. */
  onRetryDay?: () => void;
  /** Pre-selects the meal slot when opened from a recommended option/alternative/favorite ("Registrar esta opção"). */
  initialSlot?: NutritionMealSlot | null;
  /** The recommended option's items, shown read-only — diet-quality-v3: never persisted as-is, only a reference while the user adds the real catalog foods they ate. */
  referenceItems?: readonly NutritionPlanFoodItem[] | null;
  /** The slots the user actually picked in the questionnaire (`NutritionProfile.mealSlots`) — only these render as chips, never the full `NUTRITION_MEAL_SLOTS` set. Falls back to `NUTRITION_MEAL_SLOTS` only if this arrives empty (profile not loaded yet), so the picker is never blank. */
  mealSlots: readonly NutritionMealSlot[];
  onClose: () => void;
  onAddFood: (slot: NutritionMealSlot, source: NutritionLoggedFoodSource, foodId: string, grams: number, loggedUnit?: string | null) => Promise<void>;
  onEditGrams: (slot: NutritionMealSlot, item: NutritionLoggedFoodItem, grams: number) => Promise<void>;
  onRemove: (slot: NutritionMealSlot, itemId: string) => Promise<void>;
  favoriteFoodIds?: readonly string[];
  recentFoodIds?: readonly string[];
  /** Etapa 8 — "priorizar alimentos recentes e frequentemente consumidos quando a busca estiver vazia"; forwarded straight to the shared `FoodSearchScreen`. */
  foodLogSuggestions?: readonly FoodLogSuggestion[];
  favoriteRecipeIds?: readonly string[];
  onToggleFavoriteFood?: (foodId: string) => void;
  onToggleFavoriteRecipe?: (recipeId: string) => void;
}) {
  const { t } = useTranslation('nutrition');
  const { t: tCommon } = useTranslation('common');
  const { user } = useAuth();
  // Plain `useSafeAreaInsets()` + explicit padding, deliberately not
  // `<SafeAreaView>` — this screen mounts fresh every time it opens, and the
  // native `<SafeAreaView>` host component performs its own native-side
  // inset measurement on every MOUNT, independent of the already-warm root
  // `SafeAreaProvider`, which could paint one frame with stale/zero insets.
  const insets = useSafeAreaInsets();

  const slots = mealSlots.length > 0 ? mealSlots : NUTRITION_MEAL_SLOTS;
  const [slot, setSlot] = useState<NutritionMealSlot>(initialSlot ?? slots[0]);

  const [gramsStep, setGramsStep] = useState<GramsStep | null>(null);
  const [gramsText, setGramsText] = useState('100');
  const gramsInputRef = useRef<TextInput>(null);
  /** Fase C6 — which natural unit (if any) is driving `gramsText`; `null` means manual/plain grams. Selecting a unit recomputes `gramsText`, but it stays a normal editable number afterward. */
  const [selectedServingId, setSelectedServingId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** Etapa 10 — the single item currently being removed, if any; drives the per-row loading indicator and blocks a second concurrent removal request for the same item (the service layer, `removeDiaryEntry`, also protects against this independently — this is purely the visual/interaction half). */
  const [removingItemId, setRemovingItemId] = useState<string | null>(null);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [creatingFood, setCreatingFood] = useState(false);
  // Etapa 4 — recipe quantity (grams or portions), same `RecipeQuantityModal`
  // the Diary's own "+" already uses, never a second recipe-quantity UI.
  const [recipeQuantityPick, setRecipeQuantityPick] = useState<NutritionFoodPick | null>(null);
  const [recipeQuantityRecipe, setRecipeQuantityRecipe] = useState<Pick<NutritionRecipe, 'ingredients' | 'finalWeightG' | 'servings'> | null>(null);

  useEffect(() => {
    if (!visible) {
      setSlot(slots[0]);
      setGramsStep(null); setBusy(false); setSelectedServingId(null);
      setScannerOpen(false); setCreatingFood(false);
      setRecipeQuantityPick(null); setRecipeQuantityRecipe(null); setRemovingItemId(null);
      return;
    }
    setSlot(initialSlot ?? slots[0]);
  }, [visible, initialSlot, slots]);

  const meal = day?.meals.find((item) => item.slot === slot);
  const items = meal?.items ?? [];
  const totals = meal?.totals ?? emptyTotals();
  const showReference = !!referenceItems && referenceItems.length > 0 && slot === initialSlot;

  const gramsValue = Number(gramsText.replace(',', '.'));
  const editingSnapshot = gramsStep?.mode === 'edit' && gramsStep.item.source === 'plan_snapshot' ? gramsStep.item : null;
  /** Fase C6 — only units with a confident gram basis are selectable; absent/ml-only units never appear here (grams stays the only input for them). */
  const servableUnits = gramsStep?.mode === 'add' ? (gramsStep.food.servings ?? []).filter((unit) => servingGrams(unit) != null) : [];
  const selectedUnit = selectedServingId ? servableUnits.find((unit) => unit.id === selectedServingId) ?? null : null;
  // 'edit' never offers a unit picker (`servableUnits` is empty there), so `diaryItemUnit` of the
  // item being edited already is the right answer; 'add' follows whichever pill is selected right
  // now — "g" only when none is (the `registerMeal.unitGrams` pill, i.e. `selectedUnit === null`).
  const quantityUnit = gramsStep?.mode === 'edit' ? diaryItemUnit(gramsStep.item) : selectedUnit ? servingUnitSuffix(selectedUnit) : 'g';
  const quantityWithinBounds = isPositiveGrams(gramsValue) && (!editingSnapshot || gramsValue <= 5000);
  const stepNutritionPer100g = gramsStep?.mode === 'add' ? gramsStep.food.nutritionPer100g
    : gramsStep?.mode === 'edit' && gramsStep.item.source !== 'plan_snapshot' ? { kcal: gramsStep.item.snapshot.kcal / (gramsStep.item.grams / 100),
      proteinG: gramsStep.item.snapshot.proteinG / (gramsStep.item.grams / 100),
      carbsG: gramsStep.item.snapshot.carbsG / (gramsStep.item.grams / 100),
      fatG: gramsStep.item.snapshot.fatG / (gramsStep.item.grams / 100),
      fiberG: gramsStep.item.snapshot.fiberG == null ? null : gramsStep.item.snapshot.fiberG / (gramsStep.item.grams / 100) } : null;
  const preview = (() => {
    if (!quantityWithinBounds) return null;
    try { return editingSnapshot ? planSnapshotNutrition(editingSnapshot.base, gramsValue)
      : stepNutritionPer100g ? nutrientsForGrams(stepNutritionPer100g, gramsValue) : null; } catch { return null; }
  })();
  const gramsValid = quantityWithinBounds && (!editingSnapshot || preview !== null);
  const selectServingUnit = (unit: FoodLogServingUnit | null) => {
    setSelectedServingId(unit?.id ?? null);
    if (unit) { const grams = servingGrams(unit); if (grams != null) setGramsText(String(grams)); }
  };

  const openAddGrams = (food: FoodPick) => {
    Keyboard.dismiss();
    trackNutritionEvent({ name: 'nutrition_catalog_item_selected',
      properties: { catalogMode: 'logging', origin: food.origin, ...(food.sourceType ? { source: food.sourceType } : {}) } });
    // Fase C6 — defaults to the food's natural unit when it has one; `gramsText` is always a plain editable number either way.
    const defaultUnit = resolveDefaultServingUnit(food.servings, food.defaultServingId);
    const defaultGrams = defaultUnit ? servingGrams(defaultUnit) : null;
    setGramsStep({ mode: 'add', food });
    setSelectedServingId(defaultUnit?.id ?? null);
    setGramsText(defaultGrams != null ? String(defaultGrams) : '100');
  };

  /** Barcode scan already resolved AND materialized this entry server-side (`resolveFoodByBarcode`) — opens the SAME grams/serving-unit confirmation step a text-search selection would, never a second confirmation UI. */
  const handleBarcodeResolved = (entry: FoodLogEntry<Timestamp>) => {
    setScannerOpen(false);
    openAddGrams({
      foodId: entry.id, name: entry.name, origin: 'food_log', nutritionPer100g: entry.nutritionPer100g,
      sourceType: entry.source.type, servings: entry.servings, defaultServingId: entry.defaultServingId,
    });
  };

  const openEditGrams = (item: NutritionLoggedFoodItem) => {
    setGramsStep({ mode: 'edit', item }); setSelectedServingId(null); setGramsText(String(diaryItemQuantity(item)));
  };

  /**
   * Etapa 4 — a recipe picked from the shared `FoodSearchScreen` opens the
   * SAME `RecipeQuantityModal` (grams or, when the recipe has `servings`,
   * by portion) the Diary's own "+" already uses, instead of the plain
   * grams-only step above. `recipe` is fetched once here because
   * `NutritionFoodPick` only carries the resolved `nutritionPer100g`, never
   * the ingredients/finalWeightG/servings `RecipeQuantityModal` needs for
   * portion math.
   */
  const openRecipeQuantity = (food: NutritionFoodPick) => {
    Keyboard.dismiss();
    trackNutritionEvent({ name: 'nutrition_catalog_item_selected', properties: { catalogMode: 'logging', origin: 'recipe' } });
    setRecipeQuantityPick(food);
    setRecipeQuantityRecipe(null);
    if (user) void loadNutritionRecipe(user.uid, food.foodId).then(setRecipeQuantityRecipe);
  };

  const confirmGrams = async () => {
    if (!gramsStep || !gramsValid || busy) return;
    Keyboard.dismiss();
    setBusy(true);
    try {
      if (gramsStep.mode === 'add') {
        await onAddFood(slot, foodPickOriginToDiarySource(gramsStep.food.origin), gramsStep.food.foodId, gramsValue, selectedUnit ? servingUnitSuffix(selectedUnit) : null);
      } else {
        await onEditGrams(slot, gramsStep.item, gramsValue);
      }
      setGramsStep(null);
    } catch {
      Alert.alert(t('diary.operationFailed'));
    } finally {
      setBusy(false);
    }
  };

  const confirmRecipeQuantity = async (grams: number) => {
    if (!recipeQuantityPick || busy) return;
    Keyboard.dismiss();
    setBusy(true);
    try {
      await onAddFood(slot, 'recipe', recipeQuantityPick.foodId, grams);
      trackNutritionEvent({ name: 'nutrition_diary_item_added', properties: { mealSlot: slot, operation: 'recipe' } });
      setRecipeQuantityPick(null);
      setRecipeQuantityRecipe(null);
    } catch {
      Alert.alert(t('diary.operationFailed'));
    } finally {
      setBusy(false);
    }
  };

  const confirmRemove = (item: NutritionLoggedFoodItem) => {
    if (removingItemId === item.id) return; // already pending — see `onPress` below, same guard rationale as `NutritionDiaryScreen`'s own confirm callback
    Alert.alert(t('diary.removeConfirm'), undefined, [
      { text: t('diary.cancel'), style: 'cancel' },
      {
        text: t('diary.remove'), style: 'destructive', onPress: () => {
          setRemovingItemId(item.id);
          void onRemove(slot, item.id)
            .catch(() => Alert.alert(t('diary.operationFailed')))
            .finally(() => setRemovingItemId((current) => (current === item.id ? null : current)));
        },
      },
    ]);
  };

  const totalChips: [string, string, string][] = [
    ['kcal', String(Math.round(totals.kcal)), t('units.kcal')],
    ['proteinG', totals.proteinG.toFixed(1), t('home.summary.protein')],
    ['carbsG', totals.carbsG.toFixed(1), t('home.summary.carbs')],
    ['fatG', totals.fatG.toFixed(1), t('home.summary.fat')],
    ['fiberG', totals.fiberG.toFixed(1), t('home.summary.fiber')],
  ];

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose} presentationStyle="pageSheet">
      <View style={{ flex: 1, backgroundColor: NU.bg }}>
        <View style={{ flex: 1, paddingTop: insets.top, paddingBottom: insets.bottom }}>
          <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 22, paddingTop: 16, paddingBottom: 2 }}>
              <Text style={{ fontFamily: 'Archivo_700Bold', fontSize: 19, letterSpacing: -0.3, color: NU.white }}>{t('registerMeal.title')}</Text>
              <Pressable
                accessibilityRole="button" accessibilityLabel={t('profile.actions.cancel')} onPress={onClose}
                style={{ width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center', backgroundColor: NU.surfaceSubtleStrong }}
              >
                <Icon name="x" size={17} color={NU.secondary} />
              </Pressable>
            </View>

            <View style={{ paddingHorizontal: 22, marginTop: 18 }}>
              <NuCap style={{ marginBottom: 10 }}>{t('registerMeal.selectSlot')}</NuCap>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
                {slots.map((option) => (
                  <NuSelectPill key={option} on={slot === option} onPress={() => setSlot(option)}>
                    {t(`mealSlots.${option}`)}
                  </NuSelectPill>
                ))}
              </ScrollView>
            </View>

            <View style={{ paddingHorizontal: 22, marginTop: 18 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', borderRadius: 14, borderWidth: 1,
                borderColor: NU.hairline, backgroundColor: NU.surfaceSubtle, paddingVertical: 13 }}>
                {totalChips.map(([key, value, label], index) => (
                  <React.Fragment key={key}>
                    {index > 0 ? <View style={{ width: 1, alignSelf: 'stretch', marginVertical: 3, backgroundColor: NU.hairline }} /> : null}
                    <View style={{ flex: 1, alignItems: 'center', paddingHorizontal: 2 }}>
                      <Text numberOfLines={1} adjustsFontSizeToFit style={{ fontFamily: 'Archivo_700Bold', fontSize: 15.5, color: NU.white }}>
                        {value}
                      </Text>
                      <Text numberOfLines={1} style={{ fontFamily: 'JetBrainsMono_400Regular', fontSize: 8.5, letterSpacing: 0.4, color: NU.faint, marginTop: 3 }}>
                        {label.toUpperCase()}
                      </Text>
                    </View>
                  </React.Fragment>
                ))}
              </View>
            </View>

            <ScrollView style={{ flex: 1 }} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" contentContainerStyle={{ paddingHorizontal: 22, paddingTop: 20, paddingBottom: 40, gap: 10 }}>
              {showReference ? (
                <View style={{ padding: 14, borderRadius: 12, backgroundColor: NU.surfaceSubtle, gap: 8 }}>
                  <NuCap>{t('registerMeal.referenceTitle')}</NuCap>
                  {referenceItems!.map((food, index) => (
                    <Text key={`${food.name}-${index}`} style={{ fontFamily: 'Archivo_400Regular', fontSize: 13, color: NU.faint }}>
                      {`${food.name} — ${food.quantity} ${food.unit}`}
                    </Text>
                  ))}
                </View>
              ) : null}

              {/* Etapa 4 — shared search/selection with the Diary's "+" (`FoodSearchScreen`
                  `presentation="inline"`): same catalog, custom foods AND recipes, same
                  favorites, same empty-state "criar alimento" CTA. Rendered as a plain
                  `View` here (never a second native `Modal`) — quantity confirmation
                  (`gramsStep`'s `NuPanel` below, `RecipeQuantityModal`) stays a sibling
                  overlay inside this screen's own single `Modal`, exactly like today. */}
              <FoodSearchScreen
                visible={visible}
                presentation="inline"
                variant="nutrition"
                catalog="logging"
                includeRecipes
                favoriteFoodIds={favoriteFoodIds}
                recentFoodIds={recentFoodIds}
                foodLogSuggestions={foodLogSuggestions}
                favoriteRecipeIds={favoriteRecipeIds}
                onToggleFavoriteFood={onToggleFavoriteFood}
                onToggleFavoriteRecipe={onToggleFavoriteRecipe}
                onRequestCreateFood={() => setCreatingFood(true)}
                onClose={() => {}}
                onSelect={(food) => {
                  if (food.origin === 'recipe') { openRecipeQuantity(food); return; }
                  openAddGrams({ foodId: food.foodId, name: food.name, origin: food.origin,
                    nutritionPer100g: food.nutritionPer100g, sourceType: food.sourceType,
                    servings: food.servings, defaultServingId: food.defaultServingId });
                }}
                fieldAccessory={(
                  <Pressable
                    onPress={() => setScannerOpen(true)} accessibilityRole="button" accessibilityLabel={t('barcodeScan.scanButtonLabel')}
                    style={{ width: 50, height: 50, alignItems: 'center', justifyContent: 'center', borderRadius: 12,
                      backgroundColor: NU.surfaceSubtleStrong }}
                  >
                    <Icon name="barcode" size={18} color={NU.secondary} />
                  </Pressable>
                )}
              />

              <NuCap style={{ marginTop: 8 }}>{t('registerMeal.itemsTitle')}</NuCap>
              {items.length === 0 ? (
                dayError ? (
                  <Pressable onPress={onRetryDay} accessibilityRole="button" style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 2 }}>
                    <Text style={{ fontFamily: 'Archivo_400Regular', fontSize: 13, color: NU.faint }}>{t('registerMeal.noFoodsYet')}</Text>
                    <Text style={{ fontFamily: 'Archivo_600SemiBold', fontSize: 13, color: NU.secondary }}>{tCommon('actions.retry')}</Text>
                  </Pressable>
                ) : (
                  <Text style={{ fontFamily: 'Archivo_400Regular', fontSize: 13, color: NU.faint, paddingVertical: 2 }}>
                    {dayPending ? tCommon('status.loading') : t('registerMeal.noFoodsYet')}
                  </Text>
                )
              ) : (
                <View style={{ borderRadius: 14, borderWidth: 1, borderColor: NU.hairline, backgroundColor: NU.surfaceSubtle, paddingHorizontal: 14 }}>
                  {items.map((item, index) => (
                    <View key={item.id}>
                      {index > 0 ? <NuHairline /> : null}
                      <FoodRow
                        name={item.snapshot.name} raw={item.source === 'plan_snapshot'} grams={item.source === 'plan_snapshot' ? undefined : item.grams} kcal={item.snapshot.kcal}
                        servingLabel={item.source === 'plan_snapshot' ? `${item.quantity} ${item.unit}` : undefined}
                        trailing={(
                          <View style={{ flexDirection: 'row', gap: 14 }}>
                            <Pressable
                              onPress={() => openEditGrams(item)} disabled={removingItemId === item.id}
                              accessibilityRole="button" accessibilityLabel={t(item.source === 'plan_snapshot' ? 'diary.editQuantity' : 'diary.editGrams')}
                            >
                              <Icon name="more-vertical" size={16} color={NU.faint} />
                            </Pressable>
                            <Pressable
                              onPress={() => confirmRemove(item)} disabled={removingItemId === item.id}
                              accessibilityRole="button" accessibilityLabel={t('diary.remove')}
                            >
                              {removingItemId === item.id
                                ? <ActivityIndicator size="small" color={NU.faint} />
                                : <Icon name="trash" size={15} color={NU.faint} />}
                            </Pressable>
                          </View>
                        )}
                      />
                    </View>
                  ))}
                </View>
              )}
            </ScrollView>

            <View style={{ padding: 22, borderTopWidth: 1, borderTopColor: NU.hairline }}>
              <NuButton onPress={onClose}>{t('registerMeal.close')}</NuButton>
            </View>
          </KeyboardAvoidingView>
        </View>

        <NuPanel visible={gramsStep != null} avoidKeyboard onClose={() => {
          if (gramsInputRef.current?.isFocused()) Keyboard.dismiss();
          else setGramsStep(null);
        }}>
          {gramsStep ? (
            <ScrollView showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="never" keyboardDismissMode="on-drag" contentContainerStyle={{ gap: 18 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                <Text style={{ flex: 1, fontFamily: 'Archivo_700Bold', fontSize: 18, color: NU.white, lineHeight: 23 }}>
                  {formatFoodDisplayName(gramsStep.mode === 'add' ? gramsStep.food.name : gramsStep.item.snapshot.name)}
                </Text>
                {onToggleFavoriteFood ? (() => {
                  const stepFoodId = gramsStep.mode === 'add' ? gramsStep.food.foodId : gramsStep.item.foodId;
                  if (!stepFoodId) return null;
                  const stepFavorited = favoriteFoodIds?.includes(stepFoodId);
                  return (
                    <Pressable
                      onPress={() => onToggleFavoriteFood(stepFoodId)} accessibilityRole="button" hitSlop={8}
                      accessibilityLabel={stepFavorited ? t('favorites.remove') : t('favorites.add')}
                      accessibilityState={{ selected: Boolean(stepFavorited) }}
                    >
                      <Icon name="heart" filled={Boolean(stepFavorited)} size={20} color={stepFavorited ? NU.white : NU.faint} />
                    </Pressable>
                  );
                })() : null}
              </View>
              {servableUnits.length > 0 ? (
                <View style={{ gap: 10 }}>
                  <NuCap>{t('registerMeal.unitLabel')}</NuCap>
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                    <NuSelectPill on={selectedServingId === null} onPress={() => selectServingUnit(null)}>
                      {t('registerMeal.unitGrams')}
                    </NuSelectPill>
                    {servableUnits.map((unit) => (
                      <NuSelectPill key={unit.id} on={selectedServingId === unit.id} onPress={() => selectServingUnit(unit)}>
                        {unit.label}
                      </NuSelectPill>
                    ))}
                  </View>
                </View>
              ) : null}
              <NuStepper
                value={(
                  <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center' }}>
                    <TextInput
                      ref={gramsInputRef}
                      value={gramsText}
                      onChangeText={setGramsText}
                      keyboardType="decimal-pad"
                      returnKeyType="done"
                      submitBehavior="blurAndSubmit"
                      onSubmitEditing={Keyboard.dismiss}
                      inputAccessoryViewID={Platform.OS === 'ios' ? 'register-meal-quantity-done' : undefined}
                      accessibilityLabel={editingSnapshot ? `${t('diary.editQuantity')} (${quantityUnit})` : t('registerMeal.unitGrams')}
                      selectTextOnFocus
                      style={{ minWidth: 64, flexShrink: 1, paddingVertical: 6, paddingHorizontal: 2, fontFamily: 'Archivo_700Bold', fontSize: 24, color: NU.white, textAlign: 'center' }}
                    />
                    <Text style={{ fontFamily: 'Archivo_700Bold', fontSize: 24, color: NU.white }}> {quantityUnit}</Text>
                  </View>
                )}
                sub={preview ? `${Math.round(preview.kcal)} ${t('units.kcal')}` : null}
                onMinus={() => setGramsText(String(Math.max(0, Number(gramsText.replace(',', '.')) - (editingSnapshot?.unit === 'unidade' ? 0.5 : 10))))}
                onPlus={() => setGramsText(String(Number(gramsText.replace(',', '.')) + (editingSnapshot?.unit === 'unidade' ? 0.5 : 10)))}
                minusLabel={t('stepper.decrease')} plusLabel={t('stepper.increase')}
              />
              {preview ? (
                <Text style={{ fontFamily: 'Archivo_400Regular', fontSize: 12.5, color: NU.faint, textAlign: 'center' }}>
                  {`${Math.round(preview.kcal)} ${t('units.kcal')} · ${preview.proteinG.toFixed(1)} g ${t('registerMeal.proteinShort')}`}
                </Text>
              ) : null}
              <NuButton onPress={() => { void confirmGrams(); }} disabled={!gramsValid || busy}>
                {busy ? <ActivityIndicator color="#fff" /> : t('diary.save')}
              </NuButton>
            </ScrollView>
          ) : null}
        </NuPanel>
        {Platform.OS === 'ios' && gramsStep ? (
          <InputAccessoryView nativeID="register-meal-quantity-done">
            <View style={{ backgroundColor: NU.panel, alignItems: 'flex-end', paddingHorizontal: 20, paddingVertical: 10 }}>
              <Pressable onPress={Keyboard.dismiss} accessibilityRole="button" accessibilityLabel={tCommon('actions.done')} hitSlop={8}>
                <Icon name="check" size={24} color={NU.blueHi} />
              </Pressable>
            </View>
          </InputAccessoryView>
        ) : null}

        {/* Etapa 4 — same `RecipeQuantityModal` the Diary's "+" uses, as a plain
            sibling `NuPanel` (never a second native `Modal`); mutually exclusive
            with `gramsStep`'s panel above, so at most one is ever visible. */}
        <RecipeQuantityModal
          // Etapa 3.1 — remount per picked recipe, same fix/reason as the
          // Diary's own `RecipeQuantityModal`/`FoodQuantityModal` call sites
          // in `NutritionShell.tsx` (see their comments).
          key={recipeQuantityPick?.foodId ?? 'none'}
          visible={recipeQuantityPick != null}
          recipeName={recipeQuantityPick?.name ?? ''}
          recipe={recipeQuantityRecipe}
          saving={busy}
          onClose={() => { if (!busy) { setRecipeQuantityPick(null); setRecipeQuantityRecipe(null); } }}
          onConfirm={(grams) => { void confirmRecipeQuantity(grams); }}
        />
      </View>

      <BarcodeScannerModal
        visible={scannerOpen}
        onClose={() => setScannerOpen(false)}
        onResolved={handleBarcodeResolved}
        onNotFound={() => setCreatingFood(true)}
      />
      <CreateCustomFoodScreen
        visible={creatingFood}
        onClose={() => setCreatingFood(false)}
        onCreated={(food) => {
          setCreatingFood(false);
          trackNutritionEvent({ name: 'nutrition_custom_item_created_after_search', properties: { catalogMode: 'logging', afterZeroResults: true } });
          openAddGrams({ foodId: food.id, name: food.name, origin: 'custom', nutritionPer100g: food.nutritionPer100g });
        }}
      />
    </Modal>
  );
}
