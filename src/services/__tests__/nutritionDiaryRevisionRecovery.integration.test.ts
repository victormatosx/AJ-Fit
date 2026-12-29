import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { FirebaseError } from 'firebase/app';
import {
  doc, getDoc, setDoc, Timestamp, type Firestore, type Transaction, type TransactionOptions, type DocumentReference,
} from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { sumItemTotals } from '../../nutrition/ui/diaryModel';
import type { NutritionTotals } from '../../types/nutrition';

function expectNutritionTotals(actual: NutritionTotals, expected: NutritionTotals) {
  const keys = ['kcal', 'proteinG', 'carbsG', 'fatG', 'fiberG'] as const;
  expect(Object.keys(actual).sort()).toEqual([...keys].sort());
  for (const key of keys) {
    expect(Number.isFinite(actual[key]), key).toBe(true);
    expect(Number.isFinite(expected[key]), key).toBe(true);
    // catalog/math.ts roundNutrition persists each item at 0.01 precision.
    // Aggregation order may introduce IEEE-754 noise; half that quantum is
    // the comparison boundary. A missing 0.01 nutrient unit still fails.
    expect(actual[key], key).toBeCloseTo(expected[key], 2);
  }
}

describe('diary aggregate assertion precision', () => {
  const totals: NutritionTotals = { kcal: 150, proteinG: 6, carbsG: 30, fatG: 1.5, fiberG: 3 };

  it('accepts only insignificant summation differences in every nutrient', () => {
    expect(() => expectNutritionTotals({ kcal: 150.00000000000003, proteinG: 6.000000000000001,
      carbsG: 30.000000000000004, fatG: 1.5000000000000002, fiberG: 3.0000000000000004 }, totals)).not.toThrow();
  });

  it.each(['kcal', 'proteinG', 'carbsG', 'fatG', 'fiberG'] as const)('rejects a real 0.01 difference in %s in either direction', key => {
    for (const delta of [-0.01, 0.01]) {
      expect(() => expectNutritionTotals({ ...totals, [key]: totals[key] + delta }, totals)).toThrow();
    }
  });

  it.each([NaN, Infinity, -Infinity])('rejects non-finite nutrients (%s)', value => {
    expect(() => expectNutritionTotals({ ...totals, fatG: value }, totals)).toThrow();
  });

  it('retains exact structural checks for missing or unexpected nutrients', () => {
    const missing: Partial<NutritionTotals> = { ...totals };
    delete missing.fiberG;
    expect(() => expectNutritionTotals(missing as NutritionTotals, totals)).toThrow();
    expect(() => expectNutritionTotals({ ...totals, unexpected: 0 } as NutritionTotals, totals)).toThrow();
  });
});

const hooks = vi.hoisted(() => ({
  before: undefined as undefined | ((database: Firestore) => Promise<void>),
  calls: new Map<Firestore, number>(),
  probes: 0,
  probeError: undefined as unknown,
}));

// Keep the real SDK, transactions and Rules. Only control conflict windows
// and inject transport errors; no mocked successful reads or commits.
vi.mock('firebase/firestore', async (importOriginal) => {
  const sdk = await importOriginal<typeof import('firebase/firestore')>();
  return {
    ...sdk,
    runTransaction: async <T>(database: Firestore, update: (transaction: Transaction) => Promise<T>, options?: TransactionOptions) => {
      hooks.calls.set(database, (hooks.calls.get(database) ?? 0) + 1);
      await hooks.before?.(database);
      return sdk.runTransaction(database, update, options);
    },
    getDocFromServer: async (reference: DocumentReference) => {
      hooks.probes += 1;
      if (hooks.probeError) throw hooks.probeError;
      return sdk.getDocFromServer(reference);
    },
  };
});

const enabled = !!process.env.FIRESTORE_EMULATOR_HOST;
const uid = 'diary-revision-recovery';
const date = '2026-10-05';
type Diary = typeof import('../nutritionDiary');

describe.skipIf(!enabled)('legacy diary revision recovery — real Rules and Firestore Emulator', () => {
  let env: RulesTestEnvironment;
  let a: Firestore;
  let b: Firestore;
  let first: Diary;
  let second: Diary;
  let itemId: string;

  const mealRef = () => doc(a, 'users', uid, 'nutritionDailyLogs', date, 'meals', 'lunch');
  const entryRef = () => doc(a, 'users', uid, 'nutritionDailyLogs', date, 'meals', 'lunch', 'items', itemId);
  const permission = () => new FirebaseError('permission-denied', 'controlled commit rejection');
  const edit = (service: Diary, grams: number, id = itemId) =>
    service.updateDiaryEntryGrams(uid, date, 'lunch', id, 'catalog_food', 'rice', grams);

  async function device(database: Firestore): Promise<Diary> {
    vi.resetModules();
    vi.doMock('../../lib/firebase', () => ({ db: database }));
    return import('../nutritionDiary');
  }

  async function consistent(expectedGrams?: number) {
    const day = await first.loadDiaryDay(uid, date);
    expect(day).not.toBeNull();
    const items = day!.meals.flatMap(meal => meal.items);
    expect(day!.loggedItemCount).toBe(items.length);
    expect(new Set(items.map(item => item.id)).size).toBe(items.length);
    expectNutritionTotals(day!.totals, sumItemTotals(items));
    for (const meal of day!.meals) expectNutritionTotals(meal.totals, sumItemTotals(meal.items));
    if (expectedGrams !== undefined) {
      expect(items.find(item => item.id === itemId)?.grams).toBe(expectedGrams);
    }
    return items;
  }

  // A real other-device commit advances the revision, followed by the exact
  // error code the SDK exposes for a rejected stale commit. The recovery
  // still has to prove the revision advance via an authenticated server read.
  function revisionConflicts(count: number, change?: () => Promise<unknown>) {
    let conflicts = 0;
    hooks.before = async database => {
      if (database !== a || conflicts >= count) return;
      conflicts += 1;
      if (change) await change();
      else await second.addDiaryFood(uid, date, 'lunch', 'catalog_food', 'rice', 10);
      throw permission();
    };
  }

  beforeAll(async () => {
    env = await initializeTestEnvironment({ projectId: 'ajfit-rules-test', firestore: {
      rules: readFileSync(resolve(process.cwd(), 'firestore.rules'), 'utf8'),
    } });
    a = env.authenticatedContext(uid).firestore() as unknown as Firestore;
    b = env.authenticatedContext(uid).firestore() as unknown as Firestore;
    first = await device(a);
    second = await device(b);
  });
  afterAll(async () => { vi.doUnmock('../../lib/firebase'); await env.cleanup(); });
  beforeEach(async () => {
    hooks.before = undefined; hooks.calls.clear(); hooks.probes = 0; hooks.probeError = undefined;
    await env.clearFirestore();
    await env.withSecurityRulesDisabled(async context => {
      const database = context.firestore();
      await setDoc(doc(database, 'users', uid), { marker: 'owner' });
      await setDoc(doc(database, 'users', 'other'), { marker: 'other' });
      await setDoc(doc(database, 'nutritionFoods', 'rice'), {
        id: 'rice', name: 'Rice', aliases: [], category: 'cereal',
        source: { type: 'manual', sourceId: 'rice', sourceName: 'fixture' },
        nutritionPer100g: { kcal: 100, proteinG: 4, carbsG: 20, fatG: 1, fiberG: 2 },
        dietaryFlags: { vegetarian: true, vegan: true, pescatarian: true }, allergens: [],
        generationStatus: 'approved', catalogVersion: 'test', searchPrefixes: ['ri'],
        createdAt: Timestamp.now(), updatedAt: Timestamp.now(),
      });
    });
    await first.addDiaryFood(uid, date, 'lunch', 'catalog_food', 'rice', 100);
    itemId = (await first.loadDiaryDay(uid, date))!.meals[0].items[0].id;
    hooks.calls.clear();
  });

  it('edits sequentially without a conflict probe or extra transaction', async () => {
    for (const grams of [120, 180, 150]) { await edit(first, grams); await consistent(grams); }
    expect(hooks.calls.get(a)).toBe(3);
    expect(hooks.probes).toBe(0);
    expect((await getDoc(mealRef())).get('itemsRevision')).toBe(4);
  });

  it('preserves invocation order for three simultaneous edits on this device', async () => {
    const observed: number[] = [];
    hooks.before = async database => {
      if (database === a) observed.push((await getDoc(entryRef())).get('grams'));
    };
    await Promise.all([edit(first, 120), edit(first, 180), edit(first, 150)]);
    expect(observed).toEqual([100, 120, 180]);
    expect(await consistent(150)).toHaveLength(1);
    expect(hooks.calls.get(a)).toBe(3);
    expect(hooks.probes).toBe(0);
    expect((await getDoc(mealRef())).get('itemsRevision')).toBe(4);
  });

  it('keeps the queue usable after a rejected edit', async () => {
    const denied = permission();
    let reject = true;
    hooks.before = async database => { if (database === a && reject) { reject = false; throw denied; } };
    const results = await Promise.allSettled([edit(first, 120), edit(first, 150)]);
    expect(results[0]).toEqual({ status: 'rejected', reason: denied });
    expect(results[1].status).toBe('fulfilled');
    await consistent(150);
    expect(hooks.calls.get(a)).toBe(2);
  });

  it('rebases only after confirmed revision conflicts, preserving other entries', async () => {
    revisionConflicts(3);
    await edit(first, 150);
    expect(await consistent(150)).toHaveLength(4);
    expect(hooks.calls.get(a)).toBe(4);
    expect(hooks.probes).toBe(3);
    expect((await getDoc(mealRef())).get('itemsRevision')).toBe(5);
  });

  it('stops at five attempts without a partial edit after successive conflicts', async () => {
    revisionConflicts(10);
    await expect(edit(first, 150)).rejects.toMatchObject({ code: 'permission-denied' });
    expect(hooks.calls.get(a)).toBe(5);
    expect(hooks.probes).toBe(4);
    expect(await consistent(100)).toHaveLength(6);
    expect((await getDoc(mealRef())).get('itemsRevision')).toBe(6);
  });

  it('does not replay an old edit over a newer edit from another device', async () => {
    revisionConflicts(1, () => edit(second, 210));
    await expect(edit(first, 150)).rejects.toThrow('DIARY_ITEM_CHANGED');
    await consistent(210);
    expect(hooks.calls.get(a)).toBe(1);
    expect(hooks.probes).toBe(1);
  });

  it('does not resurrect an entry deleted during recovery', async () => {
    revisionConflicts(1, () => second.removeDiaryEntry(uid, date, 'lunch', itemId));
    await expect(edit(first, 150)).rejects.toThrow('DIARY_ITEM_NOT_FOUND');
    expect((await getDoc(entryRef())).exists()).toBe(false);
    expect(await consistent()).toHaveLength(0);
  });

  it('does not recreate an entry moved to another meal during recovery', async () => {
    revisionConflicts(1, () => second.moveDiaryEntry(uid, date, 'lunch', 'dinner', itemId));
    await expect(edit(first, 150)).rejects.toThrow('DIARY_ITEM_NOT_FOUND');
    expect((await getDoc(entryRef())).exists()).toBe(false);
    expect(await consistent(100)).toHaveLength(1);
    expect((await first.loadDiaryDay(uid, date))!.meals[0].slot).toBe('dinner');
  });

  it('rejects a changed food identity rather than replacing the other food', async () => {
    revisionConflicts(1, async () => {
      await env.withSecurityRulesDisabled(async context => {
        const entry = doc(context.firestore(), 'users', uid, 'nutritionDailyLogs', date, 'meals', 'lunch', 'items', itemId);
        const meal = doc(context.firestore(), 'users', uid, 'nutritionDailyLogs', date, 'meals', 'lunch');
        await setDoc(entry, { foodId: 'replaced-food' }, { merge: true });
        await setDoc(meal, { itemsRevision: (await getDoc(meal)).get('itemsRevision') + 1 }, { merge: true });
      });
    });
    await expect(edit(first, 150)).rejects.toThrow('DIARY_ITEM_CHANGED');
    expect((await getDoc(entryRef())).get('foodId')).toBe('replaced-food');
    await consistent(100);
  });

  it.each(['permission-denied', 'unavailable'])('does not retry %s without a revision conflict', async code => {
    const failure = new FirebaseError(code, 'controlled failure');
    hooks.before = async database => { if (database === a) throw failure; };
    await expect(edit(first, 150)).rejects.toBe(failure);
    expect(hooks.calls.get(a)).toBe(1);
    expect(hooks.probes).toBe(code === 'permission-denied' ? 1 : 0);
    await consistent(100);
  });

  it('preserves the original authorization error if the confirming read fails', async () => {
    const failure = permission();
    hooks.before = async database => { if (database === a) throw failure; };
    hooks.probeError = new FirebaseError('unavailable', 'cannot confirm a conflict');
    await expect(edit(first, 150)).rejects.toBe(failure);
    expect(hooks.calls.get(a)).toBe(1);
    await consistent(100);
  });

  it('does not mask a genuine Rules rejection after another device enrolls the account', async () => {
    hooks.before = async database => {
      if (database !== a) return;
      await env.withSecurityRulesDisabled(async context => {
        await setDoc(doc(context.firestore(), 'users', uid, 'nutritionDiaryProtocol', 'current'), { schemaVersion: 1 });
      });
    };
    await expect(edit(first, 150)).rejects.toMatchObject({ code: 'permission-denied' });
    expect(hooks.calls.get(a)).toBe(1);
    expect(hooks.probes).toBe(1);
    await consistent(100);
  });

  it('retains quantity validation before any transaction', async () => {
    await expect(edit(first, -1)).rejects.toThrow('INVALID_GRAMS');
    expect(hooks.calls.get(a)).toBeUndefined();
    expect(hooks.probes).toBe(0);
    await consistent(100);
  });

  it('preserves user isolation and rejects missing entries without writing', async () => {
    await expect(first.updateDiaryEntryGrams('other', date, 'lunch', itemId, 'catalog_food', 'rice', 150))
      .rejects.toMatchObject({ code: 'permission-denied' });
    await expect(edit(first, 150, 'missing')).rejects.toThrow('DIARY_ITEM_NOT_FOUND');
    expect(hooks.calls.get(a)).toBeUndefined();
    await consistent(100);
  });

  it('keeps simultaneous edits of different entries from two devices', async () => {
    await first.addDiaryFood(uid, date, 'lunch', 'catalog_food', 'rice', 50);
    const otherId = (await consistent()).find(item => item.id !== itemId)!.id;
    let entered = 0;
    let release!: () => void;
    const barrier = new Promise<void>(resolveBarrier => { release = resolveBarrier; });
    hooks.before = async () => { if (++entered === 2) release(); await barrier; };
    await Promise.all([edit(first, 150), edit(second, 80, otherId)]);
    expect(await consistent(150)).toHaveLength(2);
    expect((await getDoc(doc(a, 'users', uid, 'nutritionDailyLogs', date, 'meals', 'lunch', 'items', otherId))).get('grams')).toBe(80);
  });

  it('surfaces a conflict instead of silently overwriting the winning same-entry device', async () => {
    let entered = 0;
    let release!: () => void;
    const barrier = new Promise<void>(resolveBarrier => { release = resolveBarrier; });
    hooks.before = async () => { if (++entered === 2) release(); await barrier; };
    const results = await Promise.allSettled([edit(first, 120), edit(second, 150)]);
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    const conflict = results.find(result => result.status === 'rejected') as PromiseRejectedResult;
    expect(conflict.reason.message).toBe('DIARY_ITEM_CHANGED');
    const winner = results[0].status === 'fulfilled' ? 120 : 150;
    await consistent(winner);
  });

  it('does not fall back to the legacy writer after transactional enrollment', async () => {
    await env.withSecurityRulesDisabled(async context => {
      await setDoc(doc(context.firestore(), 'users', uid, 'nutritionDiaryProtocol', 'current'), { schemaVersion: 1 });
    });
    const calls: unknown[] = [];
    vi.doMock('../nutritionDiaryProtocol', async importOriginal => ({
      ...await importOriginal<typeof import('../nutritionDiaryProtocol')>(),
      sendDiaryCommand: async (...args: unknown[]) => { calls.push(args); },
    }));
    try {
      const enrolled = await device(a);
      await edit(enrolled, 150);
      expect(calls).toEqual([[uid, expect.objectContaining({ action: 'edit', itemId, quantity: 150, expectedRevision: 0 })]]);
      expect(hooks.calls.get(a)).toBeUndefined();
      expect(hooks.probes).toBe(0);
      await consistent(100);
    } finally { vi.doUnmock('../nutritionDiaryProtocol'); }
  });
});
