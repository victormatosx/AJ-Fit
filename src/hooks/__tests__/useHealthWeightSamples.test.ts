import { useHealthWeightSamples } from '../useHealthWeightSamples';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HealthWeightSampleDoc } from '../../types/healthWeightSync';

// Dependency-aware hook harness: no native rendering or timing assertions.
type Slot = { value?: unknown; deps?: unknown[]; cleanup?: () => void; effect?: () => void | (() => void) };
const h = vi.hoisted(() => ({ slots: [] as Slot[], cursor: 0, dirty: false, effects: [] as (() => void)[],
  read: vi.fn(), listeners: new Map<string, () => Promise<void>>() }));
const changed = (a: unknown[] | undefined, b: unknown[]) => !a || a.length !== b.length || a.some((value, i) => !Object.is(value, b[i]));
vi.mock('react', () => ({
  useState: (initial: unknown) => {
    const index = h.cursor++;
    const slot = h.slots[index] ??= { value: typeof initial === 'function' ? initial() : initial };
    return [slot.value, (next: unknown) => {
      const value = typeof next === 'function' ? next(slot.value) : next;
      if (!Object.is(value, slot.value)) { slot.value = value; h.dirty = true; }
    }];
  },
  useRef: (value: unknown) => { const index = h.cursor++; return (h.slots[index] ??= { value: { current: value } }).value; },
  useCallback: (callback: unknown, deps: unknown[]) => {
    const index = h.cursor++; const slot = h.slots[index] ??= {};
    if (changed(slot.deps, deps)) { slot.value = callback; slot.deps = deps; }
    return slot.value;
  },
  useEffect: (effect: () => void | (() => void), deps: unknown[]) => {
    const index = h.cursor++; const slot = h.slots[index] ??= {};
    if (changed(slot.deps, deps)) {
      slot.deps = deps; slot.effect = effect;
      h.effects.push(() => { slot.cleanup?.(); slot.cleanup = effect() || undefined; });
    }
  },
}));
vi.mock('../../services/healthWeightSamples', () => ({ listHealthWeightSamples: h.read }));
vi.mock('../healthWeightRefreshBus', () => ({
  subscribeToHealthWeightRefresh: (uid: string, listener: () => Promise<void>) => {
    h.listeners.set(uid, listener); return () => { h.listeners.delete(uid); };
  },
}));

function deferred() {
  let resolve!: (samples: HealthWeightSampleDoc[]) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<HealthWeightSampleDoc[]>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const sample = (id: string) => ({ sampleId: id }) as unknown as HealthWeightSampleDoc;
function HookPass(uid: string | null) { return useHealthWeightSamples(uid); }
function RenderHarness(uid: string | null, runEffects = true) {
  let result: ReturnType<typeof useHealthWeightSamples>;
  let turns = 0;
  do {
    if (++turns > 20) throw new Error('Hook render loop');
    h.dirty = false; h.cursor = 0;
    result = HookPass(uid);
    if (runEffects) { const effects = h.effects.splice(0); effects.forEach(effect => effect()); }
  } while (h.dirty);
  return result;
}
beforeEach(() => { h.slots = []; h.cursor = 0; h.dirty = false; h.effects = []; h.read.mockReset(); h.listeners.clear(); });
afterEach(() => { h.slots.forEach(slot => slot.cleanup?.()); });

describe('imported weight loading and identity boundaries', () => {
  it('shares overlapping mount/focus reads and does not fetch again after first resolution', async () => {
    const read = deferred(); h.read.mockReturnValue(read.promise);
    const initial = RenderHarness('A'); const refresh = initial.refresh;
    const joined = initial.refresh();
    expect(h.read).toHaveBeenCalledTimes(1);
    read.resolve([sample('first')]); await joined;
    const ready = RenderHarness('A');
    expect(ready.refresh).toBe(refresh); expect(ready.loading).toBe(false);
    expect(h.read).toHaveBeenCalledTimes(1); expect(ready.samples).toHaveLength(1);
  });
  it('keeps resolved samples visible during background refresh and a refresh failure', async () => {
    h.read.mockResolvedValueOnce([sample('valid')]); let state = RenderHarness('A'); await state.refresh(); state = RenderHarness('A');
    const refresh = deferred(); h.read.mockReturnValueOnce(refresh.promise);
    const task = state.refresh(); state = RenderHarness('A');
    expect(state.loading).toBe(false); expect(state.samples).toEqual([sample('valid')]);
    refresh.reject(new Error('offline')); await task; state = RenderHarness('A');
    expect(state.samples).toEqual([sample('valid')]); expect(state.error?.message).toBe('offline');
  });
  it('masks old samples before account-change effects and rejects a late previous-user result', async () => {
    const a = deferred(); const b = deferred(); h.read.mockReturnValueOnce(a.promise).mockReturnValueOnce(b.promise);
    const first = RenderHarness('A');
    const stateB = RenderHarness('B', false);
    expect(stateB.samples).toEqual([]); expect(stateB.loading).toBe(true);
    a.resolve([sample('A')]); await first.refresh();
    let next = RenderHarness('B'); expect(next.samples).toEqual([]);
    b.resolve([sample('B')]); await next.refresh(); next = RenderHarness('B');
    expect(next.samples).toEqual([sample('B')]);
  });
  it('does not lose an update notification arriving while an older query is pending', async () => {
    const older = deferred(); const newer = deferred(); h.read.mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise);
    const initial = RenderHarness('A'); const oldTask = initial.refresh();
    const freshTask = h.listeners.get('A')!(); expect(h.read).toHaveBeenCalledTimes(2);
    newer.resolve([sample('new')]); await freshTask;
    older.resolve([sample('old')]); await oldTask;
    expect(RenderHarness('A').samples).toEqual([sample('new')]);
  });
  it('does not leave Strict Mode effect replay waiting on an invalidated promise', async () => {
    const cancelled = deferred(); const current = deferred(); h.read.mockReturnValueOnce(cancelled.promise).mockReturnValueOnce(current.promise);
    RenderHarness('A');
    h.slots.forEach(slot => { if (slot.effect) { slot.cleanup?.(); slot.cleanup = slot.effect() || undefined; } });
    current.resolve([sample('current')]); await RenderHarness('A').refresh();
    cancelled.resolve([sample('cancelled')]); await cancelled.promise; await Promise.resolve();
    const ready = RenderHarness('A'); expect(ready.loading).toBe(false); expect(ready.samples).toEqual([sample('current')]);
  });
});
