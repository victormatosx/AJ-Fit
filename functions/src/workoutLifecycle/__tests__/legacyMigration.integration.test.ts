import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { deleteApp, initializeApp, type App } from 'firebase-admin/app';
import { getFirestore, Timestamp, type Firestore } from 'firebase-admin/firestore';
import { assertFails, initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { doc, getDoc, runTransaction, updateDoc } from 'firebase/firestore';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  authorizeWorkoutLifecycleMutationHandler, initializeWorkoutProgramV127Handler, validateRequest,
  type AuthorityRequest,
} from '../authorizeMutation';
import { buildPrescriptionInputSnapshot } from '../prescriptionEngine/workoutLifecycle/prescriptionInputs';
import type { QuestionnaireAnswers } from '../prescriptionEngine/workoutPrescription/types';
import { seedRealPrescriptionCatalog } from './realCatalogFixture';

const enabled = !!process.env.FIRESTORE_EMULATOR_HOST;
const answers = {
  sex: 'm', goal: 'gain_muscle', level: 'intermediate', days: 2, duration: '60', place: 'gym',
  trainingDays: ['MON', 'THU'], equipment: [], style: [], muscleFocus: [], specialConditions: ['none'],
  pregnancyScreening: null, postpartumScreening: null, functionalScreening: null,
  lipedemaScreening: null, dizzinessScreening: null, postSurgicalScreening: null, medicalRestrictionScreening: null,
} as unknown as QuestionnaireAnswers;

describe.skipIf(!enabled)('legacy MIGRATE — administrative atomic boundary (real emulator)', () => {
  let app: App;
  let db: Firestore;
  let rules: RulesTestEnvironment;
  let uid: string;
  const past = Timestamp.fromDate(new Date('2026-01-01T12:00:00Z'));
  const root = () => db.collection('users').doc(uid);

  beforeAll(async () => {
    app = initializeApp({ projectId: 'ajfit-rules-test' }, 'legacy-migrate-atomic-tests');
    db = getFirestore(app);
    rules = await initializeTestEnvironment({ projectId: 'ajfit-rules-test', firestore: {
      rules: readFileSync(resolve(__dirname, '../../../../firestore.rules'), 'utf8'),
    } });
    await seedRealPrescriptionCatalog(db);
  });
  beforeEach(async () => {
    uid = `legacy-migrate-${randomUUID()}`;
    await root().set({ profile: { name: 'Legacy' } });
    await root().collection('questionnaires').doc('q').set({ answers, version: 1 });
  });
  afterEach(() => vi.restoreAllMocks());
  afterAll(async () => { await rules.cleanup(); await deleteApp(app); });

  function request(baselineId: string): AuthorityRequest {
    return {
      operation: 'MIGRATE', targetProgramInstanceId: 'wpi_client_hint', targetCycleId: 'cyc_client_hint',
      targetContentIdentity: baselineId, questionnaireId: 'q', questionnaireVersion: 1,
      targetProgramSource: 'automatic_reconciliation',
      targetPrescriptionInputSnapshot: buildPrescriptionInputSnapshot({
        answers, currentTrainingLevel: 'INTERMEDIATE', source: 'QUESTIONNAIRE_BASELINE',
      }) as unknown as Record<string, unknown>,
    };
  }
  const migrate = (data: AuthorityRequest) => authorizeWorkoutLifecycleMutationHandler({ auth: { uid }, data } as never, db);

  async function seedLegacy(sameContent = false) {
    let baselineId: string;
    if (sameContent) {
      baselineId = 'legacy_seed';
      await root().collection('workoutPrograms').doc(baselineId).set({ prescriptionId: 'legacy_rx', status: 'active' });
      await root().collection('workoutProgramState').doc('active').set({ programId: baselineId });
      const canonical = await validateRequest(uid, request(baselineId), db);
      baselineId = canonical.targetContentIdentity as string;
      await root().collection('workoutPrograms').doc(baselineId).set({
        ...canonical.targetPlan as object, programId: baselineId,
        prescriptionId: canonical.targetPrescriptionIdentity, status: 'active',
        questionnaireId: 'q', questionnaireVersion: 1, source: 'automatic_reconciliation',
        templateVersion: canonical.targetTemplateVersion, templateSourceVersion: canonical.targetTemplateSourceVersion,
        templateContentHash: canonical.targetTemplateContentHash, createdAt: past, activatedAt: past, updatedAt: past,
      });
      await root().collection('workoutPrograms').doc('legacy_seed').delete();
    } else {
      const initialized = await initializeWorkoutProgramV127Handler({ auth: { uid }, data: {
        questionnaireId: 'q', questionnaireVersion: 1,
      } } as never, db);
      baselineId = initialized.programId;
      // Reproduce a legacy active v1.27 document without lifecycle. No
      // historical credit is fabricated when the new migration baseline starts.
      await root().collection('workoutLifecycleState').doc('current').delete();
      for (const name of ['programInstances', 'trainingCycles', 'workoutLifecycleEvents']) {
        await db.recursiveDelete(root().collection(name));
      }
    }
    await root().collection('workoutProgramState').doc('active').set({ programId: baselineId });
    const execution = { programId: baselineId, status: 'COMPLETED', exercises: [
      { exerciseId: 'squat', sets: [{ setIndex: 0, status: 'COMPLETED', weightKg: 42.5, actualReps: 8 }] },
    ], createdAt: past };
    await root().collection('workoutExecutions').doc('historical').set(execution);
    const program = root().collection('workoutPrograms').doc(baselineId);
    await program.collection('progressionEvents').doc('historical').set({ weightKg: 42.5, kind: 'LOAD', createdAt: past });
    await program.collection('scheduleState').doc('historical').set({ nextSessionIndex: 1, cursorDate: '2026-01-01' });
    await root().collection('workoutExecutionState').doc('current').set({ executionId: 'historical' });
    const before = (await program.get()).data()!;
    return { baselineId, data: request(baselineId), execution, before };
  }

  async function expectComplete(result: Awaited<ReturnType<typeof migrate>>) {
    const [state, active, instances, cycles, events, target] = await Promise.all([
      root().collection('workoutLifecycleState').doc('current').get(),
      root().collection('workoutProgramState').doc('active').get(),
      root().collection('programInstances').get(), root().collection('trainingCycles').get(),
      root().collection('workoutLifecycleEvents').get(),
      root().collection('workoutPrograms').doc(result.canonical!.targetContentIdentity).get(),
    ]);
    expect(result.grantId).toBe('current');
    expect(result.persisted).toBeUndefined(); // Existing clients still require grant + canonical.
    expect(target.get('status')).toBe('active');
    expect(target.get('prescriptionId')).toBe(result.canonical!.targetPrescriptionIdentity);
    expect(state.data()).toMatchObject({ initializationOrigin: 'V1_MIGRATION_BASELINE',
      activeContentIdentity: target.id, activePrescriptionIdentity: target.get('prescriptionId') });
    expect(active.data()).toMatchObject({ programId: target.id, programInstanceId: state.get('activeProgramInstanceId') });
    expect(instances.size).toBe(1); expect(cycles.size).toBe(1); expect(events.size).toBe(1);
    expect(instances.docs[0].data()).toMatchObject({ activationReason: 'V1_MIGRATION_BASELINE', previousProgramInstanceId: null });
    expect(cycles.docs[0].data()).toMatchObject({ origin: 'V1_MIGRATION_BASELINE', cycleNumber: 1,
      progressionReason: 'V1_MIGRATION_BASELINE_NO_PRIOR_HISTORY_INFERRED', completionReason: null });
    expect(events.docs[0].get('payload.source')).toBe('V1_MIGRATION_BASELINE');
    return { state, active, target };
  }

  it.each([false, true])('migrates with sameContent=%s, preserving history, loads and old progress', async sameContent => {
    const f = await seedLegacy(sameContent);
    const result = await migrate(f.data);
    const { state } = await expectComplete(result);
    expect(result.canonical!.targetContentIdentity === f.baselineId).toBe(sameContent);
    expect(result.canonical!.targetPlan.versions.templateLibrary).toBe('2.0.0'); // Preserve existing MIGRATE routing.
    const instance = await root().collection('programInstances').doc(state.get('activeProgramInstanceId')).get();
    expect(instance.get('activatedAt')).toEqual(sameContent ? past : state.get('createdAt'));
    expect(state.get('historyCompleteFrom')).toEqual(state.get('createdAt'));
    const old = root().collection('workoutPrograms').doc(f.baselineId);
    expect((await root().collection('workoutExecutions').doc('historical').get()).data()).toEqual(f.execution);
    expect((await old.collection('progressionEvents').doc('historical').get()).data())
      .toEqual({ weightKg: 42.5, kind: 'LOAD', createdAt: past });
    expect((await old.collection('scheduleState').doc('historical').get()).data())
      .toEqual({ nextSessionIndex: 1, cursorDate: '2026-01-01' });
    expect((await root().collection('workoutExecutionState').doc('current').get()).get('executionId')).toBe('historical');
    if (sameContent) expect((await old.get()).data()).toEqual(f.before);
    else expect((await old.get()).data()).toEqual({ ...f.before, status: 'superseded', updatedAt: expect.any(Timestamp) });
    const client = rules.authenticatedContext(uid).firestore();
    // The unchanged old client sees the committed lifecycle and exits its
    // migration transaction without attempting any administrative writes.
    await runTransaction(client, async tx => {
      expect((await tx.get(doc(client, 'users', uid, 'workoutLifecycleState', 'current'))).exists()).toBe(true);
    });
    expect((await getDoc(doc(client, 'users', uid, 'workoutPrograms', result.canonical!.targetContentIdentity))).exists()).toBe(true);
  });

  it('blocks direct v1.27 status writes while the administrative migration succeeds', async () => {
    const f = await seedLegacy();
    const client = rules.authenticatedContext(uid).firestore();
    await assertFails(updateDoc(doc(client, 'users', uid, 'workoutPrograms', f.baselineId), { status: 'superseded' }));
    await expectComplete(await migrate(f.data));
  });

  it.each(['active', 'superseded'])('reuses a matching previously sealed target (%s) without duplicating it', async status => {
    const f = await seedLegacy();
    const expected = await validateRequest(uid, f.data, db);
    const target = root().collection('workoutPrograms').doc(expected.targetContentIdentity as string);
    await target.set({
      ...expected.targetPlan as object, programId: target.id, prescriptionId: expected.targetPrescriptionIdentity,
      questionnaireId: 'q', questionnaireVersion: 1, source: 'automatic_reconciliation', status,
      templateVersion: expected.targetTemplateVersion, templateSourceVersion: expected.targetTemplateSourceVersion,
      templateContentHash: expected.targetTemplateContentHash, createdAt: past, activatedAt: past, updatedAt: past,
    });
    await expectComplete(await migrate(f.data));
    expect((await target.get()).get('createdAt')).toEqual(past);
    expect((await root().collection('workoutPrograms').get()).size).toBe(2);
  });

  it('converges simultaneous calls and replays without another transition or grant write', async () => {
    const f = await seedLegacy();
    const results = await Promise.all([migrate(f.data), migrate({ ...f.data, targetProgramInstanceId: 'ignored_second_hint' })]);
    expect(results[1].canonical).toEqual(results[0].canonical);
    await expectComplete(results[0]);
    const receipt = root().collection('workoutLifecycleAuthorityGrants').doc('current');
    const before = await receipt.get();
    expect((await migrate(f.data)).canonical).toEqual(results[0].canonical);
    expect((await receipt.get()).updateTime).toEqual(before.updateTime);
  }, 30_000);

  it('refreshes an expired committed receipt without remigrating', async () => {
    const f = await seedLegacy();
    const first = await migrate(f.data);
    const state = await root().collection('workoutLifecycleState').doc('current').get();
    await root().collection('workoutLifecycleAuthorityGrants').doc('current').update({ expiresAt: past });
    const retry = await migrate(f.data);
    expect(retry.canonical).toEqual(first.canonical);
    expect(retry.expiresAtMs!).toBeGreaterThan(Date.now());
    expect((await root().collection('workoutLifecycleState').doc('current').get()).updateTime).toEqual(state.updateTime);
    await expectComplete(retry);
  });

  it.each(['workoutPrograms/', 'workoutLifecycleState/current', 'workoutLifecycleAuthorityGrants/current'])(
    'rolls back a failure after scheduling %s and retries cleanly', async failureAt => {
      const f = await seedLegacy();
      const expected = await validateRequest(uid, f.data, db);
      const original = db.runTransaction.bind(db);
      const failTransaction: typeof db.runTransaction = (update, options) => original(tx => {
        const set = tx.set.bind(tx);
        tx.set = (...args: Parameters<typeof tx.set>) => {
          const result = set(...args);
          if (args[0].path.includes(failureAt)) throw new Error('injected_migration_failure');
          return result;
        };
        return update(tx);
      }, options);
      const spy = vi.spyOn(db, 'runTransaction').mockImplementationOnce(failTransaction);
      await expect(migrate(f.data)).rejects.toThrow('injected_migration_failure');
      spy.mockRestore();
      expect((await root().collection('workoutPrograms').doc(expected.targetContentIdentity as string).get()).exists).toBe(false);
      expect((await root().collection('workoutPrograms').doc(f.baselineId).get()).data()).toEqual(f.before);
      expect((await root().collection('workoutProgramState').doc('active').get()).get('programId')).toBe(f.baselineId);
      for (const name of ['programInstances', 'trainingCycles', 'workoutLifecycleEvents', 'workoutLifecycleState', 'workoutLifecycleAuthorityGrants']) {
        expect((await root().collection(name).get()).empty).toBe(true);
      }
      await expectComplete(await migrate(f.data));
    }, 30_000,
  );

  it('rejects an active-pointer race without sealing content', async () => {
    const f = await seedLegacy();
    const expected = await validateRequest(uid, f.data, db);
    const original = db.runTransaction.bind(db);
    const racing: typeof db.runTransaction = async (update, options) => {
      await root().collection('workoutPrograms').doc('other_active').set({ ...f.before, programId: 'other_active' });
      await root().collection('workoutProgramState').doc('active').set({ programId: 'other_active' });
      return original(update, options);
    };
    vi.spyOn(db, 'runTransaction').mockImplementationOnce(racing);
    await expect(migrate(f.data)).rejects.toMatchObject({ code: 'aborted', message: 'legacy_baseline_changed' });
    expect((await root().collection('workoutPrograms').doc(expected.targetContentIdentity as string).get()).exists).toBe(false);
    expect((await root().collection('workoutProgramState').doc('active').get()).get('programId')).toBe('other_active');
  });

  it('rejects a questionnaire race, then retries using authoritative new answers', async () => {
    const f = await seedLegacy();
    const expected = await validateRequest(uid, f.data, db);
    const original = db.runTransaction.bind(db);
    const racing: typeof db.runTransaction = async (update, options) => {
      await root().collection('questionnaires').doc('q').update({ 'answers.duration': '45' });
      return original(update, options);
    };
    const spy = vi.spyOn(db, 'runTransaction').mockImplementationOnce(racing);
    await expect(migrate(f.data)).rejects.toMatchObject({ code: 'aborted', message: 'migration_questionnaire_changed' });
    spy.mockRestore();
    expect((await root().collection('workoutPrograms').doc(expected.targetContentIdentity as string).get()).exists).toBe(false);
    const retry = await migrate(f.data);
    const { state } = await expectComplete(retry);
    expect((await root().collection('programInstances').doc(state.get('activeProgramInstanceId')).get())
      .get('prescriptionInputSnapshot.inputs.duration')).toBe('45');
  });

  it('rejects unauthenticated, cross-user and locked-account calls without side effects', async () => {
    const f = await seedLegacy();
    await expect(authorizeWorkoutLifecycleMutationHandler({ data: f.data } as never, db))
      .rejects.toMatchObject({ code: 'unauthenticated' });
    await expect(authorizeWorkoutLifecycleMutationHandler({ auth: { uid: 'someone-else' }, data: { ...f.data, uid } } as never, db))
      .rejects.toMatchObject({ code: 'failed-precondition' });
    await expect(migrate({ ...f.data, targetPrescriptionInputSnapshot: {
      ...f.data.targetPrescriptionInputSnapshot, snapshotId: 'pis_forged',
    } })).rejects.toMatchObject({ code: 'permission-denied' });
    await db.collection('accountDeletionLocks').doc(uid).set({ locked: true });
    await expect(migrate(f.data)).rejects.toMatchObject({ code: 'permission-denied', message: 'account_deletion_in_progress' });
    expect((await root().collection('workoutPrograms').get()).size).toBe(1);
    expect((await root().collection('workoutPrograms').doc(f.baselineId).get()).data()).toEqual(f.before);
    await db.collection('accountDeletionLocks').doc(uid).delete();
    const migrated = await migrate(f.data);
    await db.collection('accountDeletionLocks').doc(uid).set({ locked: true });
    await expect(migrate(f.data)).rejects.toMatchObject({ code: 'permission-denied' });
    await expectComplete(migrated);
  });

  it('does not replace an existing native lifecycle or accept another migration intent', async () => {
    const initialized = await initializeWorkoutProgramV127Handler({ auth: { uid }, data: { questionnaireId: 'q', questionnaireVersion: 1 } } as never, db);
    await expect(migrate(request(initialized.programId))).rejects.toMatchObject({ message: 'lifecycle_already_initialized' });
    expect((await root().collection('programInstances').get()).size).toBe(1);
    const f = await seedLegacy();
    await migrate(f.data);
    await expect(migrate({ ...f.data, questionnaireId: 'different' })).rejects.toMatchObject({ message: 'lifecycle_already_initialized' });
    await expectComplete(await migrate(f.data));
  });

  it('refuses a target already bound to different content without changing the source', async () => {
    const f = await seedLegacy();
    const expected = await validateRequest(uid, f.data, db);
    await root().collection('workoutPrograms').doc(expected.targetContentIdentity as string).set({ prescriptionId: 'forged' });
    await expect(migrate(f.data)).rejects.toMatchObject({ code: 'permission-denied', message: 'target_content_identity_already_bound_to_different_plan' });
    expect((await root().collection('workoutPrograms').doc(f.baselineId).get()).data()).toEqual(f.before);
    expect((await root().collection('workoutLifecycleState').doc('current').get()).exists).toBe(false);
  });

  it.each([
    ['programInstances', 'targetProgramInstanceId'],
    ['trainingCycles', 'targetCycleId'],
    ['workoutLifecycleEvents', 'eventId'],
  ])('preserves orphan history in %s instead of overwriting it', async (collectionName, identity) => {
    const f = await seedLegacy();
    const expected = await validateRequest(uid, f.data, db);
    const historical = root().collection(collectionName).doc(expected[identity] as string);
    const evidence = { historical: true, loadKg: 42.5 };
    await historical.set(evidence);
    await expect(migrate(f.data)).rejects.toMatchObject({ code: 6 });
    expect((await historical.get()).data()).toEqual(evidence);
    expect((await root().collection('workoutPrograms').doc(f.baselineId).get()).data()).toEqual(f.before);
    expect((await root().collection('workoutPrograms').doc(expected.targetContentIdentity as string).get()).exists).toBe(false);
    expect((await root().collection('workoutLifecycleState').doc('current').get()).exists).toBe(false);
    expect((await root().collection('workoutProgramState').doc('active').get()).get('programId')).toBe(f.baselineId);
  });
});
