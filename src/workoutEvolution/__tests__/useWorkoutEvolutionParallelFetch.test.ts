import { describe, expect, it } from 'vitest';

describe('useWorkoutEvolution.load() pending-program fetch ordering', () => {
  it('starts the pending-program fetch before awaiting the activation notice, not after', async () => {
    const { readFileSync } = await import('node:fs');
    const source = readFileSync('src/workoutEvolution/useWorkoutEvolution.ts', 'utf8');
    const pendingProgramIndex = source.indexOf('const pendingProgramPromise');
    // The lifecycle events are read inside `loadEvolutionState` now, so the
    // work the pending-program fetch overlaps with is the notice lookup.
    const noticeIndex = source.indexOf('await loadUnacknowledgedAutoActivationNotice(');
    const awaitPendingProgramIndex = source.indexOf('await pendingProgramPromise');
    expect(pendingProgramIndex).toBeGreaterThan(-1);
    expect(noticeIndex).toBeGreaterThan(-1);
    expect(pendingProgramIndex).toBeLessThan(noticeIndex);
    expect(awaitPendingProgramIndex).toBeGreaterThan(noticeIndex);
  });
});
