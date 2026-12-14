import { describe, expect, it } from 'vitest';
import { EXERCISES_SEED } from '../../data/exercisesSeedData';
import { fromPersistedAnswers, toPersistedAnswers } from '../../lib/questionnaireAnswers';
import {
  MUSCLE_FOCUS_IDS, MUSCLE_FOCUS_VISUAL_GROUPS, muscleFocusValuesForVisualGroups,
} from '../../onboarding/muscleFocusBodyMap';
import { buildRecentSlotHistory, evolveCycle } from '../../prescriptionEvolution/cycleEvolution';
import { buildLevelPromotionAnswers } from '../../prescriptionEvolution/levelPromotion';
import { workoutExercisesFromPlan } from '../../screens/workoutScreenPlan';
import { buildInitialExerciseExecutions } from '../../workoutExecution/types';
import { buildPrescriptionInputSnapshot, questionnaireAnswersFromPrescriptionInputs } from '../../workoutLifecycle/prescriptionInputs';
import { getCanonicalTemplateV127ById } from '../canonicalCatalog';
import { MUSCLE_PRIORITY_TARGETS_V127 } from '../canonicalMusclePriorityV127';
import { WORKOUT_TEMPLATES } from '../catalog';
import { composeTemplate } from '../composition';
import { composeTemplateV127 } from '../compositionV127';
import { unrestrictedEquipmentContext } from '../equipment';
import { generateWorkoutPrescriptionRouted } from '../generatePrescription';
import { resolvePermanentSubstitutionsForSession } from '../manualSubstitutionResolver';
import { evaluateSafety } from '../safety';
import type { CanonicalTemplate, FinalWorkoutPlan, QuestionnaireAnswers, TemplateId } from '../types';
import { answersForTemplate, completeAnswers } from './fixtures';

function combinations(values: readonly string[]): string[][] {
  // Include both selection orders: persisted arrays have historically retained click order.
  return [[], ...values.map(value => [value]), ...values.flatMap(first =>
    values.filter(second => second !== first).map(second => [first, second]))];
}

const visualCombinations = combinations(MUSCLE_FOCUS_VISUAL_GROUPS);
const priorities = combinations([...new Set([...MUSCLE_FOCUS_IDS, ...MUSCLE_PRIORITY_TARGETS_V127])]);
const canonicalTemplates = Array.from({ length: 102 }, (_, i) =>
  getCanonicalTemplateV127ById(`T${String(i + 1).padStart(3, '0')}` as TemplateId));

function plan(answers: QuestionnaireAnswers, version: 'v1.27' | 'v2'): FinalWorkoutPlan {
  const level = answers.level === 'beginner' ? 'BEGINNER' : answers.level === 'advanced' ? 'ADVANCED' : 'INTERMEDIATE';
  const result = generateWorkoutPrescriptionRouted(answers, level, {}, version);
  expect(result.status).toBe('SUCCESS');
  if (result.status !== 'SUCCESS') throw new Error(JSON.stringify(result));
  return result.plan;
}

describe('muscleFocus is stored but never changes a new prescription', () => {
  it.each(canonicalTemplates.map(template => [template.id, template] as const))(
    'v1.27 %s: all zero/one/two targets preserve the entire composition', (_id, template) => {
      const before = JSON.stringify(template);
      const baseline = composeTemplateV127(template);
      for (const musclePriority of priorities) {
        expect(composeTemplateV127(template, { musclePriority })).toEqual(baseline);
      }
      expect(JSON.stringify(template)).toBe(before);
    },
  );

  it.each(WORKOUT_TEMPLATES.map(template => [template.id, template] as const))(
    'legacy %s: all targets preserve selection, ordering, sets and decisions at every duration', (_id, template) => {
      const before = JSON.stringify(template);
      for (const duration of ['30', '45', '60', '90'] as const) {
        for (const adaptationWeek of [1, 2, 3]) {
          const answers = { ...answersForTemplate(template), duration, level: 'beginner' as const };
          // Include ongoing beginner adaptation as well as the post-adaptation dose.
          const options = { adaptationWeek, safety: evaluateSafety(answers) };
          const baseline = composeTemplate(template, answers, options);
          for (const muscleFocus of priorities) {
            expect(composeTemplate(template, { ...answers, muscleFocus }, options)).toEqual(baseline);
          }
        }
        const answers = { ...answersForTemplate(template), duration };
        const options = { safety: evaluateSafety(answers) };
        const baseline = composeTemplate(template, answers, options);
        for (const muscleFocus of priorities) {
          expect(composeTemplate(template, { ...answers, muscleFocus }, options)).toEqual(baseline);
        }
      }
      // Exercise every authored slot even for home templates whose actual
      // inventory validation above fails closed before producing sessions.
      const answers = answersForTemplate(template);
      const options = { safety: evaluateSafety(answers), environment: 'gym' as const };
      const baseline = composeTemplate(template, answers, options);
      expect(baseline.status).toBe('COMPOSED');
      for (const muscleFocus of priorities) {
        expect(composeTemplate(template, { ...answers, muscleFocus }, options)).toEqual(baseline);
      }
      expect(JSON.stringify(template)).toBe(before);
    },
  );

  it.each(['v1.27', 'v2'] as const)('%s: full generated results, including identity and trace, ignore every valid preference', version => {
    const templates: readonly CanonicalTemplate[] = version === 'v1.27' ? canonicalTemplates : WORKOUT_TEMPLATES;
    for (const template of templates) {
      const answers = answersForTemplate(template);
      if (template.profile.experience_level === 'beginner') answers.level = 'beginner';
      const level = answers.level === 'beginner' ? 'BEGINNER' : answers.level === 'advanced' ? 'ADVANCED' : 'INTERMEDIATE';
      const baseline = generateWorkoutPrescriptionRouted(answers, level, {}, version);
      // Some legacy home profiles already fail closed on equipment. Their
      // complete failure result must also remain independent of this preference.
      if (version === 'v1.27') expect(baseline.status).toBe('SUCCESS');
      for (const muscleFocus of priorities) {
        expect(generateWorkoutPrescriptionRouted({ ...answers, muscleFocus }, level, {}, version)).toEqual(baseline);
      }
    }
  }, 60_000);

  it('preserves every visual selection through persistence and snapshots without feeding it into either engine', () => {
    for (const groups of visualCombinations) {
      const muscleFocus = muscleFocusValuesForVisualGroups(groups as typeof MUSCLE_FOCUS_VISUAL_GROUPS[number][]);
      const answers = completeAnswers({ muscleFocus });
      const loaded = fromPersistedAnswers(toPersistedAnswers(answers), null);
      expect(loaded.muscleFocus).toEqual(muscleFocus);
      const snapshot = buildPrescriptionInputSnapshot({ answers: loaded, currentTrainingLevel: 'INTERMEDIATE', source: 'QUESTIONNAIRE_BASELINE' });
      expect(questionnaireAnswersFromPrescriptionInputs(snapshot.inputs).muscleFocus).toEqual(muscleFocus);
      for (const version of ['v1.27', 'v2'] as const) {
        expect(plan(loaded, version)).toEqual(plan({ ...loaded, muscleFocus: [] }, version));
      }
    }
  });
});

describe('continuity after disabling muscle preferences', () => {
  const catalog = new Map(EXERCISES_SEED.map(exercise => [exercise.id, exercise]));

  it.each(['v1.27', 'v2'] as const)('%s: adaptation, promotion, evolution and permanent substitutions remain independent', version => {
    const original = completeAnswers({ level: 'beginner', days: 3, scheduleMode: 'flexible', trainingDays: [] });
    for (const muscleFocus of priorities) {
      const snapshot = buildPrescriptionInputSnapshot({ answers: { ...original, muscleFocus }, currentTrainingLevel: 'BEGINNER', source: 'QUESTIONNAIRE_BASELINE' });
      const restored = questionnaireAnswersFromPrescriptionInputs(snapshot.inputs);
      expect(restored.muscleFocus).toEqual(muscleFocus);
      // Same merge used by frequency adaptation; the answer survives but must not affect content.
      const adapted = { ...restored, days: 4, level: 'intermediate' as const };
      const promoted = buildLevelPromotionAnswers({ currentAnswers: restored, targetLevel: 'INTERMEDIATE', pinnedFrequency: 3, pinnedTrainingDays: [], scheduleMode: 'flexible' });
      for (const answers of [restored, adapted, promoted]) {
        const current = plan(answers, version);
        const baseline = plan({ ...answers, muscleFocus: [] }, version);
        expect(current).toEqual(baseline);
        const evolve = (sessions: FinalWorkoutPlan['sessions']) => evolveCycle({
          sessions, targetCycleIdentity: `renewal:${current.planId}`, catalog,
          equipmentContext: unrestrictedEquipmentContext(current.environment),
          recentSlotHistory: buildRecentSlotHistory([]),
        });
        expect(evolve(current.sessions)).toEqual(evolve(baseline.sessions));
        const evolved = evolve(current.sessions);
        expect(evolved.changedSlots).toBeGreaterThan(0);
        const preferences = new Map([['machine-flat-bench-press', 'iso-lateral-incline-chest-press-machine']]);
        current.sessions.forEach((session, index) => {
          const substitute = (ids: string[]) => resolvePermanentSubstitutionsForSession({
            sessionExerciseIds: ids, preferences, catalog,
            equipmentContext: unrestrictedEquipmentContext(current.environment),
          });
          expect(substitute(session.exercises.map(e => e.exerciseId)))
            .toEqual(substitute(baseline.sessions[index].exercises.map(e => e.exerciseId)));
          expect(workoutExercisesFromPlan(current, 'pt-BR', index).map(e => e.id)).toEqual(session.exercises.map(e => e.exerciseId));
          expect(buildInitialExerciseExecutions(session).map(e => e.exerciseId)).toEqual(session.exercises.map(e => e.exerciseId));
        });
      }
    }
  }, 60_000);

  it('does not rewrite an already stored prioritized session when loading its answers', () => {
    const historical = plan(completeAnswers(), 'v1.27');
    historical.sessions[0].exercises.reverse();
    historical.trace.musclePriorityDecisions = [{ sessionIndex: 0, reordered: true, prioritizedExerciseIds: ['cable-triceps-pushdown'] }];
    const stored = JSON.stringify(historical);
    fromPersistedAnswers(toPersistedAnswers(completeAnswers({ muscleFocus: ['arms'] })), null);
    workoutExercisesFromPlan(historical, 'pt-BR', 0);
    expect(JSON.stringify(historical)).toBe(stored);
  });
});
