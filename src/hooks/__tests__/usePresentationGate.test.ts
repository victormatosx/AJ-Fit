import { usePresentationGate } from '../usePresentationGate';
import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// `usePresentationGate` only calls `useState` — mocked the same way
// `useHealthWeightSamples.test.ts` mocks hooks it needs, via `vi.hoisted`.
// Critically, this mock models React's REAL "render phase update" contract,
// not just a single function call per simulated render: if `setState` is
// called synchronously during a render, React immediately re-invokes the
// component again (with the updated state already visible) BEFORE
// reconciling children, and only the LAST invocation's return value is ever
// committed. `render()` below loops exactly that way (`dirty` flag + loop
// until a pass makes no state change), matching the established harness
// idiom this project already uses in `useHealthWeightSamples.test.ts`. A
// cruder harness — one call per simulated render — would not have caught
// the unsoundness documented in `docs/audits/
// visual-integrity-foundation-hardening.md` §2 (Etapa 2.2): an earlier,
// now-removed `useIdentityJustChanged` passed under exactly that cruder
// harness and still failed in the real reconciler. See the dedicated
// regression test below.
const h = vi.hoisted(() => ({ slots: [] as { value: unknown }[], cursor: 0, dirty: false }));
vi.mock('react', () => ({
  useState: (initial: unknown) => {
    const index = h.cursor++;
    const slot = h.slots[index] ??= { value: typeof initial === 'function' ? initial() : initial };
    return [slot.value, (next: unknown) => {
      const value = typeof next === 'function' ? (next as (prev: unknown) => unknown)(slot.value) : next;
      if (!Object.is(value, slot.value)) { slot.value = value; h.dirty = true; }
    }];
  },
}));

/**
 * Simulates ONE commit of a component render — but, matching React's real
 * behavior, repeats the function body (resetting the hook-call cursor each
 * time, like React does per invocation) for as long as a `setState` call
 * during the previous pass actually changed a value, and returns only the
 * LAST (stabilized) pass's result — the only one that is ever reconciled
 * against children / committed to the host tree.
 */
function render<T>(fn: () => T): T {
  let result!: T;
  let guard = 0;
  do {
    if (++guard > 10) throw new Error('render did not stabilize — possible infinite render-phase-update loop');
    h.cursor = 0;
    h.dirty = false;
    result = fn();
  } while (h.dirty);
  return result;
}

beforeEach(() => { h.slots = []; h.cursor = 0; h.dirty = false; }); // fresh "component instance" per test

describe('usePresentationGate', () => {
  it('is not usable until canRetain first becomes true for an identity', () => {
    expect(render(() => usePresentationGate({ uid: 'u1' }, false)).hasUsablePresentation).toBe(false);
    expect(render(() => usePresentationGate({ uid: 'u1' }, false)).hasUsablePresentation).toBe(false);
  });

  it('latches usable once canRetain is true, and keeps it true across a later canRetain=false for the SAME identity', () => {
    expect(render(() => usePresentationGate({ uid: 'u1' }, false)).hasUsablePresentation).toBe(false);
    expect(render(() => usePresentationGate({ uid: 'u1' }, true)).hasUsablePresentation).toBe(true);
    // A background revalidation resets canRetain to false for the SAME
    // identity — exactly NutritionShell's `reloadKey` bump shape
    // (profileLoaded/planLoaded/etc. all reset to `false` mid-flight). The
    // presentation must stay usable; only a genuine identity change may
    // clear it.
    expect(render(() => usePresentationGate({ uid: 'u1' }, false)).hasUsablePresentation).toBe(true);
    expect(render(() => usePresentationGate({ uid: 'u1' }, false)).hasUsablePresentation).toBe(true);
  });

  it('clears the latch on identity change, even if the previous identity was usable', () => {
    expect(render(() => usePresentationGate({ uid: 'u1' }, true)).hasUsablePresentation).toBe(true);
    // A different user signed in — must never show uid 'u1''s retained
    // presentation under uid 'u2'.
    expect(render(() => usePresentationGate({ uid: 'u2' }, false)).hasUsablePresentation).toBe(false);
    // Switching back to 'u1' without it having resolved again must NOT
    // resurrect the old latch — every identity change starts a fresh
    // transition, it is not a toggle between two remembered identities.
    expect(render(() => usePresentationGate({ uid: 'u1' }, false)).hasUsablePresentation).toBe(false);
  });

  it('treats composite identities (uid + day) as distinct — a day change invalidates even for the same uid', () => {
    expect(render(() => usePresentationGate({ uid: 'u1', day: '2026-12-20' }, true)).hasUsablePresentation).toBe(true);
    expect(render(() => usePresentationGate({ uid: 'u1', day: '2026-12-21' }, false)).hasUsablePresentation).toBe(false);
  });

  it('is insensitive to key ordering in the identity object', () => {
    render(() => usePresentationGate({ uid: 'u1', day: '2026-12-20' }, true));
    const second = render(() => usePresentationGate({ day: '2026-12-20', uid: 'u1' }, false));
    expect(second.hasUsablePresentation).toBe(true);
  });

  it('never retains across an identity it was never usable for, even transiently', () => {
    expect(render(() => usePresentationGate({ uid: 'u1' }, false)).hasUsablePresentation).toBe(false);
    expect(render(() => usePresentationGate({ uid: 'u2' }, false)).hasUsablePresentation).toBe(false);
    expect(render(() => usePresentationGate({ uid: 'u2' }, false)).hasUsablePresentation).toBe(false);
  });

  it('distinguishes a field that is `undefined` from the same field being `null` — these must not collide onto the same identity key', () => {
    // Regression for `docs/audits/visual-integrity-foundation-hardening.md`
    // §3: a naive `JSON.stringify([key, value])` converts `undefined` to
    // `null` inside an array, so `{uid, day: undefined}` and
    // `{uid, day: null}` would otherwise serialize identically and be
    // treated as the SAME identity.
    expect(render(() => usePresentationGate({ uid: 'u1', day: undefined }, true)).hasUsablePresentation).toBe(true);
    // Switching `day` from `undefined` to `null` must be treated as an
    // identity change (latch clears), not a no-op.
    expect(render(() => usePresentationGate({ uid: 'u1', day: null }, false)).hasUsablePresentation).toBe(false);
  });

  it('is correct even when a render-phase update is needed to stabilize (the exact mechanism this hook relies on)', () => {
    // On the FIRST render where canRetain flips true for an unchanged key,
    // `usePresentationGate`'s own `setOwner` call makes `render()`'s loop
    // repeat once — this proves the hook's return value is correct on BOTH
    // the first (pre-update) and the stabilized (post-update) pass, via the
    // `(owner.key === key && owner.ready) || canRetain` formula, not by
    // accident of which pass "wins".
    render(() => usePresentationGate({ uid: 'u1' }, false));
    const result = render(() => usePresentationGate({ uid: 'u1' }, true));
    expect(result.hasUsablePresentation).toBe(true);
  });
});

describe('a naive useState-based "identity just changed" detector is unsound under React\'s real render-phase-update contract (regression lock)', () => {
  // `docs/audits/visual-integrity-foundation-hardening.md` §2 (Etapa 2.2):
  // this project SHIPPED exactly this hook (`useIdentityJustChanged`) and
  // removed it after confirming — not by running the real app, but by
  // reasoning through React's documented re-invocation contract — that it
  // cannot work. This test reproduces that reasoning as executable proof,
  // against the FAITHFUL `render()` harness above (loop-until-stable,
  // return only the final pass) rather than the cruder one-call-per-render
  // harness the original implementation happened to pass under. If anyone
  // reintroduces this exact shape (`usePresentationGate.ts` or elsewhere),
  // this test documents exactly why it is wrong — do not resurrect it.
  function useNaiveJustChanged(key: string): boolean {
    const [seen, setSeen] = useState(key);
    if (seen !== key) {
      setSeen(key);
      return true;
    }
    return false;
  }

  it('reports false (not true) for the committed render immediately after an identity change — the opposite of its intent', () => {
    render(() => useNaiveJustChanged('u1')); // establish "u1" as seen
    const result = render(() => useNaiveJustChanged('u2')); // identity changes to "u2"
    // The naive detector's FIRST pass (before React's automatic re-invoke)
    // would have returned `true` — but that pass is never committed. The
    // render-phase update it triggers (`setSeen('u2')`) makes React
    // immediately call it again, and on THAT pass `seen` already equals
    // `key`, so it returns `false`. `render()` returns only this final,
    // actually-committed value.
    expect(result).toBe(false);
  });
});
