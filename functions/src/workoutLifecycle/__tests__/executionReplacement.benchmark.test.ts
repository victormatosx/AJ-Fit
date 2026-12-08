import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore, Timestamp, type Transaction } from 'firebase-admin/firestore';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readExecutionReplacementGuard } from '../executionReplacement';
import { readOriginalExecutionReplacementGuard } from './executionReplacement.before.fixture';

const enabled = process.env.EXECUTION_REPLACEMENT_BENCHMARK === '1';
describe.skipIf(!enabled)('A1 real-emulator guard before/after measurements', () => {
  const app = initializeApp({ projectId: 'ajfit-a1-benchmark' }, 'a1-benchmark');
  const db = getFirestore(app);
  beforeAll(() => { if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error('Local emulator required'); });
  afterAll(() => deleteApp(app));
  it('10/50/100/200/500 canonical, legacy and mixed executions; real reads, projection and retry', async () => {
    const measurements: Record<string, string | number>[] = [];
    for (const n of [10, 50, 100, 200, 500]) for (const profile of ['canonical', 'legacy', 'mixed']) {
      const root = db.collection('users').doc(`bench-${n}-${profile}`);
      await root.set({ measurement: 0 });
      const writes: { ref: FirebaseFirestore.DocumentReference; data: FirebaseFirestore.DocumentData }[] = [];
      for (let i = 0; i < n; i++) {
        const date = new Date(Date.UTC(2025, 0, i + 1)).toISOString().slice(0, 10);
        const abandoned = profile === 'mixed' && i % 4 === 0;
        const receipt = profile === 'canonical' || (profile === 'mixed' && i % 4 === 1);
        writes.push({ ref: root.collection('workoutExecutions').doc(`execution-${i}`), data: {
          programId: 'program', programInstanceId: 'instance', sessionIndex: 0, scheduledLocalDate: date,
          status: abandoned ? 'ABANDONED' : 'COMPLETED', startedAt: Timestamp.now(), finishedAt: Timestamp.now(),
          exercises: Array.from({ length: 8 }, (_, exerciseIndex) => ({ exerciseIndex, exerciseId: `exercise-${exerciseIndex}`,
            sets: Array.from({ length: 3 }, (_, setIndex) => ({ setIndex, status: 'COMPLETED', weightKg: 20, actualReps: 10 })) })),
          ...(receipt && !abandoned ? { completion: { plannedSets: 24, completedSets: 24, percentageBasisPoints: 10000 } } : {}),
        } });
        if (!abandoned) writes.push({ ref: root.collection('workoutPrograms').doc('program').collection('scheduleEvents')
          .doc(profile === 'legacy' || i % 4 === 3 ? `old-${i}` : `instance_completed_0_${date}`),
        data: { type: 'COMPLETED', programInstanceId: 'instance', sessionIndex: 0, scheduledDate: date } });
      }
      for (let i = 0; i < writes.length; i += 200) {
        const batch = db.batch();
        for (const write of writes.slice(i, i + 200)) batch.set(write.ref, write.data);
        await batch.commit();
      }
      for (const [version, guard] of [['before', readOriginalExecutionReplacementGuard], ['after', readExecutionReplacementGuard]] as const) {
        for (let sample = 0; sample < 3; sample++) {
          const metrics = { readCalls: 0, returnedDocuments: 0, readEstimate: 0, jsonBytes: 0, attempts: 0 };
          const record = (result: any) => {
            const docs = Array.isArray(result) ? result : Array.isArray(result.docs) ? result.docs : [result];
            metrics.readEstimate += Math.max(docs.length, 1);
            for (const doc of docs) if (doc.exists) {
              metrics.returnedDocuments++;
              metrics.jsonBytes += Buffer.byteLength(JSON.stringify(doc.data()));
            }
          };
          const started = performance.now();
          await db.runTransaction(async real => {
            metrics.attempts++;
            const tx = new Proxy(real, { get(target, name) {
              if (name === 'get' || name === 'getAll') return async (...args: any[]) => {
                metrics.readCalls++;
                const result = await (target[name] as Function).apply(target, args);
                record(result);
                return result;
              };
              const value = Reflect.get(target, name);
              return typeof value === 'function' ? value.bind(target) : value;
            } }) as Transaction;
            const outcome = await guard(tx, root, 'instance');
            expect(outcome.staleMutex).toBeNull();
            // A retriable failure AFTER real reads proves the full read set is
            // repeated; no synthetic transaction implementation is used.
            if (sample === 2 && metrics.attempts === 1) throw Object.assign(new Error('benchmark forced contention retry'), { code: 10 });
            real.update(root, { measurement: sample });
          });
          measurements.push({ n, profile, version, sample, ms: performance.now() - started, ...metrics });
          expect(metrics.attempts).toBe(sample === 2 ? 2 : 1);
        }
      }
    }
    writeFileSync(process.env.A1_BENCHMARK_OUTPUT ?? join(tmpdir(), 'ajfit-a1-benchmark.json'), JSON.stringify({ node: process.version, measurements }, null, 2));
  }, 240_000);
});
