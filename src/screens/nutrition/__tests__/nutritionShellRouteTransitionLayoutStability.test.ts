import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * Regression for a confirmed visual artifact reported after manual
 * validation (`docs/audits/visual-integrity-global-adoption.md`, Etapa
 * 3.1): closing the Weekly Summary (or returning from the plan/profile/
 * generating routes) back to the Dieta tab's home showed its header
 * title/avatar, ticker, and content below settling into their final
 * position a beat apart, with a small vertical shift.
 *
 * Root cause: `NutritionShell.tsx`'s internal router (`routeContent`) is a
 * plain conditional JSX swap between different component types, not a
 * keep-alive — so every route transition back to `'home'` fully
 * unmounts/remounts the destination screen. All five of `NutritionShell`'s
 * route-level screens used the NATIVE `<SafeAreaView>` host component from
 * `react-native-safe-area-context`, which performs its own native-side
 * inset measurement on every MOUNT, independent of whether the app's
 * single root `SafeAreaProvider` (in `App.tsx`) is already warm — a
 * brand-new instance can paint its first frame with stale/zero insets,
 * with the real ones landing a beat later and shoving the header down.
 * This exact mechanism/fix was already established for
 * `WorkoutSummaryScreen.tsx` (see its own doc comment and
 * `workoutSummaryLayoutStability.test.ts`) but had never been applied to
 * any of `NutritionShell`'s route screens — confirming the root cause was
 * structural (one mechanism, five affected screens), not specific to the
 * Weekly-Summary-to-Home transition alone.
 *
 * Fix: `useSafeAreaInsets()` (a plain JS hook reading the already-resolved
 * context value synchronously on the very first render) + explicit
 * `paddingTop`/`paddingBottom`, instead of `<SafeAreaView>`.
 */
const SCREENS: { name: string; path: string }[] = [
  { name: 'NutritionHomeScreen', path: 'src/screens/nutrition/NutritionHomeScreen.tsx' },
  { name: 'NutritionWeeklySummaryScreen', path: 'src/screens/nutrition/NutritionWeeklySummaryScreen.tsx' },
  { name: 'NutritionPlanScreen', path: 'src/screens/nutrition/NutritionPlanScreen.tsx' },
  { name: 'NutritionProfileScreen', path: 'src/screens/nutrition/NutritionProfileScreen.tsx' },
  { name: 'NutritionGeneratingScreen', path: 'src/screens/nutrition/NutritionGeneratingScreen.tsx' },
];

describe('NutritionShell route screens never remeasure insets natively on remount', () => {
  for (const screen of SCREENS) {
    it(`${screen.name} uses useSafeAreaInsets(), never the native <SafeAreaView> host component`, () => {
      const raw = readFileSync(screen.path, 'utf8');
      // Strip comments first — several carry explanatory text that
      // literally mentions `<SafeAreaView>` (what NOT to do / why), which
      // would otherwise false-positive against the "no JSX usage" checks.
      const code = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
      expect(raw).toContain("import { useSafeAreaInsets } from 'react-native-safe-area-context';");
      expect(raw).not.toContain("import { SafeAreaView } from 'react-native-safe-area-context';");
      expect(code).not.toMatch(/<SafeAreaView\b/);
      expect(code).not.toMatch(/<\/SafeAreaView>/);
      expect(code).toContain('useSafeAreaInsets();');
      expect(code).toMatch(/paddingTop: insets\.top/);
    });
  }

  it('NutritionShell.tsx\'s own route-switching stays a plain conditional JSX swap (the structural reason every route-to-home return remounts) — confirms the fix targets the right layer, not a workaround for a remount that was never there', () => {
    const shell = readFileSync('src/screens/nutrition/NutritionShell.tsx', 'utf8');
    expect(shell).toContain('let routeContent: React.ReactNode;');
    // No keep-alive/PersistentScreen wrapping any individual route branch —
    // if this ever changes, the native-SafeAreaView-per-mount cost would
    // only be paid once instead of every transition, and this whole test
    // file's premise (and the fix itself) should be revisited.
    expect(shell).not.toMatch(/<PersistentScreen[\s\S]{0,200}routeContent/);
  });
});
