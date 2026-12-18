import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const source = readFileSync('src/workoutEvolution/useWorkoutEvolution.ts', 'utf8');

/** The body of `load`, from its `useCallback` to the dependency array that closes it. */
const loadBody = source.slice(
  source.indexOf('const load = useCallback('),
  source.indexOf('}, [user, commitViewModel]);'),
);

/**
 * The Home leaves its loading screen only when the Evolution reaches a
 * terminal state, so how many SEQUENTIAL Firestore round trips `load()` makes
 * is the cold-start time. It used to be 17 (reconcile, then two full
 * progression evaluations, then events). `loadEvolutionState` brings it to ~5
 * in the steady state; these checks keep `load()` from drifting back.
 */
describe('useWorkoutEvolution.load() — cold-start read chain', () => {
  it('gets its state from loadEvolutionState instead of orchestrating the reads itself', () => {
    expect(loadBody).toContain('loadEvolutionState(');
  });

  it('wires the DEDUPED lifecycle read, so the evaluation and the events share one bundle read', () => {
    expect(source).toMatch(/loadLifecycle:\s*loadWorkoutLifecycleDeduped/);
  });

  it('evaluates the progression once (the full evaluation already carries the decision)', () => {
    expect(source).not.toMatch(/evaluateProgressionV2ForUser\(/);
    expect(source).toMatch(/evaluateFull:\s*\(?[^)]*\)?\s*=>?\s*evaluateProgressionV2ForUserFull|evaluateFull:\s*evaluateProgressionV2ForUserFull/);
  });

  it('does not run the reconcile ahead of the reads itself — loadEvolutionState decides that', () => {
    expect(loadBody).not.toMatch(/await reconcileWorkoutLifecycle\(/);
  });

  it('does not list the lifecycle events itself — it uses the ones already read', () => {
    expect(loadBody).not.toMatch(/await listWorkoutLifecycleEventsForProgramInstance\(/);
  });

  it('hands the notice loader the events from the loaded state', () => {
    expect(loadBody).toMatch(/loadUnacknowledgedAutoActivationNotice\(user\.uid,\s*\w*[Ee]vents\)/);
  });

  it('keeps skipReconcile for listener-driven refreshes and passes the trigger through', () => {
    expect(loadBody).toMatch(/skipReconcile:\s*options\?\.skipReconcile/);
    expect(loadBody).toMatch(/trigger:\s*options\?\.trigger \?\? \(hasLoadedOnce\.current \? 'RECOVERY' : 'COLD_START'\)/);
  });

  it('still reports the perf marks the bootstrap analysis relies on', () => {
    expect(loadBody).toContain("recordPerfMark('evolution_reconcile_ready')");
    expect(loadBody).toContain("recordPerfMark('evolution_lifecycle_pending_progression_ready')");
    expect(loadBody).toContain("recordPerfMark('evolution_events_ready')");
  });
});
