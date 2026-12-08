import { addDaysLocal, compareLocalDates, type LocalDate } from '../scheduleEngine/calendar';
import { mondayOfWeek } from '../home/calendarWeek';
import {
  compareActivationInstant,
  resolveTiedActivationOrder,
  weeklyGoalForWeek,
  type ChronologyAmbiguityReason,
  type ProgramInstanceGoalWindow,
} from '../home/weeklyFrequency';
import type { ActiveTime, Adherence } from '../workoutLifecycle/types';
import { adherenceBasisPoints, computeAdherence } from './adherence';
import { computeActiveTimeTrace, inactivityThresholdDays } from './activeTime';
import { collectWeeklyTrainedDays } from './prescribedOpportunities';
import type { PrescribedSessionShape } from './sessionQualification';
import { PROGRESSION_V2_CONFIG, type ProgressionV2Config } from './config';

/**
 * Progression accounting for a whole TrainingCycle, across every
 * ProgramInstance that belonged to it.
 *
 * ## Why this module exists
 *
 * Changing the weekly frequency goes through ADAPT, which supersedes the
 * active ProgramInstance and activates a new one INSIDE THE SAME TrainingCycle
 * (`adaptWorkoutProgram` passes `expectedCycleId` and deliberately no
 * `nextCycle`; the authority's ADAPT grant writes the new instance with the
 * same `cycleId`). The domain was therefore always cycle-scoped — but every
 * reader was instance-scoped: Active Time started at
 * `activeInstance.activatedAt` and adherence only ever saw that one instance's
 * executions. So adapting a routine silently reset the progress the user had
 * already earned, which is the defect this module removes.
 *
 * Everything here is cycle-scoped and nothing is carried ACROSS cycles: the
 * caller passes the windows of ONE cycle, and an earned evolution (which does
 * open a new cycle) therefore starts from zero exactly as before.
 *
 * ## The rule, stated once
 *
 *     meta(semana)     = min(frequência vigente naquela semana, dias ativos na semana)
 *     cumprido(semana) = min(meta(semana), dias DISTINTOS treinados na semana)
 *     ratio            = Σ cumprido / Σ meta        (capped at 1.0)
 *
 * It is the same rule for every account — there is no fixed/flexible/pilot
 * variant. Recommended weekdays are recommendations: they are not an input to
 * this calculation at all.
 *
 * ## What keeps history honest
 *
 * - The frequency used for a week is the one that was IN FORCE that week,
 *   reconstructed by `weeklyGoalForWeek` from the instances' immutable
 *   `activatedAt`/`supersededAt` windows and their sealed
 *   `prescribedTrainingFrequency`. A frequency change therefore never
 *   rewrites an older week's goal.
 * - `weeklyGoalForWeek` returns exactly ONE goal per week, so the week in
 *   which the frequency changed — mid-week included — can never produce two
 *   full targets.
 * - Trained DAYS are unioned across instances before being capped, so two
 *   instances of the same cycle holding a record for the same date credit one
 *   day, never two.
 * - Every integrity guard of the single-instance counter is preserved per
 *   instance: the execution must belong to that instance, a matching
 *   `COMPLETED` schedule-ledger event must exist, and
 *   `isValidProgressionSessionAgainstPrescription` must accept it against
 *   that instance's own immutable prescription snapshot. Nothing here reads a
 *   counter that was ever displayed in the UI.
 */

export interface CycleInstanceProgressionWindow {
  programInstanceId: string;
  /** Local date the instance became active (inclusive). */
  activatedAtLocalDate: LocalDate;
  /** Local date it was superseded (inclusive); `null` while still active. */
  supersededAtLocalDate: LocalDate | null;
  /**
   * Full activation instant, as persisted by Firestore (whole seconds since
   * epoch). THE primary chronology key for `windowInForceOn` and
   * `cycleStartLocalDate` — `activatedAtLocalDate` is day-granularity and
   * cannot order two instances activated the same day (docs Etapa 1B / A2).
   * Paired with `activatedAtNanoseconds`; never derive or compare a
   * millisecond number from these — see `compareActivationInstant`.
   */
  activatedAtSeconds: number;
  /** The sub-second remainder (0..999,999,999), completing the instant above. */
  activatedAtNanoseconds: number;
  /** `previousProgramInstanceId` as persisted; `null` for the first instance of a cycle. */
  previousProgramInstanceId: string | null;
  /** Sealed weekly goal of this instance's program. */
  prescribedTrainingFrequency: number;
  /** This instance's immutable prescription, for session qualification. */
  prescribedSessions: readonly PrescribedSessionShape[];
}

export interface CycleProgressionExecution {
  programInstanceId?: string;
  sessionIndex: number;
  scheduledLocalDate: string;
  performedLocalDate?: string;
  status: 'IN_PROGRESS' | 'COMPLETED' | 'PARTIALLY_COMPLETED' | 'ABANDONED';
  exercises: readonly {
    exerciseIndex?: number;
    exerciseId?: string;
    prescribedExerciseId?: string;
    sets: readonly { setIndex?: number; status: 'PENDING' | 'COMPLETED' | 'SKIPPED' }[];
  }[];
}

export interface CycleProgressionScheduleEvent {
  type: 'COMPLETED' | 'SKIPPED' | 'MISS_RESOLVED' | 'REPOSITIONED';
  programInstanceId?: string;
  sessionIndex: number;
  scheduledDate: string;
}

export interface CycleProgression {
  /** Local date the cycle's FIRST instance activated — the window's origin. */
  cycleStartLocalDate: LocalDate;
  activeTime: ActiveTime;
  countedDates: ReadonlySet<LocalDate>;
  /** Monday -> target, one entry per week with a usable goal. */
  weeklyTargets: ReadonlyMap<LocalDate, number>;
  expectedSessions: number;
  validSessionCount: number;
  adherence: Adherence;
  /**
   * The SAME integer the EARN authority records in the immutable ledger
   * (`adherenceBasisPoints`). Exposed so every caller transports or displays
   * this one value instead of re-deriving it from `adherence.ratio`.
   */
  adherenceAtEarnBp: number;
  /** Distinct credited training days, deduplicated across instances. */
  trainedLocalDates: ReadonlySet<LocalDate>;
  /**
   * Consecutive untrained days that would freeze Active Time, as of TODAY
   * (`null` = never). Diagnostics only — the walk itself resolves the
   * threshold per day from the window in force then, see
   * `cycleInactivityDayThresholdAt`.
   */
  inactivityDayThreshold: number | null;
}

/**
 * Result of reconstructing every week's target for a cycle.
 *
 * `targets` covers every week with a reliably-determined goal — unchanged
 * contract. `ambiguousWeeks` is new (Etapa 1B / A2, validação técnica achado
 * 4/5): a week lands here, NEVER silently in neither set, when a window DOES
 * cover it but which instance governs it could not be determined AND that
 * genuinely changes the goal. This must never be confused with a week simply
 * absent from `targets` because no window covers it at all — see
 * `computeCycleProgression`, which treats an ambiguous week as materially
 * unavailable for the WHOLE cycle, never as "zero target".
 */
export interface CycleWeeklyTargetsResult {
  /** Monday -> target, one entry per week with a reliably usable goal. */
  targets: ReadonlyMap<LocalDate, number>;
  /** Weeks a window covers, but whose governing instance is genuinely ambiguous. */
  ambiguousWeeks: ReadonlySet<LocalDate>;
}

/**
 * Per-week targets for a cycle whose weekly goal may have changed partway
 * through.
 *
 * `min(meta, dias ativos)` is what keeps a partial week honest: the week a
 * cycle starts mid-Thursday expects at most the days it actually had, and the
 * week still in progress expects at most the days elapsed. A week whose goal
 * cannot be reconstructed because NO instance covers it (`NO_WINDOW`) yields
 * NO target — it is neither expected nor creditable, which is strictly safer
 * than inventing a denominator. A week whose goal is genuinely `AMBIGUOUS` is
 * reported separately (see `CycleWeeklyTargetsResult`), never folded into the
 * same "no target" bucket.
 */
export function buildCycleWeeklyTargets(input: {
  countedActiveDates: ReadonlySet<LocalDate>;
  goalWindows: readonly ProgramInstanceGoalWindow[];
}): CycleWeeklyTargetsResult {
  const activeDaysByWeek = new Map<LocalDate, number>();
  for (const date of input.countedActiveDates) {
    const week = mondayOfWeek(date);
    activeDaysByWeek.set(week, (activeDaysByWeek.get(week) ?? 0) + 1);
  }
  const targets = new Map<LocalDate, number>();
  const ambiguousWeeks = new Set<LocalDate>();
  for (const [week, activeDays] of activeDaysByWeek) {
    const outcome = weeklyGoalForWeek(week, input.goalWindows);
    if (outcome.status === 'NO_WINDOW') continue;
    if (outcome.status === 'AMBIGUOUS') { ambiguousWeeks.add(week); continue; }
    targets.set(week, Math.min(outcome.goal, activeDays));
  }
  return { targets, ambiguousWeeks };
}

function goalWindowsOf(
  windows: readonly CycleInstanceProgressionWindow[],
): ProgramInstanceGoalWindow[] {
  return windows.map((window) => ({
    goal: window.prescribedTrainingFrequency,
    activatedAtLocalDate: window.activatedAtLocalDate,
    supersededAtLocalDate: window.supersededAtLocalDate,
    activatedAtSeconds: window.activatedAtSeconds,
    activatedAtNanoseconds: window.activatedAtNanoseconds,
    programInstanceId: window.programInstanceId,
    previousProgramInstanceId: window.previousProgramInstanceId,
  }));
}

/**
 * Explicit contract for "the window in force on `date`" — see
 * `WeeklyGoalOutcome` in `weeklyFrequency.ts` for the same shape applied to a
 * week instead of a day (Etapa 1B / A2, validação técnica achado 4/5):
 *
 *  - `NO_WINDOW`: no instance had activated yet by `date` — a legitimate
 *    absence (e.g. before the cycle's own start), never ambiguity.
 *  - `RESOLVED`: the governing window, determined reliably — no tie, a tie
 *    broken by instant/lineage, or every tied candidate prescribed the SAME
 *    `prescribedTrainingFrequency` (the only field this window's callers
 *    read) — in which case which one "wins" cannot change the answer, so it
 *    is not reported as ambiguous (achado 6).
 *  - `AMBIGUOUS`: two or more windows are tied for `date` AND disagree on
 *    `prescribedTrainingFrequency`, with no reliable lineage to break the
 *    tie. Callers must never treat this the same as `NO_WINDOW`.
 */
export type WindowInForceOutcome =
  | { status: 'NO_WINDOW' }
  | { status: 'RESOLVED'; window: CycleInstanceProgressionWindow }
  | { status: 'AMBIGUOUS'; reason: ChronologyAmbiguityReason };

/**
 * The ProgramInstance window that was in force on `date`.
 *
 * Windows are `[activatedAt, supersededAt]` inclusive on both ends, and an
 * ADAPT writes the same instant as one window's `supersededAt` and the next
 * one's `activatedAt` — so the changeover day belongs to both. Among every
 * window that had already activated by `date`, the one with the GREATEST
 * real activation instant wins — compared via `compareActivationInstant`
 * (exact `seconds`/`nanoseconds`, never a derived millisecond number — a
 * `Timestamp.toMillis()`-based comparison was proven to equate two distinct
 * real instants, Etapa 1B validação técnica achado 1), never the local date
 * (day-granularity, indistinguishable for same-day instances) and never the
 * position `windows` happens to arrive in (docs Etapa 1B / A2: the backend
 * reader has no `orderBy` on this query, so that position is the Firestore
 * document order, unrelated to chronology).
 *
 * Independent of `windows`' order: every candidate is scanned and compared
 * by instant, so passing the same set in any order yields the same result.
 * An exact-instant tie (only expected between the two instances of a single
 * ADAPT, which share one transaction's server timestamp) is broken via
 * `previousProgramInstanceId`, falling back first to a materiality check
 * (see `WindowInForceOutcome`) and only then to `AMBIGUOUS`.
 */
function windowInForceOn(
  windows: readonly CycleInstanceProgressionWindow[],
  date: LocalDate,
): WindowInForceOutcome {
  const eligible = windows.filter((window) => compareLocalDates(window.activatedAtLocalDate, date) <= 0);
  if (eligible.length === 0) return { status: 'NO_WINDOW' };
  if (eligible.length === 1) return { status: 'RESOLVED', window: eligible[0] };

  const latest = eligible.reduce((best, item) => compareActivationInstant(item, best) > 0 ? item : best);
  const mostRecent = eligible.filter((item) => compareActivationInstant(item, latest) === 0);
  if (mostRecent.length === 1) return { status: 'RESOLVED', window: mostRecent[0] };

  // Materiality (achado 6): `prescribedTrainingFrequency` is the ONLY field
  // this window's callers (`cycleInactivityDayThresholdAt`) read — if every
  // exactly-tied candidate agrees on it, the tie cannot change the answer.
  const firstFrequency = mostRecent[0].prescribedTrainingFrequency;
  if (mostRecent.every((item) => item.prescribedTrainingFrequency === firstFrequency)) {
    return { status: 'RESOLVED', window: mostRecent[0] };
  }

  const chain = resolveTiedActivationOrder(mostRecent);
  if (chain.status === 'AMBIGUOUS') return chain;
  const winnerId = chain.order[chain.order.length - 1];
  return { status: 'RESOLVED', window: mostRecent.find((item) => item.programInstanceId === winnerId)! };
}

/**
 * The inactivity tolerance in force on each day of the cycle.
 *
 * Deliberately NOT a single value for the whole cycle. Taking one — the
 * lowest frequency the cycle ever prescribed was the first attempt — makes a
 * pause decision depend on a LATER, unrelated choice: lowering the weekly
 * goal lengthened the tolerance retroactively, un-paused old silent
 * stretches, let those weeks back into the counted window carrying their own
 * historical goals with zero fulfilment, and so collapsed the ratio. Measured
 * on the real engine, a Beginner at 54 active days / 89.36% became 70 active
 * days / 68.85% — losing an eligibility they had already earned — purely by
 * adapting 6x to 1x.
 *
 * Resolving per day fixes it by construction: the answer for a given date
 * depends only on the window covering that date, which is immutable once
 * superseded. Successive frequency changes therefore cannot produce different
 * results for the same closed history, and the same history always yields the
 * same `countedDates`, `activeDays`, adherence and eligibility.
 *
 * A date with no usable prescribed frequency, or no window yet activated,
 * yields `NO_SIGNAL`/`NO_WINDOW` respectively — no signal, no false
 * inactivity (docs progression/07). A date whose governing window is
 * genuinely `AMBIGUOUS` is reported distinctly — see
 * `InactivityThresholdOutcome` — never folded into the same "no signal"
 * bucket a caller might otherwise treat as fully benign (Etapa 1B / A2,
 * validação técnica achado 4/5): `computeCycleProgression` below is the one
 * place that decides an ambiguous day make the WHOLE cycle's progression
 * materially unavailable, never this function itself.
 */
export type InactivityThresholdOutcome =
  | { status: 'NO_WINDOW' }
  | { status: 'NO_SIGNAL' }
  | { status: 'RESOLVED'; days: number }
  | { status: 'AMBIGUOUS'; reason: ChronologyAmbiguityReason };

export function cycleInactivityDayThresholdAt(
  windows: readonly CycleInstanceProgressionWindow[],
  config: ProgressionV2Config = PROGRESSION_V2_CONFIG,
): (date: LocalDate) => InactivityThresholdOutcome {
  const cache = new Map<LocalDate, InactivityThresholdOutcome>();
  return (date: LocalDate) => {
    const cached = cache.get(date);
    if (cached !== undefined) return cached;
    const outcome = windowInForceOn(windows, date);
    let resolved: InactivityThresholdOutcome;
    if (outcome.status === 'NO_WINDOW') resolved = { status: 'NO_WINDOW' };
    else if (outcome.status === 'AMBIGUOUS') resolved = outcome;
    else {
      const days = inactivityThresholdDays(outcome.window.prescribedTrainingFrequency, config);
      resolved = days === null ? { status: 'NO_SIGNAL' } : { status: 'RESOLVED', days };
    }
    cache.set(date, resolved);
    return resolved;
  };
}

/** Mirrors `activeTime.ts`'s own walk cap — no legitimate cycle spans more than ~10 years. */
const MAX_AMBIGUITY_WALK_DAYS = 3660;

export function computeCycleProgression(
  input: {
    windows: readonly CycleInstanceProgressionWindow[];
    todayLocalDate: LocalDate;
    /** Executions of every instance in the cycle, in any order. */
    executions: readonly CycleProgressionExecution[];
    /** Schedule-ledger events of every instance in the cycle, in any order. */
    scheduleEvents: readonly CycleProgressionScheduleEvent[];
  },
  config: ProgressionV2Config = PROGRESSION_V2_CONFIG,
): CycleProgression | null {
  if (input.windows.length === 0) return null;
  // The EARLIEST activation instant, compared exactly (seconds/nanoseconds —
  // never a derived millisecond number, never array order). Two windows
  // tied for earliest necessarily share the same `activatedAtLocalDate` (the
  // same real instant always maps to the same civil day), so which one the
  // reduce happens to keep on an exact tie can never change the extracted
  // date below — `cycleStartLocalDate` is therefore always deterministic,
  // with no lineage/ambiguity handling needed here (Etapa 1B validação
  // técnica achado 3).
  const earliestWindow = input.windows.reduce((earliest, item) =>
    compareActivationInstant(item, earliest) < 0 ? item : earliest);
  const cycleStartLocalDate = earliestWindow.activatedAtLocalDate;

  // Proof of ENGAGEMENT, not of credit: any recorded execution of any status
  // counts, on both the day it was scheduled for and the day it was actually
  // performed. Taking both is deliberate — an execution is evidence the user
  // showed up, and the stricter reading could only ever invent an absence.
  const engagementDates = new Set<LocalDate>();
  for (const execution of input.executions) {
    if (typeof execution.scheduledLocalDate === 'string') engagementDates.add(execution.scheduledLocalDate);
    if (typeof execution.performedLocalDate === 'string') engagementDates.add(execution.performedLocalDate);
  }

  const inactivityOutcomeAt = cycleInactivityDayThresholdAt(input.windows, config);
  // Adapter for `computeActiveTimeTrace`'s existing `number | null` contract
  // (unchanged) — `NO_WINDOW`/`NO_SIGNAL`/`AMBIGUOUS` all mean "no usable
  // threshold for this day" to the walk itself (never pause without a
  // resolved signal); whether an ambiguous day makes the WHOLE result
  // materially unavailable is decided below, once, after the walk.
  const inactivityDayThresholdAt = (date: LocalDate): number | null => {
    const outcome = inactivityOutcomeAt(date);
    return outcome.status === 'RESOLVED' ? outcome.days : null;
  };
  const trace = computeActiveTimeTrace({
    startDateInclusive: cycleStartLocalDate,
    todayLocalDate: input.todayLocalDate,
    inactivityDayThresholdAt,
    executionDates: engagementDates,
  }, config);

  // Material ambiguity, days: re-walks the SAME date range `computeActiveTimeTrace`
  // just walked (linear, and `inactivityOutcomeAt` already memoizes each date
  // from that walk, so this is a cheap cache read per day, never recomputed
  // chronology work) to check whether any day's governing window was
  // genuinely ambiguous. A single ambiguous day means the pause/active-day
  // accounting for the REST of the walk cannot be trusted either — an idle
  // streak that could not be judged on one day silently carries into every
  // later day's threshold check (Etapa 1B validação técnica achado 2) — so
  // this is a whole-cycle gate, not a per-day exclusion.
  let hasAmbiguousDay = false;
  {
    let cursor = cycleStartLocalDate;
    let guard = 0;
    while (compareLocalDates(cursor, input.todayLocalDate) <= 0 && guard < MAX_AMBIGUITY_WALK_DAYS) {
      if (inactivityOutcomeAt(cursor).status === 'AMBIGUOUS') { hasAmbiguousDay = true; break; }
      cursor = addDaysLocal(cursor, 1);
      guard += 1;
    }
  }

  const weeklyTargetsResult = buildCycleWeeklyTargets({
    countedActiveDates: trace.countedDates,
    goalWindows: goalWindowsOf(input.windows),
  });

  // Material ambiguity, weeks: an ambiguous week's goal would change
  // `expectedSessions`/`validSessionCount` for the WHOLE cycle (the ratio is
  // a single sum over every week, not scoped per week — Etapa 1B validação
  // técnica achado 2 demonstrated this moving the adherence ratio in either
  // direction depending on the hidden week's own fulfilment). Reusing the
  // EXISTING "unavailable" signal (`null`) this function already returns for
  // other reasons (no windows, in the callers below: history too large, too
  // many instances) rather than inventing a parallel one — every existing
  // caller (`evaluateProgressionV2ForUserFull`, `authoritativeEarnedFact`,
  // the evolution-approaching observer, the motivational-renewal window) is
  // already correct here, because they already treat `null` as "no reliable
  // decision", never as zero progress.
  if (hasAmbiguousDay || weeklyTargetsResult.ambiguousWeeks.size > 0) return null;
  const weeklyTargets = weeklyTargetsResult.targets;

  // Union of DAYS per week across instances: two instances of this cycle with
  // a credited record on the same date are one trained day.
  const trainedDaysByWeek = new Map<LocalDate, Set<LocalDate>>();
  for (const window of input.windows) {
    const perInstance = collectWeeklyTrainedDays({
      programInstanceId: window.programInstanceId,
      executions: input.executions,
      scheduleEvents: input.scheduleEvents,
      prescribedSessions: window.prescribedSessions,
      weeklyTargets,
    });
    for (const [week, days] of perInstance) {
      const merged = trainedDaysByWeek.get(week) ?? new Set<LocalDate>();
      for (const day of days) merged.add(day);
      trainedDaysByWeek.set(week, merged);
    }
  }

  let expectedSessions = 0;
  let validSessionCount = 0;
  for (const [week, target] of weeklyTargets) {
    expectedSessions += target;
    validSessionCount += Math.min(target, trainedDaysByWeek.get(week)?.size ?? 0);
  }

  const trainedLocalDates = new Set<LocalDate>();
  for (const days of trainedDaysByWeek.values()) {
    for (const day of days) trainedLocalDates.add(day);
  }

  return {
    cycleStartLocalDate,
    activeTime: trace.activeTime,
    countedDates: trace.countedDates,
    weeklyTargets,
    expectedSessions,
    validSessionCount,
    adherence: computeAdherence(validSessionCount, expectedSessions, config),
    adherenceAtEarnBp: adherenceBasisPoints(validSessionCount, expectedSessions),
    trainedLocalDates,
    inactivityDayThreshold: inactivityDayThresholdAt(input.todayLocalDate),
  };
}
