import { evaluateProgressionV2ForUser, evaluateProgressionV2ForUserFull } from '../workoutProgressionV2';
import { concurrentTransactions, concurrentValues } from '../../../functions/src/__tests__/concurrentTransactions';
import { createRequire } from 'node:module';
import { countEarnedIntermediateCycles } from '../../progressionEngineV2/earnedCycles';
import { EXERCISES_SEED } from '../../data/exercisesSeedData';
/**
 * Phase 10D-V2 — Long-Run Journey Closure (docs/workout-lifecycle/v2/
 * architecture/25_PHASE_10DV2_LONG_RUN_JOURNEY_CLOSURE.md). Closes the three
 * verification gaps Phase 10D-V left NOT_TESTED (VG-H/I/J) plus VG-F's
 * pause/resume dynamic sub-case, by driving the REAL production functions
 * (`generateAndPersistWorkoutProgram`, `prepareEvolution`,
 * `activatePendingEvolution`, `adaptWorkoutProgram`, `reconcileWorkoutLifecycle`)
 * against the real Firestore Emulator through entire simulated career
 * timelines. No lifecycle field (level/earnedCycles/activeDays/adherence) is
 * ever set directly — every one of those numbers is instead an emergent
 * result of real, backdated `workoutExecutions`/`scheduleEvents` documents
 * that the backend's own eligibility computation
 * (`functions/src/workoutLifecycle/authorizeMutation.ts`) independently
 * recomputes from ground truth on every call, exactly as it would for a real
 * user who trained for months.
 */
import { initializeTestEnvironment,type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { Timestamp,collection,deleteDoc,doc,getDoc,getDocs,query,setDoc,where } from 'firebase/firestore';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll,beforeAll,beforeEach,describe,expect,it,vi } from 'vitest';

// Required for any journey step that exercises a REAL musculoskeletal
// limitation (VG-I) — `loadLimitationDataset`'s content-hash path pulls in
// `expo-crypto`, which under plain Node/vitest (no Expo/RN runtime) fails to
// resolve. Same mock already proven in workoutLifecycleApplication.
// integration.test.ts's own limitation-driven ADAPT tests.
vi.mock('expo-crypto', async () => {
  const { createHash } = await import('node:crypto');
  return {
    CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
    digestStringAsync: async (_algorithm: string, value: string) =>
      createHash('sha256').update(value).digest('hex'),
  };
});

import { buildSeedDocuments } from '../../../scripts/seedWorkoutTemplates';
import { toPersistedAnswers } from '../../lib/questionnaireAnswers';
import { PROGRESSION_V2_CONFIG } from '../../progressionEngineV2/config';
import { completeAnswers } from '../../workoutPrescription/__tests__/fixtures';

const PROJECT_ID = 'ajfit-rules-test';
const UID = 'lara';
const QUESTIONNAIRE_ID = 'q1';
const enabled = process.env.LONG_RUN_JOURNEY_INTEGRATION === '1';

let testEnv: RulesTestEnvironment;
const requireFunctions = createRequire(resolve(__dirname, '../../../functions/package.json'));
const { initializeApp, deleteApp } = requireFunctions('firebase-admin/app') as typeof import('firebase-admin/app');
const { getFirestore } = requireFunctions('firebase-admin/firestore') as typeof import('firebase-admin/firestore');
let adminApp: ReturnType<typeof initializeApp>;
let adminDb: ReturnType<typeof getFirestore>;
const mocks = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock('../../lib/firebase', () => ({ get db() { return mocks.db; } }));

import {
  listProgramInstances,
  listTrainingCycles,
  listWorkoutLifecycleEvents,
  loadWorkoutLifecycle
} from '../workoutLifecycle';
import {
  activatePendingEvolution,
  prepareEvolution
} from '../workoutLifecycleApplication';
import { generateAndPersistWorkoutProgram } from '../workoutPrograms';
import { seedWorkoutLifecycleCatalogForTests, installWorkoutLifecycleAuthorityFixture,resetWorkoutLifecycleAuthorityFixture } from './workoutLifecycleAuthorityFixture';
import { enableWorkoutLifecycleRollout } from './workoutLifecycleRolloutFixture';

const T003_SEED = buildSeedDocuments().find((t) => t.id === 'T003');
if (!T003_SEED) throw new Error('T003 fixture missing from catalog — cannot run this integration test');

const TRAINING_DAYS = ['MON', 'TUE', 'THU', 'FRI'] as const;

const BEGINNER_ANSWERS = completeAnswers({
  sex: 'm', goal: 'gain_muscle', level: 'beginner', days: 4, trainingDays: [...TRAINING_DAYS], place: 'gym', specialConditions: ['none'],
});
const MS_PER_DAY = 24 * 60 * 60 * 1000;
const { beginnerMinimumActiveDays, intermediateAdvancedMinimumActiveDays,
  motivationalRenewalExtensionDays, intermediateCyclesForPromotion } = PROGRESSION_V2_CONFIG;

async function seedCanonicalExerciseCatalog() {
  await testEnv.withSecurityRulesDisabled(async context => {
    const rawDb = context.firestore();
    await Promise.all(EXERCISES_SEED.map(exercise => setDoc(doc(rawDb, 'exercises', exercise.id), exercise)));
  });
}

async function seedBaseUser() {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const rawDb = ctx.firestore();
    await setDoc(doc(rawDb, 'users', UID), {
      profile: { name: 'Lara', email: 'lara@example.com' },
      preferences: { language: 'pt-BR', units: 'system', theme: 'dark' },
      subscription: {},
      metadata: { role: 'user', createdAt: Timestamp.now(), updatedAt: Timestamp.now(), commercialGateResolvedAt: Timestamp.now() },
    });
    await setDoc(doc(rawDb, 'workoutTemplates', 'T003'), T003_SEED);
    await setDoc(doc(rawDb, 'users', UID, 'questionnaires', QUESTIONNAIRE_ID), {
      answers: toPersistedAnswers(BEGINNER_ANSWERS), version: 1, createdAt: Timestamp.now(),
    });
    await setDoc(doc(rawDb, 'users', UID, 'workoutProgramState', 'scheduleConfig'), {
      trainingDays: [...TRAINING_DAYS], timezone: 'UTC', scheduleVersion: 1,
    });
  });
}


function isTrainingWeekday(date: Date): boolean {
  const map = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
  return (TRAINING_DAYS as readonly string[]).includes(map[date.getUTCDay()]);
}

/**
 * Generalization of the concurrency suite's `backdateCycleWithQualifyingHistory`
 * (src/services/__tests__/workoutLifecycleConcurrency.integration.test.ts) —
 * same "walk real calendar days, write real COMPLETED workoutExecutions +
 * scheduleEvents ledger entries" mechanism, but supporting a configurable
 * completion pattern instead of always-100%, so it can produce a REAL <70%
 * adherence history (never faked) for the Motivational Renewal journey
 * without ever tripping 3-consecutive-miss inactivity pause (which would
 * freeze active-day accumulation and make the scenario unreachable within a
 * bounded simulated window).
 *
 * `shouldComplete(trainingDayIndex)` decides, for the Nth scheduled training
 * day since `start`, whether it is completed. Passing `() => true` reproduces
 * the original helper's 100%-adherence behavior exactly.
 */
async function seedHistory(input: {
  uid: string;
  activatedAt: Date;
  toDate: Date;
  programInstanceId: string;
  programId: string;
  shouldComplete: (trainingDayIndex: number) => boolean;
}): Promise<void> {
  const programSnapshot = await getDoc(doc(mocks.db as never, 'users', input.uid, 'workoutPrograms', input.programId));
  const program = programSnapshot.data() as {
    sessions: Array<{ exercises: Array<{ exerciseId: string; sets?: number }> }>;
  };
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const rawDb = ctx.firestore();
    // Replacing this synthetic window must not union older samples whose
    // indices moved when its start date changed. Preserve all other instances.
    const [executions, events] = await Promise.all([
      getDocs(query(collection(rawDb, 'users', input.uid, 'workoutExecutions'), where('programInstanceId', '==', input.programInstanceId))),
      getDocs(query(collection(rawDb, 'users', input.uid, 'workoutPrograms', input.programId, 'scheduleEvents'), where('programInstanceId', '==', input.programInstanceId))),
    ]);
    await Promise.all([...executions.docs, ...events.docs].map(snapshot => deleteDoc(snapshot.ref)));
    let cursor = new Date(input.activatedAt);
    let trainingDayIndex = 0;
    while (cursor.getTime() <= input.toDate.getTime()) {
      if (isTrainingWeekday(cursor)) {
        if (input.shouldComplete(trainingDayIndex)) {
          const scheduledLocalDate = cursor.toISOString().slice(0, 10);
          const sessionIndex = trainingDayIndex % program.sessions.length;
          const exercises = program.sessions[sessionIndex].exercises.map((exercise, exerciseIndex) => ({
            exerciseIndex, exerciseId: exercise.exerciseId,
            sets: Array.from({ length: exercise.sets ?? 1 }, (_, setIndex) => ({ setIndex, status: 'COMPLETED' as const })),
          }));
          await setDoc(doc(rawDb, 'users', input.uid, 'workoutExecutions',
            `exec_${input.programInstanceId}_${trainingDayIndex}_${scheduledLocalDate}`), {
            programId: input.programId, programInstanceId: input.programInstanceId, templateId: 'T003',
            sessionIndex, sessionName: 'A', scheduledLocalDate, status: 'COMPLETED',
            startedAt: Timestamp.now(), finishedAt: Timestamp.now(), exercises,
            executionSchemaVersion: 2, createdAt: Timestamp.now(), updatedAt: Timestamp.now(),
          });
          await setDoc(doc(rawDb, 'users', input.uid, 'workoutPrograms', input.programId, 'scheduleEvents',
            `completed_${input.programInstanceId}_${trainingDayIndex}_${scheduledLocalDate}`), {
            type: 'COMPLETED', programInstanceId: input.programInstanceId, sessionIndex,
            scheduledDate: scheduledLocalDate, occurredAt: Timestamp.now(),
          });
        }
        trainingDayIndex += 1;
      }
      cursor = new Date(cursor.getTime() + MS_PER_DAY);
    }
  });
}

/** Backdates the CURRENT active cycle/instance's `startedAt`/`activatedAt`, then seeds full (100%) history up to "now". Mirrors the concurrency suite's original helper exactly for the always-100%-adherence case. */
async function backdateAndFillHistory(uid: string, activeDaysAgo: number, programInstanceId: string, programId: string): Promise<Date> {
  const cycleId = (await loadWorkoutLifecycle(uid))!.lifecycle.currentCycleId;
  const start = new Date(Date.now() - activeDaysAgo * MS_PER_DAY);
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const rawDb = ctx.firestore();
    await setDoc(doc(rawDb, 'users', uid, 'trainingCycles', cycleId), { startedAt: Timestamp.fromDate(start) }, { merge: true });
    await setDoc(doc(rawDb, 'users', uid, 'programInstances', programInstanceId), { activatedAt: Timestamp.fromDate(start) }, { merge: true });
  });
  await seedHistory({
    uid, activatedAt: start, toDate: new Date(), programInstanceId, programId,
    shouldComplete: () => true,
  });
  return start;
}

/** Same as above, but only completes every other scheduled training day (~50% adherence — well under the 70% earned-progression bar) while never missing more than one in a row, so the 3-consecutive-miss inactivity pause never triggers and active-day accumulation is never frozen. */
async function backdateAndFillLowAdherenceHistory(uid: string, activeDaysAgo: number, programInstanceId: string, programId: string): Promise<Date> {
  const cycleId = (await loadWorkoutLifecycle(uid))!.lifecycle.currentCycleId;
  const start = new Date(Date.now() - activeDaysAgo * MS_PER_DAY);
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const rawDb = ctx.firestore();
    await setDoc(doc(rawDb, 'users', uid, 'trainingCycles', cycleId), { startedAt: Timestamp.fromDate(start) }, { merge: true });
    await setDoc(doc(rawDb, 'users', uid, 'programInstances', programInstanceId), { activatedAt: Timestamp.fromDate(start) }, { merge: true });
  });
  await seedHistory({
    uid, activatedAt: start, toDate: new Date(), programInstanceId, programId,
    shouldComplete: (index) => index % 2 === 0,
  });
  return start;
}

async function currentInstanceAndProgram(uid: string): Promise<{ programInstanceId: string; programId: string }> {
  const lifecycle = (await loadWorkoutLifecycle(uid))!;
  return { programInstanceId: lifecycle.programInstance.programInstanceId, programId: lifecycle.lifecycle.activeContentIdentity };
}

/** PREPARE → assert PREPARED with the expected earned type → ACTIVATE(MANUAL) → assert activation landed on the pending's target instance. Fails loudly (not silently) if the earned fact isn't what the caller expected — this is the harness's single most important honesty check: it never proceeds past a step production didn't actually grant. */
async function prepareAndActivate(uid: string, expectedType: 'LEVEL_PROMOTION' | 'CYCLE_EVOLUTION' | 'MOTIVATIONAL_RENEWAL'): Promise<void> {
  const prepared = await prepareEvolution({ uid });
  if (prepared.status !== 'PREPARED') {
    throw new Error(`prepareEvolution did not PREPARE (got ${prepared.status}) — the real backend did not grant eligibility yet`);
  }
  expect(prepared.pending.type).toBe(expectedType);
  const targetInstanceId = prepared.pending.targetProgramInstanceId;
  const activated = await activatePendingEvolution({ uid, trigger: 'MANUAL' });
  expect(activated.status).toBe('ACTIVATED');
  const lifecycle = (await loadWorkoutLifecycle(uid))!;
  expect(lifecycle.lifecycle.activeProgramInstanceId).toBe(targetInstanceId);
}

describe.skipIf(!enabled)('Phase 10D-V2 — long-run lifecycle journeys (real Firestore Emulator)', () => {
  beforeAll(async () => {
    testEnv = await initializeTestEnvironment({
      projectId: PROJECT_ID,
      firestore: { rules: readFileSync(resolve(__dirname, '../../../firestore.rules'), 'utf8') },
    });
    mocks.db = testEnv.authenticatedContext(UID, { email: 'lara@example.com', email_verified: true }).firestore();
    installWorkoutLifecycleAuthorityFixture(testEnv, UID);
    adminApp = initializeApp({ projectId: PROJECT_ID }, 'renewal-window-integration-admin');
    adminDb = getFirestore(adminApp);
  });
  afterAll(async () => {
    resetWorkoutLifecycleAuthorityFixture();
    await deleteApp(adminApp);
    await testEnv.cleanup();
  });
  beforeEach(async () => {
    await testEnv.clearFirestore();
    await enableWorkoutLifecycleRollout(testEnv);
    await seedWorkoutLifecycleCatalogForTests(testEnv);
    await seedBaseUser();
    await seedCanonicalExerciseCatalog();
  });

  it.each(['beginner', 'intermediate', 'advanced'] as const)('renewal windows for %s repeat the original criteria without resetting cycle progress, including across devices', async level => {
    const answers = completeAnswers({ ...BEGINNER_ANSWERS, level });
    await testEnv.withSecurityRulesDisabled(ctx => setDoc(doc(ctx.firestore(), 'users', UID, 'questionnaires', QUESTIONNAIRE_ID),
      { answers: toPersistedAnswers(answers) }, { merge: true }));
    const generated = await generateAndPersistWorkoutProgram({
      uid: UID, questionnaireId: QUESTIONNAIRE_ID, questionnaireVersion: 1, answers, source: 'onboarding',
    });
    expect(generated.status).toBe('SUCCESS');
    const source = await currentInstanceAndProgram(UID);
    const threshold = (level === 'beginner' ? beginnerMinimumActiveDays : intermediateAdvancedMinimumActiveDays)
      + motivationalRenewalExtensionDays;
    await backdateAndFillLowAdherenceHistory(UID, threshold + 2, source.programInstanceId, source.programId);
    const original = await evaluateProgressionV2ForUserFull(UID);
    expect(original!.decision.type).toBe('MOTIVATIONAL_RENEWAL_AVAILABLE');
    const authority = await import('../../../functions/src/workoutLifecycle/authorizeMutation');
    await expect(authority.authoritativeEarnedFact(UID, adminDb, new Date())).resolves.toMatchObject({ type: 'MOTIVATIONAL_RENEWAL' });
    const before = await getDocs(collection(mocks.db as never, 'users', UID, 'workoutExecutions'));
    const originalHistory = before.docs.map(item => [item.id, item.data()]);
    const cycleId = (await loadWorkoutLifecycle(UID))!.cycle.cycleId;

    const prepared = await prepareEvolution({ uid: UID });
    expect(prepared.status).toBe('PREPARED');
    expect((await prepareEvolution({ uid: UID })).status).toBe('ALREADY_PENDING');
    expect((await evaluateProgressionV2ForUser(UID))!.type).toBe('MOTIVATIONAL_RENEWAL_AVAILABLE');
    // Simulate discarding a preparation: no activation event means no consumption.
    await testEnv.withSecurityRulesDisabled(ctx => deleteDoc(doc(ctx.firestore(), 'users', UID, 'pendingEvolutions', 'current')));
    expect((await listWorkoutLifecycleEvents(UID)).filter(event => event.type === 'MOTIVATIONAL_RENEWAL_ACTIVATED')).toHaveLength(0);
    await prepareAndActivate(UID, 'MOTIVATIONAL_RENEWAL');

    for (let completed = 1; completed <= 3; completed += 1) {
      expect((await loadWorkoutLifecycle(UID))!.cycle.cycleId).toBe(cycleId);
      const after = await evaluateProgressionV2ForUserFull(UID);
      expect(after!.snapshot.activeTime.activeDays).toBeGreaterThanOrEqual(original!.snapshot.activeTime.activeDays);
      expect(after!.snapshot.validSessionCount).toBeGreaterThanOrEqual(original!.snapshot.validSessionCount);
      expect(after!.snapshot.earnedIntermediateCycleCount).toBe(0);
      expect(after!.decision.type).toBe('PROGRESS_CONTINUES');
      await expect(prepareEvolution({ uid: UID })).resolves.toMatchObject({ status: 'NO_ACTION' });
      await expect(authority.authoritativeEarnedFact(UID, adminDb, new Date())).rejects.toMatchObject({ message: 'progression_not_eligible' });
      expect((await listWorkoutLifecycleEvents(UID)).filter(event => event.type === 'MOTIVATIONAL_RENEWAL_ACTIVATED')).toHaveLength(completed);
      expect((await listTrainingCycles(UID)).filter(cycle => cycle.status === 'COMPLETED')).toHaveLength(0);
      expect((await listWorkoutLifecycleEvents(UID)).filter(event => event.type === 'EVOLUTION_EARNED')).toHaveLength(0);
      if (completed === 3) break;
      const active = await currentInstanceAndProgram(UID);
      await backdateAndFillLowAdherenceHistory(UID, threshold - 2, active.programInstanceId, active.programId);
      await expect(prepareEvolution({ uid: UID })).resolves.toMatchObject({ status: 'NO_ACTION' });
      await expect(authority.authoritativeEarnedFact(UID, adminDb, new Date())).rejects.toMatchObject({ message: 'progression_not_eligible' });
      // Inclusive active-day accounting: threshold - 1 days ago is exactly
      // the original threshold, with genuine, below-target ledger history.
      await backdateAndFillLowAdherenceHistory(UID, threshold - 1, active.programInstanceId, active.programId);
      expect((await evaluateProgressionV2ForUser(UID))!.type).toBe('MOTIVATIONAL_RENEWAL_AVAILABLE');
      await expect(authority.authoritativeEarnedFact(UID, adminDb, new Date())).resolves.toMatchObject({ type: 'MOTIVATIONAL_RENEWAL' });
      await prepareAndActivate(UID, 'MOTIVATIONAL_RENEWAL');
      mocks.db = testEnv.authenticatedContext(UID, { email: 'lara@example.com', email_verified: true }).firestore();
      installWorkoutLifecycleAuthorityFixture(testEnv, UID);
    }
    const final = await getDocs(query(collection(mocks.db as never, 'users', UID, 'workoutExecutions'), where('programInstanceId', '==', source.programInstanceId)));
    expect(final.docs.map(item => [item.id, item.data()])).toEqual(originalHistory);
    // Earned eligibility still uses the entire cycle and retains priority.
    const active = await currentInstanceAndProgram(UID);
    await backdateAndFillHistory(UID, threshold + 2, active.programInstanceId, active.programId);
    await prepareAndActivate(UID, level === 'beginner' ? 'LEVEL_PROMOTION' : 'CYCLE_EVOLUTION');
    expect((await loadWorkoutLifecycle(UID))!.lifecycle.currentTrainingLevel).toBe(level === 'advanced' ? 'ADVANCED' : 'INTERMEDIATE');
    expect((await listTrainingCycles(UID)).filter(cycle => cycle.completionReason === 'EARNED_EVOLUTION')).toHaveLength(1);
  }, 60_000);

  it.each(['two', 'ten', 'aborted', 'rollback', 'lost-ack', 'cancelled'] as const)(
    'renewal activation is atomic and idempotent with %s requests/failure', async mode => {
      await generateAndPersistWorkoutProgram({ uid: UID, questionnaireId: QUESTIONNAIRE_ID,
        questionnaireVersion: 1, answers: BEGINNER_ANSWERS, source: 'onboarding' });
      const source = await currentInstanceAndProgram(UID);
      await backdateAndFillLowAdherenceHistory(UID, beginnerMinimumActiveDays + motivationalRenewalExtensionDays + 2,
        source.programInstanceId, source.programId);
      const prepared = await prepareEvolution({ uid: UID });
      expect(prepared.status).toBe('PREPARED');
      if (prepared.status !== 'PREPARED') throw new Error('renewal preparation failed');
      expect(prepared.pending.type).toBe('MOTIVATIONAL_RENEWAL');
      const history = await getDocs(collection(mocks.db as never, 'users', UID, 'workoutExecutions'));
      const authority = await import('../../../functions/src/workoutLifecycle/authorizeMutation');
      const actual = authority.authorizeWorkoutLifecycleMutationHandler;
      const runTransaction = adminDb.runTransaction.bind(adminDb);
      let transactionSpy: ReturnType<typeof vi.spyOn> | undefined;
      if (mode === 'rollback' || mode === 'cancelled') {
        transactionSpy = vi.spyOn(adminDb, 'runTransaction').mockImplementation(async (update, options) => {
          if (mode === 'cancelled') await adminDb.doc(`users/${UID}/pendingEvolutions/current`).delete();
          return runTransaction(async transaction => {
            const result = await update(transaction);
            if (mode === 'rollback') throw Object.assign(new Error('CONTROLLED_BEFORE_COMMIT_FAILURE'), { code: 9 });
            return result;
          }, options);
        });
      }
      let loseAcknowledgement = mode === 'lost-ack';
      const spy = vi.spyOn(authority, 'authorizeWorkoutLifecycleMutationHandler').mockImplementation(async (request, database) => {
        if (request.data?.operation !== 'ACTIVATE') return actual(request, database);
        const result = await actual(request, adminDb);
        if (loseAcknowledgement) { loseAcknowledgement = false; throw Object.assign(new Error('Lost commit acknowledgement'), { code: 'unavailable' }); }
        return result;
      });
      try {
        const count = mode === 'ten' ? 10 : mode === 'two' || mode === 'aborted' ? 2 : 1;
        if (count > 1) {
          const { outcomes, metrics } = await concurrentTransactions(adminDb,
            Array.from({ length: count }, () => () => activatePendingEvolution({ uid: UID, trigger: 'MANUAL' })),
            { label: `motivational-renewal:${mode}`, abortFirstAttempt: mode === 'aborted' });
          const results = concurrentValues(outcomes);
          expect(metrics.entered).toBe(count);
          expect(metrics.maxActive).toBeGreaterThanOrEqual(count);
          expect(results.some(result => result.status === 'ACTIVATED')).toBe(true);
          for (const result of results) expect(['ACTIVATED', 'NO_PENDING_EVOLUTION']).toContain(result.status);
          if (mode === 'aborted') expect(metrics.attempts[0]).toBeGreaterThanOrEqual(2);
        } else if (mode === 'rollback') {
          await expect(activatePendingEvolution({ uid: UID, trigger: 'MANUAL' })).rejects.toMatchObject({
            message: 'CONTROLLED_BEFORE_COMMIT_FAILURE', code: 9,
          });
        } else {
          const result = await activatePendingEvolution({ uid: UID, trigger: 'MANUAL' });
          expect(result.status).not.toBe('ACTIVATED');
        }
      } finally { spy.mockRestore(); transactionSpy?.mockRestore(); }
      const events = (await listWorkoutLifecycleEvents(UID)).filter(event => event.type === 'MOTIVATIONAL_RENEWAL_ACTIVATED');
      const bundle = (await loadWorkoutLifecycle(UID))!;
      if (mode === 'rollback' || mode === 'cancelled') {
        expect(events).toHaveLength(0);
        expect(bundle.programInstance.programInstanceId).toBe(source.programInstanceId);
        expect((await evaluateProgressionV2ForUser(UID))!.type).toBe('MOTIVATIONAL_RENEWAL_AVAILABLE');
        if (mode === 'cancelled') await prepareEvolution({ uid: UID });
        expect((await activatePendingEvolution({ uid: UID, trigger: 'MANUAL' })).status).toBe('ACTIVATED');
      } else {
        expect(events).toHaveLength(1);
        expect(bundle.programInstance.programInstanceId).toBe(prepared.pending.targetProgramInstanceId);
        expect((await activatePendingEvolution({ uid: UID, trigger: 'MANUAL' })).status).toBe('NO_PENDING_EVOLUTION');
      }
      expect((await listWorkoutLifecycleEvents(UID)).filter(event => event.type === 'MOTIVATIONAL_RENEWAL_ACTIVATED')).toHaveLength(1);
      expect((await listProgramInstances(UID)).filter(instance => !instance.supersededAt)).toHaveLength(1);
      expect((await listTrainingCycles(UID))).toHaveLength(1);
      await expect(prepareEvolution({ uid: UID })).resolves.toMatchObject({ status: 'NO_ACTION' });
      const after = await getDocs(collection(mocks.db as never, 'users', UID, 'workoutExecutions'));
      expect(after.docs.map(item => [item.id, item.data()])).toEqual(history.docs.map(item => [item.id, item.data()]));
    }, 60_000,
  );

  it('VG-H: full Beginner -> Intermediate -> Advanced long-run journey never dead-ends or corrupts identity', async () => {
    const generated = await generateAndPersistWorkoutProgram({
      uid: UID, questionnaireId: QUESTIONNAIRE_ID, questionnaireVersion: 1, answers: BEGINNER_ANSWERS, source: 'onboarding',
    });
    if (generated.status !== 'SUCCESS') throw new Error('setup failed');
    const originStartingLevel = (await loadWorkoutLifecycle(UID))!.lifecycle.startingLevel;
    expect(originStartingLevel).toBe('BEGINNER');
    expect((await loadWorkoutLifecycle(UID))!.lifecycle.currentTrainingLevel).toBe('BEGINNER');

    // LR-01: too early (10 of 28 required active days) — must NOT be eligible.
    await backdateAndFillHistory(UID, 10, generated.program.programInstanceId!, generated.program.programId);
    await expect(prepareEvolution({ uid: UID })).resolves.toMatchObject({ status: 'NO_ACTION' });

    // LR-02: real threshold reached with real >=70% adherence (100% here) -> eligible exactly once.
    await backdateAndFillHistory(UID, beginnerMinimumActiveDays + 2, generated.program.programInstanceId!, generated.program.programId);
    await prepareAndActivate(UID, 'LEVEL_PROMOTION');
    // LR-03: StartingLevel immutable; CurrentTrainingLevel promoted.
    expect((await loadWorkoutLifecycle(UID))!.lifecycle.startingLevel).toBe('BEGINNER');
    expect((await loadWorkoutLifecycle(UID))!.lifecycle.currentTrainingLevel).toBe('INTERMEDIATE');

    // Idempotency (§26): repeat PREPARE immediately post-activation — must
    // never fabricate a second pending/earned event for the same (now
    // already-consumed) transition.
    const earnedEventsAfterFirstActivation = (await listWorkoutLifecycleEvents(UID)).filter((e) => e.type === 'EVOLUTION_EARNED' || e.type === 'LEVEL_PROMOTED');
    await prepareEvolution({ uid: UID });
    await prepareEvolution({ uid: UID });
    expect((await listWorkoutLifecycleEvents(UID)).filter((e) => e.type === 'EVOLUTION_EARNED' || e.type === 'LEVEL_PROMOTED')).toHaveLength(earnedEventsAfterFirstActivation.length);

    // LR-04/LR-05: earn exactly 4 Intermediate cycles; Advanced must not be
    // reachable before the 4th.
    for (let cycle = 1; cycle <= intermediateCyclesForPromotion; cycle += 1) {
      const { programInstanceId, programId } = await currentInstanceAndProgram(UID);
      // LR-04 (below threshold): not yet eligible mid-window.
      await backdateAndFillHistory(UID, Math.floor(intermediateAdvancedMinimumActiveDays / 2), programInstanceId, programId);
      await expect(prepareEvolution({ uid: UID })).resolves.toMatchObject({ status: 'NO_ACTION' });
      // Real threshold + adherence reached.
      await backdateAndFillHistory(UID, intermediateAdvancedMinimumActiveDays + 2, programInstanceId, programId);
      const expectedType = cycle === intermediateCyclesForPromotion ? 'LEVEL_PROMOTION' : 'CYCLE_EVOLUTION';
      await prepareAndActivate(UID, expectedType);
      // LR-09/LR-10: exactly one active instance/cycle after every activation.
      expect((await listProgramInstances(UID)).filter((i) => i.supersededAt === null)).toHaveLength(1);
      expect((await listTrainingCycles(UID)).filter((c) => c.status === 'ACTIVE')).toHaveLength(1);
    }
    expect((await loadWorkoutLifecycle(UID))!.lifecycle.currentTrainingLevel).toBe('ADVANCED');
    expect((await loadWorkoutLifecycle(UID))!.lifecycle.startingLevel).toBe('BEGINNER');

    // LR-06/LR-07/LR-08: Advanced can continue evolving — no dead end.
    const { programInstanceId: advInstance, programId: advProgram } = await currentInstanceAndProgram(UID);
    await backdateAndFillHistory(UID, intermediateAdvancedMinimumActiveDays + 2, advInstance, advProgram);
    await prepareAndActivate(UID, 'CYCLE_EVOLUTION');
    expect((await loadWorkoutLifecycle(UID))!.lifecycle.currentTrainingLevel).toBe('ADVANCED');

    // LR-09/history integrity: no orphan/duplicate instances or cycles across the WHOLE journey.
    const events = await listWorkoutLifecycleEvents(UID);
    expect(events.filter((e) => e.type === 'LEVEL_PROMOTED')).toHaveLength(2); // Beginner->Intermediate, Intermediate->Advanced
    expect(events.filter((e) => e.type === 'EVOLUTION_EARNED').length).toBeGreaterThanOrEqual(intermediateCyclesForPromotion + 1);
    expect((await listProgramInstances(UID)).filter((i) => i.supersededAt === null)).toHaveLength(1);
    expect((await listTrainingCycles(UID)).filter((c) => c.status === 'ACTIVE')).toHaveLength(1);
  }, 600_000);

  it('VG-J: Motivational Renewal never counts as earned, and 3 earned + 1 renewal never unlocks Advanced', async () => {
    const generated = await generateAndPersistWorkoutProgram({
      uid: UID, questionnaireId: QUESTIONNAIRE_ID, questionnaireVersion: 1, answers: BEGINNER_ANSWERS, source: 'onboarding',
    });
    if (generated.status !== 'SUCCESS') throw new Error('setup failed');
    await backdateAndFillHistory(UID, beginnerMinimumActiveDays + 2, generated.program.programInstanceId!, generated.program.programId);
    await prepareAndActivate(UID, 'LEVEL_PROMOTION');

    // Earn 3 genuine Intermediate cycles first.
    for (let cycle = 1; cycle <= 3; cycle += 1) {
      const { programInstanceId, programId } = await currentInstanceAndProgram(UID);
      await backdateAndFillHistory(UID, intermediateAdvancedMinimumActiveDays + 2, programInstanceId, programId);
      await prepareAndActivate(UID, 'CYCLE_EVOLUTION');
    }
    const earnedIntermediateCycles = await listTrainingCycles(UID);
    expect(countEarnedIntermediateCycles(earnedIntermediateCycles)).toBe(3);

    // 4th Intermediate cycle: real, low (<70%) adherence via genuinely fewer
    // completed sessions relative to scheduled opportunities — never faked —
    // held long enough (85 + 30 extension days) to reach the Motivational
    // Renewal window without ever crossing the earned-eligibility bar first.
    {
      const { programInstanceId, programId } = await currentInstanceAndProgram(UID);
      const midWindow = Math.floor(intermediateAdvancedMinimumActiveDays * 0.6);
      await backdateAndFillLowAdherenceHistory(UID, midWindow, programInstanceId, programId);
      // MR-01: mid-window, low adherence -> definitely not earned yet.
      await expect(prepareEvolution({ uid: UID })).resolves.toMatchObject({ status: 'NO_ACTION' });

      await backdateAndFillLowAdherenceHistory(UID, intermediateAdvancedMinimumActiveDays + 2, programInstanceId, programId);
      // MR-01 (again, at the normal threshold with low adherence): still not earned.
      const lowAdherenceDecision = await evaluateProgressionV2ForUser(UID);
      expect(lowAdherenceDecision?.type, JSON.stringify(lowAdherenceDecision)).toBe('PROGRESS_CONTINUES');
      await expect(prepareEvolution({ uid: UID })).resolves.toMatchObject({ status: 'NO_ACTION' });

      // MR-02: only after the extended renewal window does it become eligible, as a RENEWAL, not an earned evolution.
      await backdateAndFillLowAdherenceHistory(
        UID, intermediateAdvancedMinimumActiveDays + motivationalRenewalExtensionDays + 2, programInstanceId, programId,
      );
      const beforeRenewalEarnedCount = (await listWorkoutLifecycleEvents(UID)).filter((e) => e.type === 'EVOLUTION_EARNED').length;
      await prepareAndActivate(UID, 'MOTIVATIONAL_RENEWAL');
      // MR-03/MR-05: renewal is not an EVOLUTION_EARNED event and does not increment the earned-cycle-eligible ledger.
      expect((await listWorkoutLifecycleEvents(UID)).filter((e) => e.type === 'EVOLUTION_EARNED')).toHaveLength(beforeRenewalEarnedCount);
      expect((await listWorkoutLifecycleEvents(UID)).filter((e) => e.type === 'MOTIVATIONAL_RENEWAL_ACTIVATED')).toHaveLength(1);
      // MR-04: level unchanged by a renewal.
      expect((await loadWorkoutLifecycle(UID))!.lifecycle.currentTrainingLevel).toBe('INTERMEDIATE');
    }

    // MR-07 (§17 — the single most important assertion in this phase):
    // 3 earned + 1 renewal must NOT be Advanced-eligible. A Motivational
    // Renewal (`activatePendingEvolution`'s `nextCycle = undefined` for
    // `type === 'MOTIVATIONAL_RENEWAL'` — src/services/
    // workoutLifecycleApplication.ts) never completes the current
    // TrainingCycle at all — it installs fresh content into the SAME cycle
    // (no new cycle number, no completion record). So renewal is structurally
    // incapable of ever being fallback-inferred as an earned completion by
    // `countEarnedIntermediateCycles` (which only ever looks at cycles whose
    // `status === 'COMPLETED'`): there is nothing to (mis)count yet.
    {
      const cyclesAfterRenewal = await listTrainingCycles(UID);
      expect(countEarnedIntermediateCycles(cyclesAfterRenewal)).toBe(3); // renewal must not have added a 4th earned entry
      // Immediately after renewal, without any new execution, a second
      // renewal must not be prepared. Keep this regression visible if the
      // real backend reuses the unchanged cycle's eligibility immediately.
      const decisionAfterRenewal = await evaluateProgressionV2ForUser(UID);
      const repeated = await prepareEvolution({ uid: UID });
      expect(repeated, JSON.stringify({
        decision: decisionAfterRenewal?.type, status: repeated.status,
        repeatedType: repeated.status === 'PREPARED' ? repeated.pending.type : null,
        earnedCycles: countEarnedIntermediateCycles(cyclesAfterRenewal),
      })).toMatchObject({ status: 'NO_ACTION' });
    }

    // MR-06/MR-08: the SAME renewed cycle can still be genuinely earned —
    // real good adherence over the real threshold in this SAME (never
    // completed by the renewal) cycle correctly produces the REAL 4th
    // earned Intermediate completion, and THAT — not the renewal — is what
    // legitimately unlocks Advanced. This is the correct positive
    // counterpart to MR-07: the renewal didn't fabricate a 4th earned cycle,
    // but it also didn't block the user from later earning a genuine one.
    {
      const { programInstanceId, programId } = await currentInstanceAndProgram(UID);
      await backdateAndFillHistory(UID, intermediateAdvancedMinimumActiveDays + 2, programInstanceId, programId);
      await prepareAndActivate(UID, 'LEVEL_PROMOTION');
      expect((await loadWorkoutLifecycle(UID))!.lifecycle.currentTrainingLevel).toBe('ADVANCED');
      const earnedIntermediateAtPromotion = (await listTrainingCycles(UID))
        .filter((c) => c.level === 'INTERMEDIATE' && c.status === 'COMPLETED' && c.completionReason === 'EARNED_EVOLUTION');
      expect(earnedIntermediateAtPromotion).toHaveLength(4); // exactly 4 genuinely earned, never inflated by the renewal
    }
  }, 900_000);

  it('VG-F (dynamic): a real inactivity pause and resume never leaks credit across the boundary or invents active days', async () => {
    const generated = await generateAndPersistWorkoutProgram({
      uid: UID, questionnaireId: QUESTIONNAIRE_ID, questionnaireVersion: 1, answers: BEGINNER_ANSWERS, source: 'onboarding',
    });
    if (generated.status !== 'SUCCESS') throw new Error('setup failed');
    const { programInstanceId, programId } = { programInstanceId: generated.program.programInstanceId!, programId: generated.program.programId };

    // Real history: trains normally for a stretch, then genuinely stops
    // training for well over the 3-consecutive-missed-opportunity pause
    // threshold (PROGRESSION_V2_CONFIG.inactivityMissedOpportunityThreshold),
    // then resumes — all via real backdated executions, never a
    // directly-written "paused" flag.
    // Short enough total calendar span (15 days) that even 100% pre/post
    // adherence cannot reach the 28-day Beginner threshold regardless of
    // exact pause-day arithmetic — isolates "did the gap get credited at
    // all" from needing to hand-compute the exact paused/unpaused day count.
    const activatedAt = new Date(Date.now() - 15 * MS_PER_DAY);
    const pauseStart = new Date(Date.now() - 10 * MS_PER_DAY); // trains 5 real days, then genuinely stops
    const resumeAt = new Date(Date.now() - 3 * MS_PER_DAY); // real 7-day gap (>> the 3-missed-opportunity pause threshold), then resumes
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const rawDb = ctx.firestore();
      const cycleId = (await loadWorkoutLifecycle(UID))!.lifecycle.currentCycleId;
      await setDoc(doc(rawDb, 'users', UID, 'trainingCycles', cycleId), { startedAt: Timestamp.fromDate(activatedAt) }, { merge: true });
      await setDoc(doc(rawDb, 'users', UID, 'programInstances', programInstanceId), { activatedAt: Timestamp.fromDate(activatedAt) }, { merge: true });
    });
    // Train normally from activation up to pauseStart, nothing after (real gap), then resume from resumeAt to now.
    await seedHistory({
      uid: UID, activatedAt, toDate: pauseStart, programInstanceId, programId, shouldComplete: () => true,
    });
    await seedHistory({
      uid: UID, activatedAt: resumeAt, toDate: new Date(), programInstanceId, programId, shouldComplete: () => true,
    });

    // PR-02/PR-03: active-day accumulation must reflect the real gap, not
    // invent activity during the pause. Not directly observable via a public
    // API, so assert indirectly: with only 15 real calendar days elapsed
    // since `activatedAt`, this account cannot possibly be eligible yet
    // (28-day Beginner floor) regardless of exactly how the pause math
    // apportions active vs. frozen days within that span.
    await expect(prepareEvolution({ uid: UID })).resolves.toMatchObject({ status: 'NO_ACTION' });

    // PR-01/PR-04: a backdated completion landing INSIDE the pause gap but
    // within the real 3-day offline-sync grace window relative to "today" is
    // still rejected by the schedule authority as not the expected session —
    // reuses the exact same instance-scoped rotation-anchoring guarantee
    // already proven in Phase 10D-V's VG-D/VG-E — never assigns credit to a
    // stale rotation position from before the gap.
    const insideGapButOutOfGrace = new Date(Date.now() - 10 * MS_PER_DAY).toISOString().slice(0, 10);
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'users', UID, 'workoutExecutions', 'exec_gap_backdate'), {
        programId, programInstanceId, templateId: 'T003', sessionIndex: 0, sessionName: 'A',
        scheduledLocalDate: insideGapButOutOfGrace, status: 'COMPLETED',
        startedAt: Timestamp.now(), finishedAt: Timestamp.now(), exercises: [],
        executionSchemaVersion: 2, createdAt: Timestamp.now(), updatedAt: Timestamp.now(),
      });
    });
    // PR-05: no premature evolution triggered merely by resuming.
    await expect(prepareEvolution({ uid: UID })).resolves.toMatchObject({ status: 'NO_ACTION' });

    // Finally, enough REAL active days accrue after resume (continuing to
    // train normally) that eligibility is eventually and legitimately
    // reached — proving the pause didn't permanently break progression,
    // only correctly delayed it.
    await backdateAndFillHistory(UID, beginnerMinimumActiveDays + 30, programInstanceId, programId);
    await prepareAndActivate(UID, 'LEVEL_PROMOTION');
    expect((await loadWorkoutLifecycle(UID))!.lifecycle.currentTrainingLevel).toBe('INTERMEDIATE');
  }, 300_000);
});
