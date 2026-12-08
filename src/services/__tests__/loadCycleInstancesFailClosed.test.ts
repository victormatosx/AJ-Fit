import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const SOURCE = readFileSync('src/services/workoutProgressionV2.ts', 'utf8');

/**
 * A10 — `loadCycleInstances`'s `listProgramInstancesForCycle(...).catch(...)`
 * must treat a genuinely FAILED read (network/permission/transient error)
 * the same way the caller already treats an overflowing one: `truncated:
 * true`, which the existing guard just below (`if (cycleInstances.truncated)
 * { logWarn(...); return null; }`) fails closed on — the exact Etapa 1B
 * unavailability contract, reused rather than reinvented. Previously this
 * caught a thrown error into `{ instances: [], truncated: false }`,
 * indistinguishable from "this cycle legitimately has zero ProgramInstances
 * yet" — silently discarding the cycle's real prior instances and computing
 * progression as if it had just started.
 */
describe('loadCycleInstances — A10: a failed read fails closed, never a false-empty complete history', () => {
  const loadCycleInstancesSource = () => {
    const start = SOURCE.indexOf('async function loadCycleInstances(');
    expect(start).toBeGreaterThan(-1);
    return SOURCE.slice(start, SOURCE.indexOf('\n}\n', start));
  };

  it('a failed listProgramInstancesForCycle read is reported as truncated, never as a valid empty cycle', () => {
    const fn = loadCycleInstancesSource();
    expect(fn).toContain('.catch(() => ({ instances: [], truncated: true }))');
    expect(fn).not.toContain('.catch(() => ({ instances: [], truncated: false }))');
  });

  it('the caller still fails closed on truncated — unchanged guard, reused as-is', () => {
    expect(SOURCE).toContain('if (cycleInstances.truncated) {');
    expect(SOURCE).toContain("logWarn('workout_lifecycle', 'cycle_progression_history_too_large'");
    const guardStart = SOURCE.indexOf('if (cycleInstances.truncated) {');
    const guardBlock = SOURCE.slice(guardStart, SOURCE.indexOf('if (cycleInstances.unreadableInstances', guardStart));
    expect(guardBlock).toContain('return null;');
  });
});
