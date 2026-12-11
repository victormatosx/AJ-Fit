import React, { useEffect, useState } from 'react';
import { InputAccessoryView, Keyboard, Platform, Pressable, Text, TextInput, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { Icon } from '../../components/ui/Icon';
import { NU, NuButton, NuPanel, NuSelectPill, NuStepper } from '../../components/nutrition/NuKit';
import { nutrientsForGrams, recipePortionToGrams } from '../../nutrition/catalog/math';
import { isPositiveGrams } from '../../nutrition/ui/diaryModel';
import type { NutritionFoodNutritionValues, NutritionRecipe } from '../../types/nutrition';

const RECIPE_QUANTITY_ACCESSORY_ID = 'recipe-quantity-modal-done';

/**
 * Round brief §9: logging a recipe to the diary by GRAMS or, when the
 * recipe has `servings`, by PORTION instead — `recipePortionToGrams`
 * converts a portion count to grams (honoring `finalWeightG` when
 * present), then the caller logs that resolved gram amount through the
 * SAME `addDiaryFood` every other diary entry already uses.
 *
 * Renders as a plain absolutely-positioned overlay, not its own
 * `<Modal>` — picking a recipe inside `FoodSearchScreen` opens this
 * WHILE `FoodSearchScreen`'s own `pageSheet` Modal is still `visible`
 * (`diaryFoodTarget` intentionally stays set so the slot survives until
 * the quantity is confirmed). Two independent native `<Modal>`s both
 * `visible` at once is unreliable (same class of bug fixed for
 * `MealDetailsScreen` + `MealFeedbackSheet`) — hosted as a plain View
 * inside `FoodSearchScreen`'s `overlay` slot instead, there is nothing
 * left to stack. `NuPanel` (src/components/nutrition/NuKit.tsx) is this
 * redesign's own version of that same plain-View overlay chrome.
 *
 * Etapa 9 (P1-9) — the quantity field is now the same `NuStepper` + live
 * kcal/protein preview pattern the ingredient-grams step
 * (`CreateRecipeScreen`/`RegisterMealScreen`) already uses, instead of a
 * bare `TextInput` with zero feedback — two near-identical "how much did
 * you eat" moments used to look and behave differently. `nutritionPer100g`
 * is the CURRENT per-100g value the caller already resolves fresh at
 * selection time (`FoodSearchScreen.selectRecipe` calls
 * `calculateStoredRecipeBreakdown(...).per100g` right before opening this
 * modal — etapa 10 fixed this call site to use the actual per-100g slice,
 * not the recipe's total) — never a stored/stale snapshot, so the preview
 * and the eventual log always agree, and no extra read is introduced here.
 */
export function RecipeQuantityModal({
  visible, recipeName, recipe, nutritionPer100g, onClose, onConfirm, saving = false,
}: {
  visible: boolean;
  saving?: boolean;
  recipeName: string;
  /** `null` while the recipe doc is still loading, or for a recipe with no `servings` at all. */
  recipe: Pick<NutritionRecipe, 'ingredients' | 'finalWeightG' | 'servings'> | null;
  /** Current per-100g nutrition, resolved fresh by the caller at selection time — `null` while still loading. */
  nutritionPer100g?: NutritionFoodNutritionValues | null;
  onClose: () => void;
  onConfirm: (grams: number) => void;
}) {
  const { t } = useTranslation('nutrition');
  const { t: tCommon } = useTranslation('common');
  const hasServings = typeof recipe?.servings === 'number' && recipe.servings > 0;
  const [mode, setMode] = useState<'grams' | 'portions'>('grams');
  const [text, setText] = useState('100');

  useEffect(() => {
    if (visible) { setMode('grams'); setText('100'); }
  }, [visible]);

  const amount = Number(text.replace(',', '.'));
  const grams = mode === 'grams' ? amount : (recipe ? recipePortionToGrams(recipe, amount) : null);
  const valid = grams != null && isPositiveGrams(grams);
  const preview = valid && grams != null && nutritionPer100g ? nutrientsForGrams(nutritionPer100g, grams) : null;
  const step = mode === 'grams' ? 10 : 1;
  const adjust = (delta: number) => setText((prev) => {
    const next = Math.max(0, (Number(prev.replace(',', '.')) || 0) + delta);
    return mode === 'portions' ? String(Math.round(next)) : String(next);
  });

  return (
    <>
    <NuPanel visible={visible} onClose={onClose} avoidKeyboard>
      <Text style={{ fontFamily: 'Archivo_700Bold', fontSize: 18, color: NU.white }}>{recipeName}</Text>

      {hasServings ? (
        <View style={{ flexDirection: 'row', gap: 8, marginTop: 18 }}>
          <NuSelectPill on={mode === 'grams'} onPress={() => { setMode('grams'); setText('100'); }}>
            {t('recipe.quantityByGrams')}
          </NuSelectPill>
          <NuSelectPill on={mode === 'portions'} onPress={() => { setMode('portions'); setText('1'); }}>
            {t('recipe.quantityByPortion')}
          </NuSelectPill>
        </View>
      ) : null}

      <View style={{ marginTop: 20 }}>
        <NuStepper
          value={(
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center' }}>
              <TextInput
                value={text} onChangeText={setText} keyboardType="decimal-pad" autoFocus selectTextOnFocus
                returnKeyType="done" submitBehavior="blurAndSubmit" onSubmitEditing={Keyboard.dismiss}
                inputAccessoryViewID={Platform.OS === 'ios' ? RECIPE_QUANTITY_ACCESSORY_ID : undefined}
                accessibilityLabel={mode === 'grams' ? t('recipe.quantityByGrams') : t('recipe.quantityByPortion')}
                style={{ minWidth: 64, flexShrink: 1, paddingVertical: 6, paddingHorizontal: 2, fontFamily: 'Archivo_700Bold', fontSize: 24, color: NU.white, textAlign: 'center' }}
              />
              <Text style={{ fontFamily: 'Archivo_700Bold', fontSize: 24, color: NU.white }}>
                {' '}{mode === 'grams' ? t('units.gramsShort') : t('recipe.portionsUnit')}
              </Text>
            </View>
          )}
          sub={preview ? `${Math.round(preview.kcal)} ${t('units.kcal')} · ${preview.proteinG.toFixed(1)}${t('units.gramsShort')} ${t('registerMeal.proteinShort')}` : null}
          onMinus={() => adjust(-step)}
          onPlus={() => adjust(step)}
          minusLabel={t('stepper.decrease')} plusLabel={t('stepper.increase')}
        />
      </View>
      <Text style={{ fontFamily: 'Archivo_400Regular', fontSize: 12.5, color: NU.faint, marginTop: 10, textAlign: 'center' }}>
        {mode === 'grams' ? t('recipe.gramsHint') : t('recipe.portionsHint')}
      </Text>

      <NuButton onPress={() => { if (valid && grams != null) onConfirm(grams); }} disabled={!valid || saving} style={{ marginTop: 22 }}>
        {t('diary.save')}
      </NuButton>
    </NuPanel>
    {Platform.OS === 'ios' && visible ? (
      <InputAccessoryView nativeID={RECIPE_QUANTITY_ACCESSORY_ID}>
        <View style={{ backgroundColor: NU.panel, alignItems: 'flex-end', paddingHorizontal: 20, paddingVertical: 10 }}>
          <Pressable onPress={Keyboard.dismiss} accessibilityRole="button" accessibilityLabel={tCommon('actions.done')} hitSlop={8}>
            <Icon name="check" size={24} color={NU.blueHi} />
          </Pressable>
        </View>
      </InputAccessoryView>
    ) : null}
    </>
  );
}
