import { subscribeToDiaryDay } from '../nutritionDiary';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../lib/firebase', () => ({ db: {} }));

type SnapshotCallback = (snapshot: unknown) => void;
type Registration = { cb: SnapshotCallback; errCb?: (error: unknown) => void };
const registry = new Map<string, Registration[]>();

function pathOf(args: unknown[]): string {
  let path = '';
  for (const arg of args) {
    if (typeof arg === 'string') path = path ? `${path}/${arg}` : arg;
    else if (arg && typeof arg === 'object' && 'path' in (arg as { path?: unknown })) {
      const segment = (arg as { path: string }).path;
      path = path ? `${path}/${segment}` : segment;
    }
  }
  return path;
}

function fireSnapshot(path: string, snapshot: unknown) {
  const registrations = registry.get(path);
  if (!registrations || registrations.length === 0) throw new Error(`no onSnapshot registered for ${path}`);
  registrations.forEach((registration) => registration.cb(snapshot));
}

vi.mock('firebase/firestore', () => ({
  doc: (...args: unknown[]) => ({ path: pathOf(args) }),
  collection: (...args: unknown[]) => ({ path: pathOf(args) }),
  // Etapa 7 — real calls now optionally pass `{ includeMetadataChanges: true }` as a 2nd positional arg before the callbacks; this fake accepts both the 3-arg and 4-arg forms, same as the real SDK.
  onSnapshot: (ref: { path: string }, ...rest: unknown[]) => {
    const [cb, errCb] = typeof rest[0] === 'function'
      ? [rest[0] as SnapshotCallback, rest[1] as ((error: unknown) => void) | undefined]
      : [rest[1] as SnapshotCallback, rest[2] as ((error: unknown) => void) | undefined];
    const list = registry.get(ref.path) ?? [];
    list.push({ cb, errCb });
    registry.set(ref.path, list);
    return () => {
      const current = registry.get(ref.path);
      if (current) registry.set(ref.path, current.filter((entry) => entry.cb !== cb));
    };
  },
  getDoc: vi.fn(), getDocFromServer: vi.fn(), getDocs: vi.fn(async () => ({ docs: [] })),
  documentId: () => 'documentId', endAt: () => undefined, orderBy: () => undefined,
  query: (...args: unknown[]) => args[0], startAt: () => undefined,
  runTransaction: vi.fn(), serverTimestamp: () => ({}), Timestamp: { now: () => ({}) },
}));

const DAY_PATH = 'users/u1/nutritionDailyLogs/2026-12-21';
const MEALS_PATH = `${DAY_PATH}/meals`;
const BREAKFAST_ITEMS_PATH = `${MEALS_PATH}/breakfast/items`;

// Etapa 7 — every real Firestore snapshot always carries `.metadata`; these
// fixtures default to "authoritative" (not cache-sourced, no pending
// writes) unless a test overrides it, matching the realistic-SDK-shape
// intent this file's own doc comment already states.
const AUTHORITATIVE_METADATA = { fromCache: false, hasPendingWrites: false };
const emptyMealsSnapshot = { docs: [], metadata: AUTHORITATIVE_METADATA };
const breakfastMealSnapshot = {
  docs: [{ id: 'breakfast', data: () => ({ totals: { kcal: 500, proteinG: 30, carbsG: 50, fatG: 10, fiberG: 5 }, followedRecommendedOptionId: null }) }],
  metadata: AUTHORITATIVE_METADATA,
};
const breakfastItemsSnapshot = {
  docs: [{ data: () => ({
    id: 'i1', foodId: 'f1', grams: 100, source: 'catalog_food',
    snapshot: { name: 'Ovo', kcal: 150, proteinG: 12, carbsG: 1, fatG: 10 },
    snapshotPer100g: { kcal: 150, proteinG: 12, carbsG: 1, fatG: 10 },
    loggedAt: {},
  }) }],
  metadata: AUTHORITATIVE_METADATA,
};
const existingDaySnapshot = { exists: () => true, data: () => ({ localDate: '2026-12-21', timezone: 'UTC', totals: { kcal: 500, proteinG: 30, carbsG: 50, fatG: 10, fiberG: 5 }, loggedItemCount: 1, createdAt: {}, updatedAt: {} }), metadata: AUTHORITATIVE_METADATA };
const missingDaySnapshot = { exists: () => false, data: () => undefined, metadata: AUTHORITATIVE_METADATA };

/** Every test must fire BOTH the day-doc and meals-collection snapshots before asserting a resolved `onDay` call — real Firestore always delivers an initial snapshot for a listener, even an empty collection, so a test that only fires one of the two is not modeling reality. */
describe('subscribeToDiaryDay — day-doc/meals-listener ordering', () => {
  beforeEach(() => { registry.clear(); });

  it('never calls onDay before the day doc itself has resolved, even when the meals listener fires first', () => {
    // Regression for docs/audits/visual-integrity-and-navigation-audit.md §8:
    // the day doc and its meals subcollection are two independent
    // `onSnapshot` listeners with no ordering guarantee. The previous
    // implementation's `emit()` read `if (!dayData) { onDay(null); return; }`
    // — if the MEALS listener resolved first, `dayData` was still its
    // initial `null` (the day listener hadn't fired yet), so `onDay(null)`
    // fired as if the day were confirmed empty, even though real items were
    // already sitting in `mealMeta`/`mealItems` waiting to be included.
    // This test fails against that implementation (`onDay` would have been
    // called once, with `null`, before the day listener ever fires) and
    // passes against the fixed one (no call until the day doc resolves).
    const onDay = vi.fn();
    subscribeToDiaryDay('u1', '2026-12-21', onDay);

    fireSnapshot(MEALS_PATH, breakfastMealSnapshot);
    fireSnapshot(BREAKFAST_ITEMS_PATH, breakfastItemsSnapshot);
    expect(onDay).not.toHaveBeenCalled();

    fireSnapshot(DAY_PATH, existingDaySnapshot);
    expect(onDay).toHaveBeenCalledTimes(1);
    expect(onDay).toHaveBeenCalledWith(expect.objectContaining({
      localDate: '2026-12-21',
      meals: [expect.objectContaining({ slot: 'breakfast', items: expect.arrayContaining([expect.objectContaining({ id: 'i1' })]) })],
    }));
  });

  it('still resolves correctly when the day doc listener fires first (the already-working order)', () => {
    const onDay = vi.fn();
    subscribeToDiaryDay('u1', '2026-12-21', onDay);

    fireSnapshot(DAY_PATH, existingDaySnapshot);
    // Withheld: the day doc resolved, but the meals COLLECTION listener
    // itself has not delivered any snapshot yet — emitting here would
    // report `meals: []` even though real meals might simply not have been
    // heard from yet (the exact scenario this test exists to cover).
    expect(onDay).not.toHaveBeenCalled();

    fireSnapshot(MEALS_PATH, breakfastMealSnapshot);
    // Still withheld: the meals-collection snapshot just registered
    // breakfast's OWN item listener, which has not delivered its first
    // snapshot yet — emitting now would report breakfast as 0 items
    // (dropped by the `.filter(items.length > 0)`) even though it actually
    // has 1.
    expect(onDay).not.toHaveBeenCalled();
    fireSnapshot(BREAKFAST_ITEMS_PATH, breakfastItemsSnapshot);
    expect(onDay).toHaveBeenCalledTimes(1);
    expect(onDay).toHaveBeenLastCalledWith(expect.objectContaining({
      meals: [expect.objectContaining({ slot: 'breakfast' })],
    }));
  });

  it('withholds the first emission until the meals collection delivers its OWN first snapshot, even when dayReceived is already true and mealMeta is still empty', () => {
    // The specific scenario named in Etapa 2.2 §3: `dayReceived` alone is
    // not sufficient. If the day doc resolves (e.g. from cache, near
    // instant) before the meals-collection QUERY completes (e.g. requires
    // a server round-trip), `mealMeta` is simply empty at that moment —
    // indistinguishable, without a dedicated flag, from "this day
    // genuinely has no meals". This test fails if `emit()` only checks
    // `dayReceived` and iterates an empty `mealMeta` (vacuously "ready").
    const onDay = vi.fn();
    subscribeToDiaryDay('u1', '2026-12-21', onDay);
    fireSnapshot(DAY_PATH, existingDaySnapshot);
    expect(onDay).not.toHaveBeenCalled(); // dayReceived=true, mealMeta=empty, but meals collection hasn't reported in yet
    fireSnapshot(MEALS_PATH, emptyMealsSnapshot); // NOW the meals collection has genuinely confirmed "no meals"
    expect(onDay).toHaveBeenCalledTimes(1);
    expect(onDay).toHaveBeenCalledWith(expect.objectContaining({ meals: [] }));
  });

  it('resolves to a genuinely-empty day (not pending) once the day doc resolves as missing AND the meals collection confirms empty', () => {
    const onDay = vi.fn();
    subscribeToDiaryDay('u1', '2026-12-21', onDay);
    fireSnapshot(DAY_PATH, missingDaySnapshot);
    expect(onDay).not.toHaveBeenCalled();
    fireSnapshot(MEALS_PATH, emptyMealsSnapshot);
    expect(onDay).toHaveBeenCalledTimes(1);
    expect(onDay).toHaveBeenCalledWith(null);
  });

  it('withholds emit until EVERY known slot\'s own item listener has delivered, regardless of how many slots or what order they resolve in', () => {
    const lunchMealSnapshot = {
      docs: [
        { id: 'breakfast', data: () => ({ totals: { kcal: 500, proteinG: 30, carbsG: 50, fatG: 10, fiberG: 5 }, followedRecommendedOptionId: null }) },
        { id: 'lunch', data: () => ({ totals: { kcal: 600, proteinG: 40, carbsG: 60, fatG: 15, fiberG: 6 }, followedRecommendedOptionId: null }) },
      ],
      metadata: AUTHORITATIVE_METADATA,
    };
    const lunchItemsSnapshot = { docs: [{ data: () => ({ id: 'i2', foodId: 'f2', grams: 200, source: 'catalog_food', snapshot: { name: 'Arroz', kcal: 260, proteinG: 5, carbsG: 56, fatG: 0 }, snapshotPer100g: { kcal: 130, proteinG: 2.5, carbsG: 28, fatG: 0 }, loggedAt: {} }) }], metadata: AUTHORITATIVE_METADATA };

    const onDay = vi.fn();
    subscribeToDiaryDay('u1', '2026-12-21', onDay);
    fireSnapshot(DAY_PATH, existingDaySnapshot);
    fireSnapshot(MEALS_PATH, lunchMealSnapshot); // registers breakfast's AND lunch's item listeners
    expect(onDay).not.toHaveBeenCalled(); // neither slot's items have resolved

    fireSnapshot(`${MEALS_PATH}/lunch/items`, lunchItemsSnapshot); // lunch resolves FIRST (reverse of declaration order)
    expect(onDay).not.toHaveBeenCalled(); // breakfast hasn't resolved yet

    fireSnapshot(BREAKFAST_ITEMS_PATH, breakfastItemsSnapshot); // breakfast resolves last
    expect(onDay).toHaveBeenCalledTimes(1);
    const meals = onDay.mock.calls.at(-1)?.[0].meals;
    expect(meals.map((m: { slot: string }) => m.slot).sort()).toEqual(['breakfast', 'lunch']);
  });

  it('an item-listener error before ever resolving propagates to onError and never fabricates an onDay call', () => {
    // Firestore's `onSnapshot` error callback is TERMINAL for that listener
    // (confirmed against this project's installed `firebase/firestore`
    // typings: "No further callbacks will occur") — this models that: the
    // item listener never delivers a real snapshot, only an error.
    const onDay = vi.fn();
    const onError = vi.fn();
    subscribeToDiaryDay('u1', '2026-12-21', onDay, onError);
    fireSnapshot(DAY_PATH, existingDaySnapshot);
    fireSnapshot(MEALS_PATH, breakfastMealSnapshot);
    expect(onDay).not.toHaveBeenCalled(); // withheld on the breakfast slot

    const breakfastItemsRegistration = registry.get(BREAKFAST_ITEMS_PATH)?.[0];
    breakfastItemsRegistration?.errCb?.(new Error('permission-denied'));

    expect(onError).toHaveBeenCalledTimes(1);
    expect(onDay).not.toHaveBeenCalled(); // never advanced past the withheld state — no fabricated empty/partial meal
  });

  it('an error on a listener that already delivered a valid presentation does not erase it — onDay is simply never called again for this (dead) subscription instance', () => {
    // "Garanta uma recuperação acessível quando um listener terminal falhar,
    // inclusive se havia dados anteriores retidos" (Etapa 2.2 §3): the
    // service layer's job is only to never overwrite good data with bad —
    // it does not resurrect itself (impossible, per the SDK's terminal-error
    // contract); recovery is the CALLER's job (a retry that creates a brand
    // new `subscribeToDiaryDay` instance), already exercised in
    // `NutritionShell`'s `todayDiaryRetryKey`.
    const onDay = vi.fn();
    const onError = vi.fn();
    subscribeToDiaryDay('u1', '2026-12-21', onDay, onError);
    fireSnapshot(DAY_PATH, existingDaySnapshot);
    fireSnapshot(MEALS_PATH, breakfastMealSnapshot);
    fireSnapshot(BREAKFAST_ITEMS_PATH, breakfastItemsSnapshot);
    expect(onDay).toHaveBeenCalledTimes(1);
    const lastGoodValue = onDay.mock.calls[0][0];

    const dayRegistration = registry.get(DAY_PATH)?.[0];
    dayRegistration?.errCb?.(new Error('unavailable'));

    expect(onError).toHaveBeenCalledTimes(1);
    expect(onDay).toHaveBeenCalledTimes(1); // not called again — but also not "un-called"; the caller still holds `lastGoodValue`
    expect(onDay.mock.calls[0][0]).toBe(lastGoodValue);
  });

  it('a slot that disappears and later reappears must wait for a FRESH item snapshot again, not reuse its previous "received" status', () => {
    const onDay = vi.fn();
    subscribeToDiaryDay('u1', '2026-12-21', onDay);
    fireSnapshot(DAY_PATH, existingDaySnapshot);
    fireSnapshot(MEALS_PATH, breakfastMealSnapshot);
    fireSnapshot(BREAKFAST_ITEMS_PATH, breakfastItemsSnapshot);
    expect(onDay).toHaveBeenCalledTimes(1);

    fireSnapshot(MEALS_PATH, emptyMealsSnapshot); // breakfast's meal doc no longer present in this snapshot
    expect(onDay).toHaveBeenCalledTimes(2);
    expect(onDay).toHaveBeenLastCalledWith(expect.objectContaining({ meals: [] }));

    fireSnapshot(MEALS_PATH, breakfastMealSnapshot); // breakfast reappears — registers a NEW item listener for the same slot string
    expect(onDay).toHaveBeenCalledTimes(2); // withheld again — must not reuse the OLD item snapshot as if still current
    fireSnapshot(BREAKFAST_ITEMS_PATH, breakfastItemsSnapshot);
    expect(onDay).toHaveBeenCalledTimes(3);
  });

  it('onDay\'s VISUAL resolution is indifferent to whether a day-doc snapshot carries cache or server metadata — both are valid, usable presentations per the Firestore SDK\'s own offline-first contract (Etapa 7: `snapshot.metadata` is now read, but only to gate the separate, non-visual food-usage-index reconciliation — never to withhold or alter what `onDay` itself reports)', () => {
    const onDay = vi.fn();
    subscribeToDiaryDay('u1', '2026-12-21', onDay);
    fireSnapshot(DAY_PATH, { ...existingDaySnapshot, metadata: { fromCache: true, hasPendingWrites: false } });
    fireSnapshot(MEALS_PATH, emptyMealsSnapshot);
    expect(onDay).toHaveBeenCalledTimes(1);
    fireSnapshot(DAY_PATH, { ...existingDaySnapshot, metadata: { fromCache: false, hasPendingWrites: false } });
    expect(onDay).toHaveBeenCalledTimes(2);
    expect(onDay.mock.calls[0][0]).toEqual(onDay.mock.calls[1][0]); // identical output regardless of metadata
  });

  it('an empty cache snapshot (offline, nothing synced yet) resolves to a genuinely-empty day, never silently "pending forever" — then upgrades cleanly once real server data arrives', () => {
    // "Investigue especificamente se um cache vazio, sem confirmação
    // anterior válida, pode produzir consumo zero antes de dados reais
    // chegarem do servidor" (Etapa 2.2 §3): this is the one case where a
    // cache-sourced empty result over-eagerly reporting zero WOULD be a
    // real concern if the two listeners' first (cache) snapshots fire
    // before a day that actually has real server-side meals ever syncs.
    // Firestore's contract: if offline and nothing has ever synced, the
    // cache genuinely has nothing to report — `exists()` is `false` and the
    // meals query is genuinely empty, which IS the correct "no data known
    // yet" answer for a cold, never-synced cache. The moment real data
    // syncs (whether online now, or it was cached from a PREVIOUS session
    // with real content), a new snapshot fires on the same listeners and
    // `onDay` is called again with the real values — never stuck showing
    // the empty-cache answer as final.
    const onDay = vi.fn();
    subscribeToDiaryDay('u1', '2026-12-21', onDay);
    fireSnapshot(DAY_PATH, { ...missingDaySnapshot, metadata: { fromCache: true, hasPendingWrites: false } });
    fireSnapshot(MEALS_PATH, { ...emptyMealsSnapshot, metadata: { fromCache: true, hasPendingWrites: false } });
    expect(onDay).toHaveBeenCalledTimes(1);
    expect(onDay).toHaveBeenLastCalledWith(null);

    // Real server data syncs in (e.g. connectivity restored, or a cache
    // that was actually populated from a prior session for a DIFFERENT
    // scenario — either way, a later snapshot must win).
    fireSnapshot(DAY_PATH, { ...existingDaySnapshot, metadata: { fromCache: false, hasPendingWrites: false } });
    fireSnapshot(MEALS_PATH, { ...breakfastMealSnapshot, metadata: { fromCache: false, hasPendingWrites: false } });
    fireSnapshot(BREAKFAST_ITEMS_PATH, breakfastItemsSnapshot);
    // The final, stabilized call is what matters — intermediate re-emits
    // along the way (e.g. the day doc updating before the meals collection
    // catches up) are the same already-tested withhold/catch-up behavior,
    // not a new concern here.
    expect(onDay).toHaveBeenLastCalledWith(expect.objectContaining({
      meals: [expect.objectContaining({ slot: 'breakfast' })],
    }));
  });

  it('stops delivering to onDay once the caller unsubscribes — no listener remains registered for any of the three paths', () => {
    const onDay = vi.fn();
    const unsubscribe = subscribeToDiaryDay('u1', '2026-12-21', onDay);
    fireSnapshot(DAY_PATH, existingDaySnapshot);
    fireSnapshot(MEALS_PATH, breakfastMealSnapshot);
    fireSnapshot(BREAKFAST_ITEMS_PATH, breakfastItemsSnapshot);
    expect(onDay).toHaveBeenCalledTimes(1);

    unsubscribe();
    expect(registry.get(DAY_PATH) ?? []).toHaveLength(0);
    expect(registry.get(MEALS_PATH) ?? []).toHaveLength(0);
    expect(registry.get(BREAKFAST_ITEMS_PATH) ?? []).toHaveLength(0);
  });
});
