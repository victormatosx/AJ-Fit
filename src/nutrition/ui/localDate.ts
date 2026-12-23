/**
 * The diary works in the device's LOCAL calendar day, never UTC (round
 * brief part 1 — "O diário deve funcionar por data local do usuário, não
 * UTC puro"). `Date`'s local getters (not `toISOString`, which is UTC) are
 * the whole trick — no date library needed for this.
 */
function pad2(value: number): string {
  return value < 10 ? `0${value}` : String(value);
}

export function toLocalDateString(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

export function todayLocalDate(now: Date = new Date()): string {
  return toLocalDateString(now);
}

export function deviceTimeZone(): string {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone; }
  catch { return 'UTC'; }
}

/** `addDays(-1)`/`addDays(1)` for the diary's prev/next navigation — stays in local time throughout. */
export function shiftLocalDate(localDate: string, deltaDays: number): string {
  const [year, month, day] = localDate.split('-').map(Number);
  const shifted = new Date(year, month - 1, day);
  shifted.setDate(shifted.getDate() + deltaDays);
  return toLocalDateString(shifted);
}

/** Monday-first week used throughout Nutrition's diary and weekly summary. */
export function startOfLocalWeek(value: Date | string = new Date()): string {
  const date = typeof value === 'string'
    ? (() => {
      const [year, month, day] = value.split('-').map(Number);
      return new Date(year, month - 1, day);
    })()
    : new Date(value.getFullYear(), value.getMonth(), value.getDate());
  const daysSinceMonday = (date.getDay() + 6) % 7;
  date.setDate(date.getDate() - daysSinceMonday);
  return toLocalDateString(date);
}

export function localWeekDates(weekStartLocalDate: string): string[] {
  return Array.from({ length: 7 }, (_, index) => shiftLocalDate(weekStartLocalDate, index));
}

export function endOfLocalWeek(value: Date | string = new Date()): string {
  return shiftLocalDate(startOfLocalWeek(value), 6);
}

/** Blocks accidental logging into a date that hasn't happened yet (round brief §10). */
export function isFutureLocalDate(localDate: string, now: Date = new Date()): boolean {
  return localDate > todayLocalDate(now);
}

/**
 * Milliseconds until one second past the next local midnight — a one-shot
 * schedule target, not a polling interval. `now`'s getters (`getFullYear`/
 * `getMonth`/`getDate`) already resolve against the JS runtime's CURRENT
 * timezone offset, so this also picks up a timezone change for free (no
 * separate detection needed) the next time it's called. The +1s past
 * midnight avoids firing a tick early due to timer-granularity rounding —
 * callers should re-derive `todayLocalDate()` AFTER the timer fires, not
 * assume the date rolled at the scheduled instant.
 */
export function msUntilNextLocalMidnight(now: Date = new Date()): number {
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 1, 0);
  return next.getTime() - now.getTime();
}

/** `todayLocalDate()`, but a no-op (same reference-equal string) when unchanged — avoids a pointless `setState` identity churn in callers that resync on a timer/foreground event. */
export function resyncedTodayLocalDate(previous: string, now: Date = new Date()): string {
  const next = todayLocalDate(now);
  return next === previous ? previous : next;
}

/**
 * Schedules `onResync` to fire once at the next local midnight, then
 * reschedules itself for the FOLLOWING midnight after each fire — a
 * one-shot timer re-armed one time per day, never a polling interval.
 * Extracted out of `NutritionShell`'s effect so the scheduling/
 * rescheduling/cleanup behavior is testable with real timers
 * (`vi.useFakeTimers()`), independent of any React rendering.
 *
 * Returns a cleanup function that clears whichever timer is currently
 * pending — callers should return this directly from a `useEffect` with an
 * empty dependency array (mount/unmount only; `onResync` itself decides
 * what "today" means at FIRE time via `resyncedTodayLocalDate`, so it never
 * needs to be re-scheduled just because some other state changed).
 */
export function scheduleLocalMidnightResync(onResync: () => void): () => void {
  let timer: ReturnType<typeof setTimeout>;
  const scheduleNext = () => {
    timer = setTimeout(() => {
      onResync();
      scheduleNext();
    }, msUntilNextLocalMidnight());
  };
  scheduleNext();
  return () => clearTimeout(timer);
}
