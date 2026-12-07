import { appendFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import type { Firestore } from 'firebase-admin/firestore';
import { vi } from 'vitest';

// Scoped to contended integration scenarios, not a suite-wide timeout.
// Earlier emulator probes reached 10.89s for two calls; 30s leaves room for
// ten real contenders, SDK backoff, and the durable-invariant reads.
export const CONCURRENT_EMULATOR_TIMEOUT_MS = 30_000;
const activeBatches = new Set<Promise<unknown>>();

/** afterEach safety: Vitest timeouts do not cancel live SDK operations. */
export async function drainConcurrentTransactions(): Promise<void> {
  while (activeBatches.size) await Promise.allSettled([...activeBatches]);
}

/** Gate BEFORE starting the first SDK transaction of every operation. A
 * barrier after tx.get() would deadlock pessimistic Firestore read locks.
 * Never replaces the SDK, disables backoff, or changes retry limits. */
export async function concurrentTransactions<T>(
  database: Firestore,
  operations: readonly (() => Promise<T>)[],
  options: { label: string; abortFirstAttempt?: boolean },
) {
  const started = performance.now();
  let release!: () => void;
  let cancel!: (error: Error) => void;
  const gate = new Promise<void>((resolve, reject) => { release = resolve; cancel = reject; });
  void gate.catch(() => undefined); // participants still receive the rejection
  let entered = 0;
  let opened = false;
  let active = 0;
  let maxActive = 0;
  const attempts: number[] = [];
  const durations: number[] = [];
  const attemptErrors: { transaction: number; attempt: number; code: unknown }[] = [];
  const operationMs: number[] = [];
  const inFlight = new Set<Promise<unknown>>();
  const original = database.runTransaction.bind(database);
  const instrumented: typeof database.runTransaction = async (update, transactionOptions) => {
    const index = attempts.length;
    attempts.push(0);
    if (entered < operations.length) {
      entered += 1;
      if (entered === operations.length) { opened = true; release(); }
      await gate;
    }
    const transactionStarted = performance.now();
    active += 1;
    maxActive = Math.max(maxActive, active);
    const task = original(async transaction => {
      attempts[index] += 1;
      try {
        const result = await update(transaction);
        if (options.abortFirstAttempt && index === 0 && attempts[index] === 1) {
          // Real SDK rollback/backoff after writes were scheduled, before commit.
          throw Object.assign(new Error('CONTROLLED_EMULATOR_ABORT'), { code: 10 });
        }
        return result;
      } catch (error) {
        const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : null;
        attemptErrors.push({ transaction: index, attempt: attempts[index], code });
        throw error;
      }
    }, transactionOptions);
    inFlight.add(task);
    try { return await task; }
    finally {
      inFlight.delete(task);
      active -= 1;
      durations[index] = performance.now() - transactionStarted;
    }
  };
  const spy = vi.spyOn(database, 'runTransaction').mockImplementation(instrumented);
  const batch = Promise.allSettled(operations.map(async (operation, index) => {
    const operationStarted = performance.now();
    try { return await operation(); }
    finally {
      operationMs[index] = performance.now() - operationStarted;
      if (!opened) cancel(new Error('CONCURRENCY_PREFLIGHT_DID_NOT_REACH_TRANSACTION'));
    }
  }));
  activeBatches.add(batch);
  try {
    const outcomes = await batch;
    const metrics = {
      label: options.label, participants: operations.length, entered, maxActive,
      elapsedMs: performance.now() - started, attempts, transactionMs: durations,
      operationMs, attemptErrors,
      abortedForTest: options.abortFirstAttempt === true,
      rejected: outcomes.filter(result => result.status === 'rejected').length,
    };
    if (process.env.AJFIT_CONCURRENCY_METRICS_FILE) {
      appendFileSync(process.env.AJFIT_CONCURRENCY_METRICS_FILE, `${JSON.stringify(metrics)}\n`);
    }
    return { outcomes, metrics };
  } finally {
    // Drain real SDK work even if a participant fails: no late commit may
    // run against the next test's fixture or after mock restoration.
    await Promise.allSettled([...inFlight]);
    spy.mockRestore();
    activeBatches.delete(batch);
  }
}

export function concurrentValues<T>(outcomes: readonly PromiseSettledResult<T>[]): T[] {
  const failures = outcomes.filter(result => result.status === 'rejected');
  if (failures.length) throw new AggregateError(failures.map(result => result.reason), 'CONCURRENT_OPERATIONS_FAILED');
  return outcomes.map(result => (result as PromiseFulfilledResult<T>).value);
}
