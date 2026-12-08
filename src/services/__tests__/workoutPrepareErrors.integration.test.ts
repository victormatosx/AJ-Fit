import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { FirebaseError } from 'firebase/app';
import type { Firestore, Transaction, TransactionOptions } from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { authorizeWorkoutLifecycleMutationHandler, initializeWorkoutProgramV127Handler } from '../../../functions/src/workoutLifecycle/authorizeMutation';
import { seedRealPrescriptionCatalog } from '../../../functions/src/workoutLifecycle/__tests__/realCatalogFixture';
import { lifecycleEventId } from '../../workoutLifecycle/domain';
import { setWorkoutLifecycleAuthorityAuthorizerForTests, resetWorkoutLifecycleAuthorityAuthorizerForTests, type WorkoutLifecycleAuthorityResult } from '../../workoutLifecycle/authorityProvider';
import { WORKOUT_LIFECYCLE_SCHEMA_VERSION } from '../../workoutLifecycle/types';
import { setWorkoutLifecycleTelemetryLogger, resetWorkoutLifecycleTelemetryLogger, type WorkoutLifecycleTelemetryEvent } from '../../workoutLifecycle/telemetry';
import { prepareEvolution, adaptWorkoutProgram } from '../workoutLifecycleApplication';
import { loadActiveWorkoutProgram } from '../workoutPrograms';
import { loadWorkoutLifecycle } from '../workoutLifecycle';

const control = vi.hoisted(() => ({
  db: undefined as unknown as Firestore,
  beforeTransaction: undefined as undefined | (() => Promise<void>),
  afterTransaction: undefined as undefined | (() => Promise<void>),
  transactions: 0,
  lastTransactionError: undefined as unknown,
}));
vi.mock('../../lib/firebase', () => ({ get db() { return control.db; } }));
// Etapa 2A (A4) — `adaptWorkoutProgram` now correctly previews a v1.27
// active program (this file's `seed()` always creates one) through the
// v1.27 pipeline, which calls `localWorkoutTemplateDocumentV127`
// (`services/templateDocumentV127.ts`) for its template metadata — a real
// native module (`expo-crypto`) this Node/Vitest environment cannot run.
// `templateDocumentV127.test.ts`/`firstProgramGeneration.integration.test.ts`
// already exercise that same function successfully in isolation; the
// combination with THIS file's own `vi.mock('firebase/firestore', ...)`
// below is what trips Vite/Rolldown trying to SSR-transform
// `expo-crypto`'s native (`expo-modules-core` -> `react-native`, Flow
// syntax) dependency chain the first time it is reached — a test-tooling
// limitation, not a production behavior change. The real function computes
// a SHA-256 hex digest of a JSON body; this mirrors that exactly with
// `node:crypto`, so no assertion anywhere is weakened or bypassed.
vi.mock('expo-crypto', () => ({
  CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
  digestStringAsync: async (_algorithm: string, data: string) => createHash('sha256').update(data).digest('hex'),
}));
vi.mock('firebase/firestore', async importOriginal => {
  const sdk = await importOriginal<typeof import('firebase/firestore')>();
  return { ...sdk, runTransaction: async <T>(database: Firestore, update: (tx: Transaction) => Promise<T>, options?: TransactionOptions) => {
    control.transactions += 1;
    try {
      await control.beforeTransaction?.();
      const result = await sdk.runTransaction(database, update, options);
      await control.afterTransaction?.();
      return result;
    } catch (error) { control.lastTransactionError = error; throw error; }
  } };
});

const enabled = !!process.env.FIRESTORE_EMULATOR_HOST;
const requireFunctions = createRequire(resolve(__dirname, '../../../functions/package.json'));
const { initializeApp, deleteApp } = requireFunctions('firebase-admin/app') as typeof import('firebase-admin/app');
const { getFirestore, Timestamp } = requireFunctions('firebase-admin/firestore') as typeof import('firebase-admin/firestore');

describe.skipIf(!enabled)('PREPARE error recovery — actual client, backend and Firestore Rules', () => {
  let env: RulesTestEnvironment;
  let app: import('firebase-admin/app').App;
  let database: import('firebase-admin/firestore').Firestore;
  let uid: string;
  let prepareCalls: number;
  let failures: unknown[];
  let invalidCanonical: boolean;
  let beforeAuthority: undefined | (() => Promise<void>);
  const events: WorkoutLifecycleTelemetryEvent[] = [];
  const user = () => database.collection('users').doc(uid);
  const pending = () => user().collection('pendingEvolutions').doc('current');
  const grant = () => user().collection('workoutLifecycleAuthorityGrants').doc('current');
  const prepare = () => prepareEvolution({ uid });

  async function earn(type = 'CYCLE_EVOLUTION') {
    const state = (await user().collection('workoutLifecycleState').doc('current').get()).data()!;
    const key = `evolution:${state.activeProgramInstanceId}:${type}`;
    const eventId = lifecycleEventId('EVOLUTION_EARNED', key);
    await user().collection('workoutLifecycleEvents').doc(eventId).set({
      eventId, type: 'EVOLUTION_EARNED', idempotencyKey: key, occurredAt: Timestamp.now(),
      programInstanceId: state.activeProgramInstanceId, cycleId: state.currentCycleId, schemaVersion: WORKOUT_LIFECYCLE_SCHEMA_VERSION,
      payload: { evolutionType: type, fromLevel: state.currentTrainingLevel,
        toLevel: type === 'LEVEL_PROMOTION' ? 'INTERMEDIATE' : state.currentTrainingLevel,
        quality: 'HIGH', sessionsCompletedAtEarn: 12, adherenceAtEarnBp: 10000 },
    });
  }

  async function seed(beginner = false, answerOverrides: Record<string, unknown> = {}) {
    uid = `prepare-error-${randomUUID()}`;
    control.db = env.authenticatedContext(uid, { email_verified: true }).firestore() as unknown as Firestore;
    await user().set({ profile: { name: 'Synthetic' } });
    await user().collection('questionnaires').doc('q').set({ version: 1, answers: {
      sex: 'm', goal: 'gain_muscle', level: beginner ? 'beginner' : 'intermediate',
      days: beginner ? 3 : 2, duration: '60', place: 'gym',
      trainingDays: beginner ? ['MON', 'WED', 'FRI'] : ['MON', 'THU'], equipment: [], style: [], muscleFocus: [],
      specialConditions: ['none'], pregnancyScreening: null, postpartumScreening: null, functionalScreening: null,
      lipedemaScreening: null, dizzinessScreening: null, postSurgicalScreening: null, medicalRestrictionScreening: null,
      ...answerOverrides,
    } });
    await initializeWorkoutProgramV127Handler({ auth: { uid }, data: { questionnaireId: 'q', questionnaireVersion: 1 } } as never, database);
    await earn(beginner ? 'LEVEL_PROMOTION' : 'CYCLE_EVOLUTION');
  }

  beforeAll(async () => {
    app = initializeApp({ projectId: 'ajfit-rules-test' }, 'prepare-error-tests');
    database = getFirestore(app);
    env = await initializeTestEnvironment({ projectId: 'ajfit-rules-test', firestore: {
      rules: readFileSync(resolve(process.cwd(), 'firestore.rules'), 'utf8'),
    } });
    await seedRealPrescriptionCatalog(database);
  });
  beforeEach(async () => {
    control.beforeTransaction = undefined; control.afterTransaction = undefined;
    control.transactions = 0; control.lastTransactionError = undefined;
    prepareCalls = 0; failures = []; invalidCanonical = false; beforeAuthority = undefined; events.length = 0;
    setWorkoutLifecycleTelemetryLogger({ log: event => events.push(event) });
    await seed();
    setWorkoutLifecycleAuthorityAuthorizerForTests(async request => {
      if (request.operation === 'PREPARE') {
        prepareCalls += 1;
        if (failures.length) throw failures.shift();
        await beforeAuthority?.();
      }
      const result = await authorizeWorkoutLifecycleMutationHandler({ auth: { uid }, data: request } as never, database) as WorkoutLifecycleAuthorityResult;
      if (request.operation === 'PREPARE' && invalidCanonical) return {
        ...result, canonical: { ...result.canonical!, targetContentIdentity: 'invalid-canonical-identity' },
      };
      return result;
    });
  });
  afterAll(async () => {
    resetWorkoutLifecycleAuthorityAuthorizerForTests(); resetWorkoutLifecycleTelemetryLogger();
    await env.cleanup(); await deleteApp(app);
  });

  it('prepares once and recognizes a duplicate without another authorization', async () => {
    const before = await user().collection('workoutProgramState').doc('active').get();
    const first = await prepare();
    expect(first.status).toBe('PREPARED');
    expect(await prepare()).toMatchObject({ status: 'ALREADY_PENDING' });
    expect(prepareCalls).toBe(1);
    expect(control.transactions).toBe(1);
    expect((await user().collection('workoutProgramState').doc('active').get()).data()).toEqual(before.data());
    expect((await user().collection('pendingEvolutions').get()).size).toBe(1);
    expect((await user().collection('programInstances').get()).size).toBe(1);
  });

  it('unmasks invalid canonical identity on the first attempt, without a partial pending', async () => {
    invalidCanonical = true;
    const [result] = await Promise.allSettled([prepare()]);
    expect(prepareCalls).toBe(1);
    expect(result).toMatchObject({ status: 'rejected', reason: { message: 'WORKOUT_LIFECYCLE_CANONICAL_IDENTITY_INVALID' } });
    expect(control.transactions).toBe(0);
    expect((await pending().get()).exists).toBe(false);
    expect(events).toContainEqual({ name: 'progression_failed', stage: 'PREPARATION',
      errorCategory: 'WORKOUT_LIFECYCLE_CANONICAL_IDENTITY_INVALID', retryable: false });
  });

  it.each(['functions/permission-denied', 'functions/invalid-argument', 'functions/failed-precondition', 'functions/not-found'])(
    'preserves %s exactly without another callable or transaction', async code => {
      const error = new FirebaseError(code, 'Permanent failure.'); failures.push(error);
      await expect(prepare()).rejects.toBe(error);
      expect(prepareCalls).toBe(1); expect(control.transactions).toBe(0);
      expect((await pending().get()).exists).toBe(false);
    },
  );

  it('returns the missing-template reason once instead of re-running failed validation', async () => {
    await seed(true);
    const template = database.collection('workoutTemplates').doc('T002');
    const original = (await template.get()).data()!;
    await template.delete();
    try {
      expect(await prepare()).toEqual({ status: 'PREPARATION_FAILED', reasonCodes: ['WORKOUT_TEMPLATE_NOT_FOUND'] });
      expect(prepareCalls).toBe(0); expect(control.transactions).toBe(0);
      expect((await pending().get()).exists).toBe(false);
    } finally { await template.set(original); }
  });

  it.each(['functions/unavailable', 'functions/deadline-exceeded'])(
    'recovers a transient %s with a fresh attempt', async code => {
      failures.push(new FirebaseError(code, 'Temporary connection failure.'));
      expect(await prepare()).toMatchObject({ status: 'PREPARED' });
      expect(prepareCalls).toBe(2); expect(control.transactions).toBe(1);
    },
  );

  it('propagates the final original failure after exactly three transient attempts', async () => {
    const errors = Array.from({ length: 3 }, () => new FirebaseError('functions/unavailable', 'Temporary failure.'));
    failures.push(...errors);
    await expect(prepare()).rejects.toBe(errors[2]);
    expect(prepareCalls).toBe(3); expect(control.transactions).toBe(0);
    expect((await pending().get()).exists).toBe(false);
  });

  it('recovers a real stale base caused by concurrent ADAPT, preserving the new active program', async () => {
    beforeAuthority = async () => {
      beforeAuthority = undefined;
      expect(await adaptWorkoutProgram({ uid, reason: 'PREFERENCE', updatedFields: { duration: '45' }, idempotencyKey: 'concurrent-adapt' }))
        .toMatchObject({ status: 'SUCCESS' });
      await earn();
    };
    expect(await prepare()).toMatchObject({ status: 'PREPARED' });
    expect(prepareCalls).toBe(2);
    const state = (await user().collection('workoutLifecycleState').doc('current').get()).data()!;
    expect((await pending().get()).get('sourceProgramInstanceId')).toBe(state.activeProgramInstanceId);
  });

  it('recovers only after a real Rules rejection and a confirmed consumed grant', async () => {
    control.beforeTransaction = async () => { control.beforeTransaction = undefined; await grant().delete(); };
    expect(await prepare()).toMatchObject({ status: 'PREPARED' });
    expect(prepareCalls).toBe(2); expect(control.transactions).toBe(2);
    expect((await user().collection('pendingEvolutions').get()).size).toBe(1);
  });

  it('stops after three confirmed grant conflicts and preserves the actual Rules error', async () => {
    control.beforeTransaction = async () => { await grant().delete(); };
    const [result] = await Promise.allSettled([prepare()]);
    expect(prepareCalls).toBe(3); expect(control.transactions).toBe(3);
    expect(result).toEqual({ status: 'rejected', reason: control.lastTransactionError });
    expect(control.lastTransactionError).toMatchObject({ code: 'permission-denied' });
    expect((await pending().get()).exists).toBe(false);
  });

  it('keeps a genuine unchanged-grant denial instead of retrying it', async () => {
    const error = new FirebaseError('permission-denied', 'Genuine denial.');
    control.beforeTransaction = async () => { throw error; };
    await expect(prepare()).rejects.toBe(error);
    expect(prepareCalls).toBe(1); expect(control.transactions).toBe(1);
    expect((await pending().get()).exists).toBe(false);
  });

  it('does not repeat a genuine unauthenticated Rules denial', async () => {
    control.db = env.unauthenticatedContext().firestore() as unknown as Firestore;
    await expect(prepare()).rejects.toMatchObject({ code: 'permission-denied' });
    expect(prepareCalls).toBe(0); expect(control.transactions).toBe(0);
    expect(events.filter(event => event.name === 'progression_failed' && event.stage === 'PREPARATION'))
      .toEqual([{ name: 'progression_failed', stage: 'PREPARATION', errorCategory: 'PERMISSION-DENIED', retryable: false }]);
    expect((await pending().get()).exists).toBe(false);
  });

  it('does not retry a permanently missing source instance', async () => {
    control.beforeTransaction = async () => {
      control.beforeTransaction = undefined;
      const state = (await user().collection('workoutLifecycleState').doc('current').get()).data()!;
      await user().collection('programInstances').doc(state.activeProgramInstanceId).delete();
    };
    await expect(prepare()).rejects.toThrow('WORKOUT_LIFECYCLE_SOURCE_INSTANCE_MISSING');
    expect(prepareCalls).toBe(1); expect(control.transactions).toBe(1);
    expect((await pending().get()).exists).toBe(false);
  });

  it('recognizes a committed pending after a lost acknowledgement without duplicate writes', async () => {
    control.afterTransaction = async () => { throw new FirebaseError('unavailable', 'Lost commit acknowledgement.'); };
    expect(await prepare()).toMatchObject({ status: 'ALREADY_PENDING' });
    expect(prepareCalls).toBe(1); expect(control.transactions).toBe(1);
    expect((await user().collection('pendingEvolutions').get()).size).toBe(1);
  });

  it('converges concurrent duplicate requests on one pending and keeps the active instance', async () => {
    const activeBefore = (await user().collection('workoutProgramState').doc('active').get()).data();
    const outcomes = await Promise.allSettled([prepare(), prepare()]);
    const results = outcomes.map(result => {
      if (result.status === 'rejected') throw result.reason;
      return result.value;
    });
    const pendingAfter = await pending().get();
    // PREPARED means the pending is available; a transaction that observes
    // another caller's pending also reaches that result. The contract does
    // not promise exactly one caller receives the ALREADY_PENDING label.
    for (const result of results) {
      expect(['PREPARED', 'ALREADY_PENDING']).toContain(result.status);
      if (result.status !== 'PREPARED' && result.status !== 'ALREADY_PENDING') throw new Error('PREPARE_DID_NOT_CONVERGE');
      expect(result.pending.pendingEvolutionId).toBe(pendingAfter.get('pendingEvolutionId'));
      expect(result.pending.idempotencyKey).toBe(pendingAfter.get('idempotencyKey'));
      expect(result.pending.sourceProgramInstanceId).toBe(activeBefore!.programInstanceId);
    }
    expect((await user().collection('pendingEvolutions').get()).size).toBe(1);
    expect((await user().collection('programInstances').get()).size).toBe(1);
    expect((await user().collection('workoutProgramState').doc('active').get()).data()).toEqual(activeBefore);
    const persisted = await pending().get();
    expect(await prepare()).toMatchObject({ status: 'ALREADY_PENDING' });
    expect((await pending().get()).updateTime).toEqual(persisted.updateTime);
    expect(prepareCalls).toBeLessThanOrEqual(4);
  }, 30_000);

  /**
   * Etapa 2A (A4) — this file's `seed()` always creates a genuine v1.27
   * account (`initializeWorkoutProgramV127Handler`, never the legacy
   * `generateWorkoutPrescription` pipeline), making it the right host for
   * proving ADAPT's LOCAL preview correctly follows that version end to
   * end, against the REAL backend authority (`authorizeWorkoutLifecycleMutationHandler`),
   * not a lightweight test fixture.
   */
  describe('Etapa 2A (A4) — ADAPT segue a versão do programa ativo', () => {
    it('adapta um programa canônico (v1.27) sem depender do catálogo de templates legados', async () => {
      await seed();
      const templateDocs = await database.collection('workoutTemplates').listDocuments();
      const backups = await Promise.all(templateDocs.map(async ref => ({ ref, data: (await ref.get()).data() })));
      try {
        // The legacy v2 catalog `beforeAll` seeds (`seedRealPrescriptionCatalog`)
        // is entirely absent — a v1.27 ADAPT must never need it.
        await Promise.all(templateDocs.map(ref => ref.delete()));
        const before = await loadActiveWorkoutProgram(uid);
        expect(before?.versions.templateLibrary).toBe('1.27.0');

        const adapted = await adaptWorkoutProgram({
          uid, reason: 'AVAILABILITY',
          updatedFields: { days: 3, scheduleMode: 'fixed', trainingDays: ['MON', 'WED', 'FRI'] },
          idempotencyKey: 'canonical-no-legacy-catalog',
        });
        expect(adapted).toMatchObject({ status: 'SUCCESS' });
        if (adapted.status !== 'SUCCESS') return;
        // Never silently migrated to (or away from) any other library.
        expect(adapted.program.versions.templateLibrary).toBe('1.27.0');
        expect(adapted.program.prescribedTrainingFrequency).toBe(3);
      } finally {
        await Promise.all(backups.map(({ ref, data }) => (data ? ref.set(data) : Promise.resolve())));
      }
    });

    it('preserva os inputs não alterados e a versão efetiva ao longo de uma adaptação', async () => {
      await seed();
      const beforeLifecycle = (await loadWorkoutLifecycle(uid))!;
      const inputsBefore = beforeLifecycle.programInstance.prescriptionInputSnapshot!.inputs;

      const adapted = await adaptWorkoutProgram({
        uid, reason: 'AVAILABILITY',
        updatedFields: { days: 3, scheduleMode: 'fixed', trainingDays: ['MON', 'WED', 'FRI'] },
        idempotencyKey: 'preserve-unchanged-inputs',
      });
      expect(adapted).toMatchObject({ status: 'SUCCESS' });
      if (adapted.status !== 'SUCCESS') return;

      expect(adapted.program.versions.templateLibrary).toBe('1.27.0');
      const afterLifecycle = (await loadWorkoutLifecycle(uid))!;
      const inputsAfter = afterLifecycle.programInstance.prescriptionInputSnapshot!.inputs;
      // Only the explicitly-changed fields differ; everything else — goal,
      // environment, equipment, special conditions, etc. — survives from the
      // active instance's own authoritative snapshot, never re-derived or
      // defaulted.
      for (const field of ['goal', 'place', 'sex', 'specialConditions', 'equipment', 'style', 'muscleFocus'] as const) {
        expect(inputsAfter[field]).toEqual(inputsBefore[field]);
      }
      expect(inputsAfter.days).toBe(3);
    });
  });

  /**
   * Etapa 2C (A12) — the audit's exact scenario: a pregnant intermediate
   * account (not level-restricted on its own — INTERMEDIATE's ceiling is 6)
   * could select 5 weekly sessions in the Agenda sheet even though the
   * active v1.27 program's own catalog only ever prescribes up to 4 for
   * `population: 'pregnancy'` (`selectorV127.ts`'s `effectiveTemplateDays`),
   * so the ADAPT was accepted by the UI only to be rejected downstream.
   * `adaptWorkoutProgramAttempt`'s new fast gate (`maxSupportedWeeklyDays`)
   * now refuses it immediately, before the engine or any template catalog
   * is ever consulted — and still accepts the account's REAL ceiling (4),
   * proving this is not a blanket rejection of every frequency change.
   */
  describe('Etapa 2C (A12) — frequências oferecidas respeitam a população do perfil', () => {
    it('uma gestante intermediária (v1.27) nunca tem um ADAPT para 5 dias aceito, mas 4 (seu teto real) continua funcionando', async () => {
      await seed(false, {
        specialConditions: ['pregnancy'],
        pregnancyScreening: {
          weeks: 20, prenatalCare: 'yes', exerciseRestriction: 'no', complication: 'no', warningSigns: ['none'],
        },
      });
      const before = await loadActiveWorkoutProgram(uid);
      expect(before?.population).toBe('pregnancy');
      expect(before?.versions.templateLibrary).toBe('1.27.0');

      const overCap = await adaptWorkoutProgram({
        uid, reason: 'AVAILABILITY',
        updatedFields: { days: 5, scheduleMode: 'fixed', trainingDays: ['MON', 'TUE', 'WED', 'THU', 'FRI'] },
        idempotencyKey: 'pregnancy-over-population-cap',
      });
      expect(overCap).toEqual({ status: 'FAILED', reasonCodes: ['WEEKLY_DAYS_OUTSIDE_LEVEL_BOUNDS'] });

      const atCap = await adaptWorkoutProgram({
        uid, reason: 'AVAILABILITY',
        updatedFields: { days: 4, scheduleMode: 'fixed', trainingDays: ['MON', 'TUE', 'WED', 'THU'] },
        idempotencyKey: 'pregnancy-at-population-cap',
      });
      expect(atCap).toMatchObject({ status: 'SUCCESS' });
      if (atCap.status !== 'SUCCESS') return;
      expect(atCap.program.population).toBe('pregnancy');
      expect(atCap.program.prescribedTrainingFrequency).toBe(4);
    });

    it('uma conta convencional (sem população especial) continua podendo chegar a 5 dias — o teto não ficou mais restritivo', async () => {
      await seed();
      const fiveDays = await adaptWorkoutProgram({
        uid, reason: 'AVAILABILITY',
        updatedFields: { days: 5, scheduleMode: 'fixed', trainingDays: ['MON', 'TUE', 'WED', 'THU', 'FRI'] },
        idempotencyKey: 'conventional-not-capped-at-four',
      });
      expect(fiveDays).toMatchObject({ status: 'SUCCESS' });
      if (fiveDays.status !== 'SUCCESS') return;
      expect(fiveDays.program.population).toBe('conventional');
    });
  });
});
