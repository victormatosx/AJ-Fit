import { describe, expect, it } from 'vitest';
import type { NutritionLoggedFoodItem, NutritionMeal } from '../../../types/nutrition';
import { replaceMealItems, sumItemTotals } from '../diaryModel';
import { deriveNutritionHomePresentation, resolveTodayDiarySource, type TodayDiarySource } from '../homePresentation';

function loggedItem(id: string): NutritionLoggedFoodItem<null> {
  return { id, foodId: id, grams: 100, source: 'catalog_food', snapshot: { name: id, kcal: 100, proteinG: 5, carbsG: 10, fatG: 2, fiberG: 1 }, loggedAt: null };
}

const totals = { kcal: 500, proteinG: 30, carbsG: 50, fatG: 15, fiberG: 8 };

function planMeal(slot: NutritionMeal['slot']): NutritionMeal {
  return {
    slot, recommendedOptionId: `${slot}-1`,
    options: [{ id: `${slot}-1`, foods: [{ name: 'A', quantity: 100, unit: 'g', preparationNote: '', estimatedNutrition: { kcal: 100, proteinG: 5, carbsG: 10, fatG: 2, fiberG: 2 }, allergens: [] }], totals }],
  };
}

const plan = { meals: [planMeal('breakfast'), planMeal('lunch'), planMeal('dinner')] };

const PENDING: TodayDiarySource<null> = { status: 'pending' };
const ERROR: TodayDiarySource<null> = { status: 'error' };
function resolved(value: { meals: ReturnType<typeof replaceMealItems<null>>; totals: ReturnType<typeof sumItemTotals> } | null, stale = false): TodayDiarySource<null> {
  return { status: 'resolved', value, stale };
}

function dayWithLogged(slot: NutritionMeal['slot'], itemId = 'i1') {
  // `NutritionDailyLogDoc.totals` is the day doc's own top-level aggregate
  // (not re-derived from `meals` by the presentation layer) — a fixture
  // without it would silently fall back to the "resolved empty" zero
  // totals and mask a real bug, so it is computed here the same way the
  // backend does (`sumItemTotals` over every logged item).
  const meals = replaceMealItems<null>([], slot, [loggedItem(itemId)]);
  return { meals, totals: sumItemTotals(meals.flatMap((meal) => meal.items)) };
}

describe('deriveNutritionHomePresentation — pending / error / resolved diary', () => {
  it('while pending: no fabricated zero consumption, no guessed next meal, every row neutral', () => {
    const result = deriveNutritionHomePresentation(plan, PENDING);
    expect(result.diaryStatus).toBe('pending');
    expect(result.consumed).toBeNull(); // never { kcal: 0, ... } — that would read as "nothing eaten"
    expect(result.next).toBeNull(); // never guesses breakfast while unresolved
    expect(result.followed).toBeNull();
    expect(result.loggedMealCount).toBeNull();
    expect(result.mealRows).toHaveLength(3);
    for (const row of result.mealRows) {
      expect(row.status).toBe('pending');
      expect(row.summary).toBeNull();
      expect(row.isNext).toBe(false); // never highlights a row as "next" while unresolved
    }
  });

  it('on error (never resolved for this identity): same neutral shape as pending — no fabricated data, distinct status for the screen to show a recoverable state', () => {
    const result = deriveNutritionHomePresentation(plan, ERROR);
    expect(result.diaryStatus).toBe('error');
    expect(result.consumed).toBeNull();
    expect(result.next).toBeNull();
    expect(result.mealRows.every((r) => r.status === 'pending')).toBe(true);
  });

  it('diary resolved and genuinely empty (null): zero consumption is real, breakfast is next, every row "empty"', () => {
    const result = deriveNutritionHomePresentation(plan, resolved(null));
    expect(result.diaryStatus).toBe('resolved');
    expect(result.consumed).toEqual({ kcal: 0, proteinG: 0, carbsG: 0, fatG: 0, fiberG: 0 });
    expect(result.next?.slot).toBe('breakfast');
    expect(result.loggedMealCount).toBe(0);
    expect(result.mealRows.map((r) => r.status)).toEqual(['empty', 'empty', 'empty']);
    expect(result.mealRows.find((r) => r.slot === 'breakfast')?.isNext).toBe(true);
  });

  it('diary resolved with data: real consumption, correct next meal, logged rows carry their summary', () => {
    const day = dayWithLogged('breakfast');
    const result = deriveNutritionHomePresentation(plan, resolved(day));
    expect(result.diaryStatus).toBe('resolved');
    expect(result.consumed).toEqual(day.totals);
    expect(result.consumed?.kcal).toBeGreaterThan(0); // not the zero-fallback
    expect(result.next?.slot).toBe('lunch'); // breakfast already logged
    expect(result.loggedMealCount).toBe(1);
    const breakfastRow = result.mealRows.find((r) => r.slot === 'breakfast');
    expect(breakfastRow?.status).toBe('logged');
    expect(breakfastRow?.summary?.itemCount).toBe(1);
    expect(result.mealRows.find((r) => r.slot === 'lunch')?.isNext).toBe(true);
  });

  it('diaryStale is true only once resolved AND the listener behind it has since died — retains the data but keeps a retry affordance reachable', () => {
    const day = dayWithLogged('breakfast');
    expect(deriveNutritionHomePresentation(plan, resolved(day, false)).diaryStale).toBe(false);
    const staleResolved = deriveNutritionHomePresentation(plan, resolved(day, true));
    expect(staleResolved.diaryStale).toBe(true);
    expect(staleResolved.consumed).toEqual(day.totals); // data stays visible, this is additive
    expect(deriveNutritionHomePresentation(plan, PENDING).diaryStale).toBe(false);
    expect(deriveNutritionHomePresentation(plan, ERROR).diaryStale).toBe(false);
  });

  it('every meal logged: next is null, no row is ever marked next, loggedMealCount reflects the real total', () => {
    let meals = replaceMealItems<null>([], 'breakfast', [loggedItem('a')]);
    meals = replaceMealItems<null>(meals, 'lunch', [loggedItem('b')]);
    meals = replaceMealItems<null>(meals, 'dinner', [loggedItem('c')]);
    const result = deriveNutritionHomePresentation(plan, resolved({ meals, totals: sumItemTotals(meals.flatMap((meal) => meal.items)) }));
    expect(result.next).toBeNull();
    expect(result.loggedMealCount).toBe(3);
    expect(result.mealRows.every((r) => !r.isNext)).toBe(true);
  });

  it('transition pending -> resolved-empty -> resolved-with-data never produces an intermediate state that contradicts the next one (monotonic reveal)', () => {
    // Simulates the exact sequence NutritionShell/NutritionHomeScreen go
    // through on a cold mount: plan resolves first (pending diary), then
    // the diary subscription's first snapshot lands (often empty — no
    // items logged yet today), then a real log arrives later in the
    // session. At no step should a LATER step's value have been visible
    // EARLIER (e.g. "0 kcal" shown before pending, or "lunch is next"
    // shown before breakfast was actually marked logged).
    const pending = deriveNutritionHomePresentation(plan, PENDING);
    const resolvedEmpty = deriveNutritionHomePresentation(plan, resolved(null));
    const resolvedWithData = deriveNutritionHomePresentation(plan, resolved(dayWithLogged('breakfast')));

    expect(pending.consumed).toBeNull();
    expect(resolvedEmpty.consumed).not.toBeNull();
    expect(resolvedWithData.next?.slot).not.toBe(resolvedEmpty.next?.slot);
    // The pending state must never claim a specific next meal that a later
    // resolved state then has to silently retract.
    expect(pending.next).toBeNull();
  });

  it('out-of-order resolution: a stale (earlier) diary value must never overwrite a later, more complete one — caller responsibility, verified at the pure-function boundary', () => {
    // `deriveNutritionHomePresentation` is a pure function of whatever
    // `TodayDiarySource` it is given "last" — it has no memory of its own.
    // Protection against literally out-of-order async delivery lives in
    // `NutritionShell`'s subscription effect (a single live `onSnapshot`
    // listener per identity, replaced wholesale on identity change — see
    // `subscribeToDiaryDay`'s own ordering test). This test documents that
    // boundary: feeding this function an earlier snapshot after a later
    // one simply reflects whatever was passed, by design.
    const later = deriveNutritionHomePresentation(plan, resolved(dayWithLogged('breakfast')));
    const earlier = deriveNutritionHomePresentation(plan, resolved(null));
    expect(later.next?.slot).toBe('lunch');
    expect(earlier.next?.slot).toBe('breakfast');
  });
});

describe('resolveTodayDiarySource', () => {
  it('identity-just-changed wins over everything else — forces pending even if loaded/error still reflect the PREVIOUS identity', () => {
    expect(resolveTodayDiarySource({ loaded: true, error: false, value: dayWithLogged('breakfast'), identityJustChanged: true }))
      .toEqual({ status: 'pending' });
    expect(resolveTodayDiarySource({ loaded: false, error: true, value: undefined, identityJustChanged: true }))
      .toEqual({ status: 'pending' });
  });

  it('loaded wins over error — a successful resolution that happened before a later revalidation error is still "resolved", but marked stale so a retry stays reachable', () => {
    const value = dayWithLogged('breakfast');
    expect(resolveTodayDiarySource({ loaded: true, error: true, value, identityJustChanged: false }))
      .toEqual({ status: 'resolved', value, stale: true });
  });

  it('a resolved-but-null value (genuinely empty day) is NOT coerced to error, even if the error flag happens to also be set — and is marked stale for the same reason', () => {
    expect(resolveTodayDiarySource({ loaded: true, error: true, value: null, identityJustChanged: false }))
      .toEqual({ status: 'resolved', value: null, stale: true });
  });

  it('loaded with no error at all is resolved and NOT stale', () => {
    const value = dayWithLogged('breakfast');
    expect(resolveTodayDiarySource({ loaded: true, error: false, value, identityJustChanged: false }))
      .toEqual({ status: 'resolved', value, stale: false });
  });

  it('error with nothing ever loaded for this identity yields "error", never a fabricated resolved-empty', () => {
    expect(resolveTodayDiarySource({ loaded: false, error: true, value: undefined, identityJustChanged: false }))
      .toEqual({ status: 'error' });
  });

  it('neither loaded, error, nor identity-changed: plain pending (initial subscribe, still in flight)', () => {
    expect(resolveTodayDiarySource({ loaded: false, error: false, value: undefined, identityJustChanged: false }))
      .toEqual({ status: 'pending' });
  });
});
