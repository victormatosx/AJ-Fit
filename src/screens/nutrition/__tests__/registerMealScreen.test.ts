import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const source = readFileSync('src/screens/nutrition/RegisterMealScreen.tsx', 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\/\/.*$/gm, '');

describe('RegisterMealScreen — single screen, no wizard', () => {
  it('never talks to Firestore/the diary service directly — every mutation is delegated', () => {
    // Round brief: "não criar um segundo sistema de diário". The actual
    // addDiaryFood/updateDiaryEntryGrams/removeDiaryEntry calls live in
    // NutritionShell (verified by nutritionShellRegression.test.ts); this
    // screen only reads `day` (a type-only import is fine) and calls its
    // three callback props — it never imports the write functions themselves.
    expect(source).not.toMatch(/\baddDiaryFood\b|\bupdateDiaryEntryGrams\b|\bremoveDiaryEntry\b/);
    expect(source).toMatch(/import type \{ NutritionDailyLogDoc \} from '\.\.\/\.\.\/services\/nutritionDiary'/);
    expect(source).toMatch(/onAddFood: \(slot: NutritionMealSlot, source: NutritionLoggedFoodSource, foodId: string, grams: number, loggedUnit\?: string \| null\) => Promise<void>/);
    expect(source).toMatch(/onEditGrams: \(slot: NutritionMealSlot, item: NutritionLoggedFoodItem, grams: number\) => Promise<void>/);
    expect(source).toMatch(/onRemove: \(slot: NutritionMealSlot, itemId: string\) => Promise<void>/);
  });

  it('etapa 4 — embeds the SAME shared FoodSearchScreen the Diary uses (presentation="inline"), never a second search/select implementation', () => {
    // Round brief etapa 4: "centralizar a lógica de busca... eliminar
    // duplicações desnecessárias". There must be exactly one import of the
    // shared component, rendered inline (no navigation, no second native
    // Modal — `presentation="inline"` never renders one, see FoodSearchScreen
    // itself and `stackedModalAuditRegression.test.ts`).
    expect(source).toMatch(/import \{ FoodSearchScreen, type NutritionFoodPick \} from '\.\/FoodSearchScreen'/);
    expect(source.match(/<FoodSearchScreen/g)).toHaveLength(1);
    const searchStart = source.indexOf('<FoodSearchScreen');
    const searchEnd = source.indexOf('<NuCap', searchStart);
    const searchCall = source.slice(searchStart, searchEnd);
    expect(searchCall).toMatch(/presentation="inline"/);
    expect(searchCall).toMatch(/catalog="logging"/);
    expect(searchCall).toMatch(/includeRecipes/);
    expect(searchCall).toMatch(/favoriteFoodIds=\{favoriteFoodIds\}/);
    expect(searchCall).toMatch(/favoriteRecipeIds=\{favoriteRecipeIds\}/);
    expect(searchCall).toMatch(/onToggleFavoriteFood=\{onToggleFavoriteFood\}/);
    expect(searchCall).toMatch(/onToggleFavoriteRecipe=\{onToggleFavoriteRecipe\}/);
    // No separate search-provider wiring left in this file — that now lives
    // exclusively inside FoodSearchScreen.
    expect(source).not.toMatch(/createLocalFoodLogSearchProvider|createFatSecretSearchProvider|createFederatedFoodLogSearchProvider|\blistCustomFoods\b|\blistNutritionRecipes\b/);
  });

  it('etapa 4 — a recipe picked from the shared search opens RecipeQuantityModal (grams or portions), never the plain grams-only step', () => {
    expect(source).toMatch(/import \{ RecipeQuantityModal \} from '\.\/RecipeQuantityModal'/);
    expect(source.match(/<RecipeQuantityModal/g)).toHaveLength(1);
    const onSelectStart = source.indexOf('onSelect={(food) =>');
    const onSelectEnd = source.indexOf('}}', onSelectStart);
    const onSelectBody = source.slice(onSelectStart, onSelectEnd);
    expect(onSelectBody).toMatch(/if \(food\.origin === 'recipe'\) \{ openRecipeQuantity\(food\); return; \}/);
    expect(onSelectBody).toMatch(/openAddGrams\(\{/);
    const confirmRecipeStart = source.indexOf('const confirmRecipeQuantity');
    const confirmRecipeEnd = source.indexOf('};', confirmRecipeStart);
    const confirmRecipeBody = source.slice(confirmRecipeStart, confirmRecipeEnd);
    expect(confirmRecipeBody).toMatch(/await onAddFood\(slot, 'recipe', recipeQuantityPick\.foodId, grams\);/);
  });

  it('etapa 4 — the barcode-scan button rides alongside the shared search field via fieldAccessory, never a separate field', () => {
    const searchStart = source.indexOf('<FoodSearchScreen');
    const nextSiblingStart = source.indexOf('<NuCap', searchStart);
    const accessoryStart = source.indexOf('fieldAccessory={(', searchStart);
    expect(accessoryStart).toBeGreaterThan(searchStart);
    expect(accessoryStart).toBeLessThan(nextSiblingStart);
    const accessoryBody = source.slice(accessoryStart, nextSiblingStart);
    expect(accessoryBody).toMatch(/onPress=\{\(\) => setScannerOpen\(true\)\}/);
    expect(accessoryBody).toMatch(/name="barcode"/);
  });

  it('has no separate "pick a slot first" step — the dropdown and the rest of the screen render together', () => {
    // Everything (dropdown, summary, search, item list) is inside one
    // `<ScrollView>`/header block with no step/stage state machine —
    // unlike the old flow, there is no `step === 'slot' | 'foods'` branch.
    expect(source).not.toMatch(/step === 'slot'|step === 'foods'|setStep\(/);
    expect(source).toMatch(/const \[slot, setSlot\] = useState<NutritionMealSlot>\(initialSlot \?\? slots\[0\]\)/);
  });

  it('renders only the meal slots the user picked in the questionnaire as a single pill row (no separate "pick a slot" step, no fixed six-slot list)', () => {
    // `mealSlots` (prop, from `NutritionProfile.mealSlots`) drives the
    // chips — `NUTRITION_MEAL_SLOTS` (the fixed six-slot constant) is only
    // a fallback for an empty/not-yet-loaded prop, never the default source.
    expect(source).toMatch(/const slots = mealSlots\.length > 0 \? mealSlots : NUTRITION_MEAL_SLOTS;/);
    expect(source).toMatch(/\{slots\.map\(\(option\) =>/);
    expect(source).toMatch(/onPress=\{\(\) => setSlot\(option\)\}/);
  });

  it('derives the live summary and item list straight from the `day` prop, never from local state', () => {
    // No local mirror of items/totals — switching the dropdown or any
    // Firestore write (reflected back through `day`) updates this
    // derivation on the next render, nothing to resync manually.
    expect(source).toMatch(/const meal = day\?\.meals\.find\(\(item\) => item\.slot === slot\);/);
    expect(source).toMatch(/const items = meal\?\.items \?\? \[\];/);
    expect(source).toMatch(/const totals = meal\?\.totals \?\? emptyTotals\(\);/);
    expect(source).not.toMatch(/setItems\(/);
  });

  it('accepts an arbitrary gram amount for both adding and editing, never a fixed list of presets', () => {
    expect(source).toMatch(/keyboardType="decimal-pad"/);
    expect(source).toMatch(/isPositiveGrams\(gramsValue\)/);
    expect(source).not.toMatch(/gramsPresets|servingOptions|commonPortions/);
  });

  it('shares one grams step/modal for both "add" and "edit", calling the matching callback prop', () => {
    expect(source).toMatch(/type GramsStep = \{ mode: 'add'; food: FoodPick \} \| \{ mode: 'edit'; item: NutritionLoggedFoodItem \}/);
    const confirmStart = source.indexOf('const confirmGrams');
    const confirmEnd = source.indexOf('};', confirmStart);
    const confirmBody = source.slice(confirmStart, confirmEnd);
    expect(confirmBody).toMatch(/if \(gramsStep\.mode === 'add'\) \{\s*await onAddFood\(slot, foodPickOriginToDiarySource\(gramsStep\.food\.origin\), gramsStep\.food\.foodId, gramsValue, selectedUnit \? servingUnitSuffix\(selectedUnit\) : null\);/);
    expect(confirmBody).toMatch(/await onEditGrams\(slot, gramsStep\.item, gramsValue\);/);
  });

  it('renders the grams step through the shared NuPanel overlay, not a second nested <Modal>', () => {
    // Regression: a second <Modal> stacked on top of the outer `pageSheet`
    // Modal sometimes failed to paint its own dimming background, leaving
    // the card's text overlapping the real screen behind it with no
    // backdrop. There must be exactly one `<Modal` (the outer one); `NuPanel`
    // itself (src/components/nutrition/NuKit.tsx) renders a plain absolute
    // `View`, never a `Modal`.
    expect(source.match(/<Modal\b/g)).toHaveLength(1);
    expect(source).toMatch(/<NuPanel visible=\{gramsStep != null\} avoidKeyboard onClose=/);
    expect(source).toMatch(/\{gramsStep \? \(/);
  });

  it('uses the opaque, fixed Nutrição panel background for the grams card, never a theme-translucent token', () => {
    // Regression: a near-transparent theme token (e.g. `surfaceElevated`,
    // ~5% white in the dark theme) let the food list bleed through the
    // card's own text. `NuPanel` always uses `NU.panel` (`#0b0922`), a
    // fully opaque fixed color — see NuKit.tsx.
    expect(source).not.toMatch(/backgroundColor: theme\.colors\.surfaceElevated/);
    expect(source).not.toMatch(/\btheme\.colors\b/);
  });

  it('forces the overlay above every sibling via explicit zIndex/elevation (inside the shared NuPanel)', () => {
    // Android resolves view stacking by `elevation` first, not just render
    // order — a sibling that happens to carry its own elevation could
    // otherwise paint on top of this overlay. Lives in `NuPanel` itself
    // (src/components/nutrition/NuKit.tsx) so every Nutrição screen using it
    // gets the same protection.
    const panelSource = readFileSync('src/components/nutrition/NuKit.tsx', 'utf8');
    expect(panelSource).toMatch(/zIndex: 50, elevation: 50/);
  });

  it('renders referenceItems (free-form plan names) raw, never through the catalog-only formatFoodDisplayName', () => {
    // Regression for diet-quality-v3: referenceItems come straight from the
    // recommended option (no foodId/sourceId) — only the diary/catalog
    // lookups below (gramsStep.food.name / item.snapshot.name) go through
    // formatFoodDisplayName.
    const referenceBlockStart = source.indexOf('referenceItems!.map');
    const referenceBlockEnd = source.indexOf('))}', referenceBlockStart);
    const referenceBlock = source.slice(referenceBlockStart, referenceBlockEnd);
    expect(referenceBlock).not.toMatch(/formatFoodDisplayName/);
    expect(referenceBlock).toMatch(/\$\{food\.name\} — \$\{food\.quantity\} \$\{food\.unit\}/);
  });

  it('etapa 4 — no longer owns search text (delegated to FoodSearchScreen, which self-clears on selection)', () => {
    // FoodSearchScreen's own `presentation === 'inline'` branch clears its
    // internal `text`/`results` state as part of `trackedSelect` on every
    // selection — this screen has no search state left to clear itself.
    expect(source).not.toMatch(/\bsearchText\b|\bsetSearchText\b/);
    const confirmStart = source.indexOf('const confirmGrams');
    const confirmEnd = source.indexOf('};', confirmStart);
    const confirmBody = source.slice(confirmStart, confirmEnd);
    expect(confirmBody).toMatch(/await onAddFood\(slot, foodPickOriginToDiarySource\(gramsStep\.food\.origin\), gramsStep\.food\.foodId, gramsValue, selectedUnit \? servingUnitSuffix\(selectedUnit\) : null\);/);
    expect(confirmBody).toMatch(/await onEditGrams\(slot, gramsStep\.item, gramsValue\);/);
  });

  it('shows the full accumulated meal summary (kcal, protein, carbs, fat, fiber)', () => {
    expect(source).toMatch(/\['kcal', String\(Math\.round\(totals\.kcal\)\)/);
    expect(source).toMatch(/\['proteinG', totals\.proteinG\.toFixed\(1\)/);
    expect(source).toMatch(/\['carbsG', totals\.carbsG\.toFixed\(1\)/);
    expect(source).toMatch(/\['fatG', totals\.fatG\.toFixed\(1\)/);
    expect(source).toMatch(/\['fiberG', totals\.fiberG\.toFixed\(1\)/);
  });

  it('each listed item exposes an edit-grams and a remove action', () => {
    expect(source).toMatch(/onPress=\{\(\) => openEditGrams\(item\)\}/);
    expect(source).toMatch(/onPress=\{\(\) => confirmRemove\(item\)\}/);
  });

  it('offers a natural-unit picker (Fase C6) but keeps manual grams entry always available', () => {
    expect(source).toMatch(/servableUnits\.map\(\(unit\) => \(/);
    expect(source).toMatch(/onPress=\{\(\) => selectServingUnit\(unit\)\}/);
    // The "gramas" chip (manual entry) always renders too, and the grams TextInput is unconditional — never hidden behind the unit picker.
    expect(source).toMatch(/onPress=\{\(\) => selectServingUnit\(null\)\}/);
    const stepper = source.slice(source.indexOf('<NuStepper'), source.indexOf('</NuPanel>'));
    expect(stepper).toMatch(/value=\{gramsText\}\s+onChangeText=\{setGramsText\}/);
    expect(stepper.match(/<TextInput\b/g)).toHaveLength(1);
    expect(stepper.indexOf('<TextInput')).toBeLessThan(stepper.indexOf('onMinus='));
  });

  it('has a clear close action and never breaks layout under the keyboard', () => {
    expect(source).toMatch(/<NuButton onPress=\{onClose\}>\{t\('registerMeal\.close'\)\}<\/NuButton>/);
    expect(source).toMatch(/KeyboardAvoidingView style=\{\{ flex: 1 \}\} behavior=\{Platform\.OS === 'ios' \? 'padding' : undefined\}/);
  });
});
