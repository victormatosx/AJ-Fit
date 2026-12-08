/** A1: real application services + callable handlers + enforced Rules.
 * No replacement transaction or race outcome is mocked. */
import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { deleteField, doc, getDoc, serverTimestamp, setDoc, updateDoc, writeBatch } from 'firebase/firestore';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { initializeWorkoutProgramV127Handler, authorizeWorkoutLifecycleMutationHandler } from '../../../functions/src/workoutLifecycle/authorizeMutation';
import { finalizeWorkoutSessionHandler } from '../../../functions/src/workoutLifecycle/finalizeWorkoutSession';
import { readExecutionReplacementGuard } from '../../../functions/src/workoutLifecycle/executionReplacement';
import { seedRealPrescriptionCatalog } from '../../../functions/src/workoutLifecycle/__tests__/realCatalogFixture';
import { completeAnswers } from '../../workoutPrescription/__tests__/fixtures';
import { generateWorkoutPrescription } from '../../workoutPrescription/engine';
import { toPersistedAnswers } from '../../lib/questionnaireAnswers';
import { addDaysLocal, weekdayOfLocalDate } from '../../scheduleEngine/calendar';
import { setWorkoutLifecycleAuthorityAuthorizerForTests, resetWorkoutLifecycleAuthorityAuthorizerForTests, type WorkoutLifecycleAuthorityResult } from '../../workoutLifecycle/authorityProvider';
import { abandonWorkoutExecution, finishWorkoutExecution, loadWorkoutExecution, recordSetExecution, startOrResumeWorkoutExecution } from '../workoutExecutions';
import { loadActiveWorkoutProgram, type WorkoutProgramSnapshot } from '../workoutPrograms';
import { activatePendingEvolution, adaptWorkoutProgram, prepareEvolution } from '../workoutLifecycleApplication';
import { hasScheduledSessionCompletion } from '../workoutSchedule';
import { resolveWorkoutSessionRecoveryState } from '../../workoutExecution/useWorkoutSessionRecovery';
import { finalizeWorkoutSession, setFinalizeWorkoutSessionTransportForTests, resetFinalizeWorkoutSessionTransportForTests } from '../finalizeWorkoutSession';

const mocks = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock('../../lib/firebase', () => ({ get db() { return mocks.db; } }));
vi.mock('expo-crypto', async () => {
  const { createHash } = await import('node:crypto');
  return { CryptoDigestAlgorithm: { SHA256: 'SHA-256' }, digestStringAsync: async (_: string, value: string) => createHash('sha256').update(value).digest('hex') };
});
const requireFunctions = createRequire(resolve(__dirname, '../../../functions/package.json'));
const { initializeApp, deleteApp } = requireFunctions('firebase-admin/app') as typeof import('firebase-admin/app');
const { getFirestore, Timestamp } = requireFunctions('firebase-admin/firestore') as typeof import('firebase-admin/firestore');
const enabled = process.env.EXECUTION_REPLACEMENT_INTEGRATION === '1';
const PROJECT = 'ajfit-a1-test';
const today = new Date().toISOString().slice(0, 10);
const answers = completeAnswers({ days: 2, level: 'intermediate', scheduleMode: 'flexible', trainingDays: null });

describe.skipIf(!enabled)('A1 execution / instance replacement — real emulator', () => {
  let env: RulesTestEnvironment;
  let app: ReturnType<typeof initializeApp>;
  let admin: ReturnType<typeof getFirestore>;
  let uid: string;
  let plan: WorkoutProgramSnapshot;
  let responseLost = false;

  beforeAll(async () => {
    if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error('Emulator required');
    env = await initializeTestEnvironment({ projectId: PROJECT, firestore: { rules: readFileSync(resolve(__dirname, '../../../firestore.rules'), 'utf8') } });
    app = initializeApp({ projectId: PROJECT }, `a1-${randomUUID()}`);
    admin = getFirestore(app);
    await seedRealPrescriptionCatalog(admin);
  });
  afterAll(async () => {
    resetWorkoutLifecycleAuthorityAuthorizerForTests();
    resetFinalizeWorkoutSessionTransportForTests();
    await env?.cleanup();
    if (app) await deleteApp(app);
  });
  beforeEach(async () => {
    uid = `a1-${randomUUID()}`;
    responseLost = false;
    const root = admin.collection('users').doc(uid);
    await root.set({ profile: { name: 'A1', email: 'a1@example.com' }, preferences: { language: 'pt-BR', units: 'system', theme: 'dark' }, subscription: {}, metadata: { role: 'user', createdAt: Timestamp.now(), updatedAt: Timestamp.now(), commercialGateResolvedAt: Timestamp.now() } });
    await root.collection('questionnaires').doc('q1').set({ answers: toPersistedAnswers(answers), version: 1, createdAt: Timestamp.now() });
    await root.collection('workoutProgramState').doc('scheduleConfig').set({ scheduleMode: 'flexible', trainingDays: [], timezone: 'UTC', scheduleVersion: 1 });
    await admin.collection('workoutPilotEnrollment').doc(uid).set({ enabled: true });
    await initializeWorkoutProgramV127Handler({ auth: { uid }, data: { questionnaireId: 'q1', questionnaireVersion: 1 } } as never, admin);
    mocks.db = env.authenticatedContext(uid, { email: 'a1@example.com', email_verified: true }).firestore();
    setFinalizeWorkoutSessionTransportForTests(data => finalizeWorkoutSessionHandler({ auth: { uid }, data } as never, admin));
    setWorkoutLifecycleAuthorityAuthorizerForTests(async data => {
      const result = await authorizeWorkoutLifecycleMutationHandler({ auth: { uid }, data } as never, admin);
      if (responseLost && result.persisted) { responseLost = false; throw new Error('simulated lost response AFTER commit'); }
      return result as unknown as WorkoutLifecycleAuthorityResult;
    });
    plan = (await loadActiveWorkoutProgram(uid))!;
    expect(plan?.programInstanceId).toBeTruthy();
  });

  const root = () => admin.collection('users').doc(uid);
  const start = () => startOrResumeWorkoutExecution({ uid, program: plan, sessionIndex: 0, scheduledLocalDate: today });
  const adapt = (key = 'a1-adapt') => adaptWorkoutProgram({ uid, reason: 'PREFERENCE', updatedFields: { duration: '45' }, idempotencyKey: key });
  async function invariant() {
    const [state, executions] = await Promise.all([root().collection('workoutLifecycleState').doc('current').get(), root().collection('workoutExecutions').where('status', '==', 'IN_PROGRESS').get()]);
    expect(executions.size).toBeLessThanOrEqual(1);
    for (const execution of executions.docs) expect(execution.data().programInstanceId).toBe(state.data()?.activeProgramInstanceId);
  }
  async function legacyPlan() {
    const result = generateWorkoutPrescription(answers);
    if (result.status !== 'SUCCESS') throw new Error(result.status);
    await root().collection('workoutPrograms').doc(plan.programId).set(JSON.parse(JSON.stringify({ ...result.plan, prescriptionId: result.plan.planId, templateSourceVersion: '2.0.0', templateVersion: 2, templateContentHash: 'a'.repeat(64) })), { merge: true });
    await root().collection('programInstances').doc(plan.programInstanceId!).update({ prescriptionIdentity: result.plan.planId });
    await root().collection('workoutLifecycleState').doc('current').update({ activePrescriptionIdentity: result.plan.planId });
    plan = (await loadActiveWorkoutProgram(uid))!;
  }

  it.each(['canonical', 'legacy'] as const)('%s: start first blocks ADAPT; sets, resume and abandon survive', async version => {
    if (version === 'legacy') await legacyPlan();
    const execution = await start();
    await recordSetExecution({ uid, executionId: execution.executionId, exerciseIndex: 0, setIndex: 0, actualReps: 10, weightKg: 20 });
    expect(await adapt()).toMatchObject({ status: 'FAILED', reasonCodes: ['WORKOUT_REPLACEMENT_BLOCKED_BY_ACTIVE_EXECUTION'] });
    const resumed = await start();
    expect(resumed.executionId).toBe(execution.executionId);
    expect(resumed.exercises[0].sets[0]).toMatchObject({ status: 'COMPLETED', weightKg: 20 });
    await abandonWorkoutExecution(uid, execution.executionId);
    expect((await loadWorkoutExecution(uid, execution.executionId))?.exercises[0].sets[0].weightKg).toBe(20);
    expect(await adapt()).toMatchObject({ status: 'SUCCESS' });
    await invariant();
  });

  it.each(['canonical', 'legacy'] as const)('%s: ADAPT first rejects stale start and restart', async version => {
    if (version === 'legacy') await legacyPlan();
    const execution = await start();
    await abandonWorkoutExecution(uid, execution.executionId);
    expect(await adapt()).toMatchObject({ status: 'SUCCESS' });
    await expect(start()).rejects.toThrow('WORKOUT_PROGRAM_STALE');
    expect((await loadWorkoutExecution(uid, execution.executionId))?.status).toBe('ABANDONED');
    await invariant();
  });

  it.each(['canonical', 'legacy'] as const)('%s: simultaneous start / ADAPT cannot orphan the accepted execution', async version => {
    if (version === 'legacy') await legacyPlan();
    const results = await Promise.allSettled([start(), adapt()]);
    expect(results.some(result => result.status === 'fulfilled')).toBe(true);
    await invariant();
  }, 30_000);

  it('simultaneous restart / ADAPT preserves the accepted attempt', async () => {
    const execution = await start();
    await abandonWorkoutExecution(uid, execution.executionId);
    await Promise.allSettled([start(), adapt()]);
    await invariant();
  }, 30_000);

  it('two starts are one execution; two adaptations with one key are one replacement', async () => {
    const [a, b] = await Promise.all([start(), start()]);
    expect(a.executionId).toBe(b.executionId);
    await abandonWorkoutExecution(uid, a.executionId);
    await Promise.allSettled([adapt(), adapt()]);
    expect((await root().collection('programInstances').get()).size).toBe(2);
    await invariant();
  }, 30_000);

  it('loss of ADAPT response after commit is idempotent', async () => {
    responseLost = true;
    expect(await adapt()).toMatchObject({ status: 'SUCCESS' });
    expect((await root().collection('programInstances').get()).size).toBe(2);
    await invariant();
  }, 30_000);

  it('a legacy live execution without mutex blocks replacement and remains resumable', async () => {
    const execution = await start();
    await root().collection('workoutExecutionState').doc('current').delete();
    expect(await adapt()).toMatchObject({ status: 'FAILED' });
    expect((await start()).executionId).toBe(execution.executionId);
    await invariant();
  });

  it.each(['missing', 'abandoned'] as const)('repairs only the %s stale mutex; no execution is erased', async kind => {
    const execution = await start();
    await abandonWorkoutExecution(uid, execution.executionId);
    await root().collection('workoutExecutionState').doc('current').set({ executionId: kind === 'missing' ? 'missing' : execution.executionId, status: 'IN_PROGRESS' });
    expect(await adapt()).toMatchObject({ status: 'SUCCESS' });
    expect((await root().collection('workoutExecutionState').doc('current').get()).exists).toBe(false);
    expect((await loadWorkoutExecution(uid, execution.executionId))?.status).toBe('ABANDONED');
  });

  it('a stale pointer to terminal history of an already superseded instance does not block the current one', async () => {
    const historical = { programInstanceId: 'already-superseded', status: 'COMPLETED' };
    await root().collection('workoutExecutions').doc('historical-terminal').set(historical);
    await root().collection('workoutExecutionState').doc('current').set({ executionId: 'historical-terminal', status: 'IN_PROGRESS' });
    expect(await adapt()).toMatchObject({ status: 'SUCCESS' });
    expect((await root().collection('workoutExecutionState').doc('current').get()).exists).toBe(false);
    expect((await root().collection('workoutExecutions').doc('historical-terminal').get()).data()).toEqual(historical);
    await invariant();
  });

  it('legacy terminal execution awaiting schedule recovery blocks ADAPT until real finalize succeeds', async () => {
    const execution = await start();
    await recordSetExecution({ uid, executionId: execution.executionId, exerciseIndex: 0, setIndex: 0, actualReps: 10 });
    await root().collection('workoutExecutions').doc(execution.executionId).update({ status: 'PARTIALLY_COMPLETED', finishedAt: Timestamp.now() });
    await root().collection('workoutExecutionState').doc('current').delete();
    await expect(admin.runTransaction(tx => readExecutionReplacementGuard(tx, root(), plan.programInstanceId!)))
      .rejects.toMatchObject({ message: 'workout_replacement_requires_completion_recovery' });
    const terminalBefore = (await root().collection('workoutExecutions').doc(execution.executionId).get()).data();
    expect(await adapt()).toMatchObject({ status: 'SUCCESS' });
    expect((await root().collection('workoutExecutions').doc(execution.executionId).get()).data()).toEqual(terminalBefore);
  });

  it('finalization racing ADAPT preserves completion and permits a later retry', async () => {
    const execution = await start();
    await recordSetExecution({ uid, executionId: execution.executionId, exerciseIndex: 0, setIndex: 0, actualReps: 10 });
    const finalize = () => finalizeWorkoutSessionHandler({ auth: { uid }, data: { executionId: execution.executionId, mode: 'EARLY' } } as never, admin);
    const results = await Promise.allSettled([finalize(), adapt()]);
    expect(results[0].status).toBe('fulfilled');
    expect((await loadWorkoutExecution(uid, execution.executionId))?.status).toBe('PARTIALLY_COMPLETED');
    await finalize(); // retry after replacement, already persisted event
    await adapt();
    expect((await root().collection('workoutPrograms').doc(plan.programId).collection('scheduleEvents').where('type', '==', 'COMPLETED').get()).size).toBe(1);
    await invariant();
  }, 30_000);

  it('abandon racing ADAPT releases only the abandoned execution', async () => {
    const execution = await start();
    await Promise.allSettled([abandonWorkoutExecution(uid, execution.executionId), adapt()]);
    expect((await loadWorkoutExecution(uid, execution.executionId))?.status).toBe('ABANDONED');
    expect(await adapt()).toMatchObject({ status: 'SUCCESS' });
    await invariant();
  }, 30_000);

  it('legacy grant reserves starts without changing the old request/response shape', async () => {
    await legacyPlan();
    const previous = await start();
    await abandonWorkoutExecution(uid, previous.executionId);
    const client = env.authenticatedContext(uid, { email: 'a1@example.com', email_verified: true }).firestore();
    const priorData = (await getDoc(doc(client, 'users', uid, 'workoutExecutions', previous.executionId))).data()!;
    setWorkoutLifecycleAuthorityAuthorizerForTests(async data => {
      const result = await authorizeWorkoutLifecycleMutationHandler({ auth: { uid }, data } as never, admin);
      if (data.operation === 'ADAPT') {
        expect(result.grantId).toBe('current');
        expect(result.canonical).toBeTruthy();
        await expect(start()).rejects.toThrow('WORKOUT_PROGRAM_CHANGE_PENDING');
        // Old clients do NOT run the new service guard: Rules must refuse
        // both old direct creation and restart while the reservation is live.
        await expect(setDoc(doc(client, 'users', uid, 'workoutExecutions', 'old-client-create'), {
          ...priorData, status: 'IN_PROGRESS', finishedAt: null,
          startedAt: serverTimestamp(), createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
        })).rejects.toMatchObject({ code: 'permission-denied' });
        await expect(updateDoc(doc(client, 'users', uid, 'workoutExecutions', previous.executionId), {
          status: 'IN_PROGRESS', finishedAt: null, startedAt: serverTimestamp(), updatedAt: serverTimestamp(),
        })).rejects.toMatchObject({ code: 'permission-denied' });
      }
      return result as unknown as WorkoutLifecycleAuthorityResult;
    });
    expect(await adapt()).toMatchObject({ status: 'SUCCESS' });
    await invariant();
  });

  it('expired legacy reservation never permanently blocks a healthy start', async () => {
    await root().collection('workoutLifecycleAuthorityGrants').doc('current').set({
      operation: 'ADAPT', expiresAt: Timestamp.fromMillis(Date.now() - 1000),
    });
    expect((await start()).status).toBe('IN_PROGRESS');
    await invariant();
  });

  it('an expired reservation also permits start when the device clock is behind the server', async () => {
    const now = Date.now();
    await root().collection('workoutLifecycleAuthorityGrants').doc('current').set({
      operation: 'ADAPT', createdAt: Timestamp.fromMillis(now - 70_000), expiresAt: Timestamp.fromMillis(now - 10_000),
    });
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now - 3_600_000);
    try { expect((await start()).status).toBe('IN_PROGRESS'); }
    finally { clock.mockRestore(); }
    await invariant();
  });

  it('Rules reject an old replacement batch with a mutex, and accept that same contract after abandonment', async () => {
    const execution = await start();
    const state = (await root().collection('workoutLifecycleState').doc('current').get()).data()!;
    const source = (await root().collection('programInstances').doc(plan.programInstanceId!).get()).data()!;
    const target = 'rules-replacement-target';
    // Prepare the linked target and a formerly issued grant as a backend
    // fixture. The authenticated legacy batch itself has NO mutex precheck.
    await root().collection('programInstances').doc(target).set({ ...source, programInstanceId: target, previousProgramInstanceId: plan.programInstanceId });
    await root().collection('trainingCycles').doc(state.currentCycleId).update({ programInstanceId: target });
    await root().collection('workoutLifecycleAuthorityGrants').doc('current').set({
      uid, schemaVersion: 1, operation: 'ADAPT', expiresAt: Timestamp.fromMillis(Date.now() + 60_000),
      sourceCycleId: state.currentCycleId, sourceProgramInstanceId: plan.programInstanceId,
      targetProgramInstanceId: target, targetTrainingLevel: state.currentTrainingLevel,
      targetCycleNumber: state.currentCycleNumber,
    });
    const client = env.authenticatedContext(uid, { email: 'a1@example.com', email_verified: true }).firestore();
    const replace = () => {
      const batch = writeBatch(client);
      batch.update(doc(client, 'users', uid, 'workoutLifecycleState', 'current'), { activeProgramInstanceId: target, updatedAt: serverTimestamp() });
      batch.update(doc(client, 'users', uid, 'programInstances', plan.programInstanceId!), { supersededAt: serverTimestamp(), updatedAt: serverTimestamp() });
      batch.delete(doc(client, 'users', uid, 'workoutLifecycleAuthorityGrants', 'current'));
      return batch.commit();
    };
    await expect(replace()).rejects.toMatchObject({ code: 'permission-denied' });
    expect((await loadWorkoutExecution(uid, execution.executionId))?.status).toBe('IN_PROGRESS');
    await abandonWorkoutExecution(uid, execution.executionId);
    await expect(replace()).resolves.toBeUndefined();
    await invariant();
  });

  it('stale instance is rejected even when replacement reuses identical program content', async () => {
    const old = await start();
    await abandonWorkoutExecution(uid, old.executionId);
    const result = await adaptWorkoutProgram({ uid, reason: 'PREFERENCE', updatedFields: { duration: answers.duration }, idempotencyKey: 'same-content-new-instance' });
    expect(result.status).toBe('SUCCESS');
    if (result.status !== 'SUCCESS') return;
    expect(result.program.programId).toBe(plan.programId);
    expect(result.program.programInstanceId).not.toBe(plan.programInstanceId);
    const client = env.authenticatedContext(uid, { email: 'a1@example.com', email_verified: true }).firestore();
    await expect(updateDoc(doc(client, 'users', uid, 'workoutExecutions', old.executionId), {
      status: 'IN_PROGRESS', finishedAt: null, startedAt: serverTimestamp(), updatedAt: serverTimestamp(),
    })).rejects.toMatchObject({ code: 'permission-denied' });
    await expect(start()).rejects.toThrow('WORKOUT_PROGRAM_STALE');
    await invariant();
  });

  it('migrated accounts refuse schema 1 even when replacement reused identical content', async () => {
    const first = await start();
    await abandonWorkoutExecution(uid, first.executionId);
    const legacy = { ...(await root().collection('workoutExecutions').doc(first.executionId).get()).data()! };
    delete legacy.programInstanceId;
    delete legacy.mutexProtocolVersion;
    const replacement = await adaptWorkoutProgram({ uid, reason: 'PREFERENCE', updatedFields: { duration: answers.duration }, idempotencyKey: 'legacy-content-only' });
    expect(replacement).toMatchObject({ status: 'SUCCESS', program: { programId: plan.programId } });
    const client = env.authenticatedContext(uid, { email: 'a1@example.com', email_verified: true }).firestore();
    await expect(setDoc(doc(client, 'users', uid, 'workoutExecutions', 'schema1-content-only'), {
      ...legacy, executionSchemaVersion: 1, status: 'IN_PROGRESS', finishedAt: null,
      startedAt: serverTimestamp(), createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
    })).rejects.toMatchObject({ code: 'permission-denied' });
    expect((await root().collection('workoutExecutions').doc('schema1-content-only').get()).exists).toBe(false);
    await invariant();
  });

  it('different concurrent adaptation keys serialize with one active instance', async () => {
    await Promise.allSettled([adapt('different-a'), adapt('different-b')]);
    const instances = await root().collection('programInstances').get();
    expect(instances.docs.filter(item => item.data().supersededAt === null)).toHaveLength(1);
    await invariant();
  }, 30_000);

  it('Rules reject a stale V2 client without relying on updated application code', async () => {
    const execution = await start();
    await abandonWorkoutExecution(uid, execution.executionId);
    const old = (await root().collection('workoutExecutions').doc(execution.executionId).get()).data()!;
    expect(await adapt()).toMatchObject({ status: 'SUCCESS' });
    const client = env.authenticatedContext(uid, { email: 'a1@example.com', email_verified: true }).firestore();
    const batch = writeBatch(client);
    batch.set(doc(client, 'users', uid, 'workoutExecutions', 'stale-create'), { ...old, status: 'IN_PROGRESS', startedAt: serverTimestamp(), finishedAt: null, createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
    await expect(batch.commit()).rejects.toMatchObject({ code: 'permission-denied' });
    await expect(updateDoc(doc(client, 'users', uid, 'workoutExecutions', execution.executionId), { status: 'IN_PROGRESS', startedAt: serverTimestamp(), finishedAt: null, updatedAt: serverTimestamp() })).rejects.toMatchObject({ code: 'permission-denied' });
  });

  it('real transactional compatibility query also excludes an old start without a mutex', async () => {
    // Uses the production guard, with a legacy write made from a SECOND
    // authenticated SDK context. No synthetic transaction implementation.
    const client = env.authenticatedContext(uid, { email: 'a1@example.com', email_verified: true }).firestore();
    const initial = await start();
    await abandonWorkoutExecution(uid, initial.executionId);
    const data = (await getDoc(doc(client, 'users', uid, 'workoutExecutions', initial.executionId))).data()!;
    const outcomes = await Promise.allSettled([
      setDoc(doc(client, 'users', uid, 'workoutExecutions', 'legacy-no-mutex'), { ...data, status: 'IN_PROGRESS', finishedAt: null, startedAt: serverTimestamp(), createdAt: serverTimestamp(), updatedAt: serverTimestamp() }),
      admin.runTransaction(async tx => {
        await tx.get(root().collection('workoutLifecycleState').doc('current'));
        const guard = await readExecutionReplacementGuard(tx, root(), plan.programInstanceId!);
        if (guard.staleMutex) tx.delete(guard.staleMutex);
        tx.update(root().collection('workoutLifecycleState').doc('current'), { activeProgramInstanceId: 'replaced' });
      }),
    ]);
    expect(outcomes.some(result => result.status === 'fulfilled')).toBe(true);
    await invariant();
  }, 30_000);

  it('an old no-mutex write issued AFTER the replacement read cannot cross its commit', async () => {
    const initial = await start();
    await abandonWorkoutExecution(uid, initial.executionId);
    const data = (await root().collection('workoutExecutions').doc(initial.executionId).get()).data()!;
    const client = env.authenticatedContext(uid, { email: 'a1@example.com', email_verified: true }).firestore();
    let signalRead!: () => void;
    let release!: () => void;
    const read = new Promise<void>(resolveRead => { signalRead = resolveRead; });
    const released = new Promise<void>(resolveRelease => { release = resolveRelease; });
    let attempts = 0;
    const replacement = admin.runTransaction(async tx => {
      await tx.get(root().collection('workoutLifecycleState').doc('current'));
      await readExecutionReplacementGuard(tx, root(), plan.programInstanceId!);
      if (attempts++ === 0) { signalRead(); await released; }
      tx.update(root().collection('workoutLifecycleState').doc('current'), { activeProgramInstanceId: 'replaced' });
    });
    await read;
    const oldStart = setDoc(doc(client, 'users', uid, 'workoutExecutions', 'late-legacy-create'), {
      ...data, status: 'IN_PROGRESS', finishedAt: null,
      startedAt: serverTimestamp(), createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
    });
    // Let the second SDK issue its commit while the actual transaction is
    // paused after its reads. Both outcomes are collected before assertions.
    const oldOutcome = Promise.allSettled([oldStart]);
    await Promise.race([oldOutcome, new Promise(resolveWait => setTimeout(resolveWait, 100))]);
    release();
    const [replaceOutcome, startOutcome] = await Promise.all([Promise.allSettled([replacement]), oldOutcome]);
    expect([replaceOutcome[0], startOutcome[0]].filter(result => result.status === 'fulfilled')).toHaveLength(1);
    await invariant();
  }, 30_000);

  it.each(['canonical', 'legacy'] as const)('%s: start / ACTIVATE uses the same exclusion after a genuinely earned PREPARE', async version => {
    if (version === 'legacy') await legacyPlan();
    const from = addDaysLocal(today, -90);
    await root().collection('programInstances').doc(plan.programInstanceId!).update({ activatedAt: Timestamp.fromDate(new Date(`${from}T12:00:00Z`)) });
    const batch = admin.batch();
    for (let date = from; date < today; date = addDaysLocal(date, 1)) {
      if (!['MON', 'THU'].includes(weekdayOfLocalDate(date))) continue;
      const exercises = plan.sessions[0].exercises.map((exercise, exerciseIndex) => ({ exerciseIndex, exerciseId: exercise.exerciseId, sets: Array.from({ length: exercise.sets ?? 1 }, (_, setIndex) => ({ setIndex, status: 'COMPLETED' })) }));
      batch.set(root().collection('workoutExecutions').doc(`history-${date}`), { programId: plan.programId, programInstanceId: plan.programInstanceId, sessionIndex: 0, status: 'COMPLETED', scheduledLocalDate: date, performedLocalDate: date, exercises, completion: { percentageBasisPoints: 10000 } });
      batch.set(root().collection('workoutPrograms').doc(plan.programId).collection('scheduleEvents').doc(`${plan.programInstanceId}_completed_0_${date}`), { type: 'COMPLETED', programInstanceId: plan.programInstanceId, sessionIndex: 0, scheduledDate: date });
    }
    await batch.commit();
    expect(await prepareEvolution({ uid })).toMatchObject({ status: 'PREPARED' });
    const [started, activated] = await Promise.allSettled([start(), activatePendingEvolution({ uid, trigger: 'MANUAL' })]);
    await invariant();
    if (started.status === 'fulfilled') {
      expect(activated).toMatchObject({ status: 'fulfilled', value: { status: 'BLOCKED_BY_EXECUTION' } });
      await abandonWorkoutExecution(uid, started.value.executionId);
      expect(await activatePendingEvolution({ uid, trigger: 'MANUAL' })).toMatchObject({ status: 'ACTIVATED' });
    } else {
      expect(activated).toMatchObject({ status: 'fulfilled', value: { status: 'ACTIVATED' } });
    }
    await invariant();
  }, 30_000);
  async function becomeUnmigrated() {
    await root().collection('workoutLifecycleState').doc('current').delete();
    plan = { ...plan };
    delete plan.programInstanceId;
    delete plan.trainingCycleId;
    await root().collection('workoutPilotEnrollment').doc(uid).set({ enabled: false });
  }

  it('schema 1 stays usable before migration; resume/finish after migration never rebinds it', async () => {
    const instance = plan.programInstanceId!;
    const lifecycle = (await root().collection('workoutLifecycleState').doc('current').get()).data()!;
    await becomeUnmigrated();
    const original = await start();
    expect(original.executionSchemaVersion).toBe(1);
    await recordSetExecution({ uid, executionId: original.executionId, exerciseIndex: 0, setIndex: 0, actualReps: 12, weightKg: 25 });
    await root().collection('workoutLifecycleState').doc('current').set(lifecycle);
    await root().collection('workoutExecutionState').doc('current').delete();
    expect(await resolveWorkoutSessionRecoveryState(uid)).toMatchObject({ status: 'pending', untracked: true, execution: { executionId: original.executionId } });
    expect((await start()).executionId).toBe(original.executionId); // resume, never a new attempt
    const finalized = await finalizeWorkoutSession({ executionId: original.executionId, mode: 'EARLY' });
    expect(finalized.scheduleStatus).toBe('COMPLETED');
    await finalizeWorkoutSession({ executionId: original.executionId });
    const stored = (await root().collection('workoutExecutions').doc(original.executionId).get()).data()!;
    expect(stored.executionSchemaVersion).toBe(1);
    expect(stored.programInstanceId).toBeUndefined();
    expect(stored.exercises[0].sets[0]).toMatchObject({ weightKg: 25, actualReps: 12, status: 'COMPLETED' });
    const ledger = await root().collection('workoutPrograms').doc(plan.programId).collection('scheduleEvents').where('type', '==', 'COMPLETED').get();
    expect(ledger.size).toBe(1);
    expect(ledger.docs[0].data().programInstanceId).toBeUndefined();
    expect((await root().collection('workoutLifecycleState').doc('current').get()).data()?.activeProgramInstanceId).toBe(instance);
  });

  it('an abandoned schema 1 may restart before migration, but not after it; its original data remains intact', async () => {
    const lifecycle = (await root().collection('workoutLifecycleState').doc('current').get()).data()!;
    await becomeUnmigrated();
    const first = await start();
    await abandonWorkoutExecution(uid, first.executionId);
    expect((await start()).executionId).toBe(first.executionId);
    await recordSetExecution({ uid, executionId: first.executionId, exerciseIndex: 0, setIndex: 0, actualReps: 9, weightKg: 15 });
    await abandonWorkoutExecution(uid, first.executionId);
    const before = (await root().collection('workoutExecutions').doc(first.executionId).get()).data();
    await root().collection('workoutLifecycleState').doc('current').set(lifecycle);
    await expect(start()).rejects.toThrow('WORKOUT_PROGRAM_STALE');
    const client = env.authenticatedContext(uid, { email: 'a1@example.com', email_verified: true }).firestore();
    await expect(updateDoc(doc(client, 'users', uid, 'workoutExecutions', first.executionId), {
      status: 'IN_PROGRESS', finishedAt: null, startedAt: serverTimestamp(), updatedAt: serverTimestamp(),
    })).rejects.toMatchObject({ code: 'permission-denied' });
    expect((await root().collection('workoutExecutions').doc(first.executionId).get()).data()).toEqual(before);
    const current = (await loadActiveWorkoutProgram(uid))!;
    const fresh = await startOrResumeWorkoutExecution({ uid, program: current, sessionIndex: 0, scheduledLocalDate: today });
    expect(fresh.executionId).not.toBe(first.executionId);
    expect(fresh.executionSchemaVersion).toBe(2);
    expect((await root().collection('workoutExecutions').doc(first.executionId).get()).data()).toEqual(before);
  });

  it('Rules keep instance, schema and prescribed session immutable during IN_PROGRESS; valid recording and completion survive', async () => {
    const oldInstance = plan.programInstanceId;
    const same = await adaptWorkoutProgram({ uid, reason: 'PREFERENCE', updatedFields: { duration: answers.duration }, idempotencyKey: 'identity-same-content' });
    if (same.status !== 'SUCCESS') throw new Error('adapt failed');
    plan = same.program;
    const session = await start();
    const client = env.authenticatedContext(uid, { email: 'a1@example.com', email_verified: true }).firestore();
    const ref = doc(client, 'users', uid, 'workoutExecutions', session.executionId);
    for (const patch of [
      { programInstanceId: oldInstance }, { programInstanceId: deleteField(), executionSchemaVersion: 1 },
      { executionSchemaVersion: 1 }, { templateId: 'other-template' }, { sessionName: 'wrong-session' },
      { sessionIndex: 1 }, { occurrence: 2 }, { programId: 'another-program' }, { startedFromSuggestionVersion: 7 },
    ]) await expect(updateDoc(ref, { ...patch, updatedAt: serverTimestamp() })).rejects.toMatchObject({ code: 'permission-denied' });
    await recordSetExecution({ uid, executionId: session.executionId, exerciseIndex: 0, setIndex: 0, actualReps: 10 });
    expect(await finalizeWorkoutSession({ executionId: session.executionId, mode: 'EARLY' })).toMatchObject({ status: 'COMPLETED' });
    await invariant();
  });

  it.each(['fixed', 'flexible'] as const)('off-pilot %s terminal recovery preserves missing intent/cardio and never rewinds an advanced cursor', async scheduleMode => {
    await root().collection('workoutPilotEnrollment').doc(uid).set({ enabled: false });
    await root().collection('workoutProgramState').doc('scheduleConfig').set({ scheduleMode, trainingDays: scheduleMode === 'fixed' ? ['MON', 'THU'] : [], timezone: 'UTC', scheduleVersion: 1 });
    const originalProgram = (await root().collection('workoutPrograms').doc(plan.programId).get()).data()!;
    const historicalId = `wpg_historical_cardio_${uid}`;
    const programRef = root().collection('workoutPrograms').doc(historicalId);
    const sessions = plan.sessions.map((item, index) => index === 0 ? { ...item, cardioFinisher: { durationMinutes: 10 } } : item);
    await programRef.set({ ...originalProgram, programId: historicalId, sessions });
    await root().collection('programInstances').doc(plan.programInstanceId!).update({ contentIdentity: historicalId });
    await root().collection('workoutLifecycleState').doc('current').update({ activeContentIdentity: historicalId });
    await root().collection('workoutProgramState').doc('active').update({ programId: historicalId });
    plan = { ...plan, programId: historicalId, sessions } as WorkoutProgramSnapshot;
    const session = await start();
    await recordSetExecution({ uid, executionId: session.executionId, exerciseIndex: 0, setIndex: 0, actualReps: 10 });
    await finishWorkoutExecution(uid, session.executionId); // real old two-step contract
    const stateRef = programRef.collection('scheduleState').doc(plan.programInstanceId!);
    const advanced = { programId: plan.programId, nextSessionIndex: 1, cursorDate: addDaysLocal(today, 5), lastCompletedAt: addDaysLocal(today, 5), pendingMissDecision: null };
    await stateRef.set(advanced);
    const before = (await root().collection('workoutExecutions').doc(session.executionId).get()).data();
    expect(await finalizeWorkoutSession({ executionId: session.executionId })).toMatchObject({ cardioStatus: 'UNKNOWN', status: 'COMPLETED' });
    await finalizeWorkoutSession({ executionId: session.executionId });
    expect((await root().collection('workoutExecutions').doc(session.executionId).get()).data()).toEqual(before);
    expect((await stateRef.get()).data()).toEqual(advanced);
    expect((await programRef.collection('scheduleEvents').where('type', '==', 'COMPLETED').get()).size).toBe(1);
    expect(await adaptWorkoutProgram({ uid, reason: 'PREFERENCE', updatedFields: { duration: '60' }, idempotencyKey: 'after-cardio-recovery' })).toMatchObject({ status: 'SUCCESS' });
  });

  it.each(['alternate', 'collision'] as const)('%s receipt IDs preserve old facts and remain idempotent', async kind => {
    const session = await start();
    await recordSetExecution({ uid, executionId: session.executionId, exerciseIndex: 0, setIndex: 0, actualReps: 10 });
    await finishWorkoutExecution(uid, session.executionId);
    const events = root().collection('workoutPrograms').doc(plan.programId).collection('scheduleEvents');
    const canonical = `${plan.programInstanceId}_completed_0_${today}`;
    const previous = kind === 'alternate'
      ? { type: 'COMPLETED', programInstanceId: plan.programInstanceId, sessionIndex: 0, scheduledDate: today }
      : { type: 'SKIPPED', programInstanceId: plan.programInstanceId, sessionIndex: 1, scheduledDate: today };
    const originalRef = events.doc(kind === 'alternate' ? 'old-document-id' : canonical);
    await originalRef.set(previous);
    const completionIdentity = { uid, programId: plan.programId, programInstanceId: plan.programInstanceId, sessionIndex: 0, scheduledLocalDate: today };
    expect(await hasScheduledSessionCompletion(completionIdentity)).toBe(kind === 'alternate');
    await Promise.all([finalizeWorkoutSession({ executionId: session.executionId }), finalizeWorkoutSession({ executionId: session.executionId })]);
    expect(await hasScheduledSessionCompletion(completionIdentity)).toBe(true);
    expect((await originalRef.get()).data()).toEqual(previous);
    expect((await events.where('type', '==', 'COMPLETED').get()).size).toBe(1);
    expect(await adapt()).toMatchObject({ status: 'SUCCESS' });
  });

  it('one adaptation request recovers every persisted pending completion, including a retry after transient failure', async () => {
    const originals = new Map<string, unknown>();
    for (const sessionIndex of [0, 1]) {
      const session = await startOrResumeWorkoutExecution({ uid, program: plan, sessionIndex, scheduledLocalDate: today });
      await recordSetExecution({ uid, executionId: session.executionId, exerciseIndex: 0, setIndex: 0, actualReps: 10 });
      await finishWorkoutExecution(uid, session.executionId);
      originals.set(session.executionId, (await root().collection('workoutExecutions').doc(session.executionId).get()).data());
    }
    let failed = false;
    setFinalizeWorkoutSessionTransportForTests(async data => {
      const result = await finalizeWorkoutSessionHandler({ auth: { uid }, data } as never, admin);
      if (!failed) { failed = true; throw new Error('response lost after recovery commit'); }
      return result;
    });
    expect(await adapt()).toMatchObject({ status: 'FAILED' });
    expect(await adapt()).toMatchObject({ status: 'SUCCESS' });
    for (const [id, before] of originals) expect((await root().collection('workoutExecutions').doc(id).get()).data()).toEqual(before);
    expect((await root().collection('workoutPrograms').doc(plan.programId).collection('scheduleEvents').where('type', '==', 'COMPLETED').get()).size).toBe(2);
  });

  it('insufficient historical evidence is explicit; never edits or discards the terminal execution', async () => {
    const session = await start();
    await root().collection('workoutExecutions').doc(session.executionId).update({ status: 'PARTIALLY_COMPLETED', finishedAt: Timestamp.now(), exercises: [] });
    await root().collection('workoutExecutionState').doc('current').delete();
    const before = (await root().collection('workoutExecutions').doc(session.executionId).get()).data();
    expect(await adapt()).toMatchObject({ status: 'FAILED', reasonCodes: ['WORKOUT_COMPLETION_EVIDENCE_REQUIRED'] });
    expect((await root().collection('workoutExecutions').doc(session.executionId).get()).data()).toEqual(before);
    expect((await root().collection('workoutPrograms').doc(plan.programId).collection('scheduleEvents').get()).size).toBe(0);
  });

  it('legacy grants receive a full TTL AFTER slow transactional work and a real aborted-attempt retry', async () => {
    await legacyPlan();
    let clock = Date.now();
    let attempts = 0;
    let transactions = 0;
    const original = admin.runTransaction.bind(admin);
    const stamp = vi.spyOn(Timestamp, 'now').mockImplementation(() => Timestamp.fromMillis(clock));
    const transactionSpy = vi.spyOn(admin, 'runTransaction').mockImplementation(((callback, options) => {
      const grantTransaction = ++transactions === 2;
      return original(async tx => {
      if (grantTransaction) attempts++;
      const result = await callback(tx);
      if (grantTransaction && attempts === 1) {
        await new Promise(resolveWait => setTimeout(resolveWait, 120));
        clock += 120_000; // simulated server-clock passage, not an increased TTL
        throw Object.assign(new Error('forced ABORTED after staged grant'), { code: 10 });
      }
      return result;
    }, options);
    }) as typeof admin.runTransaction);
    setWorkoutLifecycleAuthorityAuthorizerForTests(async data => {
      const result = await authorizeWorkoutLifecycleMutationHandler({ auth: { uid }, data } as never, admin);
      if (data.operation === 'ADAPT') {
        const grant = (await root().collection('workoutLifecycleAuthorityGrants').doc('current').get()).data()!;
        expect(attempts).toBe(2);
        expect(grant.issuedAt.toMillis()).toBe(clock);
        expect(grant.expiresAt.toMillis() - grant.issuedAt.toMillis()).toBe(60_000);
        expect(result.expiresAtMs).toBe(clock + 60_000);
        await expect(start()).rejects.toThrow('WORKOUT_PROGRAM_CHANGE_PENDING');
      }
      return result as unknown as WorkoutLifecycleAuthorityResult;
    });
    try { expect(await adapt()).toMatchObject({ status: 'SUCCESS' }); }
    finally { transactionSpy.mockRestore(); stamp.mockRestore(); }
    expect((await root().collection('workoutLifecycleAuthorityGrants').doc('current').get()).exists).toBe(false);
    await invariant();
  }, 30_000);

  it.each([10, 50, 100, 200, 500])('%i mixed historical executions retain exclusion under a real start/ADAPT race', async n => {
    const prototype = await start();
    await abandonWorkoutExecution(uid, prototype.executionId);
    const data = (await root().collection('workoutExecutions').doc(prototype.executionId).get()).data()!;
    const completedExercises = data.exercises.map((exercise: { sets: { status: string }[] }) => ({ ...exercise, sets: exercise.sets.map(set => ({ ...set, status: 'COMPLETED' })) }));
    const writes: { ref: FirebaseFirestore.DocumentReference; data: FirebaseFirestore.DocumentData }[] = [];
    for (let i = 0; i < n; i++) {
      const date = addDaysLocal(today, -i - 1);
      const receipt = i % 2 === 0;
      const historical = { ...data, status: 'COMPLETED', exercises: completedExercises, scheduledLocalDate: date, performedLocalDate: date,
        completion: { plannedSets: 1, completedSets: 1, percentageBasisPoints: 10000 } };
      if (!receipt) delete (historical as Record<string, unknown>).completion;
      writes.push({ ref: root().collection('workoutExecutions').doc(`long-history-${i}`), data: historical });
      writes.push({ ref: root().collection('workoutPrograms').doc(plan.programId).collection('scheduleEvents').doc(`old-long-${i}`),
        data: { type: 'COMPLETED', programInstanceId: plan.programInstanceId, sessionIndex: 0, scheduledDate: date } });
    }
    for (let i = 0; i < writes.length; i += 200) {
      const batch = admin.batch();
      for (const write of writes.slice(i, i + 200)) batch.set(write.ref, write.data);
      await batch.commit();
    }
    await Promise.allSettled([start(), adapt()]);
    await invariant();
  }, 30_000);

  it('a new V2 completion also preserves a conflicting expected ID and credits exactly one receipt', async () => {
    const session = await start();
    await recordSetExecution({ uid, executionId: session.executionId, exerciseIndex: 0, setIndex: 0, actualReps: 10 });
    const events = root().collection('workoutPrograms').doc(plan.programId).collection('scheduleEvents');
    const conflicting = { type: 'SKIPPED', programInstanceId: plan.programInstanceId, sessionIndex: 1, scheduledDate: today };
    const ref = events.doc(`${plan.programInstanceId}_completed_0_${today}`);
    await ref.set(conflicting);
    await Promise.all([finalizeWorkoutSession({ executionId: session.executionId, mode: 'EARLY' }), finalizeWorkoutSession({ executionId: session.executionId, mode: 'EARLY' })]);
    expect((await ref.get()).data()).toEqual(conflicting);
    expect((await events.where('type', '==', 'COMPLETED').get()).size).toBe(1);
    await invariant();
  }, 30_000);

  it('recovery cannot overwrite a newer selection when old execution omitted its suggestion version', async () => {
    const session = await start();
    await recordSetExecution({ uid, executionId: session.executionId, exerciseIndex: 0, setIndex: 0, actualReps: 10 });
    await finishWorkoutExecution(uid, session.executionId);
    const stateRef = root().collection('workoutPrograms').doc(plan.programId).collection('scheduleState').doc(plan.programInstanceId!);
    const selected = { programId: plan.programId, nextSessionIndex: 0, suggestedSessionIndex: 0, suggestionVersion: 7,
      lastSelectedSessionIndex: 1, cursorDate: addDaysLocal(today, -1), pendingMissDecision: null };
    await stateRef.set(selected);
    await finalizeWorkoutSession({ executionId: session.executionId });
    expect((await stateRef.get()).data()).toEqual(selected);
  });

  it('a receipt cannot terminalize a different attempt and duplicate progression evidence', async () => {
    const session = await start();
    await recordSetExecution({ uid, executionId: session.executionId, exerciseIndex: 0, setIndex: 0, actualReps: 10 });
    await finalizeWorkoutSession({ executionId: session.executionId, mode: 'EARLY' });
    const duplicate = { ...(await root().collection('workoutExecutions').doc(session.executionId).get()).data()! };
    delete duplicate.completion;
    delete duplicate.finalizationMode;
    const client = env.authenticatedContext(uid, { email: 'a1@example.com', email_verified: true }).firestore();
    await setDoc(doc(client, 'users', uid, 'workoutExecutions', 'foreign-attempt'), { ...duplicate, status: 'IN_PROGRESS', finishedAt: null,
      startedAt: serverTimestamp(), createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
    await expect(finalizeWorkoutSession({ executionId: 'foreign-attempt', mode: 'EARLY' })).rejects.toMatchObject({ message: 'historical_completion_evidence_required' });
    expect((await root().collection('workoutExecutions').doc('foreign-attempt').get()).data()?.status).toBe('IN_PROGRESS');
    expect((await root().collection('workoutPrograms').doc(plan.programId).collection('scheduleEvents').where('type', '==', 'COMPLETED').get()).size).toBe(1);
    await abandonWorkoutExecution(uid, 'foreign-attempt');
    await invariant();
  });

  it('a valid restart renews the selection hint while retaining its prescription identity', async () => {
    const first = await startOrResumeWorkoutExecution({ uid, program: plan, sessionIndex: 0, scheduledLocalDate: today, startedFromSuggestionVersion: 1 });
    await abandonWorkoutExecution(uid, first.executionId);
    const restarted = await startOrResumeWorkoutExecution({ uid, program: plan, sessionIndex: 0, scheduledLocalDate: today, startedFromSuggestionVersion: 2 });
    expect(restarted.executionId).toBe(first.executionId);
    const persisted = (await root().collection('workoutExecutions').doc(first.executionId).get()).data()!;
    expect(persisted.programInstanceId).toBe(first.programInstanceId);
    expect(persisted.startedFromSuggestionVersion).toBe(2);
  });

  it('orphan discovery never chooses a winner among multiple live executions; explicit selection preserves each one', async () => {
    const first = await start();
    const stored = (await root().collection('workoutExecutions').doc(first.executionId).get()).data()!;
    await root().collection('workoutExecutionState').doc('current').delete();
    await root().collection('workoutExecutions').doc('another-orphan').set(stored);
    const state = await resolveWorkoutSessionRecoveryState(uid);
    expect(state.status).toBe('legacy_multiple');
    if (state.status !== 'legacy_multiple') throw new Error('selection required');
    expect(state.executions.map(item => item.executionId).sort()).toEqual([first.executionId, 'another-orphan'].sort());
    expect(await resolveWorkoutSessionRecoveryState(uid, first.executionId)).toMatchObject({ status: 'pending', untracked: true, execution: { executionId: first.executionId } });
    expect((await root().collection('workoutExecutionState').doc('current').get()).exists).toBe(false);
    expect((await root().collection('workoutExecutions').doc(first.executionId).get()).data()).toEqual(stored);
    expect((await root().collection('workoutExecutions').doc('another-orphan').get()).data()).toEqual(stored);
    expect(await adapt()).toMatchObject({ status: 'FAILED', reasonCodes: ['WORKOUT_REPLACEMENT_BLOCKED_BY_ACTIVE_EXECUTION'] });
    await abandonWorkoutExecution(uid, 'another-orphan');
    expect(await resolveWorkoutSessionRecoveryState(uid)).toMatchObject({ status: 'pending', execution: { executionId: first.executionId } });
  });

});
