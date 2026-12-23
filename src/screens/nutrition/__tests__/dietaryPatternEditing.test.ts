import React from 'react';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { assertSucceeds, initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { doc, getDoc, Timestamp, type Firestore } from 'firebase/firestore';
import { DIETARY_PATTERNS, type DietaryPattern, type NutritionProfile } from '../../../types/nutrition';
import { profileDraftFromSaved, type ProfileDraft } from '../../../nutrition/ui/profileSteps';
import { createNutritionProfile, loadNutritionProfile, updateNutritionProfile, type NutritionProfileAnswers } from '../../../services/nutritionProfile';
import { NutritionProfileQuestion, NutritionProfileScreen } from '../NutritionProfileScreen';

const { renderToStaticMarkup } = createRequire(import.meta.url)('react-dom/server') as {
  renderToStaticMarkup: (element: React.ReactNode) => string;
};
type Row = { label: string; selected: boolean; onPress: () => void };
const harness = vi.hoisted(() => ({ rows: [] as Row[], submit: null as null | (() => Promise<void>), db: null as unknown }));
vi.mock('../../../lib/firebase', () => ({ get db() { return harness.db; } }));
vi.mock('react-native', () => ({ View: 'div', Text: 'span', Pressable: 'button', ScrollView: 'article',
  Modal: () => null, KeyboardAvoidingView: 'div', TouchableWithoutFeedback: 'div', Keyboard: { dismiss: vi.fn() }, Platform: { OS: 'ios' } }));
vi.mock('react-native-safe-area-context', () => ({ SafeAreaView: 'main', useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('../../../theme', () => ({ useTheme: () => ({ theme: { colors: {}, fonts: {}, radii: {} } }) }));
vi.mock('../../../state/UnitsContext', () => ({ useUnits: () => ({ resolvedUnits: 'metric' }) }));
vi.mock('../../../state/AuthContext', () => ({ useAuth: () => ({ user: null }) }));
vi.mock('../../../components/onboarding/AjFunnelStage', () => ({ useAjFunnelDirector: () => ({ setLook: vi.fn(), play: vi.fn() }) }));
vi.mock('../../../components/ui/ScreenBg', () => ({ ScreenBg: 'main' }));
vi.mock('../../../components/ui/Display', () => ({ Display: 'h1', MonoLabel: 'span' }));
vi.mock('../../../components/ui/Icon', () => ({ Icon: () => null }));
vi.mock('../../../components/ui/CtaButton', () => ({ CtaButton: ({ onPress, children }: { onPress: () => Promise<void>; children: React.ReactNode }) => {
  harness.submit = onPress; return React.createElement('button', null, children);
} }));
vi.mock('../../../components/nutrition/NutritionPrimitives', () => ({ SelectableChip: () => null, SelectableRow: (props: Row) => {
  harness.rows.push(props); return React.createElement('button', { 'aria-checked': props.selected }, props.label);
} }));
vi.mock('../../../components/nutrition/FoodRow', () => ({ FoodRow: () => null }));
vi.mock('../../../services/nutritionFoods', () => ({ loadCatalogFood: vi.fn(), loadCustomFood: vi.fn() }));
vi.mock('../CreateCustomFoodScreen', () => ({ CreateCustomFoodScreen: () => null }));
vi.mock('../FoodSearchScreen', () => ({ FoodSearchScreen: () => null }));

function answers(dietaryPattern: DietaryPattern): NutritionProfileAnswers {
  return { questionnaireVersion: 1, nonTrainingActivityLevel: 'active', progressionPace: 'moderate',
    mealSlots: ['breakfast', 'lunch'], dietaryPattern, preferredFoodIds: ['rice'], usualFoodIds: ['beans'],
    excludedFoodIds: ['peanut_food'], excludedAllergens: ['milk', 'peanut'], excludedSubstances: ['lactose', 'gluten'],
    supplements: ['creatine'], pregnant: false, breastfeeding: false, varietyPreference: 'indifferent' };
}
function question(draft: ProfileDraft, onChange: (next: ProfileDraft) => void) {
  harness.rows = [];
  return renderToStaticMarkup(React.createElement(NutritionProfileQuestion, {
    step: 'dietaryPattern', draft, onChange, targetWeightText: '', onTargetWeightText: vi.fn(),
  }));
}
function tap(pattern: Exclude<DietaryPattern, 'omnivore'>) {
  const row = harness.rows.find((item) => item.label === `profile.questions.dietaryPattern.options.${pattern}`);
  expect(row).toBeDefined(); row!.onPress();
}
function select(draft: ProfileDraft, desired: DietaryPattern): ProfileDraft {
  let next = draft;
  question(draft, (value) => { next = value; });
  if (desired === 'omnivore') {
    if (draft.dietaryPattern !== 'omnivore') tap(draft.dietaryPattern as Exclude<DietaryPattern, 'omnivore'>);
  } else if (desired !== draft.dietaryPattern) tap(desired);
  return next;
}
const transitions = DIETARY_PATTERNS.flatMap((from) => DIETARY_PATTERNS.map((to) => ({ from, to })));

describe('nutrition editor dietary-pattern callbacks', () => {
  it.each(transitions)('$from -> $to changes only the dietary pattern', ({ from, to }) => {
    const original = answers(from);
    const next = select(original, to);
    expect(next).toEqual({ ...original, dietaryPattern: to });
    question(next, vi.fn());
    expect(harness.rows.filter((row) => row.selected).map((row) => row.label))
      .toEqual(to === 'omnivore' ? [] : [`profile.questions.dietaryPattern.options.${to}`]);
    expect(original).toEqual(answers(from));
  });
  it.each(['vegetarian', 'vegan', 'pescatarian'] as const)('a second tap on %s returns to unrestricted eating', (pattern) => {
    let draft: ProfileDraft = answers('omnivore');
    question(draft, (value) => { draft = value; }); tap(pattern);
    question(draft, (value) => { draft = value; }); tap(pattern);
    expect(draft).toEqual(answers('omnivore'));
  });
});

describe.skipIf(!process.env.FIRESTORE_EMULATOR_HOST)('editor -> profile persistence -> reopened editor (real Firestore Rules)', () => {
  let env: RulesTestEnvironment;
  let db: Firestore;
  beforeAll(async () => {
    env = await initializeTestEnvironment({ projectId: 'ajfit-rules-test',
      firestore: { rules: readFileSync(resolve(process.cwd(), 'firestore.rules'), 'utf8') } });
    await env.clearFirestore();
    db = env.authenticatedContext('dietary-editor', { email: 'editor@example.test', email_verified: true }).firestore() as unknown as Firestore;
    harness.db = db;
    await env.withSecurityRulesDisabled(async (ctx) => {
      const { setDoc } = await import('firebase/firestore');
      await setDoc(doc(ctx.firestore(), 'users', 'dietary-editor'), { profile: { name: 'Editor', email: 'editor@example.test' } });
      await setDoc(doc(ctx.firestore(), 'users', 'dietary-editor', 'nutritionPlans', 'active-plan'), {
        status: 'active', profileSnapshot: { dietaryPattern: 'vegan' }, meals: [{ slot: 'lunch', foods: ['existing meal'] }],
      });
    });
    await assertSucceeds(createNutritionProfile('dietary-editor', answers('omnivore')));
  });
  afterAll(async () => env.cleanup());
  it.each(transitions)('persists $from -> $to, reopens the saved choice and keeps the active diet intact', async ({ from, to }) => {
    await updateNutritionProfile('dietary-editor', answers(from));
    const beforePlan = (await getDoc(doc(db, 'users', 'dietary-editor', 'nutritionPlans', 'active-plan'))).data();
    const previous = await loadNutritionProfile('dietary-editor');
    const next = select(profileDraftFromSaved(previous!), to);
    await updateNutritionProfile('dietary-editor', next as NutritionProfileAnswers);
    const loaded = await loadNutritionProfile('dietary-editor');
    expect(loaded).toMatchObject(answers(to));
    expect(loaded?.updatedAt).toBeInstanceOf(Timestamp);
    // Mount the actual editor again: its useState initializer and submit
    // callback must reconstruct the saved draft, including independent restrictions.
    const submitted = vi.fn(async () => undefined);
    harness.submit = null;
    renderToStaticMarkup(React.createElement(NutritionProfileScreen, {
      profile: loaded as NutritionProfile<Timestamp>, inheritedGoal: 'health', mode: 'edit',
      onCancel: vi.fn(), saving: false, saveError: null, onSubmit: submitted,
    }));
    expect(harness.submit).not.toBeNull(); await harness.submit!();
    expect(submitted).toHaveBeenCalledWith(answers(to));
    question(profileDraftFromSaved(loaded!), vi.fn());
    expect(harness.rows.filter((row) => row.selected)).toHaveLength(to === 'omnivore' ? 0 : 1);
    expect((await getDoc(doc(db, 'users', 'dietary-editor', 'nutritionPlans', 'active-plan'))).data()).toEqual(beforePlan);
  });
});
