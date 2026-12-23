import { describe, expect, it, vi } from 'vitest';
import { cancellableSubscribe } from '../cancellableSubscribe';

describe('cancellableSubscribe', () => {
  it('delivers onData/onError normally while not cancelled', () => {
    let capturedOnData!: (d: string) => void;
    const subscribe = (onData: (d: string) => void) => { capturedOnData = onData; return vi.fn(); };
    const onData = vi.fn();
    cancellableSubscribe(subscribe, onData, vi.fn());
    capturedOnData('hello');
    expect(onData).toHaveBeenCalledWith('hello');
  });

  it('ignores a late onData callback that fires after this invocation\'s cleanup has run', () => {
    let capturedOnData!: (d: string) => void;
    const unsubscribe = vi.fn();
    const subscribe = (onData: (d: string) => void) => { capturedOnData = onData; return unsubscribe; };
    const onData = vi.fn();
    const cleanup = cancellableSubscribe(subscribe, onData, vi.fn());
    cleanup();
    expect(unsubscribe).toHaveBeenCalledOnce();
    // Simulates Firestore's internal async queue letting one more
    // callback through even though `unsubscribe()` has already been called.
    capturedOnData('late data');
    expect(onData).not.toHaveBeenCalled();
  });

  it('ignores a late onError callback the same way', () => {
    let capturedOnError!: (e: unknown) => void;
    const subscribe = (_onData: (d: string) => void, onError: (e: unknown) => void) => { capturedOnError = onError; return vi.fn(); };
    const onError = vi.fn();
    const cleanup = cancellableSubscribe(subscribe, vi.fn(), onError);
    cleanup();
    capturedOnError(new Error('late'));
    expect(onError).not.toHaveBeenCalled();
  });

  it('a double cleanup call is safe (idempotent) — calling unsubscribe twice does not throw and does not re-enable callbacks', () => {
    let capturedOnData!: (d: string) => void;
    const subscribe = (onData: (d: string) => void) => { capturedOnData = onData; return vi.fn(); };
    const onData = vi.fn();
    const cleanup = cancellableSubscribe(subscribe, onData, vi.fn());
    cleanup();
    expect(() => cleanup()).not.toThrow();
    capturedOnData('still late');
    expect(onData).not.toHaveBeenCalled();
  });

  describe('A -> B -> A sequence with a repeating derived key (the real bug this closes)', () => {
    it('a late callback from the FIRST "A" invocation is rejected even though the THIRD invocation shares the exact same identity key', () => {
      // Simulates NutritionShell's effect for a date that goes A -> B -> A
      // (e.g. the diary modal's prev/next buttons), where each invocation
      // derives the SAME string key for "A" (`${uid}:${date}`) — nothing
      // about the key itself can distinguish invocation #1 from #3.
      const KEY_A = 'user-1:2026-10-10';
      const KEY_B = 'user-1:2026-10-11';
      const captured: { key: string; onData: (d: string) => void }[] = [];
      function subscribeForKey(key: string) {
        return (onData: (d: string) => void) => {
          captured.push({ key, onData });
          return vi.fn();
        };
      }

      let current = '';
      const onData = (key: string) => (data: string) => { current = `${key}:${data}`; };

      // Invocation #1 — "A"
      const cleanup1 = cancellableSubscribe(subscribeForKey(KEY_A), onData(KEY_A), vi.fn());
      // Invocation #2 — "B" (effect cleanup for #1 runs first, as React guarantees)
      cleanup1();
      const cleanup2 = cancellableSubscribe(subscribeForKey(KEY_B), onData(KEY_B), vi.fn());
      // Invocation #3 — back to "A" (same derived key as #1, but a DISTINCT invocation)
      cleanup2();
      cancellableSubscribe(subscribeForKey(KEY_A), onData(KEY_A), vi.fn());

      // The current, correct subscription (#3) delivers real data.
      const thirdInvocation = captured[2]!;
      thirdInvocation.onData('fresh-A-data');
      expect(current).toBe(`${KEY_A}:fresh-A-data`);

      // Invocation #1's callback — still in-flight somewhere, e.g. queued
      // by Firestore's internal async dispatch before its `unsubscribe()`
      // took effect — fires LATE, after #3 already delivered fresh data.
      const firstInvocation = captured[0]!;
      firstInvocation.onData('stale-A-data');

      // Without the per-invocation `cancelled` guard, this would overwrite
      // `current` with stale data from the superseded first subscription,
      // even though its derived key is identical to the current one's.
      expect(current).toBe(`${KEY_A}:fresh-A-data`);
    });
  });
});
