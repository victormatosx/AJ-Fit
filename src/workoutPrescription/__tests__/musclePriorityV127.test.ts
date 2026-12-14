import { describe,expect,it } from 'vitest';
import { getCanonicalTemplateV127ById } from '../canonicalCatalog';
import {
  MUSCLE_PRIORITY_TARGETS_V127,
  normalizeMusclePriorityInputV127,
  primaryMuscleForRuntimeIdV127,
  primaryMuscleMatchesAnyTargetV127,
  type MusclePriorityTargetV127,
} from '../canonicalMusclePriorityV127';
import { composeTemplateV127 } from '../compositionV127';
import { applyMusclePriorityV127 } from '../musclePriorityV127';
import type { FinalWorkoutExercise,FinalWorkoutSession } from '../types';

// One confirmed-real EXERCISES_SEED id per canonical target, audited
// directly against exercisesSeedData.ts's `target.primaryMuscle`.
const REAL_ID_FOR_TARGET: Record<MusclePriorityTargetV127, string> = {
  chest: 'machine-flat-bench-press',
  back: 'bar-lat-pulldown',
  shoulders: 'dumbbell-lateral-raise',
  biceps: 'ez-bar-biceps-curl',
  triceps: 'cable-triceps-pushdown',
  quads: 'barbell-back-squat',
  hamstrings: 'lying-leg-curl-machine',
  glutes: 'hip-thrust',
  calves: 'standing-calf-raise-machine',
  core: 'plank',
};

function exercise(id: string, overrides: Partial<FinalWorkoutExercise> = {}): FinalWorkoutExercise {
  return { exerciseId: id, sourceExerciseId: id, sets: 3, reps: '8-12', ...overrides };
}

function session(exercises: FinalWorkoutExercise[], overrides: Partial<FinalWorkoutSession> = {}): FinalWorkoutSession {
  return { name: 'Sessão', type: 'resistance', exercises, ...overrides };
}

describe('normalizeMusclePriorityInputV127 — boundary normalization', () => {
  it('passes the 10 canonical targets through unchanged', () => {
    expect(normalizeMusclePriorityInputV127([...MUSCLE_PRIORITY_TARGETS_V127])).toEqual([...MUSCLE_PRIORITY_TARGETS_V127]);
  });

  it('expands legacy "arms" to biceps + triceps (never forearms)', () => {
    expect(normalizeMusclePriorityInputV127(['arms'])).toEqual(['biceps', 'triceps']);
  });

  it('drops "none" and any unrecognized value without throwing', () => {
    expect(normalizeMusclePriorityInputV127(['none'])).toEqual([]);
    expect(normalizeMusclePriorityInputV127(['not-a-real-target'])).toEqual([]);
    expect(normalizeMusclePriorityInputV127(['abs'])).toEqual([]); // catalog vocabulary, not questionnaire vocabulary
  });

  it('deduplicates (e.g. "arms" + "biceps" both resolving to biceps)', () => {
    expect(normalizeMusclePriorityInputV127(['arms', 'biceps'])).toEqual(['biceps', 'triceps']);
  });
});

describe('primaryMuscleMatchesAnyTargetV127 / primaryMuscleForRuntimeIdV127 — classification', () => {
  it.each(MUSCLE_PRIORITY_TARGETS_V127)('target "%s" is satisfied by its audited real exercise, primary-muscle only', (target) => {
    const id = REAL_ID_FOR_TARGET[target];
    const primaryMuscle = primaryMuscleForRuntimeIdV127(id);
    expect(primaryMuscle).not.toBeNull();
    expect(primaryMuscleMatchesAnyTargetV127(primaryMuscle!, [target])).toBe(true);
  });

  it('secondaryMuscles never trigger a match — only primaryMuscle (the one existing project precedent, composition.ts\'s legacy priorityCandidates)', () => {
    // machine-flat-bench-press: primary chest, secondary front_deltoid+triceps.
    // "shoulders" and "triceps" must NOT match it even though its
    // secondaryMuscles include front_deltoid/triceps.
    const primaryMuscle = primaryMuscleForRuntimeIdV127('machine-flat-bench-press');
    expect(primaryMuscle).toBe('chest');
    expect(primaryMuscleMatchesAnyTargetV127(primaryMuscle!, ['shoulders'])).toBe(false);
    expect(primaryMuscleMatchesAnyTargetV127(primaryMuscle!, ['triceps'])).toBe(false);
    expect(primaryMuscleMatchesAnyTargetV127(primaryMuscle!, ['chest'])).toBe(true);
  });

  it('cardio/mobility activities (CANONICAL_ACTIVITIES) have no primaryMuscle at all', () => {
    expect(primaryMuscleForRuntimeIdV127('cardio-leve')).toBeNull();
    expect(primaryMuscleForRuntimeIdV127('mobilidade-geral')).toBeNull();
  });
});

describe('disabled muscle priority — compatibility entry point', () => {
  it.each(([[], ['chest'], ['chest', 'back'], ['core'], ['biceps', 'triceps']] as MusclePriorityTargetV127[][]).map(targets => [targets] as const))(
    'preserves every slot, dose and object reference for targets %j', (targets) => {
      const sessions = [session([
        exercise('mobilidade-geral', { duration: '10 min', sets: undefined, reps: undefined }),
        exercise('bar-lat-pulldown'),
        exercise('machine-flat-bench-press'),
        exercise('cardio-leve', { duration: '15 min', sets: undefined, reps: undefined }),
      ]), session([exercise('plank')])];
      const before = JSON.stringify(sessions);
      const result = applyMusclePriorityV127(sessions, targets);
      expect(result.sessions).toBe(sessions);
      expect(JSON.stringify(sessions)).toBe(before);
      expect(result.decisions).toEqual([]);
    },
  );

  it('keeps the composition context and trace contract without claiming priority was applied', () => {
    const template = getCanonicalTemplateV127ById('T001');
    const baseline = composeTemplateV127(template);
    expect(composeTemplateV127(template, { musclePriority: ['arms', 'chest'] })).toEqual(baseline);
    expect(baseline.trace).toMatchObject({ stagesApplied: [], musclePriorityApplied: false, musclePriorityDecisions: [] });
  });
});
