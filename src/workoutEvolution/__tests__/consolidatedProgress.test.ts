import { describe, expect, it } from 'vitest';
import { deriveConsolidatedProgress, type ConsolidatedProgressSource } from '../consolidatedProgress';

function source(overrides: Partial<ConsolidatedProgressSource> = {}): ConsolidatedProgressSource {
  return {
    cycleNumber: 3,
    snapshot: {
      activeTime: { activeDays: 19 },
      validSessionCount: 14,
      adherence: { ratio: 0.92, quality: 'HIGH' },
    },
    ...overrides,
  };
}

/**
 * Behavioral tests for the pure derivation extracted from
 * `useWorkoutEvolution.ts` (Home indicators hidden during active workout —
 * root cause + fix audit). Every assertion here executes the real function
 * with real inputs — no source-text inspection.
 */
describe('deriveConsolidatedProgress', () => {
  it('maps every field through unchanged when the snapshot is available and its cycle matches', () => {
    const result = deriveConsolidatedProgress({
      progressionFull: source({ cycleNumber: 5, snapshot: {
        activeTime: { activeDays: 19 }, validSessionCount: 14, adherence: { ratio: 0.92, quality: 'HIGH' },
      } }),
      lifecycleCycleNumber: 5,
    });
    expect(result).toEqual({ activeDays: 19, validSessionCount: 14, adherenceRatio: 0.92, adherenceQuality: 'HIGH' });
  });

  it('returns null when progressionFull itself did not resolve', () => {
    expect(deriveConsolidatedProgress({ progressionFull: null, lifecycleCycleNumber: 1 })).toBeNull();
  });

  it('returns null when the snapshot belongs to a different (stale or superseded) cycle than the one being presented', () => {
    const result = deriveConsolidatedProgress({
      progressionFull: source({ cycleNumber: 4 }),
      lifecycleCycleNumber: 5,
    });
    expect(result).toBeNull();
  });

  it('returns null for every mismatched cycle direction — a snapshot from an EARLIER or a LATER cycle is equally untrustworthy', () => {
    expect(deriveConsolidatedProgress({ progressionFull: source({ cycleNumber: 1 }), lifecycleCycleNumber: 2 })).toBeNull();
    expect(deriveConsolidatedProgress({ progressionFull: source({ cycleNumber: 2 }), lifecycleCycleNumber: 1 })).toBeNull();
  });

  it('respects zero as a real, valid value — never mistakes it for "missing" (a day-1 account legitimately has zero active days)', () => {
    const result = deriveConsolidatedProgress({
      progressionFull: source({ cycleNumber: 1, snapshot: {
        activeTime: { activeDays: 0 }, validSessionCount: 0, adherence: { ratio: 0, quality: 'BELOW_TARGET' },
      } }),
      lifecycleCycleNumber: 1,
    });
    expect(result).toEqual({ activeDays: 0, validSessionCount: 0, adherenceRatio: 0, adherenceQuality: 'BELOW_TARGET' });
    expect(result?.activeDays).not.toBeNull();
    expect(result?.adherenceRatio).not.toBeNull();
  });

  it.each(['BELOW_TARGET', 'GOOD', 'HIGH'] as const)('passes the real EvolutionQuality value (%s) through verbatim, never re-derived', (quality) => {
    const result = deriveConsolidatedProgress({
      progressionFull: source({ cycleNumber: 1, snapshot: {
        activeTime: { activeDays: 1 }, validSessionCount: 1, adherence: { ratio: 0.5, quality },
      } }),
      lifecycleCycleNumber: 1,
    });
    expect(result?.adherenceQuality).toBe(quality);
  });

  it('is a pure function: the same input always produces an equal (deep-equal) output, and never mutates its arguments', () => {
    const input = { progressionFull: source(), lifecycleCycleNumber: 3 };
    const frozenSnapshot = JSON.parse(JSON.stringify(input));
    const first = deriveConsolidatedProgress(input);
    const second = deriveConsolidatedProgress(input);
    expect(first).toEqual(second);
    expect(input).toEqual(frozenSnapshot);
  });
});
