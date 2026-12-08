import { addDaysLocal, compareLocalDates, type LocalDate } from '../scheduleEngine/calendar';
import { mondayOfWeek, weekDates } from './calendarWeek';

/**
 * "Frequência semanal" (Home) — how many DISTINCT days of the current week
 * the user actually trained, over their weekly goal.
 *
 *     frequência = min(100, diasTreinados / metaSemanal × 100)
 *
 * Deliberately independent of the calendar's recommended weekdays. Under the
 * new training model those weekdays are a suggestion, never an obligation, so
 * training on a day that was not recommended counts exactly the same and
 * skipping a recommended day costs nothing beyond the day itself. That is the
 * whole difference from `src/home/streak.ts`'s `computeStreak`, which counts
 * prescribed obligations and is left untouched for adherence/progression.
 *
 * ## What counts as a trained day
 *
 * A day with at least one execution in a terminal, credited state —
 * `COMPLETED` or `PARTIALLY_COMPLETED`, the same pair every other credited
 * surface uses (`listCompletedWorkoutActivityDatesInRange`,
 * `authorizeMutation`'s earned-cycle accounting). `ABANDONED` and
 * `IN_PROGRESS` never count, and merely SELECTING a session writes no
 * execution at all, so it cannot count either.
 *
 * Counted by the day the session was PERFORMED, never by the day it was
 * scheduled for: those differ whenever a session was completed ahead of its
 * own opportunity, and the user trained on the day of the effort.
 *
 * Two sessions in one day are still one day — the unit is the day.
 *
 * ## Over-achievement is kept, not clamped away
 *
 * `percent` is capped at 100 so the ring never overflows, but `trainedDays`
 * and `extraDays` carry the real numbers so the UI can say "6 de 5".
 */

export interface WeeklyFrequency {
  /** Monday of the week this describes. */
  weekStartLocalDate: LocalDate;
  /** Distinct days trained in the week (uncapped). */
  trainedDays: number;
  /** The goal in force for this week; `null` when unknown/invalid. */
  goal: number | null;
  /** `0..100`, rounded to an integer; `null` when there is no usable goal. */
  percent: number | null;
  /** Days beyond the goal — `0` unless the goal was exceeded. */
  extraDays: number;
  /** True once `trainedDays >= goal`. */
  goalMet: boolean;
  /** The actual dates counted, in order — what the week strip highlights. */
  trainedLocalDates: LocalDate[];
}

/** Weekly goals outside this range are treated as unusable rather than clamped. */
const MIN_GOAL = 1;
const MAX_GOAL = 7;

export function isValidWeeklyGoal(value: unknown): value is number {
  return Number.isInteger(value) && (value as number) >= MIN_GOAL && (value as number) <= MAX_GOAL;
}

export interface WeeklyFrequencyInput {
  todayLocalDate: LocalDate;
  /** Weekly target. Absent/invalid yields `percent: null`, never a divide-by-zero or a fake 0%. */
  goal: number | null | undefined;
  /** Days with a credited execution, by PERFORMED date. May span more than this week. */
  performedLocalDates: ReadonlySet<LocalDate>;
  /**
   * Which week to describe, as an offset from the current one (`0` = this
   * week, `-1` = last week). Lets the same pure function serve history
   * without a second implementation.
   */
  weekOffset?: number;
}

export function computeWeeklyFrequency(input: WeeklyFrequencyInput): WeeklyFrequency {
  const weekStartLocalDate = addDaysLocal(mondayOfWeek(input.todayLocalDate), (input.weekOffset ?? 0) * 7);
  // Only elapsed days can have been trained; a future date in `performedLocalDates`
  // would be data corruption and is ignored rather than credited.
  const trainedLocalDates = weekDates(weekStartLocalDate).filter((localDate) =>
    compareLocalDates(localDate, input.todayLocalDate) <= 0 && input.performedLocalDates.has(localDate));
  const trainedDays = trainedLocalDates.length;
  const goal = isValidWeeklyGoal(input.goal) ? input.goal : null;

  return {
    weekStartLocalDate,
    trainedDays,
    goal,
    percent: goal === null ? null : Math.min(100, Math.round((trainedDays / goal) * 100)),
    extraDays: goal === null ? 0 : Math.max(0, trainedDays - goal),
    goalMet: goal !== null && trainedDays >= goal,
    trainedLocalDates,
  };
}

/**
 * The weekly goal in force during a given week, reconstructed from the
 * program instances that were actually active then.
 *
 * `workoutProgramState/scheduleConfig` is a single overwritten document with
 * no history, so it can never answer "what was the goal in March?". The goal
 * itself, however, is `prescribedTrainingFrequency` on
 * `workoutPrograms/{programId}` — a SEALED, immutable document — and its
 * period of validity is delimited by its instance's `activatedAt` /
 * `supersededAt`. Changing the weekly frequency goes through `ADAPT`, which
 * supersedes the instance and activates a new one, so every past week has a
 * recoverable goal with no new storage at all.
 *
 * Selection rule when several instances overlap one week: the instance that
 * covered the most days of that week wins; ties go to the most recent
 * activation, which is the one the user was actually looking at by week's end.
 * The current week deliberately uses the goal in force NOW — raising the goal
 * mid-week makes today's ring harder, it does not rewrite the week.
 *
 * "Most recent activation" is resolved from the REAL activation instant —
 * `activatedAtSeconds`/`activatedAtNanoseconds`, the exact `seconds`/
 * `nanoseconds` pair Firestore's `Timestamp` already carries — never from
 * `activatedAtLocalDate` alone (day-granularity, indistinguishable for two
 * instances activated the same day) and never from a derived millisecond
 * number: `Timestamp.toMillis()` loses precision (confirmed: two real,
 * distinct Firestore instants as little as ~1ns apart can map to the exact
 * same `double`, worse the further in the future the timestamp is), so
 * comparing the raw integer pair is what actually avoids an artificial tie
 * (Etapa 1B validação técnica, achado 1). An exact tie — the SAME
 * `(seconds, nanoseconds)` pair — is broken using `previousProgramInstanceId`,
 * never by input order; when the tied instances disagree AND no reliable
 * link exists, the result is reported as ambiguous rather than guessed
 * (docs Etapa 1B / A2, validação técnica achado 4).
 */
export interface ProgramInstanceGoalWindow {
  goal: number;
  /** Local date the instance became active (inclusive). */
  activatedAtLocalDate: LocalDate;
  /** Local date it was superseded (inclusive); `null` while still active. */
  supersededAtLocalDate: LocalDate | null;
  /**
   * Full activation instant, as persisted by Firestore: whole seconds since
   * epoch. THE primary chronology key, paired with `activatedAtNanoseconds`
   * below — together they preserve the instant exactly, with no precision
   * loss (never derive or compare a millisecond number from these).
   */
  activatedAtSeconds: number;
  /** The sub-second remainder (0..999,999,999), completing the instant above. */
  activatedAtNanoseconds: number;
  programInstanceId: string;
  /** `previousProgramInstanceId` as persisted on the instance; `null` for the first instance of a cycle. */
  previousProgramInstanceId: string | null;
}

/**
 * Exact, lossless comparison of two activation instants: `seconds` first,
 * `nanoseconds` only to break a tie on `seconds`. Both components are plain
 * integers in a range far below `Number.MAX_SAFE_INTEGER`, so this can never
 * misorder or artificially equate two distinct instants the way comparing
 * derived millisecond doubles can (Etapa 1B validação técnica, achado 1).
 */
export function compareActivationInstant(
  a: { activatedAtSeconds: number; activatedAtNanoseconds: number },
  b: { activatedAtSeconds: number; activatedAtNanoseconds: number },
): number {
  if (a.activatedAtSeconds !== b.activatedAtSeconds) return a.activatedAtSeconds - b.activatedAtSeconds;
  return a.activatedAtNanoseconds - b.activatedAtNanoseconds;
}

/**
 * Why a tied group of instances could not be reduced to one reliable winner.
 * Diagnostic only — every reason is handled identically by callers (treat as
 * "no reliable answer"), but distinguishing them matters for understanding
 * which situation actually occurred (docs Etapa 1B / A2, validação técnica
 * achado 4): `EXACT_TIE_NO_LINEAGE` is the ordinary case (two or more
 * instances share an instant and nothing links them, or the links that exist
 * don't cover them all); `LINEAGE_BRANCHING` and `LINEAGE_CYCLE` mean the
 * persisted `previousProgramInstanceId` data is itself inconsistent
 * (two instances claiming the same predecessor, or a circular reference) —
 * a data-integrity signal distinct from a plain unresolved tie.
 */
export type ChronologyAmbiguityReason = 'EXACT_TIE_NO_LINEAGE' | 'LINEAGE_BRANCHING' | 'LINEAGE_CYCLE';

export type ChronologyChainResolution =
  | { status: 'RESOLVED'; order: readonly string[] }
  | { status: 'AMBIGUOUS'; reason: ChronologyAmbiguityReason };

/**
 * Resolves which of several windows that are tied on every other criterion
 * activated LAST, using only the `previousProgramInstanceId` links the
 * instances themselves persisted — never input order, never a device clock.
 *
 * Returns the tied ids in chronological order (oldest → newest) when, and
 * only when, the tied set forms exactly one unbranched, acyclic chain
 * reconstructable from those links: every member but one has a predecessor
 * INSIDE the tied set, that predecessor relation has no branching (no two
 * members claim the same predecessor), and following it from the single
 * member with no predecessor visits every other member exactly once.
 *
 * Returns `AMBIGUOUS` (with a reason, see `ChronologyAmbiguityReason`) when
 * the tied set does not form such a chain — two unrelated instances that
 * happen to share an activation instant, a malformed/circular
 * `previousProgramInstanceId`, or more than one candidate chain. That is a
 * genuine structural ambiguity: the caller must treat it as "no reliable
 * answer", never guess an order (docs Etapa 1B §10).
 */
export function resolveTiedActivationOrder(
  tied: readonly { programInstanceId: string; previousProgramInstanceId: string | null }[],
): ChronologyChainResolution {
  if (tied.length <= 1) return { status: 'RESOLVED', order: tied.map((item) => item.programInstanceId) };
  const ids = new Set(tied.map((item) => item.programInstanceId));
  const successorOf = new Map<string, string>();
  for (const item of tied) {
    const previous = item.previousProgramInstanceId;
    if (previous === null || !ids.has(previous)) continue;
    // Two tied instances both claiming the same predecessor is branching,
    // not a chain — the data cannot distinguish which one is "next".
    if (successorOf.has(previous)) return { status: 'AMBIGUOUS', reason: 'LINEAGE_BRANCHING' };
    successorOf.set(previous, item.programInstanceId);
  }
  const roots = tied.filter((item) =>
    item.previousProgramInstanceId === null || !ids.has(item.previousProgramInstanceId));
  // Zero roots means every member points to another member inside the tied
  // set — only possible via a cycle.
  if (roots.length === 0) return { status: 'AMBIGUOUS', reason: 'LINEAGE_CYCLE' };
  // More than one root means at least two independent chains (or two
  // completely unlinked instances) that this data cannot order relative to
  // each other.
  if (roots.length > 1) return { status: 'AMBIGUOUS', reason: 'EXACT_TIE_NO_LINEAGE' };
  const order: string[] = [];
  const seen = new Set<string>();
  let current: string | undefined = roots[0].programInstanceId;
  while (current !== undefined) {
    if (seen.has(current)) return { status: 'AMBIGUOUS', reason: 'LINEAGE_CYCLE' };
    seen.add(current);
    order.push(current);
    current = successorOf.get(current);
  }
  return order.length === ids.size
    ? { status: 'RESOLVED', order }
    : { status: 'AMBIGUOUS', reason: 'EXACT_TIE_NO_LINEAGE' };
}

/**
 * Explicit contract for "what governs this week", replacing a plain
 * `number | null` so a legitimate absence of prescription can never be
 * confused with a window that exists but whose chronological identity could
 * not be determined (Etapa 1B / A2, validação técnica achado 4/5):
 *
 *  - `NO_WINDOW`: no instance covers this week at all — nothing was ever
 *    prescribed; the week is neither expected nor creditable (unchanged,
 *    pre-existing policy).
 *  - `RESOLVED`: the goal in force this week, determined reliably — either
 *    there was no tie, or a tie was broken by instant/lineage, or every tied
 *    candidate prescribed the SAME goal (the tie cannot change the answer,
 *    so it is not reported as ambiguous — docs Etapa 1B, achado 6).
 *  - `AMBIGUOUS`: a window DOES cover this week, but which of several tied
 *    instances governs it cannot be determined, AND they disagree on the
 *    goal — a materially unresolved week. Callers must never treat this the
 *    same as `NO_WINDOW`.
 */
export type WeeklyGoalOutcome =
  | { status: 'NO_WINDOW' }
  | { status: 'RESOLVED'; goal: number }
  | { status: 'AMBIGUOUS'; reason: ChronologyAmbiguityReason };

export function weeklyGoalForWeek(
  weekStartLocalDate: LocalDate,
  windows: readonly ProgramInstanceGoalWindow[],
): WeeklyGoalOutcome {
  const week = weekDates(weekStartLocalDate);
  let bestDays = 0;
  let candidates: ProgramInstanceGoalWindow[] = [];

  for (const window of windows) {
    if (!isValidWeeklyGoal(window.goal)) continue;
    const days = week.filter((localDate) =>
      compareLocalDates(localDate, window.activatedAtLocalDate) >= 0
      && (window.supersededAtLocalDate === null
        || compareLocalDates(localDate, window.supersededAtLocalDate) <= 0)).length;
    if (days === 0) continue;
    if (days > bestDays) {
      bestDays = days;
      candidates = [window];
    } else if (days === bestDays) {
      candidates.push(window);
    }
  }

  if (candidates.length === 0) return { status: 'NO_WINDOW' };
  if (candidates.length === 1) return { status: 'RESOLVED', goal: candidates[0].goal };

  // Several instances covered the week equally well: the one activated most
  // recently wins, resolved from the real instant — never from input order.
  const latest = candidates.reduce((best, item) => compareActivationInstant(item, best) > 0 ? item : best);
  const mostRecent = candidates.filter((item) => compareActivationInstant(item, latest) === 0);
  if (mostRecent.length === 1) return { status: 'RESOLVED', goal: mostRecent[0].goal };

  // Materiality (docs Etapa 1B, achado 6): if every exactly-tied candidate
  // prescribes the SAME goal, which one "wins" cannot change this week's
  // target — resolve normally instead of inventing an unnecessary ambiguity.
  const firstGoal = mostRecent[0].goal;
  if (mostRecent.every((item) => item.goal === firstGoal)) {
    return { status: 'RESOLVED', goal: firstGoal };
  }

  const chain = resolveTiedActivationOrder(mostRecent);
  if (chain.status === 'AMBIGUOUS') return chain;
  const winnerId = chain.order[chain.order.length - 1];
  return { status: 'RESOLVED', goal: mostRecent.find((item) => item.programInstanceId === winnerId)!.goal };
}
