import { describe,expect,it,vi } from 'vitest';

// `workoutPrograms.ts` imports `db` from `../lib/firebase`, which throws at
// module load without EXPO_PUBLIC_FIREBASE_* env vars. Mocked out exactly
// like `workoutPrograms.legacyQuestionnaire.test.ts` — every test in this
// file exercises the pre-auth LOCAL path only, which never touches `db`.
vi.mock('../../lib/firebase', () => ({
  get db() {
    return undefined;
  },
}));

import { startingLevelFromQuestionnaire } from '../../workoutLifecycle/domain';
import { completeAnswers } from '../../workoutPrescription/__tests__/fixtures';
import { generateWorkoutPrescriptionRouted } from '../../workoutPrescription/generatePrescription';
import { generationVersionForActiveProgram } from '../../workoutPrescription/generationVersion';
import { PRESCRIPTION_VERSIONS, PRESCRIPTION_VERSIONS_V127 } from '../../workoutPrescription/types';
import {
  prepareWorkoutProgramLocally,
  prepareWorkoutProgramForVersion,
  questionnaireFingerprint,
} from '../workoutPrograms';

const VALID_ANSWERS = completeAnswers({ level: 'intermediate', days: 4, place: 'gym', sex: 'm', goal: 'gain_muscle' });

describe('prepareWorkoutProgramLocally — Phase 3, Part C (pre-auth compute, local sources only)', () => {
  it('(1)(2) computes a real program using the existing Prescription Engine — no second engine', async () => {
    const result = await prepareWorkoutProgramLocally(VALID_ANSWERS);
    expect(result.status).toBe('SUCCESS');
    if (result.status !== 'SUCCESS') return;
    expect(result.plan.sessions.length).toBeGreaterThan(0);
    expect(result.templateId).toMatch(/^T\d{3}$/); // no limitation declared
  });

  it('(3) the same input always produces the same plan/templateId (deterministic, no randomness)', async () => {
    const first = await prepareWorkoutProgramLocally(VALID_ANSWERS);
    const second = await prepareWorkoutProgramLocally(VALID_ANSWERS);
    // `generatedAt` is a wall-clock read (`Date.now()`) — it is expected to
    // differ by a millisecond or two between two real calls and is NOT part
    // of the determinism claim this test makes (that claim is about the
    // computed plan itself). Every other field must match exactly.
    expect(first).toEqual({ ...second, generatedAt: (first as { generatedAt?: number }).generatedAt });
    if (first.status === 'SUCCESS' && second.status === 'SUCCESS') {
      expect(typeof first.generatedAt).toBe('number');
      expect(typeof second.generatedAt).toBe('number');
    }
  });

  it('(4)(5)(6)(7)(9) matches exactly what generateWorkoutPrescriptionRouted (the same active-version engine, self-contained — v1.27 needs no pre-loaded template) produces', async () => {
    const prepared = await prepareWorkoutProgramLocally(VALID_ANSWERS);
    expect(prepared.status).toBe('SUCCESS');
    if (prepared.status !== 'SUCCESS') return;
    const currentTrainingLevel = startingLevelFromQuestionnaire(VALID_ANSWERS.level) ?? 'INTERMEDIATE';
    const directResult = generateWorkoutPrescriptionRouted(VALID_ANSWERS, currentTrainingLevel, {}, 'v1.27');
    expect(directResult.status).toBe('SUCCESS');
    if (directResult.status !== 'SUCCESS') return;
    // Beginner/Duration/Priority/restSeconds are all baked into `sessions` —
    // full structural equality proves every one of them matches.
    expect(prepared.plan.sessions).toEqual(directResult.plan.sessions);
    expect(prepared.plan.planId).toBe(directResult.plan.planId);
  });

  it('(23) a genuinely invalid questionnaire never produces a fake/generic plan', async () => {
    const invalid = completeAnswers({ sex: null, goal: null, place: null });
    const result = await prepareWorkoutProgramLocally(invalid);
    expect(result.status).toBe('NEEDS_QUESTIONNAIRE_UPDATE');
  });

  it('(10) questionnaireFingerprint is deterministic regardless of object key order', () => {
    const a = questionnaireFingerprint(VALID_ANSWERS);
    const reordered = Object.fromEntries(Object.entries(VALID_ANSWERS).reverse()) as typeof VALID_ANSWERS;
    const b = questionnaireFingerprint(reordered);
    expect(a).toBe(b);
  });

  it('(10) questionnaireFingerprint changes when a relevant answer changes', () => {
    const a = questionnaireFingerprint(VALID_ANSWERS);
    const b = questionnaireFingerprint({ ...VALID_ANSWERS, days: 5, trainingDays: ['MON', 'TUE', 'WED', 'THU', 'FRI'] });
    expect(a).not.toBe(b);
  });
});

/**
 * Etapa 2A (A4) — `prepareWorkoutProgramForVersion` is the ONE dispatcher
 * `adaptWorkoutProgramAttempt` now calls with the ACTIVE program's own
 * version (never the global default). These tests pin its two branches
 * directly — no emulator needed, `loadTemplate` is a plain spy — proving
 * exactly what the real fix depends on: v1.27 never reads a template at
 * all, v2 always does, and neither branch can be reached by the other.
 */
describe('prepareWorkoutProgramForVersion — Etapa 2A (A4): the explicit-version dispatcher ADAPT relies on', () => {
  const currentTrainingLevel = startingLevelFromQuestionnaire(VALID_ANSWERS.level) ?? 'INTERMEDIATE';

  it('version: v1.27 never calls loadTemplate — the pipeline is entirely Firestore-free', async () => {
    const loadTemplate = vi.fn().mockResolvedValue(null);
    const result = await prepareWorkoutProgramForVersion({
      answers: VALID_ANSWERS, currentTrainingLevel, version: 'v1.27', loadTemplate,
    });
    expect(result.status).toBe('SUCCESS');
    if (result.status !== 'SUCCESS') return;
    expect(result.templateLibraryVersion).toBe(PRESCRIPTION_VERSIONS_V127.templateLibrary);
    expect(result.plan.versions.templateLibrary).toBe(PRESCRIPTION_VERSIONS_V127.templateLibrary);
    expect(loadTemplate).not.toHaveBeenCalled();
  });

  it('version: v2 always calls loadTemplate — a missing template fails as MISSING_TEMPLATE, never silently falls back to v1.27', async () => {
    const loadTemplate = vi.fn().mockResolvedValue(null);
    const result = await prepareWorkoutProgramForVersion({
      answers: VALID_ANSWERS, currentTrainingLevel, version: 'v2', loadTemplate,
    });
    expect(loadTemplate).toHaveBeenCalled();
    expect(result.status).toBe('MISSING_TEMPLATE');
  });

  it('version: v2 succeeds end to end once loadTemplate resolves a real (local) template, and stays v2-versioned', async () => {
    const { getTemplateById } = await import('../../workoutPrescription/catalog');
    const loadTemplate = vi.fn(async (templateId: Parameters<typeof getTemplateById>[0]) => getTemplateById(templateId) ?? null);
    const result = await prepareWorkoutProgramForVersion({
      answers: VALID_ANSWERS, currentTrainingLevel, version: 'v2', loadTemplate,
    });
    expect(result.status).toBe('SUCCESS');
    if (result.status !== 'SUCCESS') return;
    expect(loadTemplate).toHaveBeenCalled();
    expect(result.templateLibraryVersion).toBe(PRESCRIPTION_VERSIONS.templateLibrary);
    expect(result.plan.versions.templateLibrary).toBe(PRESCRIPTION_VERSIONS.templateLibrary);
  });

  it('the version itself is never guessed from the input answers — identical answers take whichever pipeline is explicitly requested', async () => {
    const { getTemplateById } = await import('../../workoutPrescription/catalog');
    const loadTemplate = async (templateId: Parameters<typeof getTemplateById>[0]) => getTemplateById(templateId) ?? null;
    const asV2 = await prepareWorkoutProgramForVersion({ answers: VALID_ANSWERS, currentTrainingLevel, version: 'v2', loadTemplate });
    const asV127 = await prepareWorkoutProgramForVersion({ answers: VALID_ANSWERS, currentTrainingLevel, version: 'v1.27', loadTemplate });
    expect(asV2.status).toBe('SUCCESS');
    expect(asV127.status).toBe('SUCCESS');
    if (asV2.status !== 'SUCCESS' || asV127.status !== 'SUCCESS') return;
    expect(asV2.templateLibraryVersion).toBe(PRESCRIPTION_VERSIONS.templateLibrary);
    expect(asV127.templateLibraryVersion).toBe(PRESCRIPTION_VERSIONS_V127.templateLibrary);
    expect(generationVersionForActiveProgram(PRESCRIPTION_VERSIONS.templateLibrary)).toBe('v2');
    expect(generationVersionForActiveProgram(PRESCRIPTION_VERSIONS_V127.templateLibrary)).toBe('v1.27');
  });
});
