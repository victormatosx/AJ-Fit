/**
 * OPT-IN integration proof against the REAL Firestore Emulator — same
 * pattern as `questionnaireLoad.integration.test.ts`. Imports the actual,
 * unmodified service functions from `../workoutExecutions.ts` and
 * `../workoutSchedule.ts` and runs them against the Emulator with the real
 * `firestore.rules` enforced, proving idempotency/resume/schedule-integration
 * behavior on the real transactional code path — not a reimplementation of it.
 *
 * Skipped by default — only runs when `WORKOUT_EXECUTION_INTEGRATION=1` is
 * set (see the `test:integration:workoutExecution` npm script).
 */
import {
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  Timestamp,
  collection,
  deleteField,
  doc,
  getDoc,
  getDocs,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { afterAll,afterEach,beforeAll,beforeEach,describe,expect,it,vi } from 'vitest';

// Deliberately resolved (at runtime, via `require`) from
// `functions/node_modules`, NOT this project's own root `firebase-admin`
// install: two separate physical copies of the same package version produce
// two distinct `Timestamp`/`Firestore` classes, and
// `finalizeWorkoutSession.ts`'s own `instance.activatedAt instanceof Timestamp`
// check (`finalizationAuthority.ts`) fails across that boundary even for
// semantically identical data. `createRequire` is anchored at a real file
// inside `functions/` so the bare `firebase-admin/...` specifiers below go
// through Node's normal package + "exports" map resolution rooted at
// `functions/node_modules` (a literal path straight into the package would
// skip that "exports" map and fail to resolve its subpaths at all).
// `require` (not a static import) also sidesteps TypeScript's own module
// resolution, which cannot target a `node_modules`-internal specifier; the
// type-only `import()` queries below still resolve cleanly against this
// project's own (identical-version) root install, since only the TYPES need
// to match, not the runtime value.
const requireFromFunctionsPackage = createRequire(resolve(__dirname, '../../../functions/package.json'));
const { initializeApp, deleteApp } = requireFromFunctionsPackage('firebase-admin/app') as typeof import('firebase-admin/app');
const { getFirestore: getAdminFirestore } = requireFromFunctionsPackage('firebase-admin/firestore') as typeof import('firebase-admin/firestore');
type App = import('firebase-admin/app').App;
type AdminFirestore = import('firebase-admin/firestore').Firestore;
// Authoritative completion path (replaces the removed legacy
// `completeScheduledSession` — see its call sites below): the real,
// unmodified Cloud Function handler, invoked directly against the same
// Firestore Emulator instance via the Admin SDK, exactly like
// `functions/src/workoutLifecycle/__tests__/finalizeWorkoutSession.integration.test.ts`
// does. TypeScript/Node resolve `firebase-admin`/`firebase-functions` for
// this file relative to where it physically lives (`functions/src/...`),
// not relative to this test file, so no new dependency is needed here.
import { finalizeWorkoutSessionHandler } from '../../../functions/src/workoutLifecycle/finalizeWorkoutSession';
import { toPersistedAnswers } from '../../lib/questionnaireAnswers';
import { defaultQuiz } from '../../state/AppState';

import {
  computeWorkoutElapsedSeconds,
  formatWorkoutSessionDuration,
  isLongWorkoutSession,
  safeStartedAtMs,
} from '../../lib/workoutSessionTimer';
import { resolveWorkoutSchedule } from '../../scheduleEngine/resolver';
import {
  applyScheduleReloadOutcome,
  type ScheduleRefreshProjection,
} from '../../scheduleEngine/scheduleRefreshState';
import {
  beginWorkoutStartFlight,
  type WorkoutStartFlight,
} from '../../workoutExecution/startSingleFlight';
import { resolveWorkoutSessionRecoveryState } from '../../workoutExecution/useWorkoutSessionRecovery';
import {
  WorkoutExecutionConflictError,
  WorkoutExecutionLegacyPendingError,
  abandonWorkoutExecution,
  activeExecutionId,
  completeCardioExecution,
  editCompletedSetExecution,
  finishWorkoutExecution,
  listCompletedWorkoutActivityDatesInRange,
  listCompletedWorkoutDatesInRange,
  listExecutionsForProgram,
  listRecentWorkoutExecutions,
  listWorkoutExecutionsForLoadProgress,
  loadActiveExecutionPointer,
  loadWorkoutExecution,
  recordSetExecution,
  skipExerciseExecution,
  skipSetExecution,
  startOrResumeWorkoutExecution,
} from '../workoutExecutions';
import type { WorkoutProgramSnapshot } from '../workoutPrograms';
import { installCompleteCardioFixture,resetCompleteCardioFixture } from './completeCardioFixture';

const PROJECT_ID = 'ajfit-rules-test';
const UID = 'alice';

const enabled = process.env.WORKOUT_EXECUTION_INTEGRATION === '1';

let testEnv: RulesTestEnvironment;

const mocks = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock('../../lib/firebase', () => ({
  get db() {
    return mocks.db;
  },
}));

function program(overrides: Partial<WorkoutProgramSnapshot> = {}): WorkoutProgramSnapshot {
  return {
    programId: 'wpg_test1',
    prescriptionId: 'plan_1',
    templateId: 'T003',
    templateVersion: 1,
    templateSourceVersion: '1.3.0',
    templateContentHash: 'a'.repeat(64),
    questionnaireId: 'q1',
    questionnaireVersion: 1,
    status: 'active',
    source: 'onboarding',
    requestedDays: 4,
    prescribedStructuredDays: 4,
    population: 'male',
    environment: 'gym',
    goalFamily: 'hypertrophy',
    split: 'ABCD',
    planId: 'plan_1',
    sessions: [
      {
        name: 'A',
        type: 'strength',
        exercises: [
          { exerciseId: 'bench_press', sourceExerciseId: 'bench_press', sets: 3, reps: '8-12' },
          { exerciseId: 'plank', sourceExerciseId: 'plank', duration: '30s', cycles: 2 },
        ],
      },
      { name: 'B', type: 'strength', exercises: [{ exerciseId: 'squat', sourceExerciseId: 'squat', sets: 3, reps: '8-12' }] },
    ],
    versions: {
      templateLibrary: '1.3.0',
      selectionEngine: '1.0.0',
      safetyRules: '1.0.0',
      modifierRules: '2.0.0',
      compositionEngine: '2.0.0',
    },
    trace: { safety: { status: 'CLEAR' }, unresolvedModifiers: [] } as unknown as WorkoutProgramSnapshot['trace'],
    createdAt: null,
    activatedAt: null,
    updatedAt: null,
    ...overrides,
  } as WorkoutProgramSnapshot;
}

function scheduleStateDoc(overrides: Record<string, unknown> = {}) {
  return {
    programId: 'wpg_test1',
    nextSessionIndex: 0,
    cursorDate: '2026-08-24',
    lastCompletedAt: null,
    pendingMissDecision: null,
    updatedAt: Timestamp.now(),
    ...overrides,
  };
}

const PROGRAM_INSTANCE_ID = 'wpi_test1';
let adminApp: App;
let adminDb: AdminFirestore;

/** `program()` plus the `programInstanceId` the V2/authoritative path requires. */
function v2Program(overrides: Partial<WorkoutProgramSnapshot> = {}): WorkoutProgramSnapshot {
  return program({ programInstanceId: PROGRAM_INSTANCE_ID, ...overrides });
}

/**
 * Seeds the full V2 lifecycle scaffold `finalizeWorkoutSessionHandler`
 * authority-checks against (`buildScheduleAuthorityContext`,
 * `execution_program_not_active`): the ProgramInstance, the active-program
 * pointer, the lifecycle pointer, and `weeklySchedule` on the program itself
 * (the highest-precedence trainingDays source — see
 * `finalizationAuthority.ts`'s `buildScheduleAuthorityContext`, preferred
 * over `scheduleConfig`). `trainingDays[i]` is session `i`'s own prescribed
 * weekday.
 */
async function seedV2Lifecycle(input: {
  trainingDays: readonly string[];
  activatedAtLocalDate: string;
  sessionCount?: number;
  program?: WorkoutProgramSnapshot;
}) {
  const sessionCount = input.sessionCount ?? input.trainingDays.length;
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const rawDb = ctx.firestore();
    await Promise.all([
      setDoc(doc(rawDb, 'users', UID, 'workoutPrograms', 'wpg_test1'), {
        ...(input.program ?? program()),
        prescribedTrainingFrequency: sessionCount,
        weeklySchedule: input.trainingDays.map((weekday, sessionIndex) => ({ weekday, state: 'TRAINING', sessionIndex })),
      }),
      setDoc(doc(rawDb, 'users', UID, 'programInstances', PROGRAM_INSTANCE_ID), {
        programInstanceId: PROGRAM_INSTANCE_ID,
        contentIdentity: 'wpg_test1',
        supersededAt: null,
        activatedAt: Timestamp.fromDate(new Date(`${input.activatedAtLocalDate}T00:00:00Z`)),
      }),
      setDoc(doc(rawDb, 'users', UID, 'workoutProgramState', 'active'), { programId: 'wpg_test1' }),
      setDoc(doc(rawDb, 'users', UID, 'workoutLifecycleState', 'current'), { activeProgramInstanceId: PROGRAM_INSTANCE_ID, activeContentIdentity: 'wpg_test1' }),
      setDoc(doc(rawDb, 'users', UID, 'workoutProgramState', 'scheduleConfig'), {
        trainingDays: input.trainingDays, timezone: 'UTC',
      }),
    ]);
  });
}

/**
 * `finalizeWorkoutSession.ts` cross-checks `performedLocalDate` against the
 * execution's own `createdAt` (always "real now" — `startOrResumeWorkoutExecution`
 * sets it via `serverTimestamp()`). To exercise the authoritative path against
 * a deliberately chosen historical `scheduledLocalDate` (so these regression
 * scenarios stay deterministic regardless of which real weekday the suite
 * runs on, exactly as they were before this file depended on wall-clock
 * "today"), this overwrites `createdAt`/`startedAt` to the same local date,
 * simulating "the session was genuinely started/performed on that day".
 */
async function patchExecutionCreatedAt(executionId: string, localDate: string) {
  const instant = Timestamp.fromDate(new Date(`${localDate}T12:00:00Z`));
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await updateDoc(doc(ctx.firestore(), 'users', UID, 'workoutExecutions', executionId), {
      createdAt: instant, startedAt: instant,
    });
  });
}

/**
 * Invokes the real, unmodified Cloud Function handler — the current
 * authoritative completion path — against the same Emulator data the client
 * SDK (`mocks.db`) just wrote, via the Admin SDK.
 */
async function finalizeViaAuthoritativePath(executionId: string) {
  return finalizeWorkoutSessionHandler(
    { auth: { uid: UID }, data: { executionId } } as never,
    adminDb,
  );
}

describe.skipIf(!enabled)('Workout Execution & History — real Firestore Emulator integration', () => {
  beforeAll(async () => {
    testEnv = await initializeTestEnvironment({
      projectId: PROJECT_ID,
      firestore: { rules: readFileSync(resolve(__dirname, '../../../firestore.rules'), 'utf8') },
    });
    mocks.db = testEnv.authenticatedContext(UID, { email: 'alice@example.com', email_verified: true }).firestore();
    // Cardio Finisher Completion Recovery hardening, Architecture B: Rules
    // now deny the client from ever writing `cardio` directly (see
    // `completeCardioFixture.ts`'s doc comment) — this impersonates only
    // the already-validated `completeWorkoutCardio` callable's own
    // idempotent output, exactly the way `installWorkoutLifecycleAuthorityFixture`
    // already impersonates `authorizeWorkoutLifecycleMutation` elsewhere.
    installCompleteCardioFixture(testEnv, UID);
    adminApp = initializeApp({ projectId: PROJECT_ID }, 'workout-executions-integration-admin');
    adminDb = getAdminFirestore(adminApp);
  });

  afterAll(async () => {
    resetCompleteCardioFixture();
    await deleteApp(adminApp);
    await testEnv.cleanup();
  });

  beforeEach(async () => {
    await testEnv.clearFirestore();
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await setDoc(doc(db, 'users', UID), {
        profile: { name: 'Alice', email: 'alice@example.com' },
        preferences: { language: 'pt-BR', units: 'system', theme: 'dark' },
        subscription: {},
        metadata: { role: 'user', createdAt: Timestamp.now(), updatedAt: Timestamp.now() },
      });
      await setDoc(doc(db, 'users', UID, 'workoutPrograms', 'wpg_test1'), { programId: 'wpg_test1', status: 'active' });
    });
  });

  it('§78 SESSION_READY(A) → start → IN_PROGRESS, with the session snapshot materialized', async () => {
    const result = await startOrResumeWorkoutExecution({ uid: UID, program: program(), sessionIndex: 0, scheduledLocalDate: '2026-08-25' });
    expect(result.status).toBe('IN_PROGRESS');
    expect(result.sessionName).toBe('A');
    expect(result.exercises).toHaveLength(2);
    expect(result.timestampAuthority).toBe('LOCAL_UI_PROJECTION');
    expect(result.exercises[0].sets).toHaveLength(3); // sets: 3
    expect(result.exercises[1].sets).toHaveLength(1); // duration/cycles exercise, no `sets` -> 1
    const durable = await loadWorkoutExecution(UID, result.executionId);
    expect(durable?.status).toBe('IN_PROGRESS');
    expect(durable?.timestampAuthority).toBe('SERVER');
    expect((await loadActiveExecutionPointer(UID))?.executionId).toBe(result.executionId);
  });



  describe('Manual Substitution — permanent preference materialization at execution creation (2026-09 Development Build regression repro + fix)', () => {
    // Real catalog ids (unlike the toy `bench_press`/`squat` ids `program()`
    // uses elsewhere in this file) — `resolvePermanentSubstitutionsForSession`
    // needs a real `EXERCISES_SEED` entry to resolve a preference at all.
    function squatProgram(overrides: Partial<WorkoutProgramSnapshot> = {}): WorkoutProgramSnapshot {
      return program({
        environment: 'gym',
        sessions: [
          { name: 'A', type: 'strength', exercises: [{ exerciseId: 'barbell-back-squat', sourceExerciseId: 'barbell-back-squat', sets: 3, reps: '8-12' }] },
        ],
        ...overrides,
      });
    }

    async function seedQuestionnaire(place: 'gym' | 'home' = 'gym') {
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        await setDoc(doc(collection(ctx.firestore(), `users/${UID}/questionnaires`), 'q1'), {
          answers: toPersistedAnswers({ ...defaultQuiz, place, specialConditions: [] }),
          version: 1,
          createdAt: Timestamp.now(),
        });
      });
    }

    async function seedPreference(prescribedExerciseId: string, preferredExerciseId: string) {
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        await setDoc(doc(ctx.firestore(), 'users', UID, 'exerciseSubstitutionPreferences', prescribedExerciseId), {
          prescribedExerciseId, preferredExerciseId, createdAt: Timestamp.now(), updatedAt: Timestamp.now(),
        });
      });
    }

    it('reproduces the real regression: starting a brand-new execution with ZERO preferences succeeds under the real Rules (this failed with permission-denied before the fix)', async () => {
      const result = await startOrResumeWorkoutExecution({ uid: UID, program: squatProgram(), sessionIndex: 0, scheduledLocalDate: '2026-08-25' });
      expect(result.status).toBe('IN_PROGRESS');
      expect(result.exercises[0].exerciseId).toBe('barbell-back-squat');
      expect(result.exercises[0]).not.toHaveProperty('substitution');
    });

    it('a valid permanent preference is applied automatically on creation', async () => {
      await seedQuestionnaire('gym');
      await seedPreference('barbell-back-squat', 'smith-machine-squat');
      const result = await startOrResumeWorkoutExecution({ uid: UID, program: squatProgram(), sessionIndex: 0, scheduledLocalDate: '2026-08-25' });
      expect(result.exercises[0].exerciseId).toBe('smith-machine-squat');
      expect(result.exercises[0].prescribedExerciseId).toBe('barbell-back-squat');
      expect(result.exercises[0].substitution).toMatchObject({ scope: 'PERMANENT' });
    });

    it('reuses prefetched permanent preferences and AppShell context without requiring a questionnaire reread', async () => {
      const result = await startOrResumeWorkoutExecution({
        uid: UID,
        program: squatProgram(),
        sessionIndex: 0,
        scheduledLocalDate: '2026-08-25',
        preparation: {
          legacyInProgressExecutionIds: [],
          permanentPreferences: new Map([['barbell-back-squat', 'smith-machine-squat']]),
          manualSubstitutionContextStatus: 'ready',
          manualSubstitutionContext: {
            equipmentContext: { environment: 'gym', availableEquipment: new Set(['smith_machine', 'barbell']) },
          },
        },
      });
      expect(result.exercises[0].exerciseId).toBe('smith-machine-squat');
      expect(result.exercises[0].substitution).toMatchObject({ scope: 'PERMANENT' });
    });

    it('an equipment-invalid preference falls back to the prescribed exercise, never blocking start', async () => {
      await seedQuestionnaire('home'); // no equipment answered -> only bodyweight executable at home
      await seedPreference('barbell-back-squat', 'hack-squat-machine-variation'); // needs hack_machine
      const result = await startOrResumeWorkoutExecution({ uid: UID, program: squatProgram({ environment: 'home' }), sessionIndex: 0, scheduledLocalDate: '2026-08-25' });
      expect(result.status).toBe('IN_PROGRESS');
      expect(result.exercises[0].exerciseId).toBe('barbell-back-squat');
      expect(result.exercises[0]).not.toHaveProperty('substitution');
    });

    it('resume of an existing execution never re-resolves — a preference stored AFTER creation has no effect on the already-materialized session', async () => {
      const first = await startOrResumeWorkoutExecution({ uid: UID, program: squatProgram(), sessionIndex: 0, scheduledLocalDate: '2026-08-25' });
      expect(first.exercises[0].exerciseId).toBe('barbell-back-squat');

      await seedQuestionnaire('gym');
      await seedPreference('barbell-back-squat', 'smith-machine-squat');

      const resumed = await startOrResumeWorkoutExecution({ uid: UID, program: squatProgram(), sessionIndex: 0, scheduledLocalDate: '2026-08-25' });
      expect(resumed.executionId).toBe(first.executionId);
      expect(resumed.exercises[0].exerciseId).toBe('barbell-back-squat'); // unchanged — never re-resolved
    });

    it('security: a client cannot change exerciseId directly on an existing execution', async () => {
      const started = await startOrResumeWorkoutExecution({ uid: UID, program: squatProgram(), sessionIndex: 0, scheduledLocalDate: '2026-08-25' });
      const ref = doc(mocks.db as never, 'users', UID, 'workoutExecutions', started.executionId);
      const tampered = started.exercises.map((exercise) => ({ ...exercise, exerciseId: 'attacker_chosen_exercise' }));
      await expect(updateDoc(ref, { exercises: tampered, updatedAt: serverTimestamp() })).rejects.toThrow();
    });

    it('security: a client cannot change prescribedExerciseId directly', async () => {
      const started = await startOrResumeWorkoutExecution({ uid: UID, program: squatProgram(), sessionIndex: 0, scheduledLocalDate: '2026-08-25' });
      const ref = doc(mocks.db as never, 'users', UID, 'workoutExecutions', started.executionId);
      const tampered = started.exercises.map((exercise) => ({ ...exercise, prescribedExerciseId: 'attacker_chosen_anchor' }));
      await expect(updateDoc(ref, { exercises: tampered, updatedAt: serverTimestamp() })).rejects.toThrow();
    });

    it('security: a client cannot fabricate a substitution marker directly', async () => {
      const started = await startOrResumeWorkoutExecution({ uid: UID, program: squatProgram(), sessionIndex: 0, scheduledLocalDate: '2026-08-25' });
      const ref = doc(mocks.db as never, 'users', UID, 'workoutExecutions', started.executionId);
      const tampered = started.exercises.map((exercise) => ({ ...exercise, substitution: { scope: 'PERMANENT', appliedAt: Timestamp.now() } }));
      await expect(updateDoc(ref, { exercises: tampered, updatedAt: serverTimestamp() })).rejects.toThrow();
    });

    // Direct reproduction of the real Development Build regression: a Rules
    // deploy lagging behind a client release. This does NOT use the
    // project's real `firestore.rules` file — it deliberately loads an
    // "old" ruleset with the `exerciseSubstitutionPreferences` match block
    // stripped out (the collection falls through to the deny-all catch-all,
    // `permission-denied` on `list`), then proves the fail-open hotfix in
    // `resolveExercisesForNewExecution` still lets the workout start.
    // A SEPARATE emulator project id — never the shared `PROJECT_ID` — so
    // installing an intentionally-stale ruleset here can never leak into
    // (or race with) the outer suite's own `testEnv`/rules/data.
    describe('resilience to an UNDEPLOYED Rules change (simulates the real incident)', () => {
      const STALE_PROJECT_ID = 'ajfit-rules-test-stale-preferences';
      let staleEnv: RulesTestEnvironment;
      let realDb: unknown;

      beforeAll(async () => {
        const currentRules = readFileSync(resolve(__dirname, '../../../firestore.rules'), 'utf8');
        const staleRules = currentRules.replace(
          /\s*match \/exerciseSubstitutionPreferences\/\{prescribedExerciseId\} \{[\s\S]*?\n {6}\}\n/,
          '\n',
        );
        // Guards the test itself: if this ever stops matching (the block's
        // shape changed), fail loudly here instead of silently testing
        // against rules identical to the real ones.
        expect(staleRules).not.toContain('exerciseSubstitutionPreferences');
        staleEnv = await initializeTestEnvironment({ projectId: STALE_PROJECT_ID, firestore: { rules: staleRules } });
        await staleEnv.withSecurityRulesDisabled(async (ctx) => {
          const db = ctx.firestore();
          await setDoc(doc(db, 'users', UID), {
            profile: { name: 'Alice', email: 'alice@example.com' },
            preferences: { language: 'pt-BR', units: 'system', theme: 'dark' },
            subscription: {},
            metadata: { role: 'user', createdAt: Timestamp.now(), updatedAt: Timestamp.now() },
          });
          await setDoc(doc(db, 'users', UID, 'workoutPrograms', 'wpg_test1'), { programId: 'wpg_test1', status: 'active' });
        });
      });

      afterAll(async () => staleEnv.cleanup());

      beforeEach(() => {
        realDb = mocks.db;
        mocks.db = staleEnv.authenticatedContext(UID, { email: 'alice@example.com', email_verified: true }).firestore();
      });

      afterEach(() => {
        mocks.db = realDb;
      });

      it('a "list" query against exerciseSubstitutionPreferences is denied under the stale rules (proves the simulation is real)', async () => {
        const { getDocs, collection: firestoreCollection } = await import('firebase/firestore');
        await expect(getDocs(firestoreCollection(mocks.db as never, 'users', UID, 'exerciseSubstitutionPreferences')))
          .rejects.toThrow();
      });

      it('startOrResumeWorkoutExecution still succeeds — fails open instead of blocking the workout (exact regression repro)', async () => {
        const result = await startOrResumeWorkoutExecution({ uid: UID, program: squatProgram(), sessionIndex: 0, scheduledLocalDate: '2026-08-25' });
        expect(result.status).toBe('IN_PROGRESS');
        expect(result.exercises[0].exerciseId).toBe('barbell-back-squat');
      });
    });
  });

  it('§79 double start (double tap / retry) lands on the same execution, never a duplicate', async () => {
    const a = await startOrResumeWorkoutExecution({ uid: UID, program: program(), sessionIndex: 0, scheduledLocalDate: '2026-08-25' });
    const b = await startOrResumeWorkoutExecution({ uid: UID, program: program(), sessionIndex: 0, scheduledLocalDate: '2026-08-25' });
    expect(a.executionId).toBe(b.executionId);
    const recent = await listRecentWorkoutExecutions(UID, 20); // both are still IN_PROGRESS -> not in "recent" (terminal-only), just confirm no crash/duplication path
    expect(recent).toHaveLength(0);
  });

  it('offline failure fully releases single-flight; reconnect starts the same session with one execution and the correct mutex', async () => {
    const key = 'alice:wpg_test1:0:2026-08-25';
    const flightRef: { current: WorkoutStartFlight<Awaited<ReturnType<typeof startOrResumeWorkoutExecution>>> | null } = {
      current: null,
    };
    const start = vi.fn(() => startOrResumeWorkoutExecution({
      uid: UID,
      program: program(),
      sessionIndex: 0,
      scheduledLocalDate: '2026-08-25',
    }));

    // `disableNetwork()` is intentionally not used here: the Web SDK can
    // resolve writes against its local emulator cache. The production repro
    // is the synchronous `unavailable` throw while constructing the offline
    // fallback, so inject that exact failure shape before any Firestore write.
    const offline = beginWorkoutStartFlight(flightRef, key, () => {
      throw Object.assign(new Error('unavailable'), { code: 'unavailable' });
    });
    expect(offline.kind).toBe('started');
    if (offline.kind === 'busy') throw new Error('unexpected busy result');
    await expect(offline.promise).rejects.toMatchObject({ code: 'unavailable' });
    expect(flightRef.current).toBeNull();

    const afterFailedStart = await getDocs(query(
      collection(mocks.db as never, 'users', UID, 'workoutExecutions'),
      where('status', '==', 'IN_PROGRESS'),
    ));
    expect(afterFailedStart.empty).toBe(true);
    expect(await loadActiveExecutionPointer(UID)).toBeNull();

    const validSchedule: ScheduleRefreshProjection = {
      resolution: { status: 'SESSION_READY', sessionIndex: 0 },
      refreshError: null,
    };
    const afterOfflineForegroundReload = applyScheduleReloadOutcome(validSchedule, 2, {
      kind: 'failure',
      reloadId: 2,
      error: { code: 'unavailable', errorClass: 'FirebaseError' },
    });
    expect(afterOfflineForegroundReload.resolution).toEqual(validSchedule.resolution);
    if (afterOfflineForegroundReload.resolution.status !== 'SESSION_READY') {
      throw new Error('valid Schedule was incorrectly degraded by the offline refresh');
    }

    // This is the AppShell guard: the preserved authoritative resolution
    // reaches execution.start after connectivity returns; no bypass exists.
    const online = beginWorkoutStartFlight(flightRef, key, start);
    expect(online.kind).toBe('started');
    if (online.kind === 'busy') throw new Error('unexpected busy result');
    const started = await online.promise;
    expect(start).toHaveBeenCalledTimes(1);
    expect(started.status).toBe('IN_PROGRESS');
    expect(flightRef.current).toBeNull();

    const inProgress = await getDocs(query(
      collection(mocks.db as never, 'users', UID, 'workoutExecutions'),
      where('status', '==', 'IN_PROGRESS'),
    ));
    expect(inProgress.docs.map((item) => item.id)).toEqual([started.executionId]);
    expect((await loadActiveExecutionPointer(UID))?.executionId).toBe(started.executionId);
  });

  it('§80/§89 resume / cold start: data persisted before a "reload" survives a second start() call', async () => {
    const started = await startOrResumeWorkoutExecution({ uid: UID, program: program(), sessionIndex: 0, scheduledLocalDate: '2026-08-25' });
    await recordSetExecution({ uid: UID, executionId: started.executionId, exerciseIndex: 0, setIndex: 0, actualReps: 10, weightKg: 30 });

    const loadProgress = await listWorkoutExecutionsForLoadProgress(UID);
    expect(loadProgress).toHaveLength(1);
    expect(loadProgress[0]?.status).toBe('IN_PROGRESS');
    expect(loadProgress[0]?.exercises[0]?.sets[0]).toMatchObject({ status: 'COMPLETED', weightKg: 30 });

    // Simulate the app being killed and reopened: a fresh `start()` call is
    // the only thing the cold-started app has to go on.
    const resumed = await startOrResumeWorkoutExecution({ uid: UID, program: program(), sessionIndex: 0, scheduledLocalDate: '2026-08-25' });
    expect(resumed.executionId).toBe(started.executionId);
    expect(resumed.status).toBe('IN_PROGRESS');
    expect(resumed.exercises[0].sets[0]).toMatchObject({ status: 'COMPLETED', actualReps: 10, weightKg: 30 });
    // Duration audit: `startedAt` is the session-timer's canonical source
    // (`useWorkoutExecution().workoutStartedAtMs`, WorkoutScreen elapsed
    // calculation) — a resumed execution must never get a fresh timestamp,
    // or a cold-start reopen would silently reset the visible duration to
    // zero.
    const canonicalStarted = await loadWorkoutExecution(UID, started.executionId);
    expect(resumed.startedAt.toMillis()).toBe(canonicalStarted?.startedAt.toMillis());
    expect(resumed.timestampAuthority).toBe('SERVER');
  });

  it('replays a recovered set idempotently without overwriting a later completed-set edit', async () => {
    const started = await startOrResumeWorkoutExecution({ uid: UID, program: program(), sessionIndex: 0, scheduledLocalDate: '2026-08-25' });
    const operation = { uid: UID, executionId: started.executionId, exerciseIndex: 0, setIndex: 0, actualReps: 8, weightKg: 30 };
    await recordSetExecution(operation);
    await editCompletedSetExecution({ uid: UID, executionId: started.executionId, exerciseIndex: 0, setIndex: 0,
      patch: { actualReps: 10, weightKg: 35 } });
    const replayed = await recordSetExecution(operation);
    expect(replayed).toMatchObject({ status: 'COMPLETED', actualReps: 10, weightKg: 35 });
    const fresh = await loadWorkoutExecution(UID, started.executionId);
    expect(fresh?.exercises[0].sets.filter(set => set.status === 'COMPLETED')).toHaveLength(1);
    expect(fresh?.exercises[0].sets[0]).toMatchObject({ actualReps: 10, weightKg: 35 });
  });

  it('§81/§82 each set reproduces exactly what was actually done, independent per-set loads — prescription (3x10) untouched', async () => {
    const started = await startOrResumeWorkoutExecution({ uid: UID, program: program(), sessionIndex: 0, scheduledLocalDate: '2026-08-25' });
    await recordSetExecution({ uid: UID, executionId: started.executionId, exerciseIndex: 0, setIndex: 0, actualReps: 10, weightKg: 30 });
    await recordSetExecution({ uid: UID, executionId: started.executionId, exerciseIndex: 0, setIndex: 1, actualReps: 10, weightKg: 35 });
    await recordSetExecution({ uid: UID, executionId: started.executionId, exerciseIndex: 0, setIndex: 2, actualReps: 8, weightKg: 35 });

    const loaded = await loadWorkoutExecution(UID, started.executionId);
    expect(loaded?.exercises[0].sets.map((s) => [s.actualReps, s.weightKg])).toEqual([[10, 30], [10, 35], [8, 35]]);
    expect(loaded?.exercises[0].prescribedSets).toBe(3);
    expect(loaded?.exercises[0].prescribedReps).toBe('8-12');
  });

  it('edits the selected COMPLETED set in place while preserving execution identity and neighboring sets', async () => {
    const started = await startOrResumeWorkoutExecution({ uid: UID, program: program(), sessionIndex: 0, scheduledLocalDate: '2026-08-25' });
    await recordSetExecution({ uid: UID, executionId: started.executionId, exerciseIndex: 0, setIndex: 0, actualReps: 10, weightKg: 50 });
    await recordSetExecution({ uid: UID, executionId: started.executionId, exerciseIndex: 0, setIndex: 1, actualReps: 10, weightKg: 45 });
    const before = await loadWorkoutExecution(UID, started.executionId);

    const repsEdited = await editCompletedSetExecution({
      uid: UID,
      executionId: started.executionId,
      exerciseIndex: 0,
      setIndex: 0,
      patch: { actualReps: 8 },
    });
    expect(repsEdited).toMatchObject({ status: 'COMPLETED', actualReps: 8, weightKg: 50 });

    const bothEdited = await editCompletedSetExecution({
      uid: UID,
      executionId: started.executionId,
      exerciseIndex: 0,
      setIndex: 0,
      patch: { actualReps: 8, weightKg: 60 },
    });
    expect(bothEdited).toMatchObject({ status: 'COMPLETED', actualReps: 8, weightKg: 60 });

    const loaded = await loadWorkoutExecution(UID, started.executionId);
    expect(loaded?.status).toBe('IN_PROGRESS');
    expect(loaded?.executionId).toBe(started.executionId);
    expect(loaded?.startedAt.toMillis()).toBe(before?.startedAt.toMillis());
    expect(loaded?.scheduledLocalDate).toBe(before?.scheduledLocalDate);
    expect(loaded?.occurrence).toBe(before?.occurrence);
    expect(loaded?.exercises[0].sets[0]).toMatchObject({ status: 'COMPLETED', actualReps: 8, weightKg: 60 });
    expect(loaded?.exercises[0].sets[1]).toMatchObject({ status: 'COMPLETED', actualReps: 10, weightKg: 45 });
  });

  it('refuses to edit a PENDING set or any set after the execution becomes terminal', async () => {
    const started = await startOrResumeWorkoutExecution({ uid: UID, program: program(), sessionIndex: 0, scheduledLocalDate: '2026-08-25' });
    await expect(editCompletedSetExecution({
      uid: UID,
      executionId: started.executionId,
      exerciseIndex: 0,
      setIndex: 0,
      patch: { actualReps: 8 },
    })).rejects.toMatchObject({ code: 'SET_NOT_COMPLETED' });

    await recordSetExecution({ uid: UID, executionId: started.executionId, exerciseIndex: 0, setIndex: 0, actualReps: 10, weightKg: 50 });
    await finishWorkoutExecution(UID, started.executionId);
    await expect(editCompletedSetExecution({
      uid: UID,
      executionId: started.executionId,
      exerciseIndex: 0,
      setIndex: 0,
      patch: { weightKg: 60 },
    })).rejects.toThrow('EXECUTION_NOT_IN_PROGRESS');
  });

  it('§83 a skipped set is SKIPPED, never a falsely-completed 0-rep set', async () => {
    const started = await startOrResumeWorkoutExecution({ uid: UID, program: program(), sessionIndex: 0, scheduledLocalDate: '2026-08-25' });
    await skipSetExecution({ uid: UID, executionId: started.executionId, exerciseIndex: 0, setIndex: 1 });
    const loaded = await loadWorkoutExecution(UID, started.executionId);
    expect(loaded?.exercises[0].sets[1]).toMatchObject({ status: 'SKIPPED', actualReps: null, weightKg: null });
  });

  it('§84 skipping an exercise skips its remaining pending sets, leaving already-logged sets untouched', async () => {
    const started = await startOrResumeWorkoutExecution({ uid: UID, program: program(), sessionIndex: 0, scheduledLocalDate: '2026-08-25' });
    await recordSetExecution({ uid: UID, executionId: started.executionId, exerciseIndex: 0, setIndex: 0, actualReps: 10, weightKg: 30 });
    await skipExerciseExecution({ uid: UID, executionId: started.executionId, exerciseIndex: 0 });
    const loaded = await loadWorkoutExecution(UID, started.executionId);
    expect(loaded?.exercises[0].sets[0]).toMatchObject({ status: 'COMPLETED', actualReps: 10, weightKg: 30 });
    expect(loaded?.exercises[0].sets[1].status).toBe('SKIPPED');
    expect(loaded?.exercises[0].sets[2].status).toBe('SKIPPED');
  });

  it('§85 fully completed session finishes COMPLETED, and the Schedule Engine advances by exactly one session', async () => {
    await seedV2Lifecycle({ trainingDays: ['TUE'], activatedAtLocalDate: '2026-08-25', sessionCount: 2 });
    const started = await startOrResumeWorkoutExecution({ uid: UID, program: v2Program(), sessionIndex: 0, scheduledLocalDate: '2026-08-25' });
    await patchExecutionCreatedAt(started.executionId, '2026-08-25');
    for (let exerciseIndex = 0; exerciseIndex < 2; exerciseIndex++) {
      const setCount = exerciseIndex === 0 ? 3 : 1;
      for (let setIndex = 0; setIndex < setCount; setIndex++) {
        await recordSetExecution({ uid: UID, executionId: started.executionId, exerciseIndex, setIndex, actualReps: 10, weightKg: 30 });
      }
    }
    // A single atomic call now both terminalizes the execution AND advances
    // the Schedule — the old two-step `finishWorkoutExecution` +
    // `completeScheduledSession` dance this test used to drive is exactly
    // what `finalizeWorkoutSession` replaced (docs — audit of the legacy
    // pipeline's removal).
    const result = await finalizeViaAuthoritativePath(started.executionId);
    expect(result.executionStatus).toBe('COMPLETED');
    const state = await getDoc(doc(mocks.db as never, 'users', UID, 'workoutPrograms', 'wpg_test1', 'scheduleState', PROGRAM_INSTANCE_ID));
    expect(state.data()?.nextSessionIndex).toBe(1);
  });

  it('§86 an early-finished, incomplete session is PARTIALLY_COMPLETED, and still advances the Schedule by one session', async () => {
    await seedV2Lifecycle({ trainingDays: ['TUE'], activatedAtLocalDate: '2026-08-25', sessionCount: 2 });
    const started = await startOrResumeWorkoutExecution({ uid: UID, program: v2Program(), sessionIndex: 0, scheduledLocalDate: '2026-08-25' });
    await patchExecutionCreatedAt(started.executionId, '2026-08-25');
    await recordSetExecution({ uid: UID, executionId: started.executionId, exerciseIndex: 0, setIndex: 0, actualReps: 10, weightKg: 30 });
    const result = await finalizeViaAuthoritativePath(started.executionId);
    expect(result.executionStatus).toBe('PARTIALLY_COMPLETED');
    const loaded = await loadWorkoutExecution(UID, started.executionId);
    expect(loaded?.exercises[0].sets[1].status).toBe('SKIPPED'); // swept
    const state = await getDoc(doc(mocks.db as never, 'users', UID, 'workoutPrograms', 'wpg_test1', 'scheduleState', PROGRAM_INSTANCE_ID));
    expect(state.data()?.nextSessionIndex).toBe(1);
  });

  it('§87 abandoning never advances the Schedule — nextSessionIndex stays put', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'users', UID, 'workoutPrograms', 'wpg_test1', 'scheduleState', 'current'), scheduleStateDoc());
    });
    const started = await startOrResumeWorkoutExecution({ uid: UID, program: program(), sessionIndex: 0, scheduledLocalDate: '2026-08-25' });
    await abandonWorkoutExecution(UID, started.executionId);
    const loaded = await loadWorkoutExecution(UID, started.executionId);
    expect(loaded?.status).toBe('ABANDONED');
    const pointer = await loadActiveExecutionPointer(UID);
    expect(pointer).toBeNull();
    const inProgress = await getDocs(query(
      collection(mocks.db as never, 'users', UID, 'workoutExecutions'),
      where('status', '==', 'IN_PROGRESS'),
    ));
    expect(inProgress.empty).toBe(true);
    const state = await getDoc(doc(mocks.db as never, 'users', UID, 'workoutPrograms', 'wpg_test1', 'scheduleState', 'current'));
    expect(state.data()?.nextSessionIndex).toBe(0); // untouched
    const scheduleEvents = await getDocs(collection(
      mocks.db as never, 'users', UID, 'workoutPrograms', 'wpg_test1', 'scheduleEvents',
    ));
    expect(scheduleEvents.empty).toBe(true);
  });

  it('abandoning an advanced Friday attempt keeps Friday normally available', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'users', UID, 'workoutPrograms', 'wpg_test1', 'scheduleState', 'current'), scheduleStateDoc({
        nextSessionIndex: 1,
        cursorDate: '2026-08-26',
        lastCompletedAt: '2026-08-26',
      }));
    });
    const started = await startOrResumeWorkoutExecution({
      uid: UID,
      program: program(),
      sessionIndex: 1,
      scheduledLocalDate: '2026-08-28',
      performedLocalDate: '2026-08-27',
    });
    expect(started).toMatchObject({
      sessionIndex: 1,
      scheduledLocalDate: '2026-08-28',
      performedLocalDate: '2026-08-27',
    });
    await abandonWorkoutExecution(UID, started.executionId);

    const state = await getDoc(doc(mocks.db as never, 'users', UID, 'workoutPrograms', 'wpg_test1', 'scheduleState', 'current'));
    const events = await getDocs(collection(mocks.db as never, 'users', UID, 'workoutPrograms', 'wpg_test1', 'scheduleEvents'));
    expect(state.data()).toMatchObject({ nextSessionIndex: 1, cursorDate: '2026-08-26' });
    expect(events.empty).toBe(true);
    expect(resolveWorkoutSchedule({
      hasActiveProgram: true,
      sessionCount: 2,
      config: { trainingDays: ['MON', 'WED', 'FRI'], timezone: 'UTC', scheduleVersion: 1 },
      state: state.data() as never,
      activatedAtLocalDate: '2026-08-24',
      todayLocalDate: '2026-08-28',
    })).toEqual({ status: 'SESSION_READY', sessionIndex: 1 });
  });

  // Cardio Finisher Completion Recovery hardening (2026-09,
  // docs/workout-lifecycle/): `completeCardioExecution` — proves it against
  // the REAL Firestore Emulator + real Rules, same trust level as every
  // other test in this file.
  describe('completeCardioExecution — Cardio Finisher Completion Recovery hardening', () => {
    it('persists a COMPLETED cardio record while the execution stays IN_PROGRESS', async () => {
      const started = await startOrResumeWorkoutExecution({ uid: UID, program: program(), sessionIndex: 0, scheduledLocalDate: '2026-08-25' });
      expect(started.cardio).toBeNull(); // fresh start always writes `cardio: null` up front
      const result = await completeCardioExecution(UID, started.executionId, 900);
      expect(result).toEqual({ status: 'COMPLETED', actualDurationSeconds: 900 });
      const loaded = await loadWorkoutExecution(UID, started.executionId);
      expect(loaded?.status).toBe('IN_PROGRESS'); // finish() was never called — completing cardio never terminalizes the execution
      expect(loaded?.cardio).toMatchObject({ status: 'COMPLETED', actualDurationSeconds: 900 });
      expect(loaded?.cardio?.completedAt).toBeInstanceOf(Timestamp);
    });

    it('is idempotent: a second call (double tap / retry) returns the SAME record and never rewrites completedAt or actualDurationSeconds', async () => {
      const started = await startOrResumeWorkoutExecution({ uid: UID, program: program(), sessionIndex: 0, scheduledLocalDate: '2026-08-25' });
      const first = await completeCardioExecution(UID, started.executionId, 900);
      const firstLoaded = await loadWorkoutExecution(UID, started.executionId);
      const firstCompletedAtMs = (firstLoaded?.cardio?.completedAt as Timestamp).toMillis();

      // A later retry with a DIFFERENT (larger) duration — simulates a user
      // that kept exercising while stuck on a failed first attempt, then
      // successfully retried; the server must keep the FIRST confirmed
      // value, never the retry's.
      const second = await completeCardioExecution(UID, started.executionId, 1200);
      expect(second).toEqual(first);
      const secondLoaded = await loadWorkoutExecution(UID, started.executionId);
      expect(secondLoaded?.cardio?.actualDurationSeconds).toBe(900);
      expect((secondLoaded?.cardio?.completedAt as Timestamp).toMillis()).toBe(firstCompletedAtMs);
    });

    it('rejects completing cardio on an execution that does not exist', async () => {
      await expect(completeCardioExecution(UID, 'exec_does_not_exist', 900)).rejects.toThrow('execution_not_found');
    });

    it('rejects completing cardio on an execution that is no longer IN_PROGRESS (never fabricates a false completion on a dead session)', async () => {
      const started = await startOrResumeWorkoutExecution({ uid: UID, program: program(), sessionIndex: 0, scheduledLocalDate: '2026-08-25' });
      await abandonWorkoutExecution(UID, started.executionId);
      await expect(completeCardioExecution(UID, started.executionId, 900)).rejects.toThrow('execution_not_in_progress');
      const loaded = await loadWorkoutExecution(UID, started.executionId);
      expect(loaded?.cardio).toBeNull(); // the failed attempt left no trace
    });

    it('a terminal execution already COMPLETED with a cardio record stays idempotent on a late retry (never throws, never rewrites)', async () => {
      const started = await startOrResumeWorkoutExecution({ uid: UID, program: program(), sessionIndex: 0, scheduledLocalDate: '2026-08-25' });
      await completeCardioExecution(UID, started.executionId, 900);
      await finishWorkoutExecution(UID, started.executionId);
      // A very-delayed retry landing after the session is already fully
      // terminal — still returns the original record, not an error.
      const retry = await completeCardioExecution(UID, started.executionId, 1200);
      expect(retry).toEqual({ status: 'COMPLETED', actualDurationSeconds: 900 });
    });

    it('KILL/RECOVERY — cardio COMPLETED but the app died before finish() ran: recovery sees the execution IN_PROGRESS with cardio already COMPLETED, never a blank cardio state', async () => {
      const started = await startOrResumeWorkoutExecution({ uid: UID, program: program(), sessionIndex: 0, scheduledLocalDate: '2026-08-25' });
      await completeCardioExecution(UID, started.executionId, 900);
      // finish() deliberately never called — simulates the app dying right
      // after cardio persisted but before the durable finish chain ran.
      const recovery = await resolveWorkoutSessionRecoveryState(UID);
      expect(recovery.status).toBe('pending');
      if (recovery.status === 'pending') {
        expect(recovery.execution.status).toBe('IN_PROGRESS');
        expect(recovery.execution.cardio).toMatchObject({ status: 'COMPLETED', actualDurationSeconds: 900 });
      }
    });

    it('KILL/RECOVERY (earlier) — the app died BEFORE cardio persistence ever confirmed: recovery follows the last durable state (cardio null), never assumes completion', async () => {
      const started = await startOrResumeWorkoutExecution({ uid: UID, program: program(), sessionIndex: 0, scheduledLocalDate: '2026-08-25' });
      // completeCardioExecution deliberately never called — simulates the
      // app dying before the write was even attempted/confirmed.
      const recovery = await resolveWorkoutSessionRecoveryState(UID);
      expect(recovery.status).toBe('pending');
      if (recovery.status === 'pending') {
        expect(recovery.execution.cardio).toBeNull();
      }
    });

    it('completing cardio then finishing normally leaves both facts intact — finish never touches the cardio record', async () => {
      await seedV2Lifecycle({ trainingDays: ['TUE'], activatedAtLocalDate: '2026-08-25', sessionCount: 2 });
      const started = await startOrResumeWorkoutExecution({ uid: UID, program: v2Program(), sessionIndex: 0, scheduledLocalDate: '2026-08-25' });
      await patchExecutionCreatedAt(started.executionId, '2026-08-25');
      await completeCardioExecution(UID, started.executionId, 900);
      for (let exerciseIndex = 0; exerciseIndex < 2; exerciseIndex++) {
        const setCount = exerciseIndex === 0 ? 3 : 1;
        for (let setIndex = 0; setIndex < setCount; setIndex++) {
          await recordSetExecution({ uid: UID, executionId: started.executionId, exerciseIndex, setIndex, actualReps: 10, weightKg: 30 });
        }
      }
      // The session itself has no `cardioFinisher` prescribed, so the
      // authoritative finalizer never touches `cardio` at all — proving the
      // same "finish never overwrites an already-recorded cardio fact" as
      // the removed two-step legacy path.
      const result = await finalizeViaAuthoritativePath(started.executionId);
      expect(result.executionStatus).toBe('COMPLETED');
      const loaded = await loadWorkoutExecution(UID, started.executionId);
      expect(loaded?.status).toBe('COMPLETED');
      expect(loaded?.cardio).toMatchObject({ status: 'COMPLETED', actualDurationSeconds: 900 });
      const pointer = await loadActiveExecutionPointer(UID);
      expect(pointer).toBeNull(); // mutex released exactly like any other finish
    });

    it('a legacy document with no `cardio` field at all resolves it as null, not a crash', async () => {
      const executionId = 'exec_legacy_cardio_wpg_test1_0_2026-08-25';
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        const db = ctx.firestore();
        await setDoc(doc(db, 'users', UID, 'workoutExecutions', executionId), {
          programId: 'wpg_test1', templateId: 'T003', sessionIndex: 0, sessionName: 'A',
          scheduledLocalDate: '2026-08-25', status: 'IN_PROGRESS', startedAt: Timestamp.now(), finishedAt: null,
          exercises: [{
            exerciseIndex: 0, exerciseId: 'bench_press', prescribedSets: 3, prescribedReps: '8-12',
            prescribedDuration: null, prescribedCycles: null,
            sets: [{ setIndex: 0, status: 'PENDING', actualReps: null, weightKg: null, actualDurationSeconds: null }],
          }],
          executionSchemaVersion: 1, createdAt: Timestamp.now(), updatedAt: Timestamp.now(),
          // Deliberately no `cardio` key — a pre-hardening document.
        });
      });
      const loaded = await loadWorkoutExecution(UID, executionId);
      expect(loaded?.cardio).toBeNull();
      // And it can still be completed for the first time going forward.
      const result = await completeCardioExecution(UID, executionId, 300);
      expect(result).toEqual({ status: 'COMPLETED', actualDurationSeconds: 300 });
    });

    // V2 lifecycle (`programInstanceId` set) — proves `completeCardioExecution`
    // needs NO lifecycle authority grant (unlike `finishWorkoutExecution`'s
    // `FINISH_EXECUTION` consumption): it never transitions `status`, so it
    // is not gated the same way. Same raw-seed pattern as the other V2 test
    // above in this file.
    it('works on a V2 execution without requiring a lifecycle authority grant', async () => {
      const executionId = 'exec_v2_cardio_wpg_test1_0_2026-08-25';
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        const db = ctx.firestore();
        await setDoc(doc(db, 'users', UID, 'workoutExecutions', executionId), {
          programId: 'wpg_test1', programInstanceId: 'wpi_test1', templateId: 'T003', sessionIndex: 0, sessionName: 'A',
          scheduledLocalDate: '2026-08-25', status: 'IN_PROGRESS', startedAt: Timestamp.now(), finishedAt: null,
          exercises: [{
            exerciseIndex: 0, exerciseId: 'bench_press', prescribedSets: 3, prescribedReps: '8-12',
            prescribedDuration: null, prescribedCycles: null,
            sets: [{ setIndex: 0, status: 'PENDING', actualReps: null, weightKg: null, actualDurationSeconds: null }],
          }],
          executionSchemaVersion: 2, mutexProtocolVersion: 1,
          createdAt: Timestamp.now(), updatedAt: Timestamp.now(),
        });
        await setDoc(doc(db, 'users', UID, 'programInstances', 'wpi_test1'), { contentIdentity: 'wpg_test1' });
      });
      const result = await completeCardioExecution(UID, executionId, 600);
      expect(result).toEqual({ status: 'COMPLETED', actualDurationSeconds: 600 });
    });
  });

  describe('DIAGNOSTIC — abandon on a genuinely LEGACY execution (2026-09 production regression report)', () => {
    // Deliberately NOT created via `startOrResumeWorkoutExecution` (which,
    // since the Manual Substitution feature, always populates
    // `prescribedExerciseId`) — this reproduces a document that predates the
    // feature entirely: no `prescribedExerciseId`, no `substitution`, no
    // `mutexProtocolVersion` at all (older than even the P0-C hardening).
    async function seedLegacyInProgressWithPointer(executionId: string) {
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        const db = ctx.firestore();
        await setDoc(doc(db, 'users', UID, 'workoutExecutions', executionId), {
          programId: 'wpg_test1',
          templateId: 'T003',
          sessionIndex: 0,
          sessionName: 'A',
          scheduledLocalDate: '2026-08-25',
          status: 'IN_PROGRESS',
          startedAt: Timestamp.now(),
          finishedAt: null,
          exercises: [
            {
              exerciseIndex: 0, exerciseId: 'bench_press', prescribedSets: 3, prescribedReps: '8-12',
              prescribedDuration: null, prescribedCycles: null,
              sets: [{ setIndex: 0, status: 'PENDING', actualReps: null, weightKg: null, actualDurationSeconds: null }],
            },
            {
              exerciseIndex: 1, exerciseId: 'plank', prescribedSets: null, prescribedReps: null,
              prescribedDuration: '30s', prescribedCycles: 2,
              sets: [{ setIndex: 0, status: 'PENDING', actualReps: null, weightKg: null, actualDurationSeconds: null }],
            },
          ],
          executionSchemaVersion: 1,
          createdAt: Timestamp.now(),
          updatedAt: Timestamp.now(),
          // NOTE: no `mutexProtocolVersion` key at all — pre-P0-C document.
        });
        await setDoc(doc(db, 'users', UID, 'workoutExecutionState', 'current'), {
          executionId, programId: 'wpg_test1', programInstanceId: null, sessionIndex: 0,
          scheduledLocalDate: '2026-08-25', status: 'IN_PROGRESS', schemaVersion: 1,
          createdAt: Timestamp.now(), updatedAt: Timestamp.now(),
        });
      });
    }

    it('reproduces (or rules out) the reported permission-denied on abandoning a legacy IN_PROGRESS execution', async () => {
      const executionId = 'exec_legacy_wpg_test1_0_2026-08-25';
      await seedLegacyInProgressWithPointer(executionId);
      await expect(abandonWorkoutExecution(UID, executionId)).resolves.toBeUndefined();
      const loaded = await loadWorkoutExecution(UID, executionId);
      expect(loaded?.status).toBe('ABANDONED');
      const pointer = await getDoc(doc(mocks.db as never, 'users', UID, 'workoutExecutionState', 'current'));
      expect(pointer.exists()).toBe(false);
    });

    it('also reproduces record + skip + abandon on the SAME legacy execution (closer to a real session)', async () => {
      const executionId = 'exec_legacy2_wpg_test1_0_2026-08-25';
      await seedLegacyInProgressWithPointer(executionId);
      await recordSetExecution({ uid: UID, executionId, exerciseIndex: 0, setIndex: 0, actualReps: 10, weightKg: 40 });
      await skipExerciseExecution({ uid: UID, executionId, exerciseIndex: 1 });
      await expect(abandonWorkoutExecution(UID, executionId)).resolves.toBeUndefined();
      const loaded = await loadWorkoutExecution(UID, executionId);
      expect(loaded?.status).toBe('ABANDONED');
    });

    // Closer to a REAL currently-active account: post-P0-C (`mutexProtocolVersion: 1`
    // present) AND on the V2 lifecycle (`programInstanceId` set,
    // `executionSchemaVersion: 2`) — most real users are on this combination
    // today. `prescribedExerciseId`/`substitution` are still absent (this
    // account never touched Manual Substitution) — that is the actual
    // "legacy relative to THIS feature" shape, independent of P0-C/V2 age.
    it('reproduces abandon on a V2, post-P0-C execution that has never been touched by Manual Substitution', async () => {
      const executionId = 'exec_v2_wpg_test1_0_2026-08-25';
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        const db = ctx.firestore();
        await setDoc(doc(db, 'users', UID, 'workoutExecutions', executionId), {
          programId: 'wpg_test1',
          programInstanceId: 'wpi_test1',
          templateId: 'T003',
          sessionIndex: 0,
          sessionName: 'A',
          scheduledLocalDate: '2026-08-25',
          status: 'IN_PROGRESS',
          startedAt: Timestamp.now(),
          finishedAt: null,
          exercises: [
            {
              exerciseIndex: 0, exerciseId: 'bench_press', prescribedSets: 3, prescribedReps: '8-12',
              prescribedDuration: null, prescribedCycles: null,
              sets: [{ setIndex: 0, status: 'PENDING', actualReps: null, weightKg: null, actualDurationSeconds: null }],
            },
          ],
          executionSchemaVersion: 2,
          mutexProtocolVersion: 1,
          createdAt: Timestamp.now(),
          updatedAt: Timestamp.now(),
        });
        await setDoc(doc(db, 'users', UID, 'workoutExecutionState', 'current'), {
          executionId, programId: 'wpg_test1', programInstanceId: 'wpi_test1', sessionIndex: 0,
          scheduledLocalDate: '2026-08-25', status: 'IN_PROGRESS', schemaVersion: 1,
          createdAt: Timestamp.now(), updatedAt: Timestamp.now(),
        });
        // Required by `workoutExecutionCommonValid`'s V2 branch:
        // `get(.../programInstances/$(programInstanceId)).data.contentIdentity == programId`.
        // Missing this document entirely (as an earlier version of this test
        // did) makes `.data` resolve to null, and `.contentIdentity` on that
        // throws its OWN Rules evaluation error ("Null value error") — a
        // distinct failure mode from the real 1000-expression-cap incident,
        // easy to conflate if this seed is forgotten.
        await setDoc(doc(db, 'users', UID, 'programInstances', 'wpi_test1'), {
          contentIdentity: 'wpg_test1',
        });
      });
      await expect(abandonWorkoutExecution(UID, executionId)).resolves.toBeUndefined();
      const loaded = await loadWorkoutExecution(UID, executionId);
      expect(loaded?.status).toBe('ABANDONED');
    });
  });

  // The old two-step design (`finishWorkoutExecution` then a separately
  // single-flighted `completeScheduledSession`) no longer exists —
  // `finalizeWorkoutSession` is one atomic call, so there is no longer a
  // client-side in-flight Map to assert identity against. The property that
  // actually mattered (a doubled/overlapping/retried completion call never
  // double-advances the Schedule) is preserved here against the real
  // authoritative path, and is additionally stress-tested with 5 genuinely
  // concurrent callers in `functions/src/workoutLifecycle/__tests__/
  // finalizeWorkoutSession.integration.test.ts`.
  it('§88 double finish is idempotent — a doubled/overlapping completion call never double-advances the Schedule', async () => {
    await seedV2Lifecycle({ trainingDays: ['TUE'], activatedAtLocalDate: '2026-08-25', sessionCount: 2 });
    const started = await startOrResumeWorkoutExecution({ uid: UID, program: v2Program(), sessionIndex: 0, scheduledLocalDate: '2026-08-25' });
    await patchExecutionCreatedAt(started.executionId, '2026-08-25');

    const [first, second] = await Promise.all([
      finalizeViaAuthoritativePath(started.executionId),
      finalizeViaAuthoritativePath(started.executionId),
    ]);
    expect(first.executionStatus).toBe(second.executionStatus);
    // Settled retry (response-loss simulation): reads the already-committed
    // immutable event/state instead of re-deriving or re-advancing anything.
    await finalizeViaAuthoritativePath(started.executionId);

    const state = await getDoc(doc(mocks.db as never, 'users', UID, 'workoutPrograms', 'wpg_test1', 'scheduleState', PROGRAM_INSTANCE_ID));
    expect(state.data()?.nextSessionIndex).toBe(1); // advanced exactly once, not twice
    // Budget, not behaviour. Two overlapping finalize calls contend on the
    // same documents by design and retry under that contention: ~5.7s in
    // isolation, which only exceeds the 5s default when the rest of the file
    // is competing for the same emulator. The assertions above — including
    // the one that guards against a double advance — are untouched.
  }, 30_000);

  describe('SESSION_INDEX_OUT_OF_SEQUENCE regression — first completion, no ScheduleState yet', () => {
    // Real production data (docs — QA account KVBSbHQ8RPMqVBrsyTicjkXgP6l2):
    // trainingDays=[MON,TUE,WED,THU], ProgramInstance activated on a
    // Thursday, first prescribed session anchored to index 3 ("Lower B").
    // The old `current?.nextSessionIndex ?? 0` fallback rejected the
    // legitimate first completion of session 3 as out-of-sequence — the
    // Schedule Engine's own anchor (`anchorSessionIndex`/
    // `initialSessionIndexFor`) must be consulted instead of a hardcoded 0.
    // Migrated onto the authoritative path: `finalizeWorkoutSession.ts` uses
    // the exact same anchor derivation inside its own `resolveWorkoutSchedule`
    // call (no ScheduleState -> `state` is null), so the regression is
    // equally real there — this just proves it end-to-end over the current
    // completion mechanism instead of the removed legacy one.
    const FOUR_DAY_TRAINING_DAYS = ['MON', 'TUE', 'WED', 'THU'] as const;

    function fourSessionProgram(overrides: Partial<WorkoutProgramSnapshot> = {}): WorkoutProgramSnapshot {
      return v2Program({
        sessions: ['A', 'B', 'C', 'D'].map((name) => ({
          name, type: 'strength', exercises: [{ exerciseId: 'squat', sourceExerciseId: 'squat', sets: 1, reps: '8-12' }],
        })),
        ...overrides,
      });
    }

    it('accepts the real first session (Thursday activation, sessionIndex 3) that the old fallback rejected', async () => {
      await seedV2Lifecycle({ trainingDays: FOUR_DAY_TRAINING_DAYS, activatedAtLocalDate: '2026-09-03', program: fourSessionProgram() });
      const started = await startOrResumeWorkoutExecution({ uid: UID, program: fourSessionProgram(), sessionIndex: 3, scheduledLocalDate: '2026-09-03' });
      await patchExecutionCreatedAt(started.executionId, '2026-09-03');
      await recordSetExecution({ uid: UID, executionId: started.executionId, exerciseIndex: 0, setIndex: 0, actualReps: 10, weightKg: 30 });
      const result = await finalizeViaAuthoritativePath(started.executionId);
      expect(result.executionStatus).toBe('COMPLETED');

      const event = await getDoc(doc(
        mocks.db as never, 'users', UID, 'workoutPrograms', 'wpg_test1', 'scheduleEvents', `${PROGRAM_INSTANCE_ID}_completed_3_2026-09-03`,
      ));
      expect(event.exists()).toBe(true);
      const state = await getDoc(doc(mocks.db as never, 'users', UID, 'workoutPrograms', 'wpg_test1', 'scheduleState', PROGRAM_INSTANCE_ID));
      expect(state.data()).toMatchObject({ nextSessionIndex: 0, cursorDate: '2026-09-03', lastCompletedAt: '2026-09-03' }); // wraps 3 -> 0

      // The resolver must never re-offer session 3 for that same date again.
      const resolution = resolveWorkoutSchedule({
        hasActiveProgram: true,
        sessionCount: 4,
        config: { trainingDays: [...FOUR_DAY_TRAINING_DAYS], timezone: 'America/Sao_Paulo', scheduleVersion: 1 },
        state: {
          nextSessionIndex: state.data()!.nextSessionIndex,
          cursorDate: state.data()!.cursorDate,
          lastCompletedAt: state.data()!.lastCompletedAt,
          pendingMissDecision: null,
        },
        activatedAtLocalDate: '2026-09-03',
        todayLocalDate: '2026-09-03',
      });
      expect(resolution.status).toBe('TODAY_COMPLETED');
    });

    it.each([
      ['MON', 0], ['TUE', 1], ['WED', 2], ['THU', 3],
    ] as const)('activation on %s anchors the first completion to session %i', async (weekdayLabel, expectedIndex) => {
      const dateByWeekday: Record<string, string> = {
        MON: '2026-08-31', TUE: '2026-09-01', WED: '2026-09-02', THU: '2026-09-03',
      };
      const scheduledLocalDate = dateByWeekday[weekdayLabel];
      await seedV2Lifecycle({ trainingDays: FOUR_DAY_TRAINING_DAYS, activatedAtLocalDate: scheduledLocalDate, program: fourSessionProgram() });
      const started = await startOrResumeWorkoutExecution({ uid: UID, program: fourSessionProgram(), sessionIndex: expectedIndex, scheduledLocalDate });
      await patchExecutionCreatedAt(started.executionId, scheduledLocalDate);
      await recordSetExecution({ uid: UID, executionId: started.executionId, exerciseIndex: 0, setIndex: 0, actualReps: 10, weightKg: 30 });
      const result = await finalizeViaAuthoritativePath(started.executionId);
      expect(result.executionStatus).toBe('COMPLETED');
      const state = await getDoc(doc(mocks.db as never, 'users', UID, 'workoutPrograms', 'wpg_test1', 'scheduleState', PROGRAM_INSTANCE_ID));
      expect(state.data()?.nextSessionIndex).toBe((expectedIndex + 1) % 4);
    });

    it('still rejects a genuinely wrong first sessionIndex (0 sent when the anchor requires 3)', async () => {
      await seedV2Lifecycle({ trainingDays: FOUR_DAY_TRAINING_DAYS, activatedAtLocalDate: '2026-09-03', program: fourSessionProgram() });
      // Thursday anchors to session 3 — claiming session 0 instead is the
      // out-of-sequence attempt.
      const started = await startOrResumeWorkoutExecution({ uid: UID, program: fourSessionProgram(), sessionIndex: 0, scheduledLocalDate: '2026-09-03' });
      await patchExecutionCreatedAt(started.executionId, '2026-09-03');
      await recordSetExecution({ uid: UID, executionId: started.executionId, exerciseIndex: 0, setIndex: 0, actualReps: 10, weightKg: 30 });
      await expect(finalizeViaAuthoritativePath(started.executionId)).rejects.toMatchObject({
        message: 'schedule_completion_session_not_expected',
      });
      const event = await getDoc(doc(
        mocks.db as never, 'users', UID, 'workoutPrograms', 'wpg_test1', 'scheduleEvents', `${PROGRAM_INSTANCE_ID}_completed_0_2026-09-03`,
      ));
      expect(event.exists()).toBe(false);
      // Rejected before any durable write — the execution never terminalizes either.
      const loaded = await loadWorkoutExecution(UID, started.executionId);
      expect(loaded?.status).toBe('IN_PROGRESS');
    });

    it('once ScheduleState exists, its nextSessionIndex is authoritative again — the anchor is never recomputed', async () => {
      await seedV2Lifecycle({ trainingDays: FOUR_DAY_TRAINING_DAYS, activatedAtLocalDate: '2026-09-03', program: fourSessionProgram() });
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        await setDoc(doc(ctx.firestore(), 'users', UID, 'workoutPrograms', 'wpg_test1', 'scheduleState', PROGRAM_INSTANCE_ID), {
          programId: 'wpg_test1', programInstanceId: PROGRAM_INSTANCE_ID, nextSessionIndex: 1,
          cursorDate: '2026-09-03', lastCompletedAt: '2026-09-03', pendingMissDecision: null, updatedAt: Timestamp.now(),
        });
      });
      // The anchor for Thursday would be 3 — but the persisted state says 1 is
      // next, and that must win. Single trainingDay occurrence since the
      // cursor (Monday 2026-09-07), so this never trips the (correct, real)
      // missed-session gap detection the authoritative path also enforces.
      const wrongAttempt = await startOrResumeWorkoutExecution({ uid: UID, program: fourSessionProgram(), sessionIndex: 3, scheduledLocalDate: '2026-09-07' });
      await patchExecutionCreatedAt(wrongAttempt.executionId, '2026-09-07');
      await recordSetExecution({ uid: UID, executionId: wrongAttempt.executionId, exerciseIndex: 0, setIndex: 0, actualReps: 10, weightKg: 30 });
      await expect(finalizeViaAuthoritativePath(wrongAttempt.executionId)).rejects.toMatchObject({
        message: 'schedule_completion_session_not_expected',
      });
      await abandonWorkoutExecution(UID, wrongAttempt.executionId); // release the mutex before starting the correct session

      const correctAttempt = await startOrResumeWorkoutExecution({ uid: UID, program: fourSessionProgram(), sessionIndex: 1, scheduledLocalDate: '2026-09-07' });
      await patchExecutionCreatedAt(correctAttempt.executionId, '2026-09-07');
      await recordSetExecution({ uid: UID, executionId: correctAttempt.executionId, exerciseIndex: 0, setIndex: 0, actualReps: 10, weightKg: 30 });
      const result = await finalizeViaAuthoritativePath(correctAttempt.executionId);
      expect(result.executionStatus).toBe('COMPLETED');
      const state = await getDoc(doc(mocks.db as never, 'users', UID, 'workoutPrograms', 'wpg_test1', 'scheduleState', PROGRAM_INSTANCE_ID));
      expect(state.data()?.nextSessionIndex).toBe(2);
    });
  });

  it('§90/§91 execution operations never touch the Program Snapshot or its template', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'users', UID, 'workoutPrograms', 'wpg_test1'), program());
    });
    const before = await getDoc(doc(mocks.db as never, 'users', UID, 'workoutPrograms', 'wpg_test1'));
    const started = await startOrResumeWorkoutExecution({ uid: UID, program: program(), sessionIndex: 0, scheduledLocalDate: '2026-08-25' });
    await recordSetExecution({ uid: UID, executionId: started.executionId, exerciseIndex: 0, setIndex: 0, actualReps: 10, weightKg: 30 });
    await finishWorkoutExecution(UID, started.executionId);
    const after = await getDoc(doc(mocks.db as never, 'users', UID, 'workoutPrograms', 'wpg_test1'));
    expect(after.data()).toEqual(before.data());
  });

  it('§92/§93 history spans superseded programs and lists newest-scheduled-date first', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'users', UID, 'workoutPrograms', 'wpg_old'), { programId: 'wpg_old', status: 'active' });
    });
    const oldExec = await startOrResumeWorkoutExecution({ uid: UID, program: program({ programId: 'wpg_old' }), sessionIndex: 0, scheduledLocalDate: '2026-08-01' });
    await finishWorkoutExecution(UID, oldExec.executionId);
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await updateDoc(doc(ctx.firestore(), 'users', UID, 'workoutPrograms', 'wpg_old'), { status: 'superseded' });
    });
    const newExec = await startOrResumeWorkoutExecution({ uid: UID, program: program(), sessionIndex: 0, scheduledLocalDate: '2026-08-25' });
    await finishWorkoutExecution(UID, newExec.executionId);

    const recent = await listRecentWorkoutExecutions(UID, 20);
    expect(recent.map((e) => e.programId)).toEqual(['wpg_test1', 'wpg_old']); // newest scheduledLocalDate first
  });

  it('frequency history marks the real performed Thursday and keeps legacy scheduled-date fallback', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await Promise.all([
        setDoc(doc(ctx.firestore(), 'users', UID, 'workoutExecutions', 'advanced-friday'), {
          scheduledLocalDate: '2026-09-18', performedLocalDate: '2026-09-17', status: 'COMPLETED',
        }),
        setDoc(doc(ctx.firestore(), 'users', UID, 'workoutExecutions', 'legacy-wednesday'), {
          scheduledLocalDate: '2026-09-16', status: 'PARTIALLY_COMPLETED',
        }),
      ]);
    });
    await expect(listCompletedWorkoutDatesInRange(UID, '2026-09-14', '2026-09-17'))
      .resolves.toEqual(expect.arrayContaining(['2026-09-16', '2026-09-17']));
    await expect(listCompletedWorkoutActivityDatesInRange(UID, '2026-09-14', '2026-09-17'))
      .resolves.toEqual({
        performedDates: expect.arrayContaining(['2026-09-16', '2026-09-17']),
        scheduledDates: expect.arrayContaining(['2026-09-16', '2026-09-18']),
      });
  });

  it('§95 refuses to start an execution against a program that does not belong to this user (no such doc under this uid)', async () => {
    await expect(
      startOrResumeWorkoutExecution({ uid: UID, program: program({ programId: 'wpg_nonexistent' }), sessionIndex: 0, scheduledLocalDate: '2026-08-25' }),
    ).rejects.toThrow();
  });

  it('§98 non-rep (duration/cycles) exercises materialize exactly one set and can record a duration instead of reps', async () => {
    const started = await startOrResumeWorkoutExecution({ uid: UID, program: program(), sessionIndex: 0, scheduledLocalDate: '2026-08-25' });
    expect(started.exercises[1]).toMatchObject({ exerciseId: 'plank', prescribedDuration: '30s', prescribedCycles: 2 });
    await recordSetExecution({ uid: UID, executionId: started.executionId, exerciseIndex: 1, setIndex: 0, actualDurationSeconds: 28 });
    const loaded = await loadWorkoutExecution(UID, started.executionId);
    expect(loaded?.exercises[1].sets[0]).toMatchObject({ status: 'COMPLETED', actualDurationSeconds: 28, actualReps: null });
  });

  it('an execution ID is deterministic for the same (programId, sessionIndex, scheduledLocalDate)', () => {
    expect(activeExecutionId('wpg_test1', 0, '2026-08-25')).toBe(activeExecutionId('wpg_test1', 0, '2026-08-25'));
  });

  it('a finished session cannot be silently reopened by start() — throws instead of resuming', async () => {
    const started = await startOrResumeWorkoutExecution({ uid: UID, program: program(), sessionIndex: 0, scheduledLocalDate: '2026-08-25' });
    await finishWorkoutExecution(UID, started.executionId);
    await expect(
      startOrResumeWorkoutExecution({ uid: UID, program: program(), sessionIndex: 0, scheduledLocalDate: '2026-08-25' }),
    ).rejects.toThrow('SESSION_ALREADY_FINISHED');
  });

  it('an abandoned session CAN be restarted fresh, discarding the abandoned attempt’s data', async () => {
    const started = await startOrResumeWorkoutExecution({ uid: UID, program: program(), sessionIndex: 0, scheduledLocalDate: '2026-08-25' });
    await recordSetExecution({ uid: UID, executionId: started.executionId, exerciseIndex: 0, setIndex: 0, actualReps: 10, weightKg: 30 });
    await abandonWorkoutExecution(UID, started.executionId);

    const restarted = await startOrResumeWorkoutExecution({ uid: UID, program: program(), sessionIndex: 0, scheduledLocalDate: '2026-08-25' });
    expect(restarted.executionId).toBe(started.executionId);
    expect(restarted.status).toBe('IN_PROGRESS');
    expect(restarted.exercises[0].sets[0]).toMatchObject({ status: 'PENDING', actualReps: null, weightKg: null });
    const inProgress = await getDocs(query(
      collection(mocks.db as never, 'users', UID, 'workoutExecutions'),
      where('status', '==', 'IN_PROGRESS'),
    ));
    expect(inProgress.docs.map((item) => item.id)).toEqual([restarted.executionId]);
    expect((await loadActiveExecutionPointer(UID))?.executionId).toBe(restarted.executionId);
  });

  // ── flexible schedule — same sessionIndex repeating on the same day ────
  // (2026-10 fix: `programInstanceId + sessionIndex + scheduledLocalDate`
  // is NOT a unique execution identity under `flexible` — the rotation can
  // legitimately wrap back onto an already-completed index same-day. A
  // `fixed` program (the `program()` fixture's default) keeps the exact
  // pre-fix `SESSION_ALREADY_FINISHED` behavior — already proven above.
  describe('flexible schedule — multiple occurrences of the same session, same day', () => {
    function flexibleProgram(overrides: Partial<WorkoutProgramSnapshot> = {}): WorkoutProgramSnapshot {
      return program({ scheduleMode: 'flexible', ...overrides } as Partial<WorkoutProgramSnapshot>);
    }

    it('1-session program: A -> A -> A same day produces three distinct, legitimate executions', async () => {
      const date = '2026-10-03';
      const oneSessionProgram = flexibleProgram({
        sessions: [
          { name: 'A', type: 'strength', exercises: [{ exerciseId: 'bench_press', sourceExerciseId: 'bench_press', sets: 3, reps: '8-12' }] },
        ],
      } as never);
      const a1 = await startOrResumeWorkoutExecution({ uid: UID, program: oneSessionProgram, sessionIndex: 0, scheduledLocalDate: date });
      await finishWorkoutExecution(UID, a1.executionId);
      const a2 = await startOrResumeWorkoutExecution({ uid: UID, program: oneSessionProgram, sessionIndex: 0, scheduledLocalDate: date });
      await finishWorkoutExecution(UID, a2.executionId);
      const a3 = await startOrResumeWorkoutExecution({ uid: UID, program: oneSessionProgram, sessionIndex: 0, scheduledLocalDate: date });

      expect(new Set([a1.executionId, a2.executionId, a3.executionId]).size).toBe(3);
      expect(a1.executionId).toBe('exec_wpg_test1_0_2026-10-03');
      expect(a2.executionId).toBe('exec_wpg_test1_0_2026-10-03_o2');
      expect(a3.executionId).toBe('exec_wpg_test1_0_2026-10-03_o3');
      expect(a1.occurrence).toBe(1);
      expect(a2.occurrence).toBe(2);
      expect(a3.occurrence).toBe(3);
    });

    it('2-session program: A -> B -> A -> B same day produces four distinct, legitimate executions', async () => {
      const date = '2026-10-03';
      const twoSessionProgram = flexibleProgram({
        sessions: [
          { name: 'A', type: 'strength', exercises: [{ exerciseId: 'bench_press', sourceExerciseId: 'bench_press', sets: 3, reps: '8-12' }] },
          { name: 'B', type: 'strength', exercises: [{ exerciseId: 'squat', sourceExerciseId: 'squat', sets: 3, reps: '8-12' }] },
        ],
      } as never);
      const a1 = await startOrResumeWorkoutExecution({ uid: UID, program: twoSessionProgram, sessionIndex: 0, scheduledLocalDate: date });
      await finishWorkoutExecution(UID, a1.executionId);
      const b1 = await startOrResumeWorkoutExecution({ uid: UID, program: twoSessionProgram, sessionIndex: 1, scheduledLocalDate: date });
      await finishWorkoutExecution(UID, b1.executionId);
      const a2 = await startOrResumeWorkoutExecution({ uid: UID, program: twoSessionProgram, sessionIndex: 0, scheduledLocalDate: date });
      await finishWorkoutExecution(UID, a2.executionId);
      const b2 = await startOrResumeWorkoutExecution({ uid: UID, program: twoSessionProgram, sessionIndex: 1, scheduledLocalDate: date });

      const ids = [a1.executionId, b1.executionId, a2.executionId, b2.executionId];
      expect(new Set(ids).size).toBe(4);
      expect(ids).toEqual([
        'exec_wpg_test1_0_2026-10-03',
        'exec_wpg_test1_1_2026-10-03',
        'exec_wpg_test1_0_2026-10-03_o2',
        'exec_wpg_test1_1_2026-10-03_o2',
      ]);
      // Every execution's own history record survives — two same-day
      // sessions never collapse into one.
      const history = await listExecutionsForProgram(UID, 'wpg_test1');
      expect(history.map((item) => item.executionId).sort()).toEqual([...ids].sort());
    });

    it('3-session program: A -> B -> C -> A same day produces four distinct, legitimate executions', async () => {
      const date = '2026-10-03';
      const threeSessionProgram = flexibleProgram({
        sessions: [
          { name: 'A', type: 'strength', exercises: [{ exerciseId: 'bench_press', sourceExerciseId: 'bench_press', sets: 3, reps: '8-12' }] },
          { name: 'B', type: 'strength', exercises: [{ exerciseId: 'squat', sourceExerciseId: 'squat', sets: 3, reps: '8-12' }] },
          { name: 'C', type: 'strength', exercises: [{ exerciseId: 'deadlift', sourceExerciseId: 'deadlift', sets: 3, reps: '8-12' }] },
        ],
      } as never);
      const a1 = await startOrResumeWorkoutExecution({ uid: UID, program: threeSessionProgram, sessionIndex: 0, scheduledLocalDate: date });
      await finishWorkoutExecution(UID, a1.executionId);
      const b1 = await startOrResumeWorkoutExecution({ uid: UID, program: threeSessionProgram, sessionIndex: 1, scheduledLocalDate: date });
      await finishWorkoutExecution(UID, b1.executionId);
      const c1 = await startOrResumeWorkoutExecution({ uid: UID, program: threeSessionProgram, sessionIndex: 2, scheduledLocalDate: date });
      await finishWorkoutExecution(UID, c1.executionId);
      const a2 = await startOrResumeWorkoutExecution({ uid: UID, program: threeSessionProgram, sessionIndex: 0, scheduledLocalDate: date });

      const ids = [a1.executionId, b1.executionId, c1.executionId, a2.executionId];
      expect(new Set(ids).size).toBe(4);
      expect(a2.executionId).toBe('exec_wpg_test1_0_2026-10-03_o2');
    });

    it('retry/resume of the SAME in-progress occurrence lands on the same id — never allocates a new occurrence', async () => {
      const date = '2026-10-03';
      const a1 = await startOrResumeWorkoutExecution({ uid: UID, program: flexibleProgram(), sessionIndex: 0, scheduledLocalDate: date });
      await finishWorkoutExecution(UID, a1.executionId);
      const a2 = await startOrResumeWorkoutExecution({ uid: UID, program: flexibleProgram(), sessionIndex: 0, scheduledLocalDate: date });
      // Retry/resume of the SAME still-IN_PROGRESS occurrence 2 — a double
      // tap, a network retry, a cold start — must converge on a2, not mint
      // occurrence 3.
      const a2Retry = await startOrResumeWorkoutExecution({ uid: UID, program: flexibleProgram(), sessionIndex: 0, scheduledLocalDate: date });
      expect(a2Retry.executionId).toBe(a2.executionId);
      const state = await getDoc(doc(mocks.db as never, 'users', UID, 'workoutExecutionState', 'current'));
      expect(state.data()?.executionId).toBe(a2.executionId);
    });

    it('two near-simultaneous starts of the next same-day occurrence converge on ONE occurrence, never two', async () => {
      const date = '2026-10-03';
      const a1 = await startOrResumeWorkoutExecution({ uid: UID, program: flexibleProgram(), sessionIndex: 0, scheduledLocalDate: date });
      await finishWorkoutExecution(UID, a1.executionId);

      const [x, y] = await Promise.all([
        startOrResumeWorkoutExecution({ uid: UID, program: flexibleProgram(), sessionIndex: 0, scheduledLocalDate: date }),
        startOrResumeWorkoutExecution({ uid: UID, program: flexibleProgram(), sessionIndex: 0, scheduledLocalDate: date }),
      ]);
      // Both calls resolve (unlike the DIFFERENT-session conflict case) —
      // they converge on the SAME occurrence 2, exactly like the existing
      // "double start() for the SAME session while active" guarantee above.
      expect(x.executionId).toBe(y.executionId);
      expect(x.executionId).toBe('exec_wpg_test1_0_2026-10-03_o2');
      const inProgress = await getDocs(query(
        collection(mocks.db as never, 'users', UID, 'workoutExecutions'),
        where('status', '==', 'IN_PROGRESS'),
      ));
      // Exactly one IN_PROGRESS doc — never a stray occurrence 3 forked off
      // by the loser of the race.
      expect(inProgress.docs.map((item) => item.id)).toEqual([x.executionId]);
      const state = await getDoc(doc(mocks.db as never, 'users', UID, 'workoutExecutionState', 'current'));
      expect(state.data()?.executionId).toBe(x.executionId);
    });

    it('an IN_PROGRESS occurrence still blocks starting a DIFFERENT session the same day (mutex unchanged)', async () => {
      const date = '2026-10-03';
      const twoSessionProgram = flexibleProgram({
        sessions: [
          { name: 'A', type: 'strength', exercises: [{ exerciseId: 'bench_press', sourceExerciseId: 'bench_press', sets: 3, reps: '8-12' }] },
          { name: 'B', type: 'strength', exercises: [{ exerciseId: 'squat', sourceExerciseId: 'squat', sets: 3, reps: '8-12' }] },
        ],
      } as never);
      await startOrResumeWorkoutExecution({ uid: UID, program: twoSessionProgram, sessionIndex: 0, scheduledLocalDate: date });
      await expect(
        startOrResumeWorkoutExecution({ uid: UID, program: twoSessionProgram, sessionIndex: 1, scheduledLocalDate: date }),
      ).rejects.toThrow(WorkoutExecutionConflictError);
    });

    it('a legacy/historical execution doc with no `occurrence` field still loads fine and degrades to occurrence 1', async () => {
      const started = await startOrResumeWorkoutExecution({ uid: UID, program: flexibleProgram(), sessionIndex: 0, scheduledLocalDate: '2026-10-03' });
      // Simulates a pre-fix document, written before `occurrence` existed.
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        await updateDoc(doc(ctx.firestore(), 'users', UID, 'workoutExecutions', started.executionId), {
          occurrence: deleteField(),
        });
      });
      const loaded = await loadWorkoutExecution(UID, started.executionId);
      expect(loaded?.occurrence).toBeUndefined();
      expect(loaded?.status).toBe('IN_PROGRESS');
    });
  });

  // ── P0 integrity fix (2026-09) — workoutExecutionState/current mutex ────

  it('P0: start creates the workoutExecutionState/current pointer alongside the execution', async () => {
    const started = await startOrResumeWorkoutExecution({ uid: UID, program: program(), sessionIndex: 0, scheduledLocalDate: '2026-08-25' });
    const state = await getDoc(doc(mocks.db as never, 'users', UID, 'workoutExecutionState', 'current'));
    expect(state.exists()).toBe(true);
    expect(state.data()).toMatchObject({
      executionId: started.executionId,
      programId: 'wpg_test1',
      sessionIndex: 0,
      scheduledLocalDate: '2026-08-25',
      status: 'IN_PROGRESS',
    });
  });

  it('P0: finish clears the current pointer atomically with terminalizing the execution', async () => {
    const started = await startOrResumeWorkoutExecution({ uid: UID, program: program(), sessionIndex: 0, scheduledLocalDate: '2026-08-25' });
    await finishWorkoutExecution(UID, started.executionId);
    const state = await getDoc(doc(mocks.db as never, 'users', UID, 'workoutExecutionState', 'current'));
    expect(state.exists()).toBe(false);
  });

  it('P0: abandon clears the current pointer atomically with terminalizing the execution', async () => {
    const started = await startOrResumeWorkoutExecution({ uid: UID, program: program(), sessionIndex: 0, scheduledLocalDate: '2026-08-25' });
    await abandonWorkoutExecution(UID, started.executionId);
    const state = await getDoc(doc(mocks.db as never, 'users', UID, 'workoutExecutionState', 'current'));
    expect(state.exists()).toBe(false);
  });

  // ── Workout Recovery / Resume após process death ─────────────────────

  it('recovery: loadActiveExecutionPointer returns null with no pointer, and the exact pointer fields once one exists', async () => {
    expect(await loadActiveExecutionPointer(UID)).toBeNull();
    const started = await startOrResumeWorkoutExecution({ uid: UID, program: program(), sessionIndex: 0, scheduledLocalDate: '2026-08-25' });
    const pointer = await loadActiveExecutionPointer(UID);
    expect(pointer).toMatchObject({
      executionId: started.executionId,
      programId: 'wpg_test1',
      sessionIndex: 0,
      scheduledLocalDate: '2026-08-25',
      status: 'IN_PROGRESS',
    });
  });

  it('recovery: resolveWorkoutSessionRecoveryState is `none` with no pointer, `pending` with the matching execution once one exists', async () => {
    expect(await resolveWorkoutSessionRecoveryState(UID)).toEqual({ status: 'none' });
    const started = await startOrResumeWorkoutExecution({ uid: UID, program: program(), sessionIndex: 0, scheduledLocalDate: '2026-08-25' });
    const state = await resolveWorkoutSessionRecoveryState(UID);
    expect(state.status).toBe('pending');
    if (state.status === 'pending') {
      expect(state.execution.executionId).toBe(started.executionId);
      expect(state.execution.status).toBe('IN_PROGRESS');
      // The exact instant the mutex was created — never a fresh one; resume
      // must never look like a restart (docs §9 timer, §13).
      const canonicalStarted = await loadWorkoutExecution(UID, started.executionId);
      expect(state.execution.startedAt.toMillis()).toBe(canonicalStarted?.startedAt.toMillis());
    }
  });

  it('recovery: current → an execution that already finished (e.g. another device) is `inconsistent`/EXECUTION_TERMINAL, and safely self-heals via abandon without touching the terminal record', async () => {
    const started = await startOrResumeWorkoutExecution({ uid: UID, program: program(), sessionIndex: 0, scheduledLocalDate: '2026-08-25' });
    // Every prescribed set actually recorded (3x bench_press + 1x plank,
    // mirroring §85's fixture) — a normal, fully-completed session, so
    // finish() legitimately produces COMPLETED here (deriveFinishStatus:
    // COMPLETED only if every set in every exercise was actually COMPLETED;
    // any PENDING set swept to SKIPPED at finish would instead make this
    // PARTIALLY_COMPLETED — a real, correct outcome this same self-heal must
    // equally never disturb, which is why every assertion below compares
    // against `finish.status` rather than a hardcoded literal).
    for (let exerciseIndex = 0; exerciseIndex < 2; exerciseIndex += 1) {
      const setCount = exerciseIndex === 0 ? 3 : 1;
      for (let setIndex = 0; setIndex < setCount; setIndex += 1) {
        await recordSetExecution({ uid: UID, executionId: started.executionId, exerciseIndex, setIndex, actualReps: 10, weightKg: 30 });
      }
    }
    const finish = await finishWorkoutExecution(UID, started.executionId);
    expect(finish.status).toBe('COMPLETED');
    const beforeSelfHeal = await loadWorkoutExecution(UID, started.executionId);
    expect(beforeSelfHeal?.status).toBe(finish.status);

    // Simulate a dangling pointer left behind after the execution finished
    // (e.g. a partial/racing write) — write it back directly, bypassing the
    // normal atomic finish transaction, purely to exercise the fail-safe path.
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'users', UID, 'workoutExecutionState', 'current'), {
        executionId: started.executionId, programId: 'wpg_test1', programInstanceId: null,
        sessionIndex: 0, scheduledLocalDate: '2026-08-25', status: 'IN_PROGRESS', schemaVersion: 1,
        createdAt: Timestamp.now(), updatedAt: Timestamp.now(),
      });
    });
    const state = await resolveWorkoutSessionRecoveryState(UID);
    expect(state.status).toBe('inconsistent');
    if (state.status === 'inconsistent') expect(state.reason).toBe('EXECUTION_TERMINAL');

    // Self-heal: Rules allow clearing `current` once the execution it names
    // is non-IN_PROGRESS — abandon() only clears the pointer here, it never
    // rewrites the already-terminal record (docs §11/§12).
    await abandonWorkoutExecution(UID, started.executionId);
    expect(await loadActiveExecutionPointer(UID)).toBeNull();
    const reloaded = await loadWorkoutExecution(UID, started.executionId);
    expect(reloaded?.status).toBe(finish.status);
    expect(reloaded?.finishedAt?.toMillis()).toBe(beforeSelfHeal?.finishedAt?.toMillis());
    expect(reloaded?.exercises).toEqual(beforeSelfHeal?.exercises);
  });

  it('recovery: current → a nonexistent execution is `inconsistent`/EXECUTION_MISSING, and abandon() is a safe no-op (Rules cannot authorize deleting a pointer with no execution to check) rather than throwing or corrupting anything', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'users', UID, 'workoutExecutionState', 'current'), {
        executionId: 'exec_does_not_exist', programId: 'wpg_test1', programInstanceId: null,
        sessionIndex: 0, scheduledLocalDate: '2026-08-25', status: 'IN_PROGRESS', schemaVersion: 1,
        createdAt: Timestamp.now(), updatedAt: Timestamp.now(),
      });
    });
    const state = await resolveWorkoutSessionRecoveryState(UID);
    expect(state.status).toBe('inconsistent');
    if (state.status === 'inconsistent') {
      expect(state.reason).toBe('EXECUTION_MISSING');
      expect(state.execution).toBeNull();
    }
    // Documented limitation (docs §12): this specific case cannot self-heal
    // client-side under the current Rules (deleting `current` requires
    // reading the execution it names, which doesn't exist here) — the call
    // must not throw or otherwise crash the recovery flow, it just leaves
    // the dangling pointer in place.
    await expect(abandonWorkoutExecution(UID, 'exec_does_not_exist')).resolves.toBeUndefined();
    const pointer = await loadActiveExecutionPointer(UID);
    expect(pointer?.executionId).toBe('exec_does_not_exist');
  });

  it('recovery: logout/login — one account\'s pending execution never surfaces for a different uid', async () => {
    await startOrResumeWorkoutExecution({ uid: UID, program: program(), sessionIndex: 0, scheduledLocalDate: '2026-08-25' });
    const bobDb = testEnv.authenticatedContext('bob', { email: 'bob@example.com', email_verified: true }).firestore();
    const originalDb = mocks.db;
    mocks.db = bobDb;
    try {
      expect(await resolveWorkoutSessionRecoveryState('bob')).toEqual({ status: 'none' });
      expect(await loadActiveExecutionPointer('bob')).toBeNull();
    } finally {
      mocks.db = originalDb;
    }
    // Alice's own pointer is completely unaffected by Bob's session.
    const aliceState = await resolveWorkoutSessionRecoveryState(UID);
    expect(aliceState.status).toBe('pending');
  });

  it('recovery: long-session alert — a real, Firestore-loaded execution backdated 5h12 is still `pending`/recoverable, and its OWN startedAt (no second source of truth) drives the long-session math', async () => {
    const started = await startOrResumeWorkoutExecution({ uid: UID, program: program(), sessionIndex: 0, scheduledLocalDate: '2026-08-25' });
    await recordSetExecution({ uid: UID, executionId: started.executionId, exerciseIndex: 0, setIndex: 0, actualReps: 10, weightKg: 32.5 });
    await skipSetExecution({ uid: UID, executionId: started.executionId, exerciseIndex: 0, setIndex: 1 });

    const FIVE_H_12_MIN_MS = (5 * 60 + 12) * 60_000;
    const backdatedStartedAt = Timestamp.fromMillis(Date.now() - FIVE_H_12_MIN_MS);
    // Only `startedAt` is backdated directly (bypassing Rules purely for this
    // fixture) — everything else about the execution is untouched, so this
    // proves the long-session math reads the SAME field the mutex/hydration
    // already treat as authoritative, not a second, separately-tracked value.
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await updateDoc(doc(ctx.firestore(), 'users', UID, 'workoutExecutions', started.executionId), {
        startedAt: backdatedStartedAt,
      });
    });

    const state = await resolveWorkoutSessionRecoveryState(UID);
    expect(state.status).toBe('pending');
    if (state.status !== 'pending') return;

    // Still a perfectly valid, recoverable IN_PROGRESS execution — being old
    // never abandons it automatically (docs: long-session alert never
    // auto-discards).
    expect(state.execution.status).toBe('IN_PROGRESS');
    expect(state.execution.executionId).toBe(started.executionId);
    expect(state.execution.startedAt.toMillis()).toBe(backdatedStartedAt.toMillis());

    const elapsedSeconds = computeWorkoutElapsedSeconds(safeStartedAtMs(state.execution.startedAt)!, Date.now());
    expect(isLongWorkoutSession(elapsedSeconds)).toBe(true);
    expect(formatWorkoutSessionDuration(elapsedSeconds)).toBe('5h12');

    // "Continuar" on a long session must be exactly the same resume as any
    // other: same executionId, same startedAt (never renewed), sets/loads/
    // skips hydrated exactly as persisted — mirroring `handleResumeRecovery`'s
    // own freshness re-check before adopting.
    const resumed = await loadWorkoutExecution(UID, state.pointer.executionId);
    expect(resumed?.executionId).toBe(started.executionId);
    expect(resumed?.startedAt.toMillis()).toBe(backdatedStartedAt.toMillis());
    expect(resumed?.exercises[0].sets[0]).toMatchObject({ status: 'COMPLETED', actualReps: 10, weightKg: 32.5 });
    expect(resumed?.exercises[0].sets[1]).toMatchObject({ status: 'SKIPPED' });
    expect(resumed?.exercises[0].sets[2]).toMatchObject({ status: 'PENDING' });

    // No second execution was created by any of the above.
    const allExecutions = await listExecutionsForProgram(UID, 'wpg_test1');
    expect(allExecutions).toHaveLength(1);
  });

  it('P0: starting a DIFFERENT session while one is active is rejected — no second execution is created', async () => {
    const first = await startOrResumeWorkoutExecution({ uid: UID, program: program(), sessionIndex: 0, scheduledLocalDate: '2026-08-25' });
    await expect(
      startOrResumeWorkoutExecution({ uid: UID, program: program(), sessionIndex: 1, scheduledLocalDate: '2026-08-25' }),
    ).rejects.toThrow(WorkoutExecutionConflictError);
    const secondId = activeExecutionId('wpg_test1', 1, '2026-08-25');
    const second = await loadWorkoutExecution(UID, secondId);
    expect(second).toBeNull();
    const state = await getDoc(doc(mocks.db as never, 'users', UID, 'workoutExecutionState', 'current'));
    expect(state.data()?.executionId).toBe(first.executionId);
  });

  it('P0: exact regression fixture — session 1 started 08/09 stays open; 09/09 cannot silently create a second session-1 execution', async () => {
    const day1 = await startOrResumeWorkoutExecution({ uid: UID, program: program(), sessionIndex: 1, scheduledLocalDate: '2026-09-08' });
    expect(day1.status).toBe('IN_PROGRESS');
    await expect(
      startOrResumeWorkoutExecution({ uid: UID, program: program(), sessionIndex: 1, scheduledLocalDate: '2026-09-09' }),
    ).rejects.toThrow(WorkoutExecutionConflictError);
    const day2Id = activeExecutionId('wpg_test1', 1, '2026-09-09');
    expect(await loadWorkoutExecution(UID, day2Id)).toBeNull();
    // The 08/09 execution is still exactly as it was — untouched by the rejected attempt.
    const day1Reloaded = await loadWorkoutExecution(UID, day1.executionId);
    expect(day1Reloaded?.status).toBe('IN_PROGRESS');
  });

  it('P0: two concurrent start() calls for DIFFERENT sessions — exactly one wins, never both', async () => {
    const [a, b] = await Promise.allSettled([
      startOrResumeWorkoutExecution({ uid: UID, program: program(), sessionIndex: 0, scheduledLocalDate: '2026-08-25' }),
      startOrResumeWorkoutExecution({ uid: UID, program: program(), sessionIndex: 1, scheduledLocalDate: '2026-08-25' }),
    ]);
    const outcomes = [a, b];
    const fulfilled = outcomes.filter((item) => item.status === 'fulfilled');
    const rejected = outcomes.filter((item) => item.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    const state = await getDoc(doc(mocks.db as never, 'users', UID, 'workoutExecutionState', 'current'));
    expect(state.exists()).toBe(true);
    const winner = fulfilled[0].status === 'fulfilled' ? fulfilled[0].value : null;
    expect(state.data()?.executionId).toBe(winner?.executionId);
  });

  it('P0: double start() for the SAME session while it is active converges idempotently on the one execution', async () => {
    const [a, b] = await Promise.all([
      startOrResumeWorkoutExecution({ uid: UID, program: program(), sessionIndex: 0, scheduledLocalDate: '2026-08-25' }),
      startOrResumeWorkoutExecution({ uid: UID, program: program(), sessionIndex: 0, scheduledLocalDate: '2026-08-25' }),
    ]);
    expect(a.executionId).toBe(b.executionId);
    const state = await getDoc(doc(mocks.db as never, 'users', UID, 'workoutExecutionState', 'current'));
    expect(state.data()?.executionId).toBe(a.executionId);
  });

  it('P0: restart-after-abandon renews startedAt — a resumed attempt never shows a stale duration (docs §13)', async () => {
    const started = await startOrResumeWorkoutExecution({ uid: UID, program: program(), sessionIndex: 0, scheduledLocalDate: '2026-08-25' });
    const originalStartedAtMs = started.startedAt.toMillis();
    await abandonWorkoutExecution(UID, started.executionId);
    // Simulate real elapsed wall-clock time between the abandon and the restart.
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 50));
    const restarted = await startOrResumeWorkoutExecution({ uid: UID, program: program(), sessionIndex: 0, scheduledLocalDate: '2026-08-25' });
    expect(restarted.startedAt.toMillis()).toBeGreaterThan(originalStartedAtMs);
  });

  it('P0: legacy IN_PROGRESS execution predating the mutex (no current pointer) blocks a DIFFERENT new start', async () => {
    // Simulate pre-P0 data: an IN_PROGRESS execution with no workoutExecutionState/current pointer.
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const db2 = ctx.firestore();
      await setDoc(doc(db2, 'users', UID, 'workoutExecutions', 'exec_wpg_test1_0_2026-08-25'), {
        programId: 'wpg_test1', templateId: 'T003', sessionIndex: 0, sessionName: 'A',
        scheduledLocalDate: '2026-08-25', status: 'IN_PROGRESS',
        startedAt: Timestamp.now(), finishedAt: null,
        exercises: [{ exerciseIndex: 0, exerciseId: 'bench_press', prescribedSets: 3, prescribedReps: '8-12', prescribedDuration: null, prescribedCycles: null, sets: [] }],
        executionSchemaVersion: 1, createdAt: Timestamp.now(), updatedAt: Timestamp.now(),
      });
    });
    await expect(
      startOrResumeWorkoutExecution({ uid: UID, program: program(), sessionIndex: 1, scheduledLocalDate: '2026-08-25' }),
    ).rejects.toThrow(WorkoutExecutionLegacyPendingError);
  });

  it('P0: legacy IN_PROGRESS execution matching exactly the id being started is safely adopted (single, deterministic case)', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const db2 = ctx.firestore();
      await setDoc(doc(db2, 'users', UID, 'workoutExecutions', 'exec_wpg_test1_0_2026-08-25'), {
        programId: 'wpg_test1', templateId: 'T003', sessionIndex: 0, sessionName: 'A',
        scheduledLocalDate: '2026-08-25', status: 'IN_PROGRESS',
        startedAt: Timestamp.now(), finishedAt: null,
        exercises: [{ exerciseIndex: 0, exerciseId: 'bench_press', prescribedSets: 3, prescribedReps: '8-12', prescribedDuration: null, prescribedCycles: null, sets: [] }],
        executionSchemaVersion: 1, createdAt: Timestamp.now(), updatedAt: Timestamp.now(),
      });
    });
    const adopted = await startOrResumeWorkoutExecution({ uid: UID, program: program(), sessionIndex: 0, scheduledLocalDate: '2026-08-25' });
    expect(adopted.status).toBe('IN_PROGRESS');
    const state = await getDoc(doc(mocks.db as never, 'users', UID, 'workoutExecutionState', 'current'));
    expect(state.data()?.executionId).toBe(adopted.executionId);
  });

  it('P0: multiple ambiguous legacy IN_PROGRESS executions block start and never auto-pick a winner', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const db2 = ctx.firestore();
      for (const [execId, sessionIndex, scheduledLocalDate] of [
        ['exec_wpg_test1_0_2026-08-20', 0, '2026-08-20'],
        ['exec_wpg_test1_1_2026-08-21', 1, '2026-08-21'],
      ] as const) {
        await setDoc(doc(db2, 'users', UID, 'workoutExecutions', execId), {
          programId: 'wpg_test1', templateId: 'T003', sessionIndex, sessionName: 'A',
          scheduledLocalDate, status: 'IN_PROGRESS',
          startedAt: Timestamp.now(), finishedAt: null,
          exercises: [{ exerciseIndex: 0, exerciseId: 'bench_press', prescribedSets: 3, prescribedReps: '8-12', prescribedDuration: null, prescribedCycles: null, sets: [] }],
          executionSchemaVersion: 1, createdAt: Timestamp.now(), updatedAt: Timestamp.now(),
        });
      }
    });
    let caught: unknown;
    try {
      await startOrResumeWorkoutExecution({ uid: UID, program: program(), sessionIndex: 0, scheduledLocalDate: '2026-08-25' });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(WorkoutExecutionLegacyPendingError);
    expect((caught as InstanceType<typeof WorkoutExecutionLegacyPendingError>).executionIds).toHaveLength(2);
    // Neither legacy execution was silently resolved/abandoned.
    const first = await loadWorkoutExecution(UID, 'exec_wpg_test1_0_2026-08-20');
    const second = await loadWorkoutExecution(UID, 'exec_wpg_test1_1_2026-08-21');
    expect(first?.status).toBe('IN_PROGRESS');
    expect(second?.status).toBe('IN_PROGRESS');
  });

  it('P0: a legacy orphan can be abandoned directly by id, unblocking future starts', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const db2 = ctx.firestore();
      await setDoc(doc(db2, 'users', UID, 'workoutExecutions', 'exec_wpg_test1_0_2026-08-20'), {
        programId: 'wpg_test1', templateId: 'T003', sessionIndex: 0, sessionName: 'A',
        scheduledLocalDate: '2026-08-20', status: 'IN_PROGRESS',
        startedAt: Timestamp.now(), finishedAt: null,
        exercises: [{ exerciseIndex: 0, exerciseId: 'bench_press', prescribedSets: 3, prescribedReps: '8-12', prescribedDuration: null, prescribedCycles: null, sets: [] }],
        executionSchemaVersion: 1, createdAt: Timestamp.now(), updatedAt: Timestamp.now(),
      });
    });
    await abandonWorkoutExecution(UID, 'exec_wpg_test1_0_2026-08-20');
    const legacy = await loadWorkoutExecution(UID, 'exec_wpg_test1_0_2026-08-20');
    expect(legacy?.status).toBe('ABANDONED');
    // Now a fresh start proceeds normally.
    const started = await startOrResumeWorkoutExecution({ uid: UID, program: program(), sessionIndex: 0, scheduledLocalDate: '2026-08-25' });
    expect(started.status).toBe('IN_PROGRESS');
  });

  it('P0: production regression fixture — 08/09 IN_PROGRESS orphan + 09/09 COMPLETED — system detects the inconsistency and blocks further starts until reconciled', async () => {
    // Mirrors the real incident: session 1 started 08/09 never terminalized;
    // session 1 for 09/09 was started (adopted as current, matching the
    // deterministic id — this is the ONLY way a second start for the same
    // session/date pair could ever succeed pre-P0) and completed normally.
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const db2 = ctx.firestore();
      await setDoc(doc(db2, 'users', UID, 'workoutExecutions', 'exec_wpg_test1_1_2026-09-08'), {
        programId: 'wpg_test1', templateId: 'T003', sessionIndex: 1, sessionName: 'A',
        scheduledLocalDate: '2026-09-08', status: 'IN_PROGRESS',
        startedAt: Timestamp.now(), finishedAt: null,
        exercises: [{ exerciseIndex: 0, exerciseId: 'bench_press', prescribedSets: 3, prescribedReps: '8-12', prescribedDuration: null, prescribedCycles: null, sets: [] }],
        executionSchemaVersion: 1, createdAt: Timestamp.now(), updatedAt: Timestamp.now(),
      });
    });
    // A brand-new session (different index/date) cannot start while the
    // orphan remains unresolved.
    await expect(
      startOrResumeWorkoutExecution({ uid: UID, program: program(), sessionIndex: 0, scheduledLocalDate: '2026-09-09' }),
    ).rejects.toThrow(WorkoutExecutionLegacyPendingError);
  });

  // P0-C hardening plan (2026-09) §13 — mixed old-protocol/new-protocol
// device scenarios, against COMPATIBLE mode (the current, deployed
// default — hardening is never enabled in this test file). "Old client" is
// simulated with a raw rules-enforced `setDoc`/`updateDoc` (the exact shape
// a pre-P0 client produces: no `current`, no `mutexProtocolVersion`) against
// the SAME authenticated context the real service functions use — never a
// reimplementation, never a Rules bypass. "New client" always goes through
// the real, unmodified `startOrResumeWorkoutExecution`/`finishWorkoutExecution`/
// `abandonWorkoutExecution`. Each scenario fixes a deterministic ORDER
// (documented per test) rather than true concurrency — see this module's
// validation history for the disposable-script proof that a genuine TOCTOU
// race between an old client's write and a new client's legacy pre-check
// can still reach the corrupted end-state proven here under a fixed order.
describe('P0-C §13 — mixed old-protocol/new-protocol device scenarios (compatible mode)', () => {
  function legacyExecutionDoc(sessionIndex: number, scheduledLocalDate: string, overrides: Record<string, unknown> = {}) {
    return {
      programId: 'wpg_test1', templateId: 'T003', sessionIndex, sessionName: 'A',
      scheduledLocalDate, status: 'IN_PROGRESS', startedAt: serverTimestamp(), finishedAt: null,
      exercises: [{ exerciseIndex: 0, exerciseId: 'bench_press', prescribedSets: 3, prescribedReps: '8-12', prescribedDuration: null, prescribedCycles: null, sets: [] }],
      executionSchemaVersion: 1, createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
      ...overrides,
      // No `current`, no `mutexProtocolVersion` — exactly what a pre-P0-C
      // client's own write produces; this is a REAL rules-enforced write
      // (not withSecurityRulesDisabled), proving Rules currently permit it.
    };
  }

  async function oldClientCreate(executionId: string, sessionIndex: number, scheduledLocalDate: string) {
    await setDoc(doc(mocks.db as never, 'users', UID, 'workoutExecutions', executionId), legacyExecutionDoc(sessionIndex, scheduledLocalDate));
  }

  // Scenario A: new client starts first (creates its execution + current),
  // then an old-protocol device tries to start a DIFFERENT session directly.
  it('A — new client starts first; old-protocol device then creates another execution directly — both end up IN_PROGRESS, only the new one tracked', async () => {
    const newStart = await startOrResumeWorkoutExecution({ uid: UID, program: program(), sessionIndex: 0, scheduledLocalDate: '2026-08-25' });
    expect(newStart.status).toBe('IN_PROGRESS');

    // Old client's write is UNRELATED to `current` — Rules currently allow
    // it regardless of what `current` already tracks (compatible mode).
    await oldClientCreate('exec_wpg_test1_1_2026-08-25', 1, '2026-08-25');
    const legacy = await loadWorkoutExecution(UID, 'exec_wpg_test1_1_2026-08-25');
    expect(legacy?.status).toBe('IN_PROGRESS');

    // Deterministic, documented outcome: `current` still tracks ONLY the
    // new client's execution — the old client's write produced an untracked
    // orphan, detected on the NEXT start attempt (any session).
    const state = await getDoc(doc(mocks.db as never, 'users', UID, 'workoutExecutionState', 'current'));
    expect(state.data()?.executionId).toBe(newStart.executionId);
    await expect(
      startOrResumeWorkoutExecution({ uid: UID, program: program(), sessionIndex: 0, scheduledLocalDate: '2026-08-26' }),
    ).rejects.toThrow(WorkoutExecutionLegacyPendingError);
  });

  // Scenario B: old-protocol device starts first (direct write, no
  // current), then a new client tries to start. Order matters: if the new
  // client's legacy pre-check runs AFTER the old write committed (the
  // deterministic case constructed here), it correctly blocks.
  it('B — old-protocol device starts first; new client\'s pre-check sees it and blocks (deterministic order: old write committed before new client\'s call)', async () => {
    await oldClientCreate('exec_wpg_test1_0_2026-08-25', 0, '2026-08-25');
    await expect(
      startOrResumeWorkoutExecution({ uid: UID, program: program(), sessionIndex: 1, scheduledLocalDate: '2026-08-25' }),
    ).rejects.toThrow(WorkoutExecutionLegacyPendingError);
    // No `current` was created — the transaction's authoritative reads ran,
    // but it aborted before any write.
    const state = await getDoc(doc(mocks.db as never, 'users', UID, 'workoutExecutionState', 'current'));
    expect(state.exists()).toBe(false);
  });

  // Scenario C (both simultaneously) is not a fixed-order scenario by
  // definition — its outcome depends on which of the new client's two
  // network calls (the legacy pre-check query vs. its mutex transaction)
  // straddles the old client's commit. This was proven empirically during
  // this plan's validation (disposable emulator script, not part of this
  // suite — see the P0-C validation report): when the pre-check loses the
  // race, the mutex transaction alone does NOT protect against the old
  // client's orphan, and the corrupted 2-IN_PROGRESS end-state from
  // Scenario A is reproducible. There is no deterministic Rules-level test
  // for a true network race; Scenarios A and B above are its two possible
  // resolved orderings.

  // Scenario D: old-protocol device finishes (direct updateDoc) WHILE a new
  // client tries to start. Two sub-orderings, both deterministic:
  it('D1 — old client finishes an unrelated legacy execution BEFORE the new client\'s pre-check runs: new start proceeds normally', async () => {
    await oldClientCreate('exec_wpg_test1_0_2026-08-25', 0, '2026-08-25');
    // Old client's own finish — a partial updateDoc (never touches
    // startedAt/createdAt, matching the update rule's "must stay fixed"
    // constraint the same way the real pre-P0 code always did).
    await updateDoc(doc(mocks.db as never, 'users', UID, 'workoutExecutions', 'exec_wpg_test1_0_2026-08-25'), {
      status: 'COMPLETED', finishedAt: serverTimestamp(), updatedAt: serverTimestamp(),
    });
    const started = await startOrResumeWorkoutExecution({ uid: UID, program: program(), sessionIndex: 1, scheduledLocalDate: '2026-08-25' });
    expect(started.status).toBe('IN_PROGRESS');
  });

  it('D2 — old client\'s finish has NOT yet landed when the new client\'s pre-check runs: new start is blocked (still sees it as IN_PROGRESS)', async () => {
    await oldClientCreate('exec_wpg_test1_0_2026-08-25', 0, '2026-08-25');
    // Pre-check runs (and blocks) BEFORE the old client's finish — modeled
    // by simply not finishing it first, the deterministic "not yet landed" case.
    await expect(
      startOrResumeWorkoutExecution({ uid: UID, program: program(), sessionIndex: 1, scheduledLocalDate: '2026-08-25' }),
    ).rejects.toThrow(WorkoutExecutionLegacyPendingError);
  });

  // Scenario E: new client abandons its own session WHILE an old-protocol
  // device creates another execution directly. The two operations touch
  // completely disjoint documents (different executionId, current only
  // referenced by the new client's own abandon) — no contention, so the
  // outcome is deterministic regardless of ordering.
  it('E — new client abandons; old-protocol device creates a different execution directly — old write is unaffected by the abandon, current ends up absent', async () => {
    const started = await startOrResumeWorkoutExecution({ uid: UID, program: program(), sessionIndex: 0, scheduledLocalDate: '2026-08-25' });
    await abandonWorkoutExecution(UID, started.executionId);
    await oldClientCreate('exec_wpg_test1_1_2026-08-25', 1, '2026-08-25');

    const abandoned = await loadWorkoutExecution(UID, started.executionId);
    expect(abandoned?.status).toBe('ABANDONED');
    const legacy = await loadWorkoutExecution(UID, 'exec_wpg_test1_1_2026-08-25');
    expect(legacy?.status).toBe('IN_PROGRESS');
    // current is absent (abandon cleared it) — the old client's write never
    // touched it, so this is a "no current pointer, one legacy orphan"
    // state, exactly like the known production incident fixture above.
    const state = await getDoc(doc(mocks.db as never, 'users', UID, 'workoutExecutionState', 'current'));
    expect(state.exists()).toBe(false);
  });

  /**
   * PRODUCTION INCIDENT, 2026-10-19 — `SESSION_ALREADY_FINISHED` on a
   * legitimate start.
   *
   * The pilot account had `exec_{instance}_0_2026-10-19` already terminal:
   * `scheduledLocalDate` 2026-10-19 but `performedLocalDate` 2026-10-18 — an
   * old-model session finished AHEAD of its scheduled day. On 2026-10-19 free
   * selection offered session A, the client derived the very same base id from
   * TODAY, found that terminal document, and refused the start. Nothing had
   * been trained that day, so a previous day's workout was blocking a
   * legitimate one.
   */
  describe('free selection must not inherit a legacy anticipated occurrence', () => {
    const INSTANCE = PROGRAM_INSTANCE_ID;
    const TODAY = '2026-10-19';
    const YESTERDAY = '2026-10-18';
    const pilotProgram = () => program({ programInstanceId: INSTANCE, scheduleMode: 'fixed' } as never);

    beforeEach(async () => {
      // The V2 branch of the execution-create rule reads `programInstances`
      // and `workoutLifecycleState/current`; without them the create is
      // denied for reasons unrelated to this scenario.
      await seedV2Lifecycle({
        trainingDays: ['MON', 'TUE'], activatedAtLocalDate: '2026-10-01',
        sessionCount: 2, program: pilotProgram(),
      });
    });
    const baseId = `exec_${INSTANCE}_0_${TODAY}`;

    /** The exact production document: scheduled today, performed yesterday. */
    async function seedAnticipatedTerminal(status = 'PARTIALLY_COMPLETED', performedLocalDate = YESTERDAY) {
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        const db = ctx.firestore();
        await setDoc(doc(db, 'users', UID, 'workoutExecutions', baseId), {
          programId: 'wpg_test1',
          programInstanceId: INSTANCE,
          sessionIndex: 0,
          occurrence: 1,
          scheduledLocalDate: TODAY,
          performedLocalDate,
          status,
          sessionName: 'A',
          exercises: [],
          cardio: null,
          startedAt: Timestamp.now(),
          createdAt: Timestamp.now(),
          updatedAt: Timestamp.now(),
        });
      });
    }

    async function enrollPilot() {
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        await setDoc(doc(ctx.firestore(), 'workoutPilotEnrollment', UID), { enabled: true });
      });
    }

    it('ENROLLED: starts today on a fresh occurrence instead of refusing', async () => {
      await seedAnticipatedTerminal();
      await enrollPilot();
      const started = await startOrResumeWorkoutExecution({
        uid: UID, program: pilotProgram(), sessionIndex: 0,
        scheduledLocalDate: TODAY, performedLocalDate: TODAY,
      });
      expect(started.status).toBe('IN_PROGRESS');
      expect(started.occurrence).toBe(2);
      expect(started.executionId).toBe(`${baseId}_o2`);
      expect(started.performedLocalDate).toBe(TODAY);
    });

    it('ENROLLED: the legacy document is left byte-for-byte intact', async () => {
      await seedAnticipatedTerminal();
      await enrollPilot();
      await startOrResumeWorkoutExecution({
        uid: UID, program: pilotProgram(), sessionIndex: 0,
        scheduledLocalDate: TODAY, performedLocalDate: TODAY,
      });
      const legacy = await loadWorkoutExecution(UID, baseId);
      expect(legacy?.status).toBe('PARTIALLY_COMPLETED');
      expect(legacy?.performedLocalDate).toBe(YESTERDAY);
      expect(legacy?.occurrence).toBe(1);
    });

    it('NOT ENROLLED: still refuses, exactly as published', async () => {
      await seedAnticipatedTerminal();
      await expect(startOrResumeWorkoutExecution({
        uid: UID, program: pilotProgram(), sessionIndex: 0,
        scheduledLocalDate: TODAY, performedLocalDate: TODAY,
      })).rejects.toThrow('SESSION_ALREADY_FINISHED');
    });

    it('`enabled: false` is not enrolment', async () => {
      await seedAnticipatedTerminal();
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        await setDoc(doc(ctx.firestore(), 'workoutPilotEnrollment', UID), { enabled: false });
      });
      await expect(startOrResumeWorkoutExecution({
        uid: UID, program: pilotProgram(), sessionIndex: 0,
        scheduledLocalDate: TODAY, performedLocalDate: TODAY,
      })).rejects.toThrow('SESSION_ALREADY_FINISHED');
    });

    it('ENROLLED: a terminal execution performed TODAY still blocks — one workout per day', async () => {
      // The fix must not become a way to train twice. Same id slot, but the
      // effort really was spent today, so the day is claimed.
      await seedAnticipatedTerminal('COMPLETED', TODAY);
      await enrollPilot();
      await expect(startOrResumeWorkoutExecution({
        uid: UID, program: pilotProgram(), sessionIndex: 0,
        scheduledLocalDate: TODAY, performedLocalDate: TODAY,
      })).rejects.toThrow('WORKOUT_DAILY_LIMIT_REACHED');
    });

    it('ENROLLED: a legacy document with no performedLocalDate counts as same-day effort', async () => {
      // Absent field is read as equal to `scheduledLocalDate` (today here),
      // so it must block rather than hand out a second workout.
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        await setDoc(doc(ctx.firestore(), 'users', UID, 'workoutExecutions', baseId), {
          programId: 'wpg_test1', programInstanceId: INSTANCE, sessionIndex: 0, occurrence: 1,
          scheduledLocalDate: TODAY, status: 'COMPLETED', sessionName: 'A', exercises: [], cardio: null,
          startedAt: Timestamp.now(), createdAt: Timestamp.now(), updatedAt: Timestamp.now(),
        });
      });
      await enrollPilot();
      await expect(startOrResumeWorkoutExecution({
        uid: UID, program: pilotProgram(), sessionIndex: 0,
        scheduledLocalDate: TODAY, performedLocalDate: TODAY,
      })).rejects.toThrow('WORKOUT_DAILY_LIMIT_REACHED');
    });

    it('ENROLLED: the daily marker still short-circuits before any allocation', async () => {
      await seedAnticipatedTerminal();
      await enrollPilot();
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        await setDoc(doc(ctx.firestore(), 'users', UID, 'workoutDailyCompletions', TODAY), {
          localDate: TODAY, executionId: 'whatever', programInstanceId: INSTANCE, sessionIndex: 1,
        });
      });
      await expect(startOrResumeWorkoutExecution({
        uid: UID, program: pilotProgram(), sessionIndex: 0,
        scheduledLocalDate: TODAY, performedLocalDate: TODAY,
      })).rejects.toThrow('WORKOUT_DAILY_LIMIT_REACHED');
      // No occurrence was handed out.
      const second = await loadWorkoutExecution(UID, `${baseId}_o2`);
      expect(second).toBeNull();
    });

    it('ENROLLED: two concurrent starts converge on ONE occurrence', async () => {
      await seedAnticipatedTerminal();
      await enrollPilot();
      const call = () => startOrResumeWorkoutExecution({
        uid: UID, program: pilotProgram(), sessionIndex: 0,
        scheduledLocalDate: TODAY, performedLocalDate: TODAY,
      });
      const [a, b] = await Promise.all([call(), call()]);
      expect(a.executionId).toBe(b.executionId);
      const third = await loadWorkoutExecution(UID, `${baseId}_o3`);
      expect(third).toBeNull();
    });

    it('ENROLLED: an unrelated session on the same day is untouched by this path', async () => {
      // Session B has no terminal document at today's id, so it takes the
      // ordinary occurrence-1 route.
      await seedAnticipatedTerminal();
      await enrollPilot();
      const started = await startOrResumeWorkoutExecution({
        uid: UID, program: pilotProgram(), sessionIndex: 1,
        scheduledLocalDate: TODAY, performedLocalDate: TODAY,
      });
      expect(started.executionId).toBe(`exec_${INSTANCE}_1_${TODAY}`);
      expect(started.occurrence).toBe(1);
    });
  });
  });
});
