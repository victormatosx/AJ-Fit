import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { materializeRestNextAction } from '../../workoutExecution/restActivityProjection';

const source = readFileSync(new URL('../WorkoutScreen.tsx', import.meta.url), 'utf8');
const parsed = ts.createSourceFile('WorkoutScreen.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

// Execute the actual screen expressions, without loading React Native in Node
// or reproducing the queue/last-set predicate in the test.
function expression(name: string, context: Record<string, unknown>) {
  let initializer: ts.Expression | undefined;
  function visit(node: ts.Node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(parsed) === name) initializer = node.initializer;
    ts.forEachChild(node, visit);
  }
  visit(parsed);
  if (!initializer) throw new Error(`Missing screen expression: ${name}`);
  return runInNewContext(`(${initializer.getText(parsed)})`, context);
}

function queueFixture(setIdx: number, remaining: number, resting = true) {
  return {
    resting, pending: { exIdx: 0, setIdx },
    exercises: [{ sets: [0, 1, 2] }, { sets: [0, 1, 2, 3] }],
    order: Array.from({ length: remaining }, (_, index) => index),
    resolve: (_exercise: unknown, index: number) => ({ name: index === 1 ? 'Row' : 'Squat' }),
  };
}

function nativeDecision(setIdx: number, remaining: number) {
  const context = queueFixture(setIdx, remaining);
  return expression('nextAction', { ...context, setIdx, ex: context.exercises[0], materializeRestNextAction });
}

function overlayDecision(setIdx: number, remaining: number, resting = true) {
  const context = queueFixture(setIdx, remaining, resting);
  const nextExerciseAfterRest = expression('nextExerciseAfterRest', context);
  return { nextExerciseAfterRest, name: expression('nextExerciseName', { ...context, nextExerciseAfterRest }) };
}

const completeStart = source.indexOf('const completeSet = async (acceptedAt: number) => {');
const complete = source.slice(completeStart, source.indexOf('const skipRest = () => {', completeStart));
const overlayStart = source.indexOf('function RestOverlay({');
const overlay = source.slice(overlayStart, source.indexOf('function PROverlay({', overlayStart));

describe('WorkoutScreen rest overlay — current queue and native projection', () => {
  it('uses the real remaining queue for the next exercise and resolves its name', () => {
    expect(overlayDecision(2, 2)).toEqual({ nextExerciseAfterRest: true, name: 'Row' });
    expect(overlayDecision(2, 1)).toEqual({ nextExerciseAfterRest: false, name: null });
  });

  it('completeSet feeds the native projection from the same remaining queue', () => {
    expect(completeStart).toBeGreaterThan(-1);
    expect(complete).toContain('const nextAction = materializeRestNextAction({');
    expect(complete).toContain('resolve(exercises[order[1]], order[1]).name');
    expect(complete).toContain('exercises[order[1]].sets.length');
    expect(complete).toContain('...nextAction,');
    expect(nativeDecision(2, 2))
      .toEqual({ nextAction: 'next_exercise', nextExerciseName: 'Row', nextExerciseTotalSets: 4 });
  });

  it('does not show a next exercise without an active rest, even with a pending last set', () => {
    expect(overlayDecision(2, 2, false)).toEqual({ nextExerciseAfterRest: false, name: null });
    expect(expression('nextExerciseAfterRest', { resting: true, pending: null })).toBeNull();
  });

  it('passes the current queue decision and resolved name to the in-app overlay', () => {
    expect(source).toContain('nextExerciseAfterRest={!!nextExerciseAfterRest}');
    expect(source).toContain('nextExerciseName={nextExerciseName}');
  });

  it('gates the next-exercise content on both the decision and its name', () => {
    expect(overlay).toContain('{nextExerciseAfterRest && nextExerciseName ? (');
    expect(overlay).toContain('{nextExerciseName}');
  });

  it('an intermediate set keeps next set on both surfaces', () => {
    expect(overlayDecision(0, 2)).toEqual({ nextExerciseAfterRest: false, name: null });
    expect(nativeDecision(0, 2))
      .toEqual({ nextAction: 'next_set', nextSetIndex: 2 });
    expect(overlay).toContain("t('rest.nextSet')");
  });

  it('the last set with another exercise shows its name and next-exercise action', () => {
    expect(overlayDecision(2, 2)).toEqual({ nextExerciseAfterRest: true, name: 'Row' });
    expect(overlay).toContain("t('rest.nextExercise')");
    expect(overlay).toContain('{nextExerciseName}');
  });

  it('the true last set opens load entry instead of starting a rest', () => {
    const finalSetGuard = complete.indexOf('if (isLastOverall) return;');
    expect(finalSetGuard).toBeGreaterThan(-1);
    expect(finalSetGuard).toBeLessThan(complete.indexOf('materializeRestNextAction({'));
    expect(finalSetGuard).toBeLessThan(complete.indexOf('startRest({'));
    expect(expression('finalSetLoadEntry', { isLastOverall: true, pending: {}, resting: false })).toBe(true);
    expect(overlay).toContain("t('rest.finishWorkout')");
  });

  it('the final cardio transition retains its distinct label', () => {
    expect(overlay).toContain("? continuesToCardio\n                      ? t('rest.continueToCardio')");
    expect(overlay).toContain("t('rest.finishWorkout')");
  });
});
