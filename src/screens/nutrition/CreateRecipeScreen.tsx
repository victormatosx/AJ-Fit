import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator, InputAccessoryView, Keyboard, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View,
} from 'react-native';
import { useTranslation } from 'react-i18next';
import type { Timestamp } from 'firebase/firestore';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Icon } from '../../components/ui/Icon';
import { NU, NuButton, NuCap, NuPanel, NuSelectPill, NuStepper } from '../../components/nutrition/NuKit';
import { useAuth } from '../../state/AuthContext';
import { createNutritionRecipe, isRecipeChangedError, MAX_RECIPE_INGREDIENTS, updateNutritionRecipe } from '../../services/nutritionRecipes';
import { loadCatalogFood, loadCustomFood } from '../../services/nutritionFoods';
import { getAllCustomFoodsCached } from '../../services/nutritionOwnItemsCache';
import { loadFoodLogEntry } from '../../services/foodLogCatalog';
import { calculateRecipeBreakdown, nutrientsForGrams, type RecipeNutritionBreakdown } from '../../nutrition/catalog/math';
import { resolveDefaultServingUnit, servingGrams } from '../../nutrition/catalog/servings';
import { isPositiveGrams } from '../../nutrition/ui/diaryModel';
import type { NutritionCustomFood, NutritionRecipe } from '../../types/nutrition';
import { FoodSearchScreen, type NutritionFoodPick } from './FoodSearchScreen';
import { CreateCustomFoodScreen } from './CreateCustomFoodScreen';
import { formatFoodDisplayName } from '../../nutrition/ui/formatFoodDisplayName';
import { displayLineHeight } from '../../theme/tokens';

interface DraftIngredient extends NutritionFoodPick {
  grams: string;
  /** Etapa 7 — true when this ingredient's underlying food could not be resolved while prefilling an edit (e.g. a deprecated `flc_`/`nf_` catalog entry — a `custom_` ingredient can never hit this, since etapa 6 blocks deleting a food still referenced by a recipe). Zero nutrition contribution, excluded from the live breakdown and from saving until removed or replaced. */
  unavailable?: boolean;
}

/** Shared row of 5 macro chips (kcal/protein/carbs/fat/fiber) — used for both the recipe total and the per-100g summary, never duplicated markup. */
function MacroChipsRow({ chips }: { chips: [string, string, string][] }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', borderRadius: 14, borderWidth: 1,
      borderColor: NU.hairline, backgroundColor: NU.surfaceSubtle, paddingVertical: 14, marginTop: 14 }}>
      {chips.map(([key, value, label], index) => (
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
  );
}

/**
 * `08_frontend/screens.md` §9 — macros are always derived, never
 * user-editable. Etapa 7 — ingredient search/pick now reuses the SAME
 * `FoodSearchScreen` (`presentation="inline"`) `RegisterMealScreen` and the
 * Diary's own "+" already use, instead of a second, independently
 * duplicated search implementation — one fewer place to keep in sync, and
 * this screen inherits favorites/recents/pagination/create-food-on-the-fly
 * for free. The add-grams confirmation step stays its own `NuPanel`
 * (unchanged) — an ingredient is always specified in grams, never logged
 * to the diary, so there is no "recipe quantity" concept here.
 */
export function CreateRecipeScreen({
  visible, onClose, onCreated, favoriteFoodIds, recentFoodIds, onToggleFavoriteFood, editingRecipe,
}: {
  visible: boolean;
  onClose: () => void;
  onCreated: () => void;
  favoriteFoodIds?: readonly string[];
  recentFoodIds?: readonly string[];
  onToggleFavoriteFood?: (foodId: string) => void;
  /**
   * Etapa 6 — reuses this SAME screen/form/ingredient-search/validation
   * for editing a recipe instead of a second form. When present, every
   * ingredient's current display (name + nutritionPer100g) is resolved
   * once on open, and `handleSave` calls `updateNutritionRecipe` instead
   * of `createNutritionRecipe`. `updatedAt` (ajuste pontual #4, auditoria
   * 2026-12) is the freshly-read value `updateNutritionRecipeV1` uses as
   * its optimistic-concurrency guard — a delayed/stale save can never
   * silently overwrite an edit made after this screen was opened.
   *
   * Etapa 7 — `finalWeightG` is now part of this Pick: the field is
   * exposed in the UI (it was previously never read/shown here at all).
   */
  editingRecipe?: Pick<NutritionRecipe<Timestamp>, 'id' | 'name' | 'description' | 'ingredients' | 'servings' | 'finalWeightG' | 'updatedAt'> | null;
}) {
  const { t } = useTranslation('nutrition');
  const { t: tCommon } = useTranslation('common');
  const { user } = useAuth();
  const insets = useSafeAreaInsets();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [ingredients, setIngredients] = useState<DraftIngredient[]>([]);
  const [servingsText, setServingsText] = useState('');
  const [finalWeightText, setFinalWeightText] = useState('');
  const [focusedField, setFocusedField] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /**
   * Loaded once per open — passed to `FoodSearchScreen` as `localFoods` so
   * it never issues its OWN redundant read (etapa 7: "evitar consultas
   * redundantes ao Firebase"). Also reused by the editing-prefill
   * resolution below. Etapa 8 — pages through everything instead of
   * silently stopping at 200; etapa 9 — reuses the same session-level
   * cache `FoodSearchScreen` does (`getAllCustomFoodsCached`), so opening
   * this screen shortly after the unified picker (or vice-versa) never
   * re-pays the same full read.
   */
  const [customFoods, setCustomFoods] = useState<NutritionCustomFood<Timestamp>[]>([]);
  /** Etapa 7 — "no results" in the shared search now offers creating a custom food on the spot, same pattern `RegisterMealScreen` already uses. */
  const [creatingFood, setCreatingFood] = useState(false);

  /** Same add-grams confirmation step `RegisterMealScreen` uses — serving-unit pills, stepper, live kcal/protein preview, keyboard dismissal. */
  const [gramsStep, setGramsStep] = useState<NutritionFoodPick | null>(null);
  const [gramsText, setGramsText] = useState('100');
  const gramsInputRef = useRef<TextInput>(null);
  const [selectedServingId, setSelectedServingId] = useState<string | null>(null);

  const reset = () => {
    setName(''); setDescription(''); setIngredients([]); setServingsText(''); setFinalWeightText(''); setError(null);
    setGramsStep(null); setGramsText('100'); setSelectedServingId(null); setCreatingFood(false);
  };

  useEffect(() => {
    if (!visible) {
      // Etapa 3.1 — this used to reset only `gramsStep`/`gramsText`/
      // `selectedServingId`, leaving `name`/`description`/`ingredients`/
      // `servingsText`/`finalWeightText` behind whenever the sheet was
      // dismissed via the Android back button or iOS swipe (both fire
      // `onRequestClose`/hide `visible` directly, bypassing the X button's
      // own `reset()` call) — the next "Criar receita" open showed the
      // abandoned draft instead of a blank form
      // (`docs/audits/visual-integrity-global-adoption.md`, Etapa 3.1).
      // Calling the SAME `reset()` the X button already uses, instead of a
      // second, incomplete copy of it, so there's only one place that
      // needs to list every field.
      reset();
      return;
    }
    if (user) getAllCustomFoodsCached(user.uid).then(setCustomFoods).catch(() => setCustomFoods([]));
  }, [visible, user]);

  /**
   * Etapa 6 — pre-fills the form from `editingRecipe` once per opened
   * recipe (never re-runs on every render of the same one). Each
   * ingredient's CURRENT name/nutritionPer100g is resolved by the same
   * namespace dispatch `resolveRecipeFoodValues` uses elsewhere
   * (`custom_`/`flc_`/`nf_`) — never a stored/stale value — so editing
   * shows exactly what the live breakdown would compute.
   *
   * Etapa 7 — an ingredient whose food no longer resolves (`food == null`)
   * is marked `unavailable: true` instead of silently falling back to a
   * fake zero-nutrition food named after its raw id — see `DraftIngredient`.
   */
  useEffect(() => {
    if (!visible || !editingRecipe) return;
    setName(editingRecipe.name);
    setDescription(editingRecipe.description ?? '');
    setServingsText(editingRecipe.servings != null ? String(editingRecipe.servings) : '');
    setFinalWeightText(editingRecipe.finalWeightG != null ? String(editingRecipe.finalWeightG) : '');
    let cancelled = false;
    Promise.all(editingRecipe.ingredients.map(async (ingredient): Promise<DraftIngredient> => {
      const origin: NutritionFoodPick['origin'] = ingredient.foodId.startsWith('custom_') ? 'custom'
        : ingredient.foodId.startsWith('flc_') ? 'food_log' : 'catalog';
      const food = origin === 'custom' ? await loadCustomFood(user!.uid, ingredient.foodId)
        : origin === 'food_log' ? await loadFoodLogEntry(ingredient.foodId) : await loadCatalogFood(ingredient.foodId);
      return {
        foodId: ingredient.foodId, name: food?.name ?? '', origin,
        nutritionPer100g: food?.nutritionPer100g ?? { kcal: 0, proteinG: 0, carbsG: 0, fatG: 0, fiberG: null },
        grams: String(ingredient.grams), unavailable: food == null,
      };
    })).then((resolved) => { if (!cancelled) setIngredients(resolved); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only re-resolve when a DIFFERENT recipe opens, never on every render of the same one
  }, [visible, editingRecipe?.id]);

  const addedFoodIds = useMemo(() => ingredients.map((item) => item.foodId), [ingredients]);
  const hasUnavailableIngredient = ingredients.some((item) => item.unavailable);

  const gramsValue = Number(gramsText.replace(',', '.'));
  const gramsValid = isPositiveGrams(gramsValue);
  const preview = gramsStep && gramsValid ? nutrientsForGrams(gramsStep.nutritionPer100g, gramsValue) : null;
  /** Fase C6 — only units with a confident gram basis are selectable; absent/ml-only units never appear here (grams stays the only input for them). */
  const servableUnits = (gramsStep?.servings ?? []).filter((unit) => servingGrams(unit) != null);
  const selectServingUnit = (unit: typeof servableUnits[number] | null) => {
    setSelectedServingId(unit?.id ?? null);
    if (unit) { const grams = servingGrams(unit); if (grams != null) setGramsText(String(grams)); }
  };

  const openAddIngredient = (food: NutritionFoodPick) => {
    Keyboard.dismiss();
    const defaultUnit = resolveDefaultServingUnit(food.servings, food.defaultServingId);
    const defaultGrams = defaultUnit ? servingGrams(defaultUnit) : null;
    setGramsStep(food);
    setSelectedServingId(defaultUnit?.id ?? null);
    setGramsText(defaultGrams != null ? String(defaultGrams) : '100');
  };

  const confirmAddIngredient = () => {
    if (!gramsStep || !gramsValid) return;
    Keyboard.dismiss();
    setIngredients((prev) => [...prev, { ...gramsStep, grams: gramsText }]);
    setGramsStep(null);
  };

  const servingsValue = Number(servingsText);
  const hasServings = servingsText.trim().length > 0 && Number.isInteger(servingsValue) && servingsValue > 0;
  const finalWeightValue = Number(finalWeightText.replace(',', '.'));
  const hasFinalWeight = finalWeightText.trim().length > 0 && Number.isFinite(finalWeightValue) && finalWeightValue > 0;

  /** Etapa 7 — an unavailable ingredient contributes nothing trustworthy; it is excluded here (and from saving) rather than silently included at its zero-nutrition fallback, which would understate the total without any visible indication. */
  const breakdown = useMemo<RecipeNutritionBreakdown | null>(() => {
    const valid = ingredients.filter((item) => !item.unavailable && Number(item.grams) > 0);
    if (valid.length === 0) return null;
    try {
      const map = new Map(valid.map((item) => [item.foodId, item.nutritionPer100g] as const));
      return calculateRecipeBreakdown({
        ingredients: valid.map((item) => ({ foodId: item.foodId, grams: Number(item.grams) })),
        ...(hasFinalWeight ? { finalWeightG: finalWeightValue } : {}),
        ...(hasServings ? { servings: servingsValue } : {}),
      }, map);
    } catch {
      return null;
    }
  }, [ingredients, hasServings, servingsValue, hasFinalWeight, finalWeightValue]);

  const handleSave = async () => {
    if (!user) return;
    if (name.trim().length === 0) { setError(t('recipe.errors.name')); return; }
    if (hasUnavailableIngredient) { setError(t('recipe.errors.ingredientUnavailable')); return; }
    const valid = ingredients.filter((item) => Number(item.grams) > 0);
    if (valid.length === 0) { setError(t('recipe.errors.ingredients')); return; }
    if (valid.length > MAX_RECIPE_INGREDIENTS) { setError(t('recipe.maxIngredients', { count: MAX_RECIPE_INGREDIENTS })); return; }
    setSaving(true);
    setError(null);
    try {
      const recipeInput = {
        name: name.trim(),
        ...(description.trim() ? { description: description.trim() } : {}),
        ...(hasFinalWeight ? { finalWeightG: finalWeightValue } : {}),
        ...(hasServings ? { servings: servingsValue } : {}),
        ingredients: valid.map((item) => ({ foodId: item.foodId, grams: Number(item.grams) })),
      };
      if (editingRecipe) await updateNutritionRecipe(user.uid, editingRecipe.id, recipeInput, editingRecipe.updatedAt.toMillis());
      else await createNutritionRecipe(user.uid, recipeInput);
      reset();
      onCreated();
    } catch (saveError) {
      // Ajuste pontual #4 (auditoria 2026-12): a stale/delayed edit never
      // silently overwrites a newer one — the server rejects it instead.
      // Etapa 7: a missing ingredient now surfaces its own distinct message too.
      if (isRecipeChangedError(saveError)) setError(t('recipe.errors.changed'));
      else if (saveError instanceof Error && saveError.message.startsWith('RECIPE_INGREDIENT_NOT_FOUND:')) setError(t('recipe.errors.ingredientUnavailable'));
      else setError(t('recipe.errors.ingredients'));
    } finally {
      setSaving(false);
    }
  };

  const totalChips: [string, string, string][] | null = breakdown ? [
    ['kcal', String(Math.round(breakdown.total.kcal)), t('units.kcal')],
    ['proteinG', breakdown.total.proteinG.toFixed(1), t('home.summary.protein')],
    ['carbsG', breakdown.total.carbsG.toFixed(1), t('home.summary.carbs')],
    ['fatG', breakdown.total.fatG.toFixed(1), t('home.summary.fat')],
    ['fiberG', breakdown.total.fiberG == null ? '—' : breakdown.total.fiberG.toFixed(1), t('home.summary.fiber')],
  ] : null;
  const per100gChips: [string, string, string][] | null = breakdown ? [
    ['kcal', String(Math.round(breakdown.per100g.kcal)), t('units.kcal')],
    ['proteinG', breakdown.per100g.proteinG.toFixed(1), t('home.summary.protein')],
    ['carbsG', breakdown.per100g.carbsG.toFixed(1), t('home.summary.carbs')],
    ['fatG', breakdown.per100g.fatG.toFixed(1), t('home.summary.fat')],
    ['fiberG', breakdown.per100g.fiberG == null ? '—' : breakdown.per100g.fiberG.toFixed(1), t('home.summary.fiber')],
  ] : null;

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose} presentationStyle="pageSheet">
      <View style={{ flex: 1, backgroundColor: NU.bg }}>
        <View style={{ flex: 1, paddingTop: insets.top, paddingBottom: insets.bottom }}>
          <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
            {/* A. Cabeçalho — compacto, título + subtítulo discreto, controle de fechar preservado. */}
            <View style={{ flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12, paddingHorizontal: 22, paddingTop: 10 }}>
              <View style={{ flex: 1 }}>
                <Text style={{ fontFamily: 'Archivo_700Bold', fontSize: 19, color: NU.white }}>{editingRecipe ? t('recipe.editTitle') : t('recipe.title')}</Text>
                <Text style={{ fontFamily: 'Archivo_400Regular', fontSize: 13, lineHeight: 18, color: NU.secondary, marginTop: 4 }}>
                  {t('recipe.subtitle')}
                </Text>
              </View>
              <Pressable accessibilityRole="button" accessibilityLabel={t('profile.actions.cancel')} onPress={() => { reset(); onClose(); }} style={{ padding: 6, marginTop: -2 }}>
                <Icon name="x" size={20} color={NU.faint} />
              </Pressable>
            </View>

            <ScrollView contentContainerStyle={{ paddingHorizontal: 22, paddingTop: 22, paddingBottom: 28 }} keyboardShouldPersistTaps="handled">
              <View style={styles.detailsPanel}>
                <Text style={[styles.sectionTitle, styles.detailsTitle]}>{t('recipe.detailsTitle')}</Text>
                <View style={styles.detailsFieldGroup}>
                  <Text style={styles.fieldLabel}>{t('recipe.name')}</Text>
                  <TextInput
                    value={name}
                    onChangeText={setName}
                    placeholder={t('recipe.namePlaceholder')}
                    accessibilityLabel={t('recipe.name')}
                    placeholderTextColor={NU.faint}
                    onFocus={() => setFocusedField('name')}
                    onBlur={() => setFocusedField(null)}
                    style={[styles.input, focusedField === 'name' && styles.inputFocused]}
                  />
                </View>
                <View style={styles.detailsFieldGroup}>
                  <Text style={styles.fieldLabel}>{t('recipe.description')}</Text>
                  <TextInput
                    value={description}
                    onChangeText={setDescription}
                    placeholder={t('recipe.descriptionPlaceholder')}
                    accessibilityLabel={t('recipe.description')}
                    placeholderTextColor={NU.faint}
                    multiline
                    textAlignVertical="top"
                    onFocus={() => setFocusedField('description')}
                    onBlur={() => setFocusedField(null)}
                    style={[styles.input, styles.descriptionInput, focusedField === 'description' && styles.inputFocused]}
                  />
                </View>
              </View>

              {/* D. Ingredientes — até MAX_RECIPE_INGREDIENTS, busca unificada (FoodSearchScreen inline). */}
              <View style={{ marginTop: 32 }}>
                <View style={styles.sectionHeading}>
                  <Text style={styles.sectionTitle}>{t('recipe.ingredients')}</Text>
                  {ingredients.length > 0 ? (
                    <View style={styles.countBadge}>
                      <Text style={styles.countText}>{ingredients.length}/{MAX_RECIPE_INGREDIENTS}</Text>
                    </View>
                  ) : null}
                </View>

                <View style={{ gap: 10, marginTop: 14 }}>
                  {ingredients.length >= MAX_RECIPE_INGREDIENTS ? (
                    <Text style={{ fontFamily: 'Archivo_400Regular', fontSize: 12.5, color: NU.faint }}>
                      {t('recipe.maxIngredients', { count: MAX_RECIPE_INGREDIENTS })}
                    </Text>
                  ) : (
                    <FoodSearchScreen
                      visible={visible}
                      presentation="inline"
                      variant="nutrition"
                      catalog="logging"
                      localFoods={customFoods}
                      excludeIds={addedFoodIds}
                      favoriteFoodIds={favoriteFoodIds}
                      recentFoodIds={recentFoodIds}
                      onToggleFavoriteFood={onToggleFavoriteFood}
                      onRequestCreateFood={() => setCreatingFood(true)}
                      onClose={() => {}}
                      onSelect={openAddIngredient}
                    />
                  )}
                </View>

                {ingredients.length > 0 ? (
                  <View style={styles.ingredientsCard}>
                    {ingredients.map((item, index) => (
                      <View key={`${item.foodId}-${index}`} style={[styles.ingredientRow, index > 0 && styles.ingredientDivider]}>
                        <View style={{ flex: 1, minWidth: 0 }}>
                          <Text style={[styles.ingredientName, item.unavailable && styles.ingredientNameUnavailable]} numberOfLines={2}>
                            {item.unavailable ? t('favoriteItems.unavailableName') : formatFoodDisplayName(item.name)}
                          </Text>
                          {item.unavailable ? (
                            <Text style={styles.unavailableBadge}>{t('recipe.ingredientUnavailable')}</Text>
                          ) : null}
                        </View>
                        <View style={[styles.gramsField, focusedField === item.foodId && styles.inputFocused]}>
                          <TextInput
                            value={item.grams}
                            onChangeText={(v) => setIngredients((prev) => prev.map((ing, i) => (i === index ? { ...ing, grams: v } : ing)))}
                            keyboardType="decimal-pad"
                            accessibilityLabel={`${t('recipe.grams')}: ${item.unavailable ? t('favoriteItems.unavailableName') : formatFoodDisplayName(item.name)}`}
                            placeholder={t('recipe.grams')}
                            placeholderTextColor={NU.faint}
                            textAlign="right"
                            selectTextOnFocus
                            onFocus={() => setFocusedField(item.foodId)}
                            onBlur={() => setFocusedField(null)}
                            style={styles.gramsInput}
                          />
                          <Text style={styles.quantityLabel}>{t('units.gramsShort')}</Text>
                        </View>
                        <Pressable onPress={() => setIngredients((prev) => prev.filter((_, i) => i !== index))}
                          accessibilityRole="button" accessibilityLabel={`${t('recipe.removeIngredient')}: ${item.unavailable ? t('favoriteItems.unavailableName') : formatFoodDisplayName(item.name)}`}
                          style={styles.removeButton}>
                          <Icon name="x" size={16} color={NU.faint} />
                        </Pressable>
                      </View>
                    ))}
                  </View>
                ) : null}
                {hasUnavailableIngredient ? (
                  <View style={styles.warningCard}>
                    <Icon name="alert-triangle" size={16} color={NU.danger} />
                    <Text style={styles.warningCardText}>{t('recipe.unavailableIngredientsWarning')}</Text>
                  </View>
                ) : null}
              </View>

              {/* E. Informações nutricionais — totais, peso final (opcional) e por 100 g.
                  Etapa 9 — mesmo tratamento de cartão do painel de Rendimento
                  abaixo, em vez de flutuar sem borda (inconsistência visual
                  apontada na auditoria). */}
              {breakdown && totalChips && per100gChips ? (
                <View style={styles.nutritionPanel}>
                  <NuCap>{t('recipe.nutritionTitle')}</NuCap>
                  <MacroChipsRow chips={totalChips} />

                  <Text style={{ fontFamily: 'Archivo_400Regular', fontSize: 12.5, color: NU.secondary, marginTop: 12 }}>
                    {t('recipe.totalWeight')} — <Text style={{ fontFamily: 'Archivo_600SemiBold', color: NU.white }}>{Math.round(breakdown.totalIngredientWeightG)}{t('units.gramsShort')}</Text>
                  </Text>

                  <View style={{ marginTop: 22, gap: 8 }}>
                    <Text style={styles.fieldLabel}>{t('recipe.finalWeightLabel')}</Text>
                    <View style={[styles.servingsField, focusedField === 'finalWeight' && styles.inputFocused]}>
                      <TextInput
                        value={finalWeightText}
                        onChangeText={setFinalWeightText}
                        keyboardType="decimal-pad"
                        placeholder={t('recipe.finalWeightPlaceholder')}
                        placeholderTextColor={NU.faint}
                        accessibilityLabel={t('recipe.finalWeightLabel')}
                        onFocus={() => setFocusedField('finalWeight')}
                        onBlur={() => setFocusedField(null)}
                        style={styles.servingsInput}
                      />
                      <Text style={styles.quantityLabel}>{t('units.gramsShort')}</Text>
                    </View>
                    <Text style={{ fontFamily: 'Archivo_400Regular', fontSize: 12, color: NU.faint }}>
                      {hasFinalWeight ? t('recipe.finalWeightHint') : t('recipe.finalWeightFallback', { grams: Math.round(breakdown.totalIngredientWeightG) })}
                    </Text>
                  </View>

                  <View style={{ marginTop: 22 }}>
                    <NuCap>{t('recipe.per100g')}</NuCap>
                    <MacroChipsRow chips={per100gChips} />
                  </View>
                </View>
              ) : null}

              <View style={styles.yieldPanel}>
                <View style={styles.sectionHeading}>
                  <Icon name="utensils" size={18} color={NU.blueHi} />
                  <Text style={styles.sectionTitle}>{t('recipe.yieldTitle')}</Text>
                </View>
                <View style={styles.fieldGroup}>
                  <Text style={styles.fieldLabel}>{t('recipe.servingsLabel')}</Text>
                  <NuStepper
                    value={(
                      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center' }}>
                        <TextInput
                          value={servingsText}
                          onChangeText={setServingsText}
                          keyboardType="number-pad"
                          placeholder={t('recipe.servingsPlaceholder')}
                          placeholderTextColor={NU.faint}
                          accessibilityLabel={t('recipe.servingsLabel')}
                          selectTextOnFocus
                          onFocus={() => setFocusedField('servings')}
                          onBlur={() => setFocusedField(null)}
                          style={{ minWidth: 40, paddingVertical: 6, paddingHorizontal: 2, fontFamily: 'Archivo_700Bold', fontSize: 24, color: NU.white, textAlign: 'center' }}
                        />
                        {hasServings ? (
                          <Text style={{ fontFamily: 'Archivo_600SemiBold', fontSize: 16, color: NU.secondary }}> {t('recipe.portionsUnit')}</Text>
                        ) : null}
                      </View>
                    )}
                    sub={null}
                    onMinus={() => setServingsText((prev) => {
                      const next = Math.max(0, Math.round(Number(prev.replace(',', '.')) || 0) - 1);
                      return next === 0 ? '' : String(next);
                    })}
                    onPlus={() => setServingsText((prev) => String(Math.min(100, Math.round(Number(prev.replace(',', '.')) || 0) + 1)))}
                    plusDisabled={servingsValue >= 100}
                    minusLabel={t('stepper.decrease')} plusLabel={t('stepper.increase')}
                  />
                  <Text style={{ fontFamily: 'Archivo_400Regular', fontSize: 12, color: NU.faint, marginTop: 8 }}>{t('recipe.servingsHint')}</Text>
                </View>
                {breakdown?.perServing ? (
                  <View style={styles.servingSummary}>
                    <NuCap>{t('recipe.perServing')}</NuCap>
                    <View style={{ flexDirection: 'row', alignItems: 'baseline', marginTop: 10 }}>
                      <Text style={{ fontFamily: 'Anton_400Regular', fontSize: 38, lineHeight: displayLineHeight(38), color: NU.white }}>
                        {Math.round(breakdown.perServing.kcal)}
                      </Text>
                      <Text style={{ fontFamily: 'Archivo_400Regular', fontSize: 14, color: NU.secondary }}> {t('units.kcal')}</Text>
                    </View>
                    <View style={styles.servingMacros}>
                      {[
                        [t('home.summary.protein'), breakdown.perServing.proteinG.toFixed(1)],
                        [t('home.summary.carbs'), breakdown.perServing.carbsG.toFixed(1)],
                        [t('home.summary.fat'), breakdown.perServing.fatG.toFixed(1)],
                      ].map(([label, value]) => (
                        <View key={label} style={styles.servingMacro}>
                          <Text style={styles.macroValue}>{value} <Text style={styles.quantityLabel}>{t('units.gramsShort')}</Text></Text>
                          <Text style={styles.macroLabel}>{label}</Text>
                        </View>
                      ))}
                    </View>
                  </View>
                ) : null}
              </View>

            </ScrollView>

            {/* H. Botão principal — fixo no rodapé, respeitando a safe area, fora
                do ScrollView para nunca cobrir campos nem travar a rolagem.
                Etapa 9 (pendência "erro de validação visível sem rolar até
                o fim") — o erro agora mora AQUI, ao lado do botão que
                acabou de ser tocado, em vez de dentro do ScrollView onde
                podia ficar fora da área visível se o usuário estivesse
                revisando os ingredientes no topo do formulário. */}
            <View style={{ paddingHorizontal: 22, paddingTop: 14, paddingBottom: 10, borderTopWidth: 1, borderTopColor: NU.hairline, backgroundColor: NU.bg }}>
              {error ? <Text style={{ color: NU.danger, fontSize: 12, marginBottom: 10 }}>{error}</Text> : null}
              <NuButton onPress={handleSave} disabled={saving}>
                {saving ? <ActivityIndicator color="#fff" /> : (editingRecipe ? t('recipe.saveEdit') : t('recipe.save'))}
              </NuButton>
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
                  {formatFoodDisplayName(gramsStep.name)}
                </Text>
                {onToggleFavoriteFood ? (() => {
                  const stepFavorited = favoriteFoodIds?.includes(gramsStep.foodId);
                  return (
                    <Pressable
                      onPress={() => onToggleFavoriteFood(gramsStep.foodId)} accessibilityRole="button" hitSlop={8}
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
                      inputAccessoryViewID={Platform.OS === 'ios' ? 'create-recipe-quantity-done' : undefined}
                      accessibilityLabel={t('registerMeal.unitGrams')}
                      selectTextOnFocus
                      style={{ minWidth: 64, flexShrink: 1, paddingVertical: 6, paddingHorizontal: 2, fontFamily: 'Archivo_700Bold', fontSize: 24, color: NU.white, textAlign: 'center' }}
                    />
                    <Text style={{ fontFamily: 'Archivo_700Bold', fontSize: 24, color: NU.white }}> {t('units.gramsShort')}</Text>
                  </View>
                )}
                sub={preview ? `${Math.round(preview.kcal)} ${t('units.kcal')}` : null}
                onMinus={() => setGramsText(String(Math.max(0, Number(gramsText.replace(',', '.')) - 10)))}
                onPlus={() => setGramsText(String(Number(gramsText.replace(',', '.')) + 10))}
                minusLabel={t('stepper.decrease')} plusLabel={t('stepper.increase')}
              />
              {preview ? (
                <Text style={{ fontFamily: 'Archivo_400Regular', fontSize: 12.5, color: NU.faint, textAlign: 'center' }}>
                  {`${Math.round(preview.kcal)} ${t('units.kcal')} · ${preview.proteinG.toFixed(1)} g ${t('registerMeal.proteinShort')}`}
                </Text>
              ) : null}
              <NuButton onPress={confirmAddIngredient} disabled={!gramsValid}>
                {t('diary.save')}
              </NuButton>
            </ScrollView>
          ) : null}
        </NuPanel>
        {Platform.OS === 'ios' && gramsStep ? (
          <InputAccessoryView nativeID="create-recipe-quantity-done">
            <View style={{ backgroundColor: NU.panel, alignItems: 'flex-end', paddingHorizontal: 20, paddingVertical: 10 }}>
              <Pressable onPress={Keyboard.dismiss} accessibilityRole="button" accessibilityLabel={tCommon('actions.done')} hitSlop={8}>
                <Icon name="check" size={24} color={NU.blueHi} />
              </Pressable>
            </View>
          </InputAccessoryView>
        ) : null}

        {/* Etapa 7 — "no results, create a custom food" from the shared search, same overlay pattern `RegisterMealScreen`/`FoodSearchScreen` itself already use: a plain View, never a second native Modal. */}
        <CreateCustomFoodScreen
          visible={creatingFood}
          onClose={() => setCreatingFood(false)}
          onCreated={(food) => {
            setCreatingFood(false);
            setCustomFoods((prev) => [...prev, food]);
            openAddIngredient({ foodId: food.id, name: food.name, origin: 'custom', nutritionPer100g: food.nutritionPer100g });
          }}
        />
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  detailsPanel: { backgroundColor: NU.surfaceSubtle, borderWidth: 1, borderColor: NU.hairline, borderRadius: 16, padding: 14, gap: 12 },
  detailsTitle: { fontSize: 14 },
  detailsFieldGroup: { gap: 5 },
  sectionTitle: { fontFamily: 'Archivo_600SemiBold', fontSize: 16, color: NU.white },
  sectionHeading: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  fieldGroup: { gap: 8 },
  fieldLabel: { fontFamily: 'Archivo_500Medium', fontSize: 13, color: NU.secondary },
  input: { minHeight: 46, borderRadius: 10, borderWidth: 1, borderColor: NU.hairline, paddingHorizontal: 12, paddingVertical: 10, backgroundColor: NU.surfaceSubtleStrong, fontFamily: 'Archivo_400Regular', fontSize: 15, color: NU.white },
  inputFocused: { borderColor: NU.blueHi },
  descriptionInput: { minHeight: 60, lineHeight: 20 },
  countBadge: { minHeight: 26, borderRadius: 13, backgroundColor: NU.surfaceSubtleStrong, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 9 },
  countText: { fontFamily: 'Archivo_600SemiBold', fontSize: 12, color: NU.blueHi },
  ingredientsCard: { backgroundColor: NU.surfaceSubtle, borderWidth: 1, borderColor: NU.hairline, borderRadius: 14, marginTop: 12, paddingHorizontal: 12 },
  ingredientRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 10 },
  ingredientDivider: { borderTopWidth: 1, borderTopColor: NU.hairline },
  ingredientName: { flex: 1, minWidth: 0, fontFamily: 'Archivo_400Regular', fontSize: 14, lineHeight: 20, color: NU.white },
  ingredientNameUnavailable: { color: NU.faint, fontStyle: 'italic' },
  unavailableBadge: { fontFamily: 'Archivo_500Medium', fontSize: 11, color: NU.danger, marginTop: 2 },
  removeButton: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center', marginRight: -8 },
  quantityLabel: { fontFamily: 'Archivo_400Regular', fontSize: 13, color: NU.secondary },
  gramsField: { flexDirection: 'row', alignItems: 'center', gap: 4, borderWidth: 1, borderColor: 'transparent', borderRadius: 8, backgroundColor: NU.surfaceSubtleStrong, paddingHorizontal: 8 },
  gramsInput: { width: 52, minHeight: 44, paddingVertical: 10, fontFamily: 'Archivo_500Medium', fontSize: 14, color: NU.white },
  yieldPanel: { marginTop: 28, padding: 16, gap: 18, borderRadius: 20, borderWidth: 1, borderColor: NU.hairline, backgroundColor: NU.surfaceSubtle },
  /** Etapa 9 — same card treatment as `yieldPanel`, so "Informações nutricionais" and "Rendimento" read as the same category of content instead of one floating free and the other boxed. */
  nutritionPanel: { marginTop: 36, padding: 16, borderRadius: 20, borderWidth: 1, borderColor: NU.hairline, backgroundColor: NU.surfaceSubtle },
  /** Etapa 9 — standardized "blocking warning" card (icon + tinted background), replacing a bare line of red text that was easy to miss despite blocking save. */
  warningCard: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, marginTop: 10, padding: 12, borderRadius: 12, backgroundColor: 'rgba(255,138,128,0.12)' },
  warningCardText: { flex: 1, fontFamily: 'Archivo_400Regular', fontSize: 12.5, lineHeight: 17, color: NU.danger },
  servingsField: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 52, borderWidth: 1, borderColor: NU.hairline, borderRadius: 12, paddingHorizontal: 14, backgroundColor: NU.surfaceSubtleStrong },
  servingsInput: { flex: 1, minHeight: 52, paddingVertical: 14, fontFamily: 'Archivo_600SemiBold', fontSize: 17, color: NU.white },
  servingSummary: { alignItems: 'center', paddingTop: 20, borderTopWidth: 1, borderTopColor: NU.hairline },
  servingMacros: { flexDirection: 'row', alignSelf: 'stretch', marginTop: 16, gap: 8 },
  servingMacro: { flex: 1, alignItems: 'center', gap: 5 },
  macroValue: { fontFamily: 'Archivo_600SemiBold', fontSize: 15, color: NU.white },
  macroLabel: { fontFamily: 'Archivo_400Regular', fontSize: 11, color: NU.secondary },
});
