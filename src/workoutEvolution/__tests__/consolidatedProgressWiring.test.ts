import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const hook = readFileSync(new URL('../useWorkoutEvolution.ts', import.meta.url), 'utf8');

/**
 * Structural tests (mirrors this codebase's existing fallback style —
 * `useWorkoutEvolutionParallelFetch.test.ts`, `progressiveRendering.test.ts`
 * — for the RN orchestration layer, where a real hook-render harness with a
 * mocked Firestore isn't set up). The DERIVATION logic itself
 * (`deriveConsolidatedProgress`) is a pure function and is covered with real
 * behavioral tests in `consolidatedProgress.test.ts` — these tests only
 * confirm the hook calls it correctly and exactly once per `load()`, reuses
 * the single result for both commits, and that no new Firestore read or
 * progression-engine change rode along with this wiring.
 */
describe('useWorkoutEvolution — consolidatedProgress wiring', () => {
  it('derives consolidatedProgress via the pure, already-extracted deriveConsolidatedProgress — no new Firestore read', () => {
    // Exactly one wiring of evaluateProgressionV2ForUserFull: the
    // `evaluateFull` dependency of `loadEvolutionState`, which calls it once
    // per load. A second wiring (or a direct call) would mean a NEW read.
    expect(hook.match(/evaluateFull:\s*evaluateProgressionV2ForUserFull/g)?.length).toBe(1);
    expect(hook.match(/evaluateProgressionV2ForUserFull\(/g)).toBeNull();
    const consolidatedIndex = hook.indexOf('const consolidatedProgress = deriveConsolidatedProgress({');
    expect(consolidatedIndex).toBeGreaterThan(-1);
    const pausedAtIndex = hook.indexOf('const pausedAtLocalDate =');
    // Declared after the same Promise.all that already resolved progressionFull.
    expect(consolidatedIndex).toBeGreaterThan(pausedAtIndex);
    const block = hook.slice(consolidatedIndex, consolidatedIndex + 150);
    expect(block).toContain('progressionFull,');
    expect(block).toContain('lifecycleCycleNumber: lifecycleContext.cycleNumber,');
    // deriveConsolidatedProgress is synchronous (ConsolidatedProgress | null,
    // never a Promise) — a stray `await` right here would be a type error,
    // not just a style issue, but this still documents the intent.
    expect(block).not.toContain('await');
  });

  it('threads the exact same consolidatedProgress value into both the provisional and the authoritative view-model builders — no divergence between the two commits of one load()', () => {
    const consolidatedIndex = hook.indexOf('const consolidatedProgress = deriveConsolidatedProgress({');
    const provisionalCallIndex = hook.indexOf('buildProvisionalEvolutionViewModel(', consolidatedIndex);
    const authoritativeCallIndex = hook.indexOf('buildEvolutionViewModel({', consolidatedIndex);
    expect(provisionalCallIndex).toBeGreaterThan(consolidatedIndex);
    expect(authoritativeCallIndex).toBeGreaterThan(provisionalCallIndex);
    const provisionalCall = hook.slice(provisionalCallIndex, provisionalCallIndex + 200);
    const authoritativeCallBlock = hook.slice(authoritativeCallIndex, hook.indexOf('});', authoritativeCallIndex));
    expect(provisionalCall).toContain('consolidatedProgress');
    expect(authoritativeCallBlock).toContain('consolidatedProgress');
    // Exactly one local binding named `consolidatedProgress` — both call
    // sites reference the SAME computed value, never two independent ones.
    expect(hook.match(/const consolidatedProgress/g)?.length).toBe(1);
  });

  it('does not touch resolver.ts / the progression engine\'s eligibility rule — the fix is presentation-only', () => {
    const resolver = readFileSync(new URL('../../progressionEngineV2/resolver.ts', import.meta.url), 'utf8');
    expect(resolver).toContain("if (snapshot.hasInProgressExecution) {\n    return { type: 'NO_ACTION', reason: 'IN_PROGRESS_EXECUTION' };\n  }");
  });

  it('fixes Home, Treino and Profile simultaneously — all three are wired to the same evolution.viewModel reference in production', () => {
    const shell = readFileSync(new URL('../../screens/AppShell.tsx', import.meta.url), 'utf8');
    // Home goes through `homeEvolutionViewModel`, which equals `evolution.viewModel`
    // outside the __DEV__-only debug preset override.
    expect(shell).toContain('const homeEvolutionViewModel = evolutionDebugPreset?.viewModel ?? evolution.viewModel;');
    expect(shell).toContain('evolutionViewModel={homeEvolutionViewModel}');
    // TreinoScreen and ProfileScreen read evolution.viewModel directly — same
    // object, same fix, no second code path that could drift out of sync.
    expect(shell.match(/evolutionViewModel=\{evolution\.viewModel\}/g)?.length).toBe(2);
  });
});
