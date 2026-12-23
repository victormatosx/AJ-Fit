import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * How the "DIETA · HOJE" block gets its data and where it sits. No new diet
 * logic: the same services, helpers and copy the Dieta tab already uses.
 * Source-level checks, same convention as the other screen guards.
 */
const read = (file: string) => readFileSync(file, 'utf8');
const hook = read('src/hooks/useHomeDiet.ts');
const section = read('src/components/home/HomeDietSection.tsx');
const home = read('src/screens/HomeScreen.tsx');
const appShell = read('src/screens/AppShell.tsx');
const nutritionShell = read('src/screens/nutrition/NutritionShell.tsx');

describe('data: the same sources as the Dieta tab', () => {
  it('reads the active plan, today\'s diary and the generation job through the existing services', () => {
    expect(hook).toContain("from '../services/nutritionPlans'");
    expect(hook).toContain('subscribeToActiveNutritionPlan(');
    expect(hook).toContain("from '../services/nutritionDiary'");
    expect(hook).toContain('subscribeToDiaryDay(');
    expect(hook).toContain("from '../services/nutritionGeneration'");
    expect(hook).toContain('subscribeToActiveNutritionGenerationJob(');
    expect(hook).toContain("from '../services/nutritionProfile'");
    expect(hook).toContain('loadNutritionProfile(');
  });

  it('decides the state with the shared pure derivation and reads nothing while nutrition is off', () => {
    expect(hook).toContain('deriveHomeDietState({');
    expect(hook).toMatch(/if \(!uid \|\| enabled !== true\) return;/);
  });

  it('follows the local day: today\'s diary is re-read when the date rolls over', () => {
    expect(hook).toContain('todayLocalDate()');
    expect(hook).toContain("AppState.addEventListener('change'");
  });

  it('only listens to the diary once there is a plan, and to the job/profile only while there is none', () => {
    expect(hook).toMatch(/if \(!uid \|\| enabled !== true \|\| !hasPlan\) return;/);
    expect(hook).toMatch(/if \(!uid \|\| enabled !== true \|\| !planLoaded \|\| hasPlan\) return;/);
  });

  it('can be retried after an error', () => {
    expect(hook).toContain('const retry = useCallback');
    expect(hook).toContain('reloadKey');
  });
});

describe('section: the same copy as the Dieta tab, one action', () => {
  it('plan mode feeds the card from homeDietPlanData and resolves the meal name/kcal the way the tab does', () => {
    expect(section).toContain('homeDietPlanData(state.plan, state.todayDiary)');
    expect(section).toContain('foodNames(data.next)');
    expect(section).toContain('recommendedOption(data.next).totals.kcal');
    expect(section).toContain('t(`mealSlots.${data.next.slot}`)');
    expect(section).toContain('mode="plan"');
  });

  it('"Ver dieta" and "+" run the two actions AppShell hands in', () => {
    expect(section).toContain('onOpenDiet={onOpenDiet}');
    expect(section).toContain('onLogMeal={onLogMeal}');
  });

  it('status mode reuses the Dieta tab\'s existing texts for each state', () => {
    expect(section).toContain("t('home.loading')");
    expect(section).toContain("t('home.errorState.title')");
    expect(section).toContain("t('home.errorState.cta')");
    expect(section).toContain("t('home.noProfile.title')");
    expect(section).toContain("t('home.noProfile.cta')");
    expect(section).toContain("t('home.noPlan.title')");
    expect(section).toContain("t('home.noPlan.cta')");
    expect(section).toContain("t('home.generating.title')");
    expect(section).toContain("t('home.generating.cta')");
    expect(section).toContain('mode="status"');
  });

  it('renders nothing when the state is hidden', () => {
    expect(section).toContain("if (state.kind === 'hidden') return null;");
  });

  it('the error state retries; the other states open the Dieta tab, where their call to action lives', () => {
    expect(section).toContain('onAction={onRetry}');
    expect(section).toContain('onAction={onOpenDiet}');
  });
});

describe('Home: between Treino and Sua frequência, inside the Home gutter', () => {
  const treinoEnd = home.indexOf('<CtaText>{startCtaLabel}</CtaText>');
  const block = home.indexOf('<HomeDietSection');
  const frequency = home.indexOf('<FrequencyHeatmap');

  it('is rendered after the Treino section and before the frequency heatmap', () => {
    expect(block).toBeGreaterThan(-1);
    expect(treinoEnd).toBeGreaterThan(-1);
    expect(block).toBeGreaterThan(treinoEnd);
    expect(block).toBeLessThan(frequency);
  });

  it('takes the Home\'s 22px gutter from a wrapper, since the card defines none', () => {
    const before = home.slice(Math.max(0, block - 160), block);
    expect(before).toContain('paddingHorizontal: 22');
  });

  it('receives its state and actions as props, like every other Home section', () => {
    expect(home).toContain('dietState?: HomeDietState;');
    expect(home).toContain('onOpenDiet?: () => void;');
    expect(home).toContain('onLogMeal?: () => void;');
    expect(home).toContain('onRetryDiet?: () => void;');
  });

  it('leaves the frequency heatmap untouched', () => {
    expect(home).toContain('<View style={{ marginTop: 28, marginBottom: 8 }}>');
    expect(home).toContain('weeklyFrequency={weeklyFrequency ?? null}');
  });
});

describe('AppShell: wires the data and the two actions to the Dieta tab', () => {
  it('reads the diet state with the same "nutrition enabled" flag that shows/hides the tab', () => {
    expect(appShell).toContain('useHomeDiet(user?.uid ?? null, nutritionEnabled)');
  });

  it('"Ver dieta" just opens the Dieta tab', () => {
    expect(appShell).toContain("onOpenDiet={() => selectTab('nutrition')}");
  });

  it('"+" opens the Dieta tab straight into the register-meal flow, through the existing navigation request', () => {
    expect(appShell).toContain("destination: 'plan' | 'diary' | 'weekly' | 'register';");
    expect(appShell).toMatch(/onLogMeal=\{\(\) => \{[\s\S]{0,260}destination: 'register'[\s\S]{0,200}selectTab\('nutrition'\)/);
  });
});

describe('NutritionShell: handles the register-meal destination like its floating "+"', () => {
  it('accepts the destination and opens the same register-meal flow', () => {
    expect(nutritionShell).toContain("destination: 'plan' | 'diary' | 'weekly' | 'register'");
    expect(nutritionShell).toMatch(/navigationRequest\.destination === 'register'[\s\S]{0,160}setRegisteringMealVisible\(true\)/);
  });

  it('the other destinations are unchanged', () => {
    expect(nutritionShell).toContain("if (navigationRequest.destination === 'plan') {");
    expect(nutritionShell).toContain("if (navigationRequest.destination === 'weekly') {");
    expect(nutritionShell).toContain('setDiaryVisible(true);');
  });
});
