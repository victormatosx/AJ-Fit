import { randomUUID } from 'node:crypto';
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

const control = vi.hoisted(() => ({
  db: undefined as unknown as Firestore,
  beforeTransaction: undefined as undefined | (() => Promise<void>),
  afterTransaction: undefined as undefined | (() => Promise<void>),
  transactions: 0,
  lastTransactionError: undefined as unknown,
}));
vi.mock('../../lib/firebase', () => ({ get db() { return control.db; } }));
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

  async function seed(beginner = false) {
    uid = `prepare-error-${randomUUID()}`;
    control.db = env.authenticatedContext(uid, { email_verified: true }).firestore() as unknown as Firestore;
    await user().set({ profile: { name: 'Synthetic' } });
    await user().collection('questionnaires').doc('q').set({ version: 1, answers: {
      sex: 'm', goal: 'gain_muscle', level: beginner ? 'beginner' : 'intermediate',
      days: beginner ? 3 : 2, duration: '60', place: 'gym',
      trainingDays: beginner ? ['MON', 'WED', 'FRI'] : ['MON', 'THU'], equipment: [], style: [], muscleFocus: [],
      specialConditions: ['none'], pregnancyScreening: null, postpartumScreening: null, functionalScreening: null,
      lipedemaScreening: null, dizzinessScreening: null, postSurgicalScreening: null, medicalRestrictionScreening: null,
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
});
