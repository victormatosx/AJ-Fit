import { NUTRITION_MEAL_SLOTS, type NutritionLoggedMeal, type NutritionMealSlot, type NutritionTotals } from '../../types/nutrition';
import type { NutritionPlanDoc } from '../../services/nutritionPlans';
import { diaryFollowedCount, diarySlotSummary, type DiaryFollowedCount, type DiarySlotSummary } from './diaryModel';
import { nextPlanMeal } from './planView';

/**
 * The minimal shape every helper below actually needs — matches the
 * generic `{ meals: NutritionLoggedMeal<T>[] } | null` convention already
 * used by `nextPlanMeal`/`diarySlotSummary`/`diaryFollowedCount`, rather
 * than requiring the full `NutritionDailyLogDoc` (with its Firestore
 * `Timestamp`-typed fields) — keeps this module testable with plain fixture
 * objects.
 */
type DiaryLike<T> = { totals: NutritionTotals; meals: NutritionLoggedMeal<T>[] };

/**
 * Today's diary as a caller sees it, collapsed to exactly the three states
 * `NutritionHomeScreen` can render differently (`docs/audits/
 * visual-integrity-foundation-hardening.md` §2):
 *
 * - `'pending'` — not yet resolved for the current identity (includes the
 *   "identity just changed, effects haven't resubscribed yet" window).
 * - `'error'` — the subscription failed AND nothing had ever resolved for
 *   this identity before the failure. There is no valid data to fall back
 *   to, so this must render a neutral, recoverable state — never a
 *   fabricated zero/empty.
 * - `'resolved'` — a real value exists, either because it just resolved or
 *   because it was retained from before an error that happened on a LATER
 *   revalidation attempt (Firestore's `onSnapshot` error callback is
 *   terminal for that listener — see `subscribeToDiaryDay` — so an error
 *   after a successful resolution can only ever be a dead-end for future
 *   updates, never a reason to discard what was already shown). `stale`
 *   marks exactly this case: the listener that produced `value` is dead
 *   (transient error, not definitive — a definitive error invalidates the
 *   value entirely instead, see `NutritionShell`'s `isDefinitiveFirestoreError`
 *   handling) and nothing will refresh it again until a new subscription
 *   starts (identity change or an explicit retry). Without `stale`, once
 *   `loaded` ever becomes `true` the status is pinned to `'resolved'`
 *   forever for that identity — a LATER terminal error had no way to
 *   surface at all, so `onRetryTodayDiary` became permanently unreachable
 *   the moment any data had ever loaded once
 *   (`docs/audits/visual-integrity-foundation-hardening.md` §27, Etapa 3
 *   foundation-pendency check #2).
 */
export type TodayDiarySource<T> =
  | { status: 'pending' }
  | { status: 'error' }
  | { status: 'resolved'; value: DiaryLike<T> | null; stale: boolean };

/**
 * Builds a `TodayDiarySource` from the raw pieces `NutritionShell` tracks —
 * kept as a pure function so this resolution order (identity change wins
 * over everything, then loaded, then error) is independently testable
 * without mounting the shell.
 */
export function resolveTodayDiarySource<T>(args: {
  loaded: boolean;
  error: boolean;
  value: DiaryLike<T> | null | undefined;
  /** From `useIdentityJustChanged` — forces 'pending' even if `loaded`/`error` still reflect the PREVIOUS identity (stale until this identity's effects run). */
  identityJustChanged: boolean;
}): TodayDiarySource<T> {
  if (args.identityJustChanged) return { status: 'pending' };
  if (args.loaded) return { status: 'resolved', value: args.value ?? null, stale: args.error };
  if (args.error) return { status: 'error' };
  return { status: 'pending' };
}

export interface NutritionHomeMealRow {
  slot: NutritionMealSlot;
  /**
   * `'pending'` — today's diary has not resolved yet; this row's real state
   * is unknown and must render neutrally (never as checked-off, never as
   * "empty"). `'empty'`/`'logged'` are only reachable once the diary has
   * resolved for the current identity.
   */
  status: 'pending' | 'empty' | 'logged';
  summary: DiarySlotSummary | null;
  isNext: boolean;
}

export interface NutritionHomePresentation {
  /** Mirrors the input `TodayDiarySource['status']` — kept on the output so the screen doesn't need to re-derive it. */
  diaryStatus: 'pending' | 'error' | 'resolved';
  /** `true` only when `diaryStatus === 'resolved'` AND the listener behind it has since died (transient error after a successful load) — the data shown is real but frozen; a retry affordance must stay reachable, not just while `diaryStatus === 'error'`. */
  diaryStale: boolean;
  /** `null` while pending/error — never a fabricated zero. */
  consumed: NutritionTotals | null;
  next: ReturnType<typeof nextPlanMeal>;
  followed: DiaryFollowedCount | null;
  loggedMealCount: number | null;
  mealRows: NutritionHomeMealRow[];
}

/**
 * Pure derivation of everything on `NutritionHomeScreen`'s `'plan'` branch
 * that depends on today's diary — extracted so the pending/error/resolved
 * distinction (`docs/audits/visual-integrity-and-navigation-audit.md` §6/§8,
 * `docs/audits/visual-integrity-foundation-hardening.md` §2) is exercised
 * directly in tests, without mounting the screen.
 */
export function deriveNutritionHomePresentation<T>(
  plan: Pick<NutritionPlanDoc, 'meals'>, todayDiary: TodayDiarySource<T>,
): NutritionHomePresentation {
  const resolvedDiary = todayDiary.status === 'resolved' ? todayDiary.value : null;
  const hasData = todayDiary.status === 'resolved';
  const consumed: NutritionTotals | null = hasData
    ? (resolvedDiary?.totals ?? { kcal: 0, proteinG: 0, carbsG: 0, fatG: 0, fiberG: 0 })
    : null;
  const next = hasData ? nextPlanMeal(plan, resolvedDiary) : null;
  const followed = hasData ? diaryFollowedCount(resolvedDiary) : null;
  const orderedMeals = [...plan.meals].sort((a, b) => NUTRITION_MEAL_SLOTS.indexOf(a.slot) - NUTRITION_MEAL_SLOTS.indexOf(b.slot));
  const loggedMealCount = hasData ? orderedMeals.filter((meal) => diarySlotSummary(resolvedDiary, meal.slot) != null).length : null;
  const mealRows: NutritionHomeMealRow[] = orderedMeals.map((meal) => {
    if (!hasData) return { slot: meal.slot, status: 'pending', summary: null, isNext: false };
    const summary = diarySlotSummary(resolvedDiary, meal.slot);
    return { slot: meal.slot, status: summary ? 'logged' : 'empty', summary, isNext: !summary && next?.slot === meal.slot };
  });
  const diaryStale = todayDiary.status === 'resolved' && todayDiary.stale;
  return { diaryStatus: todayDiary.status, diaryStale, consumed, next, followed, loggedMealCount, mealRows };
}
