/**
 * Proves `nutritionDiary.ts`'s own wiring into the new local food-usage
 * index (`foodUsageIndex.ts`, Etapa 3 — personalization foundation):
 *
 *  - The five mutation functions (`addDiaryFood`, `updateDiaryEntryGrams`,
 *    `updateDiaryItemQuantity`, `removeDiaryEntry`, `moveDiaryEntry`) call
 *    the right index function, with the right arguments, on a CONFIRMED
 *    outcome — on both the transactional and legacy paths.
 *  - `moveDiaryEntry` deliberately calls neither (no frecency signal, no
 *    extra Firestore read to fetch what it would need).
 *  - `subscribeToDiaryDay`, `subscribeToDiaryWeek` and `loadDiaryDay` feed
 *    `reconcileFoodUsageForCompleteDay` with the full, flattened item list
 *    for each complete day scope they resolve.
 *
 * Does NOT re-prove `foodUsageIndex.ts`'s own idempotency/dedup/frecency
 * logic — that is covered exhaustively in
 * `src/nutrition/foodLog/__tests__/foodUsageIndex.test.ts`. The index
 * module itself is mocked here so this file tests ONLY the call sites.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../lib/firebase', () => ({ db: {} }));

const protocolState = vi.hoisted(() => ({ transactional: false }));
const protocolMocks = vi.hoisted(() => ({
  sendDiaryCommandResult: vi.fn(async (_uid: string, payload: Record<string, unknown>) => ({
    status: 'recorded' as const,
    itemIds: [typeof payload.itemId === 'string' ? payload.itemId : 'synthetic-transactional-id'],
    replayed: false,
  })),
}));
vi.mock('../nutritionDiaryProtocol', () => ({
  usesTransactionalDiary: async () => protocolState.transactional,
  sendDiaryCommandResult: protocolMocks.sendDiaryCommandResult,
}));

const indexMocks = vi.hoisted(() => ({
  recordFoodUsageConfirmed: vi.fn(async () => undefined),
  recordFoodUsageRemoved: vi.fn(async () => undefined),
  reconcileFoodUsageForCompleteDay: vi.fn(async () => undefined),
}));
vi.mock('../../nutrition/foodLog/foodUsageIndex', () => ({
  isFoodUsageEligibleSource: (source: string) => ['catalog_food', 'custom_food', 'recipe', 'food_log_catalog'].includes(source),
  recordFoodUsageConfirmed: indexMocks.recordFoodUsageConfirmed,
  recordFoodUsageRemoved: indexMocks.recordFoodUsageRemoved,
  reconcileFoodUsageForCompleteDay: indexMocks.reconcileFoodUsageForCompleteDay,
}));

vi.mock('../nutritionFoods', () => ({
  loadCatalogFood: vi.fn(async () => ({ name: 'Arroz', nutritionPer100g: { kcal: 130, proteinG: 2.5, carbsG: 28, fatG: 0 } })),
  loadCustomFood: vi.fn(async () => null),
}));
vi.mock('../foodLogCatalog', () => ({ loadFoodLogEntry: vi.fn(async () => null) }));
vi.mock('../nutritionRecipes', () => ({ loadNutritionRecipe: vi.fn(async () => null), calculateStoredRecipeBreakdown: vi.fn() }));

// --- Minimal in-memory Firestore fake — only what the legacy writer needs. ---
type SnapshotCallback = (snapshot: unknown) => void;
const store = new Map<string, Record<string, unknown>>();
const registry = new Map<string, { cb: SnapshotCallback; errCb?: (error: unknown) => void }[]>();

function pathOf(args: unknown[]): string {
  let path = '';
  for (const arg of args) {
    if (typeof arg === 'string') path = path ? `${path}/${arg}` : arg;
    else if (arg && typeof arg === 'object' && 'path' in (arg as { path?: unknown })) {
      path = path ? `${path}/${(arg as { path: string }).path}` : (arg as { path: string }).path;
    }
  }
  return path;
}
/** Etapa 7 — every fake snapshot defaults to "authoritative" (not from cache, no pending writes) unless a test overrides it, matching the common real-world case this wiring test is about. */
const AUTHORITATIVE_METADATA = { fromCache: false, hasPendingWrites: false };
function docSnap(path: string) {
  const data = store.get(path);
  return { exists: () => data !== undefined, data: () => data, id: path.split('/').at(-1)!, metadata: AUTHORITATIVE_METADATA };
}
function fireSnapshot(path: string, snapshot: unknown) {
  const withMetadata = { metadata: AUTHORITATIVE_METADATA, ...(snapshot as object) };
  for (const registration of registry.get(path) ?? []) registration.cb(withMetadata);
}

let autoIdCounter = 0;
vi.mock('firebase/firestore', () => ({
  doc: (...args: unknown[]) => {
    const path = pathOf(args);
    // `doc(collection(db, 'users'))` (no id segment) models Firestore's
    // auto-id behavior — `newItemId()` in `nutritionDiary.ts` relies on it.
    const finalPath = args.length === 1 ? `${path}/auto-${(autoIdCounter += 1)}` : path;
    return { path: finalPath, id: finalPath.split('/').at(-1)! };
  },
  collection: (...args: unknown[]) => ({ path: pathOf(args) }),
  documentId: () => 'documentId',
  orderBy: () => undefined,
  startAt: () => undefined,
  endAt: () => undefined,
  query: (...args: unknown[]) => args[0],
  getDoc: vi.fn(async (ref: { path: string }) => docSnap(ref.path)),
  getDocFromServer: vi.fn(async (ref: { path: string }) => docSnap(ref.path)),
  getDocs: vi.fn(async (ref: { path: string }) => {
    const prefix = `${ref.path}/`;
    const docs = [...store.entries()]
      .filter(([path]) => path.startsWith(prefix) && path.slice(prefix.length).split('/').length === 1)
      .map(([path, data]) => ({ id: path.slice(prefix.length), data: () => data }));
    return { docs, metadata: AUTHORITATIVE_METADATA };
  }),
  runTransaction: vi.fn(async (_db: unknown, fn: (tx: unknown) => Promise<void>) => fn({
    get: async (ref: { path: string }) => docSnap(ref.path),
    set: (ref: { path: string }, data: Record<string, unknown>) => { store.set(ref.path, data); },
    update: (ref: { path: string }, data: Record<string, unknown>) => { store.set(ref.path, { ...(store.get(ref.path) ?? {}), ...data }); },
    delete: (ref: { path: string }) => { store.delete(ref.path); },
  })),
  // Etapa 7 — real calls now optionally pass `{ includeMetadataChanges: true }` as a 2nd positional arg before the callbacks (`onSnapshot(ref, options, cb, errCb)`); this fake accepts both forms, same as the real SDK.
  onSnapshot: (ref: { path: string }, ...rest: unknown[]) => {
    const [cb, errCb] = typeof rest[0] === 'function'
      ? [rest[0] as SnapshotCallback, rest[1] as ((error: unknown) => void) | undefined]
      : [rest[1] as SnapshotCallback, rest[2] as ((error: unknown) => void) | undefined];
    const list = registry.get(ref.path) ?? [];
    list.push({ cb, errCb });
    registry.set(ref.path, list);
    return () => { registry.set(ref.path, (registry.get(ref.path) ?? []).filter((entry) => entry.cb !== cb)); };
  },
  serverTimestamp: () => ({ __serverTimestamp: true }),
  Timestamp: { now: () => ({ __now: true, toMillis: () => 0 }) },
}));

// eslint-disable-next-line import/first
import {
  addDiaryFood, loadDiaryDay, moveDiaryEntry, removeDiaryEntry, subscribeToDiaryDay, subscribeToDiaryWeek,
  updateDiaryEntryGrams, updateDiaryItemQuantity,
} from '../nutritionDiary';

const UID = 'uid-wiring';
const DATE = '2026-11-10';

beforeEach(() => {
  store.clear();
  registry.clear();
  protocolState.transactional = false;
  indexMocks.recordFoodUsageConfirmed.mockClear();
  indexMocks.recordFoodUsageRemoved.mockClear();
  indexMocks.reconcileFoodUsageForCompleteDay.mockClear();
  protocolMocks.sendDiaryCommandResult.mockClear();
});

describe('addDiaryFood — feeds the index on confirmed add', () => {
  it('transactional path: records with revision 0 using the backend-returned itemId', async () => {
    protocolState.transactional = true;
    protocolMocks.sendDiaryCommandResult.mockResolvedValueOnce({ status: 'recorded', itemIds: ['di_abc123'], replayed: false });
    await addDiaryFood(UID, DATE, 'lunch', 'catalog_food', 'flc_rice', 100);
    expect(indexMocks.recordFoodUsageConfirmed).toHaveBeenCalledWith(UID, {
      itemId: 'di_abc123', foodId: 'flc_rice', source: 'catalog_food', localDate: DATE, revision: 0,
    });
  });

  it('transactional path: still records even when the backend reports replayed:true (the critical replay scenario)', async () => {
    protocolState.transactional = true;
    protocolMocks.sendDiaryCommandResult.mockResolvedValueOnce({ status: 'recorded', itemIds: ['di_replayed'], replayed: true });
    await addDiaryFood(UID, DATE, 'lunch', 'catalog_food', 'flc_rice', 100);
    expect(indexMocks.recordFoodUsageConfirmed).toHaveBeenCalledWith(UID, expect.objectContaining({ itemId: 'di_replayed' }));
  });

  it('legacy path: records using the locally-generated itemId', async () => {
    protocolState.transactional = false;
    const result = await addDiaryFood(UID, DATE, 'lunch', 'catalog_food', 'catalog_rice', 100);
    expect(indexMocks.recordFoodUsageConfirmed).toHaveBeenCalledWith(UID, {
      itemId: result.itemIds[0], foodId: 'catalog_rice', source: 'catalog_food', localDate: DATE, revision: 0,
    });
  });

  it('never calls the index for plan_snapshot (rejected before reaching any write)', async () => {
    await expect(addDiaryFood(UID, DATE, 'lunch', 'plan_snapshot', 'x', 100)).rejects.toThrow('DIARY_SNAPSHOT_REQUIRES_REFERENCE');
    expect(indexMocks.recordFoodUsageConfirmed).not.toHaveBeenCalled();
  });
});

describe('removeDiaryEntry — feeds the index on confirmed removal', () => {
  it('transactional path', async () => {
    protocolState.transactional = true;
    await removeDiaryEntry(UID, DATE, 'lunch', 'item-1');
    expect(indexMocks.recordFoodUsageRemoved).toHaveBeenCalledWith(UID, 'item-1');
  });
  it('legacy path', async () => {
    protocolState.transactional = false;
    await removeDiaryEntry(UID, DATE, 'lunch', 'item-1');
    expect(indexMocks.recordFoodUsageRemoved).toHaveBeenCalledWith(UID, 'item-1');
  });
});

describe('updateDiaryEntryGrams / updateDiaryItemQuantity — edit never inflates frequency, revision is tracked', () => {
  it('transactional edit (direct call) records with revision = expectedRevision + 1', async () => {
    protocolState.transactional = true;
    store.set(`users/${UID}/nutritionDailyLogs/${DATE}/meals/lunch/items/item-1`, { revision: 2 });
    await updateDiaryEntryGrams(UID, DATE, 'lunch', 'item-1', 'catalog_food', 'flc_rice', 150);
    expect(indexMocks.recordFoodUsageConfirmed).toHaveBeenCalledWith(UID, {
      itemId: 'item-1', foodId: 'flc_rice', source: 'catalog_food', localDate: DATE, revision: 3,
    });
  });

  it('updateDiaryItemQuantity transactional branch records with revision = item.revision + 1, and never for plan_snapshot', async () => {
    protocolState.transactional = false; // irrelevant here: plan_snapshot always takes the transactional branch
    await updateDiaryItemQuantity(UID, DATE, 'lunch', {
      id: 'item-plan', source: 'plan_snapshot', quantity: 1, unit: 'porção', preparationNote: '',
      base: { name: 'x', quantity: 1, unit: 'porção', preparationNote: '', nutrition: { kcal: 1, proteinG: 1, carbsG: 1, fatG: 1, fiberG: 0 } },
      planReference: { collection: 'nutritionPlans', documentId: 'p', optionId: 'o', slot: 'lunch', itemIndex: 0 },
      snapshot: { name: 'x', kcal: 1, proteinG: 1, carbsG: 1, fatG: 1 }, loggedAt: 0 as never, revision: 4,
    }, 2);
    expect(indexMocks.recordFoodUsageConfirmed).not.toHaveBeenCalled();

    protocolState.transactional = true;
    await updateDiaryItemQuantity(UID, DATE, 'lunch', {
      id: 'item-catalog', source: 'catalog_food', foodId: 'flc_rice', grams: 100,
      snapshot: { name: 'Arroz', kcal: 130, proteinG: 2.5, carbsG: 28, fatG: 0 }, loggedAt: 0 as never, revision: 1,
    }, 150);
    expect(indexMocks.recordFoodUsageConfirmed).toHaveBeenCalledWith(UID, {
      itemId: 'item-catalog', foodId: 'flc_rice', source: 'catalog_food', localDate: DATE, revision: 2,
    });
  });

  it('legacy edit records with revision 0 (legacy items never track a numeric revision)', async () => {
    protocolState.transactional = false;
    store.set(`users/${UID}/nutritionDailyLogs/${DATE}/meals/lunch`, { slot: 'lunch', totals: { kcal: 0, proteinG: 0, carbsG: 0, fatG: 0, fiberG: 0 }, itemsRevision: 0 });
    store.set(`users/${UID}/nutritionDailyLogs/${DATE}/meals/lunch/items/item-1`, {
      id: 'item-1', foodId: 'catalog_rice', grams: 100, source: 'catalog_food',
      snapshot: { name: 'Arroz', kcal: 130, proteinG: 2.5, carbsG: 28, fatG: 0 },
      snapshotPer100g: { kcal: 130, proteinG: 2.5, carbsG: 28, fatG: 0 },
      loggedAt: { toMillis: () => 0 },
    });
    await updateDiaryEntryGrams(UID, DATE, 'lunch', 'item-1', 'catalog_food', 'catalog_rice', 150);
    expect(indexMocks.recordFoodUsageConfirmed).toHaveBeenCalledWith(UID, {
      itemId: 'item-1', foodId: 'catalog_rice', source: 'catalog_food', localDate: DATE, revision: 0,
    });
  });
});

describe('moveDiaryEntry — deliberately never touches the food-usage index', () => {
  it('transactional path', async () => {
    protocolState.transactional = true;
    await moveDiaryEntry(UID, DATE, 'lunch', 'dinner', 'item-1');
    expect(indexMocks.recordFoodUsageConfirmed).not.toHaveBeenCalled();
    expect(indexMocks.recordFoodUsageRemoved).not.toHaveBeenCalled();
  });
  it('legacy path (item not found — a no-op move)', async () => {
    protocolState.transactional = false;
    const result = await moveDiaryEntry(UID, DATE, 'lunch', 'dinner', 'missing-item');
    expect(result).toBeNull();
    expect(indexMocks.recordFoodUsageConfirmed).not.toHaveBeenCalled();
    expect(indexMocks.recordFoodUsageRemoved).not.toHaveBeenCalled();
  });
});

describe('passive reconciliation — complete-day scopes feed reconcileFoodUsageForCompleteDay', () => {
  it('subscribeToDiaryDay reconciles the full flattened item list once the day resolves', () => {
    subscribeToDiaryDay(UID, DATE, () => {});
    fireSnapshot(`users/${UID}/nutritionDailyLogs/${DATE}`, {
      exists: () => true, data: () => ({ localDate: DATE, timezone: 'UTC', totals: {}, loggedItemCount: 1 }),
    });
    fireSnapshot(`users/${UID}/nutritionDailyLogs/${DATE}/meals`, {
      docs: [{ id: 'lunch', data: () => ({ totals: {}, followedRecommendedOptionId: null }) }],
    });
    fireSnapshot(`users/${UID}/nutritionDailyLogs/${DATE}/meals/lunch/items`, {
      docs: [{ data: () => ({ id: 'item-1', foodId: 'flc_rice', source: 'catalog_food', revision: 0 }) }],
    });
    expect(indexMocks.reconcileFoodUsageForCompleteDay).toHaveBeenCalledWith(UID, DATE, [
      { id: 'item-1', foodId: 'flc_rice', source: 'catalog_food', revision: 0 },
    ], 'subscribeToDiaryDay');
  });

  it('subscribeToDiaryDay reconciles with an empty list when the day doc is confirmed missing', () => {
    subscribeToDiaryDay(UID, DATE, () => {});
    fireSnapshot(`users/${UID}/nutritionDailyLogs/${DATE}`, { exists: () => false, data: () => undefined });
    fireSnapshot(`users/${UID}/nutritionDailyLogs/${DATE}/meals`, { docs: [] });
    expect(indexMocks.reconcileFoodUsageForCompleteDay).toHaveBeenCalledWith(UID, DATE, [], 'subscribeToDiaryDay');
  });

  it('loadDiaryDay reconciles the one-shot full-day read', async () => {
    store.set(`users/${UID}/nutritionDailyLogs/${DATE}`, { localDate: DATE, timezone: 'UTC', totals: {}, loggedItemCount: 1 });
    store.set(`users/${UID}/nutritionDailyLogs/${DATE}/meals/lunch`, { slot: 'lunch', totals: {} });
    store.set(`users/${UID}/nutritionDailyLogs/${DATE}/meals/lunch/items/item-1`, { id: 'item-1', foodId: 'flc_rice', source: 'catalog_food', revision: 0 });
    await loadDiaryDay(UID, DATE);
    expect(indexMocks.reconcileFoodUsageForCompleteDay).toHaveBeenCalledWith(UID, DATE, [
      { id: 'item-1', foodId: 'flc_rice', source: 'catalog_food', revision: 0 },
    ], 'loadDiaryDay');
  });

  it('loadDiaryDay reconciles with an empty list when the day does not exist', async () => {
    await loadDiaryDay(UID, '2026-11-11');
    expect(indexMocks.reconcileFoodUsageForCompleteDay).toHaveBeenCalledWith(UID, '2026-11-11', [], 'loadDiaryDay');
  });

  it('subscribeToDiaryWeek reconciles each resolved day independently', async () => {
    store.set(`users/${UID}/nutritionDailyLogs/${DATE}/meals/lunch`, { slot: 'lunch', totals: {} });
    store.set(`users/${UID}/nutritionDailyLogs/${DATE}/meals/lunch/items/item-1`, { id: 'item-1', foodId: 'flc_rice', source: 'catalog_food', revision: 0 });
    const onDays = vi.fn();
    subscribeToDiaryWeek(UID, '2026-11-09', '2026-11-15', onDays);
    const weekPath = `users/${UID}/nutritionDailyLogs`;
    fireSnapshot(weekPath, { docs: [{ id: DATE, data: () => ({ localDate: DATE, timezone: 'UTC', totals: {}, loggedItemCount: 1 }) }] });
    await vi.waitFor(() => expect(onDays).toHaveBeenCalled());
    expect(indexMocks.reconcileFoodUsageForCompleteDay).toHaveBeenCalledWith(UID, DATE, [
      { id: 'item-1', foodId: 'flc_rice', source: 'catalog_food', revision: 0 },
    ], 'subscribeToDiaryWeek');
  });
});
