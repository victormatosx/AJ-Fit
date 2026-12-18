/**
 * Regression test for the real crash: "Cannot read property 'r' of
 * undefined" at `ex.sets[setIdx].r`, reported when finishing the last set
 * of the last exercise. `WorkoutScreen.tsx` pulls in `react-native`, which
 * this Node-environment Vitest config can't import — following the
 * codebase's structural-test convention for such files (see
 * `src/state/__tests__/appStateIdentityScope.test.ts`), this pins the exact
 * control-flow invariant that fixes it, straight from the source.
 *
 * Root cause: `order` (and the `exIdx`/`setIdx` derived from it) must only be
 * emptied by `advanceAfterRest`, which also opens a guarded transition to
 * cardio or flips `finished` in the same update. The crash happened because
 * `const curReps = ex.sets[setIdx].r` was computed BEFORE the component's
 * `if (finished) return <WorkoutShareComposer/>` early return, so the render that
 * landed right after `finished` became true still evaluated it with a
 * stale/out-of-range `setIdx`.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const source = readFileSync(new URL('../WorkoutScreen.tsx', import.meta.url), 'utf8');

describe('WorkoutScreen — finish-workout crash (ex.sets[setIdx].r of undefined)', () => {
  it('computes curReps/curLast (ex.sets[setIdx] access) AFTER the `if (finished) return` early exit, never before', () => {
    const finishedReturnIdx = source.indexOf('if (finished) {');
    const curRepsIdx = source.indexOf('const curReps = ex.sets[setIdx].r;');
    expect(finishedReturnIdx).toBeGreaterThan(-1);
    expect(curRepsIdx).toBeGreaterThan(-1);
    expect(curRepsIdx).toBeGreaterThan(finishedReturnIdx);
  });

  it('completeSet keeps the final set pending; only advanceAfterRest mutates final progress', () => {
    const completeSetBody = source.slice(
      source.indexOf('const completeSet = async (acceptedAt: number) => {'),
      source.indexOf('const skipRest = () => {'),
    );
    const finalEntryBranch = completeSetBody.slice(0, completeSetBody.indexOf('const nextAction ='));
    expect(finalEntryBranch).toContain('setPending(completedSet)');
    expect(finalEntryBranch).toContain('if (isLastOverall) return;');
    expect(finalEntryBranch).not.toContain('setProgress');
    expect(finalEntryBranch).not.toContain('setFinished(true)');
  });

  it('an empty order either finishes immediately or enters the guarded final-exercise transition before cardio', () => {
    const advanceBody = source.slice(
      source.indexOf('const advanceAfterRest = async ('),
      source.indexOf("useEffect(() => {\n    if (restStatus !== 'expired'"),
    );
    const emptyOrderBranch = advanceBody.slice(advanceBody.indexOf('if (nextOrder.length === 0) {'));
    expect(emptyOrderBranch).toContain('continuesToCardio: true');
    expect(emptyOrderBranch).toContain('setFinished(true)');

    const transitionReturnIdx = source.indexOf('if (showCardioFinisher && cardioFinisher)');
    const curRepsIdx = source.indexOf('const curReps = ex.sets[setIdx].r;');
    expect(transitionReturnIdx).toBeGreaterThan(-1);
    expect(transitionReturnIdx).toBeLessThan(curRepsIdx);
  });

  it('the fallback exIdx (order empty) is only ever reached on the finished render, which returns before touching ex.sets[setIdx]', () => {
    // `order.length > 0 ? order[0] : 0` is the only place `exIdx` falls back
    // to a hardcoded index — that fallback must only be observable once
    // `finished` is already true or the final-cardio transition is active
    // (asserted above: the risky read happens strictly after both exits).
    expect(source).toContain("const exIdx = order.length > 0 ? order[0] : 0;");
  });
});
