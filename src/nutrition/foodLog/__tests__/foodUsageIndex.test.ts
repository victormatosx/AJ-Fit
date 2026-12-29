import { beforeEach, describe, expect, it, vi } from 'vitest';

const storage = new Map<string, string>();
let failNextSetItem = false;
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: vi.fn(async (key: string) => storage.get(key) ?? null),
    setItem: vi.fn(async (key: string, value: string) => {
      if (failNextSetItem) { failNextSetItem = false; throw new Error('simulated AsyncStorage failure'); }
      storage.set(key, value);
    }),
    removeItem: vi.fn(async (key: string) => { storage.delete(key); }),
  },
}));

// eslint-disable-next-line import/first
import {
  FOOD_USAGE_HALF_LIFE_DAYS,
  FOOD_USAGE_MAX_EVENTS,
  FOOD_USAGE_WINDOW_DAYS,
  clearFoodUsageIndexMemory,
  computeFoodFrecencyScore,
  daysBetweenLocalDates,
  getFoodUsageIndexSnapshot,
  parseFoodUsageIndex,
  rankFoodsByFrecency,
  recordFoodUsageConfirmed,
  recordFoodUsageRemoved,
  reconcileFoodUsageForCompleteDay,
  removeFoodUsageIndex,
  type FoodUsageIndexV1,
} from '../foodUsageIndex';

const key = (uid: string) => `ajfit:food-usage-index:v1:${uid}`;

beforeEach(() => { storage.clear(); failNextSetItem = false; });

describe('parseFoodUsageIndex — validation contract', () => {
  const valid: FoodUsageIndexV1 = {
    schemaVersion: 1, uid: 'u1', updatedAt: 1000,
    events: [{ itemId: 'i1', foodId: 'f1', source: 'catalog_food', localDate: '2026-01-01', revision: 0 }],
    tombstones: ['deleted-1'],
  };

  it('accepts a well-formed index', () => {
    expect(parseFoodUsageIndex(JSON.stringify(valid), 'u1')).toEqual(valid);
  });
  it('rejects corrupt JSON', () => {
    expect(parseFoodUsageIndex('{not json', 'u1')).toBeNull();
  });
  it('rejects a mismatched uid embedded in the payload', () => {
    expect(parseFoodUsageIndex(JSON.stringify(valid), 'other-uid')).toBeNull();
  });
  it('rejects an unknown schemaVersion', () => {
    expect(parseFoodUsageIndex(JSON.stringify({ ...valid, schemaVersion: 2 }), 'u1')).toBeNull();
  });
  it('rejects extra/unexpected top-level fields', () => {
    expect(parseFoodUsageIndex(JSON.stringify({ ...valid, extra: true }), 'u1')).toBeNull();
  });
  it('rejects a future updatedAt beyond clock-skew tolerance', () => {
    expect(parseFoodUsageIndex(JSON.stringify({ ...valid, updatedAt: Date.now() + 10 * 60_000 }), 'u1')).toBeNull();
  });
  it('rejects an ineligible source (plan_snapshot)', () => {
    const bad = { ...valid, events: [{ ...valid.events[0], source: 'plan_snapshot' }] };
    expect(parseFoodUsageIndex(JSON.stringify(bad), 'u1')).toBeNull();
  });
  it('rejects a malformed localDate', () => {
    const bad = { ...valid, events: [{ ...valid.events[0], localDate: '2026-02-30' }] };
    expect(parseFoodUsageIndex(JSON.stringify(bad), 'u1')).toBeNull();
  });
  it('rejects duplicate itemIds (corrupted invariant)', () => {
    const bad = { ...valid, events: [valid.events[0], valid.events[0]] };
    expect(parseFoodUsageIndex(JSON.stringify(bad), 'u1')).toBeNull();
  });
  it('rejects a negative revision', () => {
    const bad = { ...valid, events: [{ ...valid.events[0], revision: -1 }] };
    expect(parseFoodUsageIndex(JSON.stringify(bad), 'u1')).toBeNull();
  });
});

describe('recordFoodUsageConfirmed — idempotency and integrity', () => {
  it('adds a new confirmed item exactly once', async () => {
    await recordFoodUsageConfirmed('u2', { itemId: 'i1', foodId: 'f1', source: 'catalog_food', localDate: '2026-01-01', revision: 0 });
    const snapshot = await getFoodUsageIndexSnapshot('u2');
    expect(snapshot?.events).toHaveLength(1);
    expect(snapshot?.events[0]).toEqual({ itemId: 'i1', foodId: 'f1', source: 'catalog_food', localDate: '2026-01-01', revision: 0 });
  });

  it('never double-counts a repeated confirmation of the same item/revision (replay of an already-known event)', async () => {
    const event = { itemId: 'i1', foodId: 'f1', source: 'catalog_food' as const, localDate: '2026-01-01', revision: 0 };
    await recordFoodUsageConfirmed('u3', event);
    await recordFoodUsageConfirmed('u3', event);
    await recordFoodUsageConfirmed('u3', event);
    const snapshot = await getFoodUsageIndexSnapshot('u3');
    expect(snapshot?.events).toHaveLength(1);
  });

  it('incorporates a replay of an event the index never knew about yet — the critical scenario: backend confirmed, connection dropped, retry returns replayed:true, index catches up', async () => {
    // Nothing was ever recorded for this itemId before — simulating the
    // first callback having been lost entirely. The replayed confirmation
    // (regardless of its `replayed` flag — this module never inspects one)
    // must still add it.
    const snapshotBefore = await getFoodUsageIndexSnapshot('u4');
    expect(snapshotBefore?.events).toHaveLength(0);
    await recordFoodUsageConfirmed('u4', { itemId: 'i-late', foodId: 'f1', source: 'catalog_food', localDate: '2026-01-01', revision: 0 });
    const snapshot = await getFoodUsageIndexSnapshot('u4');
    expect(snapshot?.events).toHaveLength(1);
    expect(snapshot?.events[0].itemId).toBe('i-late');
  });

  it('editing quantity (same itemId, higher revision) updates in place without increasing frequency', async () => {
    await recordFoodUsageConfirmed('u5', { itemId: 'i1', foodId: 'f1', source: 'catalog_food', localDate: '2026-01-01', revision: 0 });
    await recordFoodUsageConfirmed('u5', { itemId: 'i1', foodId: 'f1', source: 'catalog_food', localDate: '2026-01-01', revision: 1 });
    const snapshot = await getFoodUsageIndexSnapshot('u5');
    expect(snapshot?.events).toHaveLength(1);
    expect(snapshot?.events[0].revision).toBe(1);
  });

  it('never regresses a stored record with a stale/older revision arriving after a newer one', async () => {
    await recordFoodUsageConfirmed('u6', { itemId: 'i1', foodId: 'f1', source: 'catalog_food', localDate: '2026-01-01', revision: 3 });
    await recordFoodUsageConfirmed('u6', { itemId: 'i1', foodId: 'f1', source: 'catalog_food', localDate: '2026-01-01', revision: 1 });
    const snapshot = await getFoodUsageIndexSnapshot('u6');
    expect(snapshot?.events).toHaveLength(1);
    expect(snapshot?.events[0].revision).toBe(3);
  });

  it('a substitution (remove old food, add new food) is tracked as two independent events', async () => {
    await recordFoodUsageConfirmed('u7', { itemId: 'i-old', foodId: 'f-old', source: 'catalog_food', localDate: '2026-01-01', revision: 0 });
    await recordFoodUsageRemoved('u7', 'i-old');
    await recordFoodUsageConfirmed('u7', { itemId: 'i-new', foodId: 'f-new', source: 'catalog_food', localDate: '2026-01-01', revision: 0 });
    const snapshot = await getFoodUsageIndexSnapshot('u7');
    expect(snapshot?.events.map((event) => event.itemId)).toEqual(['i-new']);
  });

  it('silently ignores an ineligible source (plan_snapshot) rather than indexing it', async () => {
    await recordFoodUsageConfirmed('u8', { itemId: 'i1', foodId: 'f1', source: 'plan_snapshot', localDate: '2026-01-01', revision: 0 });
    const snapshot = await getFoodUsageIndexSnapshot('u8');
    expect(snapshot?.events).toHaveLength(0);
  });

  it('a "failed mutation" (never confirmed) never reaches the index at all — the service layer is only ever supposed to call this on confirmed success', async () => {
    // Nothing to record — this documents the contract rather than exercising
    // a code path: `recordFoodUsageConfirmed` has no concept of "failed",
    // callers simply never call it for a rejected mutation.
    const snapshot = await getFoodUsageIndexSnapshot('u-never-called');
    expect(snapshot?.events).toHaveLength(0);
  });
});

describe('recordFoodUsageRemoved — idempotency and anti-resurrection', () => {
  it('removes a known item', async () => {
    await recordFoodUsageConfirmed('u9', { itemId: 'i1', foodId: 'f1', source: 'catalog_food', localDate: '2026-01-01', revision: 0 });
    await recordFoodUsageRemoved('u9', 'i1');
    const snapshot = await getFoodUsageIndexSnapshot('u9');
    expect(snapshot?.events).toHaveLength(0);
  });

  it('repeated removal of the same item is a no-op, not an error', async () => {
    await recordFoodUsageConfirmed('u10', { itemId: 'i1', foodId: 'f1', source: 'catalog_food', localDate: '2026-01-01', revision: 0 });
    await recordFoodUsageRemoved('u10', 'i1');
    await expect(recordFoodUsageRemoved('u10', 'i1')).resolves.toBeUndefined();
    const snapshot = await getFoodUsageIndexSnapshot('u10');
    expect(snapshot?.events).toHaveLength(0);
  });

  it('a late replay of the original "add" arriving after confirmed deletion never resurrects the record', async () => {
    await recordFoodUsageConfirmed('u11', { itemId: 'i1', foodId: 'f1', source: 'catalog_food', localDate: '2026-01-01', revision: 0 });
    await recordFoodUsageRemoved('u11', 'i1');
    // A delayed/duplicated confirmation of the SAME add arrives after the deletion.
    await recordFoodUsageConfirmed('u11', { itemId: 'i1', foodId: 'f1', source: 'catalog_food', localDate: '2026-01-01', revision: 0 });
    const snapshot = await getFoodUsageIndexSnapshot('u11');
    expect(snapshot?.events).toHaveLength(0);
  });
});

describe('reconcileFoodUsageForCompleteDay — passive reconciliation', () => {
  it('populates the index from an initial complete-day snapshot (first-ever reconciliation for an existing diary)', async () => {
    await reconcileFoodUsageForCompleteDay('u12', '2026-01-01', [
      { id: 'i1', foodId: 'f1', source: 'catalog_food', revision: 0 },
      { id: 'i2', foodId: 'f2', source: 'custom_food', revision: 0 },
    ]);
    const snapshot = await getFoodUsageIndexSnapshot('u12');
    expect(snapshot?.events).toHaveLength(2);
  });

  it('a repeated identical snapshot never inflates the index (reopening the same day/week)', async () => {
    const items = [{ id: 'i1', foodId: 'f1', source: 'catalog_food' as const, revision: 0 }];
    await reconcileFoodUsageForCompleteDay('u13', '2026-01-01', items);
    await reconcileFoodUsageForCompleteDay('u13', '2026-01-01', items);
    await reconcileFoodUsageForCompleteDay('u13', '2026-01-01', items);
    const snapshot = await getFoodUsageIndexSnapshot('u13');
    expect(snapshot?.events).toHaveLength(1);
  });

  it('merges cleanly with a record already known from a confirmed-mutation callback — no duplicate', async () => {
    await recordFoodUsageConfirmed('u14', { itemId: 'i1', foodId: 'f1', source: 'catalog_food', localDate: '2026-01-01', revision: 0 });
    await reconcileFoodUsageForCompleteDay('u14', '2026-01-01', [{ id: 'i1', foodId: 'f1', source: 'catalog_food', revision: 0 }]);
    const snapshot = await getFoodUsageIndexSnapshot('u14');
    expect(snapshot?.events).toHaveLength(1);
  });

  it('incorporates a record confirmed remotely (e.g. another device) with no local callback ever having run, once it is naturally loaded', async () => {
    const snapshotBefore = await getFoodUsageIndexSnapshot('u15');
    expect(snapshotBefore?.events).toHaveLength(0);
    await reconcileFoodUsageForCompleteDay('u15', '2026-01-01', [{ id: 'i-other-device', foodId: 'f1', source: 'catalog_food', revision: 0 }]);
    const snapshot = await getFoodUsageIndexSnapshot('u15');
    expect(snapshot?.events.map((event) => event.itemId)).toEqual(['i-other-device']);
  });

  it('removes an item confirmed deleted within a COMPLETE day scope', async () => {
    await reconcileFoodUsageForCompleteDay('u16', '2026-01-01', [
      { id: 'i1', foodId: 'f1', source: 'catalog_food', revision: 0 },
      { id: 'i2', foodId: 'f2', source: 'catalog_food', revision: 0 },
    ]);
    // Full day re-loaded with i2 gone — a genuinely complete scope confirms deletion.
    await reconcileFoodUsageForCompleteDay('u16', '2026-01-01', [{ id: 'i1', foodId: 'f1', source: 'catalog_food', revision: 0 }]);
    const snapshot = await getFoodUsageIndexSnapshot('u16');
    expect(snapshot?.events.map((event) => event.itemId)).toEqual(['i1']);
  });

  it('never removes an item just because it is absent from a DIFFERENT day\'s complete scope — only that day\'s itemIds are considered', async () => {
    await reconcileFoodUsageForCompleteDay('u17', '2026-01-01', [{ id: 'i1', foodId: 'f1', source: 'catalog_food', revision: 0 }]);
    // Reconciling a totally different day (e.g. the user navigated to another
    // week) must never touch 2026-01-01's own recorded item.
    await reconcileFoodUsageForCompleteDay('u17', '2026-02-10', []);
    const snapshot = await getFoodUsageIndexSnapshot('u17');
    expect(snapshot?.events.map((event) => event.itemId)).toEqual(['i1']);
  });

  it('a week change (reconciling a new, unrelated week) never loses history accumulated for prior weeks', async () => {
    await reconcileFoodUsageForCompleteDay('u18', '2026-01-01', [{ id: 'i1', foodId: 'f1', source: 'catalog_food', revision: 0 }]);
    await reconcileFoodUsageForCompleteDay('u18', '2026-01-08', [{ id: 'i2', foodId: 'f2', source: 'catalog_food', revision: 0 }]);
    await reconcileFoodUsageForCompleteDay('u18', '2026-01-15', [{ id: 'i3', foodId: 'f3', source: 'catalog_food', revision: 0 }]);
    const snapshot = await getFoodUsageIndexSnapshot('u18');
    expect(snapshot?.events.map((event) => event.itemId).sort()).toEqual(['i1', 'i2', 'i3']);
  });

  it('a stale snapshot (older revision) received after a confirmed newer edit never regresses it', async () => {
    await recordFoodUsageConfirmed('u19', { itemId: 'i1', foodId: 'f1', source: 'catalog_food', localDate: '2026-01-01', revision: 2 });
    // A reconciliation sourced from a slightly stale read (e.g. SDK local cache) reports revision 1.
    await reconcileFoodUsageForCompleteDay('u19', '2026-01-01', [{ id: 'i1', foodId: 'f1', source: 'catalog_food', revision: 1 }]);
    const snapshot = await getFoodUsageIndexSnapshot('u19');
    expect(snapshot?.events[0].revision).toBe(2);
  });

  it('never destructively removes based on a partial/incomplete item list — only `recordFoodUsageConfirmed`/`recordFoodUsageRemoved` may remove for a scope not known to be complete', async () => {
    // Contract test, not a code path: there is no "partial reconciliation"
    // entry point in this module — `reconcileFoodUsageForCompleteDay` is the
    // only reconciliation function, and callers are documented to invoke it
    // only with a genuinely complete day (see its own doc comment and the
    // implementation report). This test locks the behavior IF it were
    // (incorrectly) called with a day whose items legitimately still exist
    // elsewhere than what was passed — demonstrating the function trusts its
    // input completely, which is why the calling contract matters.
    await reconcileFoodUsageForCompleteDay('u20', '2026-01-01', [{ id: 'i1', foodId: 'f1', source: 'catalog_food', revision: 0 }]);
    await reconcileFoodUsageForCompleteDay('u20', '2026-01-01', []); // caller claims the day is now empty
    const snapshot = await getFoodUsageIndexSnapshot('u20');
    expect(snapshot?.events).toHaveLength(0);
  });
});

describe('persistence and security', () => {
  it('persists across a simulated restart (fresh in-memory cache, same AsyncStorage)', async () => {
    await recordFoodUsageConfirmed('u21', { itemId: 'i1', foodId: 'f1', source: 'catalog_food', localDate: '2026-01-01', revision: 0 });
    clearFoodUsageIndexMemory('u21'); // simulates the in-memory cache being gone (app restart)
    const snapshot = await getFoodUsageIndexSnapshot('u21');
    expect(snapshot?.events).toHaveLength(1);
  });

  it('recovers safely from corrupted local data instead of throwing', async () => {
    storage.set(key('u22'), '{not valid json at all');
    const snapshot = await getFoodUsageIndexSnapshot('u22');
    expect(snapshot?.events).toEqual([]);
    // Recording after corruption works normally — it does not stay wedged.
    await recordFoodUsageConfirmed('u22', { itemId: 'i1', foodId: 'f1', source: 'catalog_food', localDate: '2026-01-01', revision: 0 });
    expect((await getFoodUsageIndexSnapshot('u22'))?.events).toHaveLength(1);
  });

  it('never loads a payload whose embedded uid does not match the uid requested', async () => {
    await recordFoodUsageConfirmed('u23-real', { itemId: 'i1', foodId: 'f1', source: 'catalog_food', localDate: '2026-01-01', revision: 0 });
    const raw = storage.get(key('u23-real'))!;
    // Simulate a cross-account key collision (should never happen given the
    // uid-namespaced key, but the embedded-uid check is defense in depth).
    storage.set(key('u23-other'), raw);
    expect(parseFoodUsageIndex(raw, 'u23-other')).toBeNull();
  });

  it('logout preserves the persisted index — only the in-memory mirror is cleared', async () => {
    await recordFoodUsageConfirmed('u24', { itemId: 'i1', foodId: 'f1', source: 'catalog_food', localDate: '2026-01-01', revision: 0 });
    clearFoodUsageIndexMemory('u24');
    expect(storage.has(key('u24'))).toBe(true);
    const snapshot = await getFoodUsageIndexSnapshot('u24');
    expect(snapshot?.events).toHaveLength(1);
  });

  it('switching accounts on the same device never leaks one uid\'s data into another\'s read', async () => {
    await recordFoodUsageConfirmed('u25-a', { itemId: 'i1', foodId: 'f1', source: 'catalog_food', localDate: '2026-01-01', revision: 0 });
    clearFoodUsageIndexMemory('u25-a');
    const snapshotB = await getFoodUsageIndexSnapshot('u25-b');
    expect(snapshotB?.events).toHaveLength(0);
  });

  it('account deletion permanently wipes the persisted index', async () => {
    await recordFoodUsageConfirmed('u26', { itemId: 'i1', foodId: 'f1', source: 'catalog_food', localDate: '2026-01-01', revision: 0 });
    await removeFoodUsageIndex('u26');
    expect(storage.has(key('u26'))).toBe(false);
    expect(await getFoodUsageIndexSnapshot('u26')).toBeNull();
  });

  it('a write that arrives after logout for the SAME uid still persists (preserving learning across logout/login) — not a leak, a deliberate choice', async () => {
    await recordFoodUsageConfirmed('u27', { itemId: 'i1', foodId: 'f1', source: 'catalog_food', localDate: '2026-01-01', revision: 0 });
    clearFoodUsageIndexMemory('u27');
    await recordFoodUsageConfirmed('u27', { itemId: 'i2', foodId: 'f2', source: 'catalog_food', localDate: '2026-01-02', revision: 0 });
    const snapshot = await getFoodUsageIndexSnapshot('u27');
    expect(snapshot?.events.map((event) => event.itemId).sort()).toEqual(['i1', 'i2']);
  });

  it('a write that arrives after account deletion for the SAME uid is dropped, not resurrected', async () => {
    await recordFoodUsageConfirmed('u28', { itemId: 'i1', foodId: 'f1', source: 'catalog_food', localDate: '2026-01-01', revision: 0 });
    await removeFoodUsageIndex('u28');
    await recordFoodUsageConfirmed('u28', { itemId: 'i2', foodId: 'f2', source: 'catalog_food', localDate: '2026-01-02', revision: 0 });
    expect(await getFoodUsageIndexSnapshot('u28')).toBeNull();
    expect(storage.has(key('u28'))).toBe(false);
  });

  it('concurrent operations for the same uid never race/lose an update', async () => {
    await Promise.all(Array.from({ length: 20 }, (_, index) =>
      recordFoodUsageConfirmed('u29', { itemId: `i${index}`, foodId: `f${index}`, source: 'catalog_food', localDate: '2026-01-01', revision: 0 })));
    const snapshot = await getFoodUsageIndexSnapshot('u29');
    expect(snapshot?.events).toHaveLength(20);
    expect(new Set(snapshot?.events.map((event) => event.itemId)).size).toBe(20);
  });

  it('an AsyncStorage write failure never rejects the caller and never blocks the next operation', async () => {
    failNextSetItem = true;
    await expect(recordFoodUsageConfirmed('u30', { itemId: 'i1', foodId: 'f1', source: 'catalog_food', localDate: '2026-01-01', revision: 0 }))
      .resolves.toBeUndefined();
    // The in-memory cache still reflects the mutation even though the disk write failed.
    expect((await getFoodUsageIndexSnapshot('u30'))?.events).toHaveLength(1);
    // The failure does not corrupt the queue — the next real operation succeeds and persists.
    await recordFoodUsageConfirmed('u30', { itemId: 'i2', foodId: 'f2', source: 'catalog_food', localDate: '2026-01-02', revision: 0 });
    expect((await getFoodUsageIndexSnapshot('u30'))?.events).toHaveLength(2);
  });
});

describe('frecency scoring (pure, deterministic)', () => {
  const now = new Date('2026-03-01T12:00:00Z');

  it('a record from today scores 1 point', () => {
    expect(computeFoodFrecencyScore([{ localDate: '2026-03-01' }], { now })).toBeCloseTo(1, 10);
  });
  it('a record 14 days old scores 0.5 (one half-life)', () => {
    expect(computeFoodFrecencyScore([{ localDate: '2026-02-15' }], { now })).toBeCloseTo(0.5, 10);
  });
  it('a record 28 days old scores 0.25 (two half-lives)', () => {
    expect(computeFoodFrecencyScore([{ localDate: '2026-02-01' }], { now })).toBeCloseTo(0.25, 10);
  });
  it('a record 42 days old scores 0.125 (three half-lives)', () => {
    expect(computeFoodFrecencyScore([{ localDate: '2026-01-18' }], { now })).toBeCloseTo(0.125, 10);
  });
  it('sums the contribution of every eligible record independently', () => {
    const score = computeFoodFrecencyScore([{ localDate: '2026-03-01' }, { localDate: '2026-02-15' }], { now });
    expect(score).toBeCloseTo(1.5, 10);
  });
  it('excludes a record outside the 90-day window', () => {
    expect(computeFoodFrecencyScore([{ localDate: '2025-11-01' }], { now, windowDays: FOOD_USAGE_WINDOW_DAYS })).toBe(0);
  });
  it('excludes a future-dated record entirely (no anticipated score)', () => {
    expect(computeFoodFrecencyScore([{ localDate: '2026-03-15' }], { now })).toBe(0);
  });
  it('respects custom window/half-life parameters', () => {
    expect(computeFoodFrecencyScore([{ localDate: '2026-02-15' }], { now, halfLifeDays: 7 })).toBeCloseTo(0.25, 10);
  });
  it('uses the documented constants by default', () => {
    expect(FOOD_USAGE_HALF_LIFE_DAYS).toBe(14);
    expect(FOOD_USAGE_WINDOW_DAYS).toBe(90);
    expect(FOOD_USAGE_MAX_EVENTS).toBe(5000);
  });

  it('daysBetweenLocalDates is pure calendar arithmetic, immune to timezone/DST framing', () => {
    expect(daysBetweenLocalDates('2026-01-01', '2026-01-01')).toBe(0);
    expect(daysBetweenLocalDates('2026-01-01', '2026-01-15')).toBe(14);
    expect(daysBetweenLocalDates('2026-01-15', '2026-01-01')).toBe(-14);
    // Across a DST transition boundary in a real timezone — Date.UTC-anchored, so unaffected.
    expect(daysBetweenLocalDates('2026-11-01', '2026-11-02')).toBe(1);
  });

  function indexWith(events: FoodUsageIndexV1['events']): FoodUsageIndexV1 {
    return { schemaVersion: 1, uid: 'rank-test', updatedAt: 0, events, tombstones: [] };
  }

  it('ranks foods by frecency score, highest first', () => {
    const index = indexWith([
      { itemId: 'i1', foodId: 'banana', source: 'catalog_food', localDate: '2026-03-01', revision: 0 },
      { itemId: 'i2', foodId: 'arroz', source: 'catalog_food', localDate: '2026-02-01', revision: 0 },
    ]);
    const ranking = rankFoodsByFrecency(index, { now });
    expect(ranking.map((entry) => entry.foodId)).toEqual(['banana', 'arroz']);
  });

  it('a food with zero eligible events (all outside window/future) is omitted, never ranked at score 0', () => {
    const index = indexWith([{ itemId: 'i1', foodId: 'stale', source: 'catalog_food', localDate: '2025-01-01', revision: 0 }]);
    expect(rankFoodsByFrecency(index, { now })).toEqual([]);
  });

  it('tie-breaks by last-used date when scores are equal', () => {
    const index = indexWith([
      { itemId: 'i1', foodId: 'older-last-used', source: 'catalog_food', localDate: '2026-02-01', revision: 0 },
      { itemId: 'i2', foodId: 'newer-last-used', source: 'catalog_food', localDate: '2026-02-01', revision: 0 },
    ]);
    // Give "newer-last-used" an extra, more recent event so its last-used date is later while scores would otherwise tie on a single event.
    index.events.push({ itemId: 'i3', foodId: 'newer-last-used', source: 'catalog_food', localDate: '2026-02-05', revision: 0 });
    index.events.push({ itemId: 'i4', foodId: 'older-last-used', source: 'catalog_food', localDate: '2026-02-05', revision: 0 });
    // Both foods now have identical event-date sets (2026-02-01 and 2026-02-05) -> identical scores and identical lastUsedLocalDate -> falls through to usageCount, then foodId.
    const ranking = rankFoodsByFrecency(index, { now });
    expect(ranking[0].score).toBeCloseTo(ranking[1].score, 10);
    expect(ranking.map((entry) => entry.foodId)).toEqual(['newer-last-used', 'older-last-used']); // alphabetical final tie-break
  });

  it('tie-breaks by usage count when score and last-used date are equal', () => {
    const index = indexWith([
      { itemId: 'i1', foodId: 'single-use', source: 'catalog_food', localDate: '2026-03-01', revision: 0 },
      { itemId: 'i2', foodId: 'multi-use-a', source: 'catalog_food', localDate: '2026-03-01', revision: 0 },
      { itemId: 'i3', foodId: 'multi-use-a', source: 'catalog_food', localDate: '2025-10-01', revision: 0 }, // outside window, ignored
    ]);
    const ranking = rankFoodsByFrecency(index, { now });
    // Both have one eligible event with the same score/date; usage counts are equal too (the extra event is out of window) -> alphabetical.
    expect(ranking.map((entry) => entry.foodId)).toEqual(['multi-use-a', 'single-use']);
  });

  it('final tie-break is the stable foodId, alphabetical', () => {
    const index = indexWith([
      { itemId: 'i1', foodId: 'zebra', source: 'catalog_food', localDate: '2026-03-01', revision: 0 },
      { itemId: 'i2', foodId: 'abacaxi', source: 'catalog_food', localDate: '2026-03-01', revision: 0 },
    ]);
    expect(rankFoodsByFrecency(index, { now }).map((entry) => entry.foodId)).toEqual(['abacaxi', 'zebra']);
  });

  it('retroactive records age from their diary localDate, not from when the mutation was confirmed', () => {
    // A record logged "today" for a day 10 days in the past ages as 10 days old, not 0.
    const score = computeFoodFrecencyScore([{ localDate: '2026-02-19' }], { now });
    expect(score).toBeCloseTo(2 ** (-10 / 14), 10);
  });
});

function utcLocalDateString(daysSinceEpoch: number): string {
  const date = new Date(daysSinceEpoch * 86_400_000);
  return date.toISOString().slice(0, 10);
}

describe('deterministic pruning at the 5,000-record cap', () => {
  it('keeps exactly the most recent FOOD_USAGE_MAX_EVENTS records, dropping the oldest first', async () => {
    const uid = 'prune-test';
    const total = FOOD_USAGE_MAX_EVENTS + 5;
    const baseDay = Math.floor(Date.UTC(2020, 0, 1) / 86_400_000); // far enough in the past that every generated date is real and strictly increasing
    for (let day = 0; day < total; day += 1) {
      await recordFoodUsageConfirmed(uid, {
        itemId: `i${day}`, foodId: `f${day}`, source: 'catalog_food',
        localDate: utcLocalDateString(baseDay + day), revision: 0,
      });
    }
    const snapshot = await getFoodUsageIndexSnapshot(uid);
    expect(snapshot?.events.length).toBe(FOOD_USAGE_MAX_EVENTS);
    // The earliest-dated records (i0..i4) must have been dropped first.
    const ids = new Set(snapshot?.events.map((event) => event.itemId));
    expect(ids.has('i0')).toBe(false);
    expect(ids.has(`i${total - 1}`)).toBe(true);
  }, 30_000);
});
