import { EXERCISES_SEED } from '../data/exercisesSeedData';
import type { MovementPattern,MuscleId } from '../types/exercise';
import { equipmentContextFor,isExerciseExecutable } from './equipment';
import type { CatalogExercise,ExerciseCatalog } from './exerciseCatalog';
import { goalFamilyFor } from './input';
import { adaptationStage,beginnerAdjustedSets,durationKeepFactor,isBeginnerExperience,keepCount } from './personalization';
import { prescribeRestSeconds } from './restPrescription';
import { isCardioDominantSessionType } from './sessionTypes';
import type {
  CanonicalTemplate,
  CompositionDecision,
  ExerciseSubstitutionTrace,
  FinalCardioFinisher,
  FinalWorkoutExercise,
  FinalWorkoutSession,
  QuestionnaireAnswers,
  SafetyDecision,
  TemplateEnvironment,
} from './types';

const exerciseById = new Map(EXERCISES_SEED.map((exercise) => [exercise.id, exercise]));
export const MINIMUM_EXECUTABLE_EXERCISES = 1;

type ResolvedSlot = {
  exercise: FinalWorkoutExercise;
  originalIndex: number;
  primaryMuscle?: MuscleId;
  movementPattern?: MovementPattern;
};

function composeCardioFinisher(
  session: CanonicalTemplate['sessions'][number],
  goalFamily: ReturnType<typeof goalFamilyFor>,
  safety: SafetyDecision,
): FinalCardioFinisher | undefined {
  const source = session.cardio_finisher;
  if (
    !source
    || source.mode === 'integrated'
    || !source.exercise_options?.length
    || !source.duration
    || !source.intensity
    || goalFamily === 'conditioning'
    || isCardioDominantSessionType(session.type)
  ) {
    return undefined;
  }
  // Safety remains sovereign. Catalog-authored finishers for an adapted
  // population may survive only as explicitly optional, safety-gated advice.
  if (safety.status !== 'CLEAR' && (!source.safety_gated || source.required)) return undefined;
  return {
    mode: source.mode,
    exerciseOptions: [...source.exercise_options],
    duration: source.duration,
    intensity: source.intensity,
    required: safety.status === 'CLEAR' ? source.required : false,
    ...(source.safety_gated !== undefined ? { safetyGated: source.safety_gated } : {}),
    ...(source.notes !== undefined ? { notes: source.notes } : {}),
  };
}

export type CompositionResult =
  | { status: 'COMPOSED'; sessions: FinalWorkoutSession[]; substitutions: ExerciseSubstitutionTrace[]; decisions: CompositionDecision[] }
  | { status: 'INVALID_CONFIGURATION' | 'MISSING_EXERCISE' | 'NO_EXECUTABLE_SESSION'; reasonCodes: string[]; substitutions: ExerciseSubstitutionTrace[]; decisions: CompositionDecision[] };

function compatibleSubstitute(
  source: CatalogExercise,
  catalog: ExerciseCatalog,
  executable: (exercise: CatalogExercise) => boolean,
): CatalogExercise | undefined {
  return source.substitution.similarExerciseIds
    .map((id) => catalog.get(id))
    .find((candidate): candidate is CatalogExercise => Boolean(
      candidate
      && candidate.status === 'active'
      && candidate.availability.workoutGeneration
      && candidate.availability.substitution
      && candidate.movement.pattern === source.movement.pattern
      && candidate.target.primaryMuscle === source.target.primaryMuscle
      && executable(candidate)
    ));
}

function selectSlotIndices(
  slots: ResolvedSlot[],
  target: number,
): Set<number> {
  const selected = new Set<number>();
  const protectedIndices = new Set<number>();
  if (target > 0 && slots.length > 0) {
    selected.add(0);
    protectedIndices.add(0);
  }
  for (let index = 0; index < slots.length && selected.size < target; index += 1) {
    selected.add(index);
  }

  if (selected.size >= 2) {
    const selectedPatterns = new Set([...selected].map((index) => slots[index].movementPattern).filter(Boolean));
    const allPatterns = new Set(slots.map((slot) => slot.movementPattern).filter(Boolean));
    if (selectedPatterns.size === 1 && allPatterns.size > 1) {
      const retainedPattern = [...selectedPatterns][0];
      const replacement = slots.findIndex((slot, index) =>
        !selected.has(index) && slot.movementPattern != null && slot.movementPattern !== retainedPattern,
      );
      const replaceable = [...selected]
        .sort((left, right) => right - left)
        .find((index) => !protectedIndices.has(index));
      if (replacement >= 0 && replaceable != null) {
        selected.delete(replaceable);
        selected.add(replacement);
      }
    }
  }
  return selected;
}

export function composeTemplate(
  template: CanonicalTemplate,
  answers: QuestionnaireAnswers,
  options: {
    adaptationWeek?: number;
    safety: SafetyDecision;
    environment?: TemplateEnvironment;
    exerciseCatalog?: readonly CatalogExercise[];
  },
): CompositionResult {
  const substitutions: ExerciseSubstitutionTrace[] = [];
  const decisions: CompositionDecision[] = [];
  const missing: string[] = [];
  const unresolved: string[] = [];
  const environment = options.environment ?? template.profile.environment;
  const equipment = equipmentContextFor(answers, environment);
  const applyInventory = environment === 'home';
  const catalog = new Map<string, CatalogExercise>(
    (options.exerciseCatalog ?? EXERCISES_SEED).map((exercise) => [exercise.id, exercise]),
  );
  const executable = (exercise: CatalogExercise) => isExerciseExecutable(exercise, equipment);
  const beginner = isBeginnerExperience(answers);
  const stage = adaptationStage(options.adaptationWeek);
  const beginnerActive = beginner && stage < 3;
  const goalFamily = goalFamilyFor(answers.goal);

  const sessions = template.sessions.map((session, sessionIndex): FinalWorkoutSession => {
    const slots: ResolvedSlot[] = [];
    for (const [originalIndex, item] of session.exercises.entries()) {
      const source = catalog.get(item.exercise_id);
      if (!source) {
        missing.push(item.exercise_id);
        slots.push({
          originalIndex,
          exercise: {
            exerciseId: item.exercise_id,
            sourceExerciseId: item.exercise_id,
            sets: item.sets,
            reps: item.reps,
            duration: item.duration,
            cycles: item.cycles,
            cycleRange: item.cycleRange,
            distance: item.distance,
            intensity: item.intensity,
            notes: item.notes,
          },
        });
        continue;
      }
      let selected = source;
      if (applyInventory && !executable(selected)) {
        const replacement = compatibleSubstitute(
          selected,
          catalog,
          executable,
        );
        if (!replacement) {
          unresolved.push(`NO_SAFE_EQUIPMENT_SUBSTITUTE:${source.id}`);
          continue;
        }
        else {
          selected = replacement;
          substitutions.push({
            sessionIndex,
            fromExerciseId: source.id,
            toExerciseId: replacement.id,
            reasonCode: 'EQUIPMENT_UNAVAILABLE',
          });
        }
      }
      const adjustedSets = beginnerActive ? beginnerAdjustedSets(item.sets, stage) : item.sets;
      if (beginnerActive && adjustedSets !== item.sets) {
        decisions.push({
          reasonCode: 'BEGINNER_VOLUME_REDUCED', sessionIndex,
          exerciseId: selected.id, beforeSets: item.sets, afterSets: adjustedSets,
        });
      }
      slots.push({
        originalIndex,
        primaryMuscle: selected.target.primaryMuscle,
        movementPattern: selected.movement.pattern,
        exercise: {
          exerciseId: selected.id,
          sourceExerciseId: source.id,
          sets: adjustedSets,
          reps: item.reps,
          duration: item.duration,
          cycles: item.cycles,
          cycleRange: item.cycleRange,
          distance: item.distance,
          intensity: item.intensity,
          notes: item.notes,
          restSeconds: prescribeRestSeconds({
            movement: selected.movement,
            sessionType: session.type,
            reps: item.reps,
            goalFamily,
          }),
        },
      });
    }

    const baseCount = slots.length;
    // Beginner adaptation has already reduced working-set volume. Preserve
    // movement coverage and express short-duration pressure through sets;
    // duration may still remove low-priority slots for non-beginners.
    const durationTarget = beginnerActive
      ? baseCount
      : keepCount(baseCount, durationKeepFactor(answers.duration));
    const target = Math.min(baseCount, durationTarget);
    // muscleFocus remains questionnaire data; it does not protect, reorder or dose slots.
    const selected = selectSlotIndices(slots, target);

    if (durationTarget < baseCount) {
      decisions.push({
        reasonCode: 'DURATION_SESSION_REDUCED', sessionIndex,
        baseExerciseCount: baseCount, targetExerciseCount: durationTarget,
      });
    }
    if (beginnerActive && (answers.duration === '30' || answers.duration === '45')) {
      const desiredReductions = answers.duration === '30'
        ? Math.max(1, Math.ceil(baseCount * 0.4))
        : 1;
      const protectedIndices = new Set<number>([0]);
      const reducible = [...selected]
        .sort((left, right) => right - left)
        .filter((index) => !protectedIndices.has(index) && (slots[index].exercise.sets ?? 0) > 1);
      for (const fallbackIndex of reducible.slice(0, desiredReductions)) {
        const exercise = slots[fallbackIndex].exercise;
        const beforeSets = exercise.sets as number;
        slots[fallbackIndex] = {
          ...slots[fallbackIndex],
          exercise: { ...exercise, sets: beforeSets - 1 },
        };
        decisions.push({
          reasonCode: 'DURATION_SET_FALLBACK', sessionIndex,
          exerciseId: exercise.exerciseId, beforeSets, afterSets: beforeSets - 1,
        });
      }
    }
    if (
      !beginnerActive
      &&
      (answers.duration === '30' || answers.duration === '45')
      && durationTarget === baseCount
      && options.safety.status === 'CLEAR'
    ) {
      const fallbackIndex = [...selected]
        .sort((left, right) => right - left)
        .find((index) => (slots[index].exercise.sets ?? 0) > 1);
      if (fallbackIndex != null) {
        const exercise = slots[fallbackIndex].exercise;
        const beforeSets = exercise.sets as number;
        slots[fallbackIndex] = {
          ...slots[fallbackIndex],
          exercise: { ...exercise, sets: beforeSets - 1 },
        };
        decisions.push({
          reasonCode: 'DURATION_SET_FALLBACK', sessionIndex,
          exerciseId: exercise.exerciseId, beforeSets, afterSets: beforeSets - 1,
        });
      }
    }

    const orderedIndices = [...selected].sort((left, right) => left - right);

    const cardioFinisher = composeCardioFinisher(session, goalFamily, options.safety);
    return {
      name: session.name,
      type: session.type,
      notes: session.notes,
      ...(session.technique_guideline ? { techniqueGuideline: session.technique_guideline } : {}),
      ...(session.effort_guideline ? { effortGuideline: session.effort_guideline } : {}),
      ...(session.rest_guideline ? { restGuideline: session.rest_guideline } : {}),
      ...(session.progression_guideline ? { progressionGuideline: session.progression_guideline } : {}),
      exercises: orderedIndices.map((index) => slots[index].exercise),
      ...(session.display_name ? { displayName: session.display_name } : {}),
      ...(cardioFinisher ? { cardioFinisher } : {}),
    };
  });

  if (missing.length) {
    return { status: 'MISSING_EXERCISE', reasonCodes: missing.map(id => `MISSING_EXERCISE:${id}`), substitutions, decisions };
  }
  if (unresolved.length) {
    return { status: 'INVALID_CONFIGURATION', reasonCodes: unresolved, substitutions, decisions };
  }
  const emptySessionIndexes = sessions
    .map((session, index) => ({ session, index }))
    .filter(({ session }) => session.exercises.length < MINIMUM_EXECUTABLE_EXERCISES)
    .map(({ index }) => index);
  if (emptySessionIndexes.length) {
    return {
      status: 'NO_EXECUTABLE_SESSION',
      reasonCodes: emptySessionIndexes.map((index) => `NO_EXECUTABLE_SESSION:${index}`),
      substitutions,
      decisions,
    };
  }
  return { status: 'COMPOSED', sessions, substitutions, decisions };
}

export function exerciseExists(exerciseId: string): boolean {
  return exerciseById.has(exerciseId);
}
