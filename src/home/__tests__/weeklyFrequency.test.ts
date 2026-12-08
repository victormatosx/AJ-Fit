import { describe, expect, it } from 'vitest';

import {
  compareActivationInstant, computeWeeklyFrequency, isValidWeeklyGoal, resolveTiedActivationOrder, weeklyGoalForWeek,
} from '../weeklyFrequency';

// 2026-10-19 is a Monday; the week runs Mon 19 → Sun 25.
const MON = '2026-10-19';
const TUE = '2026-10-20';
const WED = '2026-10-21';
const THU = '2026-10-22';
const FRI = '2026-10-23';
const SAT = '2026-10-24';
const SUN = '2026-10-25';

const at = (today: string, dates: string[], goal: number | null | undefined = 5, weekOffset?: number) =>
  computeWeeklyFrequency({
    todayLocalDate: today,
    goal,
    performedLocalDates: new Set(dates),
    ...(weekOffset === undefined ? {} : { weekOffset }),
  });

describe('computeWeeklyFrequency — the exact table from the spec (goal 5)', () => {
  const cases: [string[], number][] = [
    [[], 0],
    [[MON], 20],
    [[MON, TUE], 40],
    [[MON, TUE, WED], 60],
    [[MON, TUE, WED, THU], 80],
    [[MON, TUE, WED, THU, FRI], 100],
  ];
  for (const [dates, percent] of cases) {
    it(`${dates.length} dias treinados = ${percent}%`, () => {
      expect(at(SUN, dates).percent).toBe(percent);
      expect(at(SUN, dates).trainedDays).toBe(dates.length);
    });
  }
});

describe('over-achievement is capped on screen but never lost', () => {
  it('caps six days at 100% and reports the extra day', () => {
    const result = at(SUN, [MON, TUE, WED, THU, FRI, SAT]);
    expect(result.percent).toBe(100);
    expect(result.trainedDays).toBe(6);
    expect(result.extraDays).toBe(1);
    expect(result.goalMet).toBe(true);
  });

  it('reports no extra days when the goal is exactly met', () => {
    expect(at(SUN, [MON, TUE, WED, THU, FRI]).extraDays).toBe(0);
  });

  it('handles a full week against a goal of 1', () => {
    const result = at(SUN, [MON, TUE, WED, THU, FRI, SAT, SUN], 1);
    expect(result.percent).toBe(100);
    expect(result.extraDays).toBe(6);
  });
});

describe('the unit is the DAY, not the session', () => {
  it('counts a day once no matter how many sessions it holds', () => {
    // The input is already a set of performed dates, so two sessions on
    // Monday reach this function as one entry — pinned here on purpose.
    expect(at(SUN, [MON]).trainedDays).toBe(1);
  });

  it('ignores which session (A/B/C) was performed — it is not an input at all', () => {
    expect(at(SUN, [MON, WED]).percent).toBe(40);
  });
});

describe('recommended weekdays are irrelevant', () => {
  it('credits a weekend day exactly like a weekday', () => {
    expect(at(SUN, [SAT, SUN]).percent).toBe(40);
  });

  it('never penalises training on days other than the recommended ones', () => {
    // No weekday set is accepted by this function; there is nothing to miss.
    expect(at(SUN, [TUE, THU, SAT]).percent).toBe(60);
  });
});

describe('week boundaries', () => {
  it('ignores days from the previous and next week', () => {
    const result = at(SUN, ['2026-10-18', MON, TUE, '2026-10-26']);
    expect(result.trainedDays).toBe(2);
    expect(result.trainedLocalDates).toEqual([MON, TUE]);
  });

  it('starts the week on Monday regardless of which day is today', () => {
    for (const today of [MON, WED, SUN]) {
      expect(at(today, []).weekStartLocalDate).toBe(MON);
    }
  });

  it('describes a past week with weekOffset', () => {
    const result = at(WED, ['2026-10-13', '2026-10-15'], 5, -1);
    expect(result.weekStartLocalDate).toBe('2026-10-12');
    expect(result.trainedDays).toBe(2);
    expect(result.percent).toBe(40);
  });

  it('crosses a month boundary', () => {
    // 2026-11-02 is a Monday; the previous week is Oct 26 → Nov 1.
    const result = computeWeeklyFrequency({
      todayLocalDate: '2026-11-04', goal: 3,
      performedLocalDates: new Set(['2026-10-28', '2026-11-01']), weekOffset: -1,
    });
    expect(result.weekStartLocalDate).toBe('2026-10-26');
    expect(result.trainedDays).toBe(2);
  });

  it('crosses a year boundary', () => {
    // 2026-12-28 is a Monday; the week runs into 2027-01-03.
    const result = computeWeeklyFrequency({
      todayLocalDate: '2027-01-03', goal: 2,
      performedLocalDates: new Set(['2026-12-30', '2027-01-02']),
    });
    expect(result.weekStartLocalDate).toBe('2026-12-28');
    expect(result.trainedDays).toBe(2);
    expect(result.percent).toBe(100);
  });
});

describe('mid-week reads only count elapsed days', () => {
  it('does not count a future day inside the current week', () => {
    const result = at(WED, [MON, TUE, FRI]);
    expect(result.trainedDays).toBe(2);
    expect(result.trainedLocalDates).toEqual([MON, TUE]);
  });

  it('counts today itself', () => {
    expect(at(WED, [MON, WED]).trainedDays).toBe(2);
  });
});

describe('invalid or absent goals degrade safely', () => {
  it('reports null percent instead of dividing by zero', () => {
    for (const goal of [null, undefined, 0, -3, 8, 2.5, Number.NaN]) {
      // Built directly so an `undefined` goal is really absent rather than
      // absorbed by the helper's default.
      const result = computeWeeklyFrequency({
        todayLocalDate: SUN, goal: goal as number, performedLocalDates: new Set([MON, TUE]),
      });
      expect(result.percent).toBeNull();
      expect(result.goal).toBeNull();
      expect(result.goalMet).toBe(false);
      expect(result.extraDays).toBe(0);
      // The real days trained are still reported — only the ratio is unknown.
      expect(result.trainedDays).toBe(2);
    }
  });

  it('validates goals independently', () => {
    expect(isValidWeeklyGoal(1)).toBe(true);
    expect(isValidWeeklyGoal(7)).toBe(true);
    for (const value of [0, 8, 1.5, '5', null, undefined]) expect(isValidWeeklyGoal(value)).toBe(false);
  });
});

describe('food logging never moves the frequency', () => {
  it('has no nutrition input at all', () => {
    // Structural guarantee: the only activity input is `performedLocalDates`.
    expect(Object.keys(at(SUN, [MON]))).not.toContain('nutrition');
    expect(at(SUN, []).percent).toBe(0);
  });
});

/** `ms` since epoch -> exact `{ seconds, nanoseconds }`, mirroring Firestore's own `Timestamp.fromMillis`. */
function instantOfMs(ms: number): { activatedAtSeconds: number; activatedAtNanoseconds: number } {
  const seconds = Math.floor(ms / 1000);
  const nanoseconds = Math.round((ms - seconds * 1000) * 1e6);
  return { activatedAtSeconds: seconds, activatedAtNanoseconds: nanoseconds };
}

/** Unwraps a `RESOLVED` goal, failing loudly on any other status — keeps the
 * happy-path assertions below exactly as readable as the old `number` return. */
function resolvedGoal(outcome: ReturnType<typeof weeklyGoalForWeek>): number {
  if (outcome.status !== 'RESOLVED') throw new Error(`expected RESOLVED, got ${outcome.status}`);
  return outcome.goal;
}

describe('weeklyGoalForWeek — historical goals from sealed program instances', () => {
  let nextId = 0;
  const window = (
    goal: number, from: string, to: string | null,
    extra?: { ms?: number; id?: string; previousProgramInstanceId?: string | null },
  ) => {
    nextId += 1;
    return {
      goal,
      activatedAtLocalDate: from,
      supersededAtLocalDate: to,
      // Derived from `from` by default so pre-existing cases (which never
      // share a calendar day) keep the same relative chronology they always
      // implied; tests of a genuine same-day tie override it explicitly.
      ...instantOfMs(extra?.ms ?? Date.parse(`${from}T00:00:00.000Z`)),
      programInstanceId: extra?.id ?? `wpi-${nextId}`,
      previousProgramInstanceId: extra?.previousProgramInstanceId ?? null,
    };
  };

  it('uses the only instance covering the week', () => {
    expect(resolvedGoal(weeklyGoalForWeek(MON, [window(3, '2026-09-01', null)]))).toBe(3);
  });

  it('prefers the instance that covered most of the week', () => {
    // Old 3x goal covers Mon–Tue; new 5x goal covers Wed–Sun.
    const windows = [window(3, '2026-09-01', TUE), window(5, WED, null)];
    expect(resolvedGoal(weeklyGoalForWeek(MON, windows))).toBe(5);
  });

  it('breaks a tie by the most recent activation', () => {
    // 3x covers Mon–Thu (4 days), 5x covers Fri–Sun (3) — no tie there, so
    // build a real 50/50: Mon–Wed + Thu(=3) vs Thu–Sun minus one.
    const windows = [window(3, '2026-09-01', WED), window(5, THU, SAT)];
    // 3x: Mon,Tue,Wed = 3 days. 5x: Thu,Fri,Sat = 3 days. Newer wins.
    expect(resolvedGoal(weeklyGoalForWeek(MON, windows))).toBe(5);
  });

  it('ignores instances that do not touch the week at all', () => {
    const windows = [window(3, '2026-01-01', '2026-02-01'), window(4, '2026-10-01', null)];
    expect(resolvedGoal(weeklyGoalForWeek(MON, windows))).toBe(4);
  });

  it('ignores instances carrying an invalid goal', () => {
    expect(weeklyGoalForWeek(MON, [window(0, '2026-09-01', null)])).toEqual({ status: 'NO_WINDOW' });
    expect(resolvedGoal(weeklyGoalForWeek(MON, [window(99, '2026-09-01', null), window(4, '2026-09-01', null)]))).toBe(4);
  });

  it('reports NO_WINDOW when nothing covered the week — never a fabricated goal', () => {
    expect(weeklyGoalForWeek(MON, [])).toEqual({ status: 'NO_WINDOW' });
    expect(weeklyGoalForWeek(MON, [window(5, '2027-01-01', null)])).toEqual({ status: 'NO_WINDOW' });
  });

  it('does not let a later goal change rewrite an older week', () => {
    // The 5x instance only activates after the week in question.
    const windows = [window(3, '2026-09-01', SUN), window(5, '2026-10-26', null)];
    expect(resolvedGoal(weeklyGoalForWeek(MON, windows))).toBe(3);
  });

  // REGRESSION (A2 / Etapa 1B): two instances activated on the SAME calendar
  // day are indistinguishable at `activatedAtLocalDate` granularity. The old
  // tie-break compared only that local date, so it silently fell back to
  // whichever instance the caller happened to list first — reproduced by the
  // audit with I1 (2x, superseded same day) / I2 (6x, active), both
  // activated 2026-11-30.
  describe('empates no mesmo dia são resolvidos pela cronologia real, nunca pela ordem de entrada', () => {
    const ms = (localDate: string, hour: number) => Date.parse(`${localDate}T${String(hour).padStart(2, '0')}:00:00.000Z`);

    it('duas instâncias no mesmo dia: o instante mais recente vence, em qualquer ordem', () => {
      const earlier = window(2, MON, null, { id: 'old', ms: ms(MON, 9) });
      const later = window(6, MON, null, { id: 'new', ms: ms(MON, 15), previousProgramInstanceId: 'old' });
      expect(resolvedGoal(weeklyGoalForWeek(MON, [earlier, later]))).toBe(6);
      expect(resolvedGoal(weeklyGoalForWeek(MON, [later, earlier]))).toBe(6);
    });

    it('timestamps idênticos (uma única transação ADAPT) são resolvidos por previousProgramInstanceId, nunca pela ordem', () => {
      const sameInstant = ms(MON, 12);
      const superseded = window(2, MON, null, { id: 'old', ms: sameInstant });
      const supersedes = window(6, MON, null, { id: 'new', ms: sameInstant, previousProgramInstanceId: 'old' });
      expect(resolvedGoal(weeklyGoalForWeek(MON, [superseded, supersedes]))).toBe(6);
      expect(resolvedGoal(weeklyGoalForWeek(MON, [supersedes, superseded]))).toBe(6);
    });

    it('três adaptações no mesmo dia resolvem pela cadeia completa, em toda permutação', () => {
      const t = ms(MON, 8);
      const a = window(1, MON, null, { id: 'a', ms: t });
      const b = window(4, MON, null, { id: 'b', ms: t + 1000, previousProgramInstanceId: 'a' });
      const c = window(7, MON, null, { id: 'c', ms: t + 2000, previousProgramInstanceId: 'b' });
      const permutations = [[a, b, c], [a, c, b], [b, a, c], [b, c, a], [c, a, b], [c, b, a]];
      for (const permutation of permutations) expect(resolvedGoal(weeklyGoalForWeek(MON, permutation))).toBe(7);
    });

    it('ambiguidade matematicamente irrelevante: mesmo instante, metas idênticas — nunca bloqueia', () => {
      // Two tied, UNRELATED instances that happen to prescribe the SAME goal:
      // which one "wins" cannot change this week's target, so this must
      // resolve normally — never a manufactured AMBIGUOUS (docs achado 6).
      const sameInstant = ms(MON, 12);
      const unrelatedA = window(5, MON, null, { id: 'x', ms: sameInstant });
      const unrelatedB = window(5, MON, null, { id: 'y', ms: sameInstant });
      expect(weeklyGoalForWeek(MON, [unrelatedA, unrelatedB])).toEqual({ status: 'RESOLVED', goal: 5 });
      expect(weeklyGoalForWeek(MON, [unrelatedB, unrelatedA])).toEqual({ status: 'RESOLVED', goal: 5 });
    });

    it('uma ambiguidade genuína — mesmo instante, sem vínculo de lineage, metas diferentes — nunca inventa meta', () => {
      const sameInstant = ms(MON, 12);
      const unrelatedA = window(2, MON, null, { id: 'x', ms: sameInstant });
      const unrelatedB = window(6, MON, null, { id: 'y', ms: sameInstant });
      expect(weeklyGoalForWeek(MON, [unrelatedA, unrelatedB]))
        .toEqual({ status: 'AMBIGUOUS', reason: 'EXACT_TIE_NO_LINEAGE' });
      expect(weeklyGoalForWeek(MON, [unrelatedB, unrelatedA]))
        .toEqual({ status: 'AMBIGUOUS', reason: 'EXACT_TIE_NO_LINEAGE' });
    });

    it('lineage em ramificação (dois filhos reivindicando o mesmo predecessor) é ambígua', () => {
      const sameInstant = ms(MON, 12);
      const root = window(2, MON, null, { id: 'root', ms: sameInstant });
      const left = window(4, MON, null, { id: 'left', ms: sameInstant, previousProgramInstanceId: 'root' });
      const right = window(6, MON, null, { id: 'right', ms: sameInstant, previousProgramInstanceId: 'root' });
      expect(weeklyGoalForWeek(MON, [root, left, right]))
        .toEqual({ status: 'AMBIGUOUS', reason: 'LINEAGE_BRANCHING' });
    });

    it('um vínculo circular de previousProgramInstanceId é ambíguo, nunca confiável', () => {
      const sameInstant = ms(MON, 12);
      const a = window(2, MON, null, { id: 'a', ms: sameInstant, previousProgramInstanceId: 'b' });
      const b = window(6, MON, null, { id: 'b', ms: sameInstant, previousProgramInstanceId: 'a' });
      expect(weeklyGoalForWeek(MON, [a, b])).toEqual({ status: 'AMBIGUOUS', reason: 'LINEAGE_CYCLE' });
      expect(weeklyGoalForWeek(MON, [b, a])).toEqual({ status: 'AMBIGUOUS', reason: 'LINEAGE_CYCLE' });
    });

    it('timestamps reais diferindo por 1 nanossegundo nunca empatam — mesmo perto da meia-noite', () => {
      // Exercises the REAL precision fix: these two instants are 1ns apart,
      // straddling a UTC midnight. With raw seconds/nanoseconds comparison
      // (never a derived millisecond double) they are NEVER tied, so no
      // lineage is even needed — the later one wins outright, deterministically.
      const beforeMidnight = { activatedAtSeconds: Date.parse('2026-12-01T00:00:00.000Z') / 1000 - 1, activatedAtNanoseconds: 999999999 };
      const atMidnight = { activatedAtSeconds: Date.parse('2026-12-01T00:00:00.000Z') / 1000, activatedAtNanoseconds: 0 };
      const earlyDay = {
        goal: 2, activatedAtLocalDate: '2026-11-30', supersededAtLocalDate: null,
        programInstanceId: 'early', previousProgramInstanceId: null, ...beforeMidnight,
      };
      const lateDay = {
        goal: 6, activatedAtLocalDate: '2026-12-01', supersededAtLocalDate: null,
        programInstanceId: 'late', previousProgramInstanceId: null, ...atMidnight,
      };
      expect(compareActivationInstant(earlyDay, lateDay)).toBeLessThan(0);
      expect(compareActivationInstant(lateDay, earlyDay)).toBeGreaterThan(0);
      // Both windows "cover" MON's week equally (7 days each, both to:null),
      // so the tie-break is exercised directly: the later instant wins, in
      // either array order — no AMBIGUOUS, because there IS no tie anymore.
      const windows = [
        { ...earlyDay, activatedAtLocalDate: MON },
        { ...lateDay, activatedAtLocalDate: MON },
      ];
      expect(weeklyGoalForWeek(MON, windows)).toEqual({ status: 'RESOLVED', goal: 6 });
      expect(weeklyGoalForWeek(MON, [...windows].reverse())).toEqual({ status: 'RESOLVED', goal: 6 });
    });
  });
});

describe('resolveTiedActivationOrder', () => {
  it('ordena uma cadeia limpa da mais antiga para a mais nova, a partir de qualquer ordem de entrada', () => {
    const tied = [
      { programInstanceId: 'c', previousProgramInstanceId: 'b' },
      { programInstanceId: 'a', previousProgramInstanceId: null },
      { programInstanceId: 'b', previousProgramInstanceId: 'a' },
    ];
    expect(resolveTiedActivationOrder(tied)).toEqual({ status: 'RESOLVED', order: ['a', 'b', 'c'] });
    expect(resolveTiedActivationOrder([...tied].reverse())).toEqual({ status: 'RESOLVED', order: ['a', 'b', 'c'] });
  });

  it('classifica ramificação, ciclo ou duas raízes independentes com o motivo correto', () => {
    expect(resolveTiedActivationOrder([
      { programInstanceId: 'left', previousProgramInstanceId: 'root' },
      { programInstanceId: 'right', previousProgramInstanceId: 'root' },
      { programInstanceId: 'root', previousProgramInstanceId: null },
    ])).toEqual({ status: 'AMBIGUOUS', reason: 'LINEAGE_BRANCHING' });
    expect(resolveTiedActivationOrder([
      { programInstanceId: 'a', previousProgramInstanceId: 'b' },
      { programInstanceId: 'b', previousProgramInstanceId: 'a' },
    ])).toEqual({ status: 'AMBIGUOUS', reason: 'LINEAGE_CYCLE' });
    expect(resolveTiedActivationOrder([
      { programInstanceId: 'x', previousProgramInstanceId: null },
      { programInstanceId: 'y', previousProgramInstanceId: null },
    ])).toEqual({ status: 'AMBIGUOUS', reason: 'EXACT_TIE_NO_LINEAGE' });
  });

  it('um único elemento, ou nenhum, nunca é ambíguo', () => {
    expect(resolveTiedActivationOrder([])).toEqual({ status: 'RESOLVED', order: [] });
    expect(resolveTiedActivationOrder([{ programInstanceId: 'solo', previousProgramInstanceId: null }]))
      .toEqual({ status: 'RESOLVED', order: ['solo'] });
  });
});
