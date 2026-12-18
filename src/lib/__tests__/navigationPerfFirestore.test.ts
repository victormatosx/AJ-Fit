import { afterEach, describe, expect, it, vi } from 'vitest';
import type { onSnapshot } from 'firebase/firestore';

afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); });

async function setup(enabled: boolean) {
  vi.resetModules(); vi.stubEnv('EXPO_PUBLIC_NAV_PERF', enabled ? '1' : '0');
  const { navigationPerf } = await import('../navigationPerf');
  const helpers = await import('../navigationPerfFirestore');
  navigationPerf.start({ scenario: 'warm', platform: 'ios', build: 'release' });
  return { navigationPerf, ...helpers };
}

describe('transparent Firestore observers', () => {
  it('returns the exact original SDK functions with the build gate off', async () => {
    const { instrumentFirestoreRead, instrumentFirestoreSnapshot } = await setup(false);
    const read = vi.fn(async () => 1); const listen = vi.fn() as unknown as typeof onSnapshot;
    expect(instrumentFirestoreRead('assessments', undefined, read)).toBe(read);
    expect(instrumentFirestoreSnapshot('nutrition-plans', 'nutrition', listen)).toBe(listen);
  });
  it('dispatches a read once, forwards arguments/results, and does not retain payloads', async () => {
    const { instrumentFirestoreRead, navigationPerf } = await setup(true);
    const ref = { privatePath: 'users/PRIVATE-UID' }; const result = { secret: 'private-data' };
    const sdk = vi.fn(async (_ref: typeof ref) => result);
    expect(await instrumentFirestoreRead('assessments', undefined, sdk)(ref)).toBe(result);
    expect(sdk).toHaveBeenCalledExactlyOnceWith(ref);
    expect(navigationPerf.snapshot().events.filter(e => e.kind === 'query_result')).toHaveLength(1);
    expect(JSON.stringify(navigationPerf.snapshot())).not.toMatch(/PRIVATE-UID|private-data|privatePath/);
  });
  it('preserves rejection identity and does not retry', async () => {
    const { instrumentFirestoreRead, navigationPerf } = await setup(true);
    const error = new Error('sensitive'); const sdk = vi.fn(async () => { throw error; });
    await expect(instrumentFirestoreRead('assessments', undefined, sdk)()).rejects.toBe(error);
    expect(sdk).toHaveBeenCalledTimes(1);
    expect(navigationPerf.snapshot().events.filter(e => e.kind === 'query_error')).toHaveLength(1);
    expect(JSON.stringify(navigationPerf.snapshot())).not.toContain('sensitive');
  });
  it('forwards subscription options and callbacks and invokes only the caller unsubscribe', async () => {
    const { instrumentFirestoreSnapshot, navigationPerf } = await setup(true);
    const stop = vi.fn(); let args: unknown[] = [];
    const sdk = vi.fn((...input: unknown[]) => { args = input; return stop; }) as unknown as typeof onSnapshot;
    const instrumented = instrumentFirestoreSnapshot('nutrition-plans', 'nutrition', sdk);
    const invoke = instrumented as unknown as (...values: unknown[]) => () => void;
    const query = {}; const options = { includeMetadataChanges: true }; const next = vi.fn(); const error = vi.fn();
    const unsubscribe = invoke(query, options, next, error);
    expect(args[0]).toBe(query); expect(args[1]).toBe(options); expect(stop).not.toHaveBeenCalled();
    const value = { privateData: true }; (args[2] as (v: unknown) => void)(value);
    expect(next).toHaveBeenCalledExactlyOnceWith(value);
    unsubscribe(); expect(stop).toHaveBeenCalledTimes(1);
    expect(navigationPerf.snapshot().events.map(e => e.kind)).toContain('callback_end');
  });
  it('preserves observer method receivers and synchronous SDK exceptions', async () => {
    const { instrumentFirestoreSnapshot } = await setup(true);
    const observer = { value: 0, next() { this.value++; } };
    let received: typeof observer | undefined;
    const sdk = ((...args: unknown[]) => { received = args[1] as typeof observer; return () => {}; }) as typeof onSnapshot;
    (instrumentFirestoreSnapshot('nutrition-plans', 'nutrition', sdk) as unknown as (...args: unknown[]) => unknown)({}, observer);
    received?.next(); expect(observer.value).toBe(1);
    const error = new Error('sdk');
    const throwing = (() => { throw error; }) as typeof onSnapshot;
    expect(() => (instrumentFirestoreSnapshot('nutrition-plans', 'nutrition', throwing) as unknown as (...args: unknown[]) => unknown)({}, observer)).toThrow(error);
  });
});
