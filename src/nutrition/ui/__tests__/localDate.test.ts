import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  endOfLocalWeek, isFutureLocalDate, localWeekDates, msUntilNextLocalMidnight, resyncedTodayLocalDate,
  scheduleLocalMidnightResync, shiftLocalDate, startOfLocalWeek, toLocalDateString, todayLocalDate,
} from '../localDate';

describe('toLocalDateString / todayLocalDate', () => {
  it('formats using LOCAL calendar fields, never UTC', () => {
    // 23:30 local time on Jan 5th must stay Jan 5th locally, even though
    // this same instant can already be Jan 6th in UTC — the whole point of
    // using local getters instead of toISOString() (round brief part 1).
    const localLateNight = new Date(2026, 0, 5, 23, 30, 0);
    expect(toLocalDateString(localLateNight)).toBe('2026-01-05');
  });

  it('pads single-digit month/day', () => {
    expect(toLocalDateString(new Date(2026, 0, 1))).toBe('2026-01-01');
  });

  it('todayLocalDate defaults to now and accepts an explicit date', () => {
    const fixed = new Date(2026, 5, 15);
    expect(todayLocalDate(fixed)).toBe('2026-06-15');
  });
});

describe('shiftLocalDate', () => {
  it('moves forward and backward across month/year boundaries', () => {
    expect(shiftLocalDate('2026-01-01', -1)).toBe('2025-12-31');
    expect(shiftLocalDate('2026-02-28', 1)).toBe('2026-03-01'); // 2026 is not a leap year
    expect(shiftLocalDate('2026-06-15', 0)).toBe('2026-06-15');
  });
});

describe('isFutureLocalDate', () => {
  it('blocks a date strictly after today, allows today and the past', () => {
    const now = new Date(2026, 5, 15);
    expect(isFutureLocalDate('2026-06-16', now)).toBe(true);
    expect(isFutureLocalDate('2026-06-15', now)).toBe(false);
    expect(isFutureLocalDate('2026-06-14', now)).toBe(false);
  });
});

describe('Monday-first local weeks', () => {
  it('keeps Monday and Sunday in the same week', () => {
    expect(startOfLocalWeek('2026-10-05')).toBe('2026-10-05');
    expect(startOfLocalWeek('2026-10-11')).toBe('2026-10-05');
    expect(endOfLocalWeek('2026-10-05')).toBe('2026-10-11');
  });

  it('crosses month and year boundaries without UTC conversion', () => {
    expect(localWeekDates('2025-12-29')).toEqual([
      '2025-12-29', '2025-12-30', '2025-12-31', '2026-01-01', '2026-01-02', '2026-01-03', '2026-01-04',
    ]);
    expect(startOfLocalWeek(new Date(2026, 2, 1, 23, 59))).toBe('2026-02-23');
  });
});

describe('msUntilNextLocalMidnight', () => {
  it('computes the exact distance to one second past local midnight', () => {
    const now = new Date(2026, 5, 15, 23, 0, 0, 0); // 23:00:00.000 on Jun 15
    // Target: Jun 16, 00:00:01.000 — 1 hour + 1 second away.
    expect(msUntilNextLocalMidnight(now)).toBe(60 * 60 * 1000 + 1000);
  });

  it('is always positive, even called at 23:59:59', () => {
    const now = new Date(2026, 5, 15, 23, 59, 59, 999);
    expect(msUntilNextLocalMidnight(now)).toBeGreaterThan(0);
  });

  it('crosses a month boundary correctly', () => {
    const now = new Date(2026, 0, 31, 22, 0, 0, 0); // Jan 31, 22:00
    expect(msUntilNextLocalMidnight(now)).toBe(2 * 60 * 60 * 1000 + 1000); // -> Feb 1, 00:00:01
  });

  it('crosses a year boundary correctly', () => {
    const now = new Date(2026, 11, 31, 22, 0, 0, 0); // Dec 31, 22:00
    const target = msUntilNextLocalMidnight(now);
    const expectedTarget = new Date(2027, 0, 1, 0, 0, 1, 0);
    expect(now.getTime() + target).toBe(expectedTarget.getTime());
  });

  it('resolves against whatever timezone offset the runtime currently has — no separate timezone-change detection needed, because `now`\'s local getters already reflect it', () => {
    // `Date`'s local getters (getFullYear/getMonth/getDate/...) always
    // resolve against the CURRENT runtime timezone at call time — this
    // function requires no DST/timezone-specific branch because it only
    // ever reasons in terms of those getters, never a raw UTC offset
    // calculation. Demonstrated here by confirming the day-boundary math is
    // insensitive to the actual wall-clock hour chosen, which is the only
    // thing a timezone shift could affect from this function's point of view.
    const beforeShift = new Date(2026, 2, 7, 20, 0, 0, 0); // pretend local time just BEFORE a hypothetical DST shift
    const afterShift = new Date(2026, 2, 7, 21, 0, 0, 0); // and just after, one wall-clock hour later
    // Both still correctly target the same calendar day's midnight+1s —
    // the function re-derives the target from each `now`'s own
    // year/month/date fields, not from a fixed elapsed-time calculation.
    const nextDay = new Date(2026, 2, 8, 0, 0, 1, 0);
    expect(beforeShift.getTime() + msUntilNextLocalMidnight(beforeShift)).toBe(nextDay.getTime());
    expect(afterShift.getTime() + msUntilNextLocalMidnight(afterShift)).toBe(nextDay.getTime());
  });
});

describe('resyncedTodayLocalDate', () => {
  it('returns the SAME reference when the day has not changed, to avoid a pointless setState identity churn', () => {
    const previous = '2026-06-15';
    const now = new Date(2026, 5, 15, 10, 0, 0);
    expect(resyncedTodayLocalDate(previous, now)).toBe(previous);
  });

  it('returns the new day string once the day has changed', () => {
    const previous = '2026-06-15';
    const now = new Date(2026, 5, 16, 0, 0, 5);
    expect(resyncedTodayLocalDate(previous, now)).toBe('2026-06-16');
  });
});

describe('scheduleLocalMidnightResync', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date(2026, 5, 15, 23, 0, 0, 0)); });
  afterEach(() => { vi.useRealTimers(); });

  it('fires exactly once at the scheduled moment — a continuously-active session (no AppState event) still rolls over', () => {
    const onResync = vi.fn();
    scheduleLocalMidnightResync(onResync);
    expect(onResync).not.toHaveBeenCalled();
    vi.advanceTimersByTime(60 * 60 * 1000 + 999); // 1ms short of the target
    expect(onResync).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onResync).toHaveBeenCalledTimes(1);
  });

  it('reschedules itself for the FOLLOWING midnight after firing — not a one-shot, not a polling interval', () => {
    const onResync = vi.fn();
    scheduleLocalMidnightResync(onResync);
    vi.advanceTimersByTime(60 * 60 * 1000 + 1000); // first midnight: now 2026-06-16 00:00:01
    expect(onResync).toHaveBeenCalledTimes(1);
    // Exactly one timer should be pending now, targeting the NEXT midnight
    // (2026-06-17 00:00:01) — roughly 24h minus the 1s already elapsed past
    // the previous target.
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(24 * 60 * 60 * 1000 - 1); // just short of the second rollover
    expect(onResync).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(onResync).toHaveBeenCalledTimes(2);
  });

  it('cleans up the pending timer — calling the returned function cancels the next scheduled fire', () => {
    const onResync = vi.fn();
    const cleanup = scheduleLocalMidnightResync(onResync);
    expect(vi.getTimerCount()).toBe(1);
    cleanup();
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(24 * 60 * 60 * 1000);
    expect(onResync).not.toHaveBeenCalled();
  });

  it('never has more than one timer pending at a time (not a polling loop)', () => {
    const onResync = vi.fn();
    scheduleLocalMidnightResync(onResync);
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(60 * 60 * 1000 + 1000);
    expect(vi.getTimerCount()).toBe(1); // the fire + reschedule replaced the old timer with exactly one new one, not zero or two
  });
});

describe('day/identity resync composition (simulating NutritionShell\'s actual usage)', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date(2026, 5, 15, 23, 0, 0, 0)); });
  afterEach(() => { vi.useRealTimers(); });

  it('a continuously-active session rolls `todayKey` over via the midnight timer alone', () => {
    let todayKey = todayLocalDate();
    scheduleLocalMidnightResync(() => { todayKey = resyncedTodayLocalDate(todayKey); });
    expect(todayKey).toBe('2026-06-15');
    vi.advanceTimersByTime(60 * 60 * 1000 + 1000);
    expect(todayKey).toBe('2026-06-16');
  });

  it('"return from background" resync (simulated directly, not via a real AppState event) also rolls the day over, independent of the midnight timer', () => {
    let todayKey = todayLocalDate();
    // Simulates time passing while the app was backgrounded (no timers
    // fire in the background on real devices) and then the AppState
    // 'active' handler running `resyncedTodayLocalDate` once on return.
    vi.setSystemTime(new Date(2026, 5, 17, 9, 0, 0, 0));
    todayKey = resyncedTodayLocalDate(todayKey);
    expect(todayKey).toBe('2026-06-17');
  });
});
