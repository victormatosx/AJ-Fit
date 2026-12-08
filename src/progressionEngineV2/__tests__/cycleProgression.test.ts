import { describe, expect, it } from 'vitest';

import { addDaysLocal, type LocalDate } from '../../scheduleEngine/calendar';
import {
  buildCycleWeeklyTargets,
  computeCycleProgression,
  cycleInactivityDayThresholdAt,
  type CycleInstanceProgressionWindow,
} from '../cycleProgression';
import { inactivityThresholdDays } from '../activeTime';
import { evaluateProgressionV2 } from '../resolver';
import { PROGRESSION_V2_CONFIG } from '../config';

/**
 * Cycle continuity + unified adherence.
 *
 * The rule under test, stated once:
 *
 *     meta(semana)     = min(frequência vigente naquela semana, dias ativos na semana)
 *     cumprido(semana) = min(meta(semana), dias DISTINTOS treinados na semana)
 *     ratio            = Σ cumprido / Σ meta
 *
 * applied across EVERY ProgramInstance of one TrainingCycle.
 */

// 2026-10-19 is a Monday. Week 1 runs 19→25/10, week 2 26/10→01/11.
const MON = '2026-10-19', TUE = '2026-10-20', WED = '2026-10-21';
const THU = '2026-10-22', FRI = '2026-10-23', SAT = '2026-10-24', SUN = '2026-10-25';
const NEXT_MON = '2026-10-26', NEXT_TUE = '2026-10-27', NEXT_WED = '2026-10-28';
const NEXT_THU = '2026-10-29', NEXT_FRI = '2026-10-30', NEXT_SAT = '2026-10-31', NEXT_SUN = '2026-11-01';

/** Six sessions of one exercise with three sets: only 3/3 clears the 70% floor. */
const SESSIONS = Array.from({ length: 6 }, (_, index) => ({
  exercises: [{ exerciseId: `ex-${index}`, setCount: 3 }],
}));

/** `ms` since epoch -> exact `{ seconds, nanoseconds }`, mirroring Firestore's own `Timestamp.fromMillis`. */
function instantOfMs(ms: number): { activatedAtSeconds: number; activatedAtNanoseconds: number } {
  const seconds = Math.floor(ms / 1000);
  const nanoseconds = Math.round((ms - seconds * 1000) * 1e6);
  return { activatedAtSeconds: seconds, activatedAtNanoseconds: nanoseconds };
}

function window(input: {
  id: string;
  from: LocalDate;
  to?: LocalDate | null;
  frequency: number;
  sessions?: typeof SESSIONS;
  /** Full activation instant (ms); defaults from `from` for cases with no same-day tie. */
  ms?: number;
  previousProgramInstanceId?: string | null;
}): CycleInstanceProgressionWindow {
  return {
    programInstanceId: input.id,
    activatedAtLocalDate: input.from,
    supersededAtLocalDate: input.to ?? null,
    ...instantOfMs(input.ms ?? Date.parse(`${input.from}T00:00:00.000Z`)),
    previousProgramInstanceId: input.previousProgramInstanceId ?? null,
    prescribedTrainingFrequency: input.frequency,
    prescribedSessions: input.sessions ?? SESSIONS,
  };
}

function execution(input: {
  instance: string;
  date: LocalDate;
  sessionIndex?: number;
  performedLocalDate?: LocalDate;
  completedSets?: number;
  status?: 'COMPLETED' | 'PARTIALLY_COMPLETED' | 'ABANDONED' | 'IN_PROGRESS';
  exerciseId?: string;
  prescribedExerciseId?: string;
}) {
  const sessionIndex = input.sessionIndex ?? 0;
  const completed = input.completedSets ?? 3;
  return {
    programInstanceId: input.instance,
    sessionIndex,
    scheduledLocalDate: input.date,
    ...(input.performedLocalDate ? { performedLocalDate: input.performedLocalDate } : {}),
    status: input.status ?? ('COMPLETED' as const),
    exercises: [{
      exerciseIndex: 0,
      exerciseId: input.exerciseId ?? `ex-${sessionIndex}`,
      ...(input.prescribedExerciseId ? { prescribedExerciseId: input.prescribedExerciseId } : {}),
      sets: [0, 1, 2].map((setIndex) => ({
        setIndex,
        status: setIndex < completed ? ('COMPLETED' as const) : ('PENDING' as const),
      })),
    }],
  };
}

function ledger(execution: { programInstanceId: string; sessionIndex: number; scheduledLocalDate: string }) {
  return {
    type: 'COMPLETED' as const,
    programInstanceId: execution.programInstanceId,
    sessionIndex: execution.sessionIndex,
    scheduledDate: execution.scheduledLocalDate,
  };
}

function progression(input: {
  windows: CycleInstanceProgressionWindow[];
  today: LocalDate;
  executions: ReturnType<typeof execution>[];
  /** Omit a ledger event to simulate an unproven execution. */
  withoutLedger?: boolean;
}) {
  return computeCycleProgression({
    windows: input.windows,
    todayLocalDate: input.today,
    executions: input.executions,
    scheduleEvents: input.withoutLedger ? [] : input.executions.map(ledger),
  });
}

describe('o cenário obrigatório do brief', () => {
  it('agenda SEG/QUA/SEX, meta 3x, treinos TER/QUI/SÁB = 100% e nenhuma pausa', () => {
    const result = progression({
      windows: [window({ id: 'wpi-1', from: MON, frequency: 3 })],
      today: SUN,
      executions: [
        execution({ instance: 'wpi-1', date: TUE, sessionIndex: 0 }),
        execution({ instance: 'wpi-1', date: THU, sessionIndex: 1 }),
        execution({ instance: 'wpi-1', date: SAT, sessionIndex: 2 }),
      ],
    })!;
    expect(result.adherence.ratio).toBe(1);
    expect(result.activeTime.pausedAt).toBeNull();
    expect(result.activeTime.activeDays).toBe(7);
    // The recommended weekdays were never consulted: they are not an input.
    expect(result.trainedLocalDates).toEqual(new Set([TUE, THU, SAT]));
  });
});

describe('o dia é a unidade, e a meta é o teto', () => {
  it('dois treinos no mesmo dia valem um único crédito', () => {
    const result = progression({
      windows: [window({ id: 'wpi-1', from: MON, frequency: 2 })],
      today: SUN,
      executions: [
        execution({ instance: 'wpi-1', date: TUE, sessionIndex: 0 }),
        execution({ instance: 'wpi-1', date: TUE, sessionIndex: 1 }),
      ],
    })!;
    expect(result.validSessionCount).toBe(1);
    expect(result.expectedSessions).toBe(2);
    expect(result.adherence.ratio).toBeCloseTo(0.5, 10);
  });

  it('meta 3x com cinco dias válidos credita exatamente três', () => {
    const result = progression({
      windows: [window({ id: 'wpi-1', from: MON, frequency: 3 })],
      today: SUN,
      executions: [MON, TUE, WED, THU, FRI].map((date, index) =>
        execution({ instance: 'wpi-1', date, sessionIndex: index })),
    })!;
    expect(result.validSessionCount).toBe(3);
    expect(result.expectedSessions).toBe(3);
    expect(result.adherence.ratio).toBe(1);
  });

  it('nenhuma semana passa de 100%, nem com sete dias treinados', () => {
    const result = progression({
      windows: [window({ id: 'wpi-1', from: MON, frequency: 3 })],
      today: SUN,
      executions: [MON, TUE, WED, THU, FRI, SAT, SUN].map((date, index) =>
        execution({ instance: 'wpi-1', date, sessionIndex: index % 6 })),
    })!;
    expect(result.adherence.ratio).toBe(1);
  });
});

describe('o que conta como treino não mudou', () => {
  it('60% das séries não conta; exatamente 70% conta', () => {
    // Ten sets in one exercise: 6/10 = 60% fails, 7/10 = 70% passes.
    const tenSetSessions = [{ exercises: [{ exerciseId: 'ex-0', setCount: 10 }] }];
    const build = (completedSets: number) => {
      const item = {
        programInstanceId: 'wpi-1',
        sessionIndex: 0,
        scheduledLocalDate: TUE,
        status: 'PARTIALLY_COMPLETED' as const,
        exercises: [{
          exerciseIndex: 0,
          exerciseId: 'ex-0',
          sets: Array.from({ length: 10 }, (_, setIndex) => ({
            setIndex,
            status: setIndex < completedSets ? ('COMPLETED' as const) : ('PENDING' as const),
          })),
        }],
      };
      return computeCycleProgression({
        windows: [{ ...window({ id: 'wpi-1', from: MON, frequency: 1 }), prescribedSessions: tenSetSessions }],
        todayLocalDate: SUN,
        executions: [item],
        scheduleEvents: [ledger(item)],
      })!;
    };
    expect(build(6).validSessionCount).toBe(0);
    expect(build(7).validSessionCount).toBe(1);
  });

  it('IN_PROGRESS e ABANDONED não recebem crédito', () => {
    for (const status of ['IN_PROGRESS', 'ABANDONED'] as const) {
      const result = progression({
        windows: [window({ id: 'wpi-1', from: MON, frequency: 1 })],
        today: SUN,
        executions: [execution({ instance: 'wpi-1', date: TUE, status })],
      })!;
      expect(result.validSessionCount, status).toBe(0);
    }
  });

  it('sem evento COMPLETED no ledger não há crédito — fabricação segue impossível', () => {
    const result = progression({
      windows: [window({ id: 'wpi-1', from: MON, frequency: 1 })],
      today: SUN,
      executions: [execution({ instance: 'wpi-1', date: TUE })],
      withoutLedger: true,
    })!;
    expect(result.validSessionCount).toBe(0);
  });

  it('credita um exercício substituído pelo id PRESCRITO, igual à autoridade do servidor', () => {
    const substituted = execution({
      instance: 'wpi-1', date: TUE,
      exerciseId: 'ex-substituto', prescribedExerciseId: 'ex-0',
    });
    const result = computeCycleProgression({
      windows: [window({ id: 'wpi-1', from: MON, frequency: 1 })],
      todayLocalDate: SUN,
      executions: [substituted],
      scheduleEvents: [ledger(substituted)],
    })!;
    expect(result.validSessionCount).toBe(1);
  });

  it('usa performedLocalDate para localizar o dia treinado', () => {
    const anticipated = execution({ instance: 'wpi-1', date: SAT, performedLocalDate: THU });
    const result = computeCycleProgression({
      windows: [window({ id: 'wpi-1', from: MON, frequency: 1 })],
      todayLocalDate: SUN,
      // The ledger is keyed on the SCHEDULED day, which is what it is written with.
      executions: [anticipated],
      scheduleEvents: [ledger(anticipated)],
    })!;
    expect(result.trainedLocalDates).toEqual(new Set([THU]));
    expect(result.adherence.ratio).toBe(1);
  });
});

describe('continuidade do ciclo ao adaptar', () => {
  /**
   * Week 1 at 3x on the first instance, then ADAPT to 5x on Monday of week 2.
   * The cycle started on 19/10 and the progression window must still start
   * there — not at the new instance's activation.
   */
  const adapted = [
    window({ id: 'wpi-1', from: MON, to: SUN, frequency: 3 }),
    window({ id: 'wpi-2', from: NEXT_MON, frequency: 5 }),
  ];

  it('mantém o tempo ativo acumulado do ciclo em vez de recomeçar na nova instância', () => {
    const result = progression({
      windows: adapted,
      today: NEXT_SUN,
      executions: [
        execution({ instance: 'wpi-1', date: TUE, sessionIndex: 0 }),
        execution({ instance: 'wpi-1', date: THU, sessionIndex: 1 }),
        execution({ instance: 'wpi-1', date: SAT, sessionIndex: 2 }),
        ...[NEXT_MON, NEXT_TUE, NEXT_WED, NEXT_THU, NEXT_FRI].map((date, index) =>
          execution({ instance: 'wpi-2', date, sessionIndex: index })),
      ],
    })!;
    expect(result.cycleStartLocalDate).toBe(MON);
    expect(result.activeTime.activeDays).toBe(14);
    // Week 1 keeps its own 3x goal, week 2 gets the new 5x goal.
    expect([...result.weeklyTargets.entries()]).toEqual([[MON, 3], [NEXT_MON, 5]]);
    expect(result.validSessionCount).toBe(8);
    expect(result.adherence.ratio).toBe(1);
  });

  it('não reescreve a meta de semanas anteriores quando a frequência muda', () => {
    // Week 1 was a 3x week and was fully met. Raising the goal to 5x later
    // must not turn it into 3/5 retroactively.
    const result = progression({
      windows: adapted,
      today: NEXT_SUN,
      executions: [
        execution({ instance: 'wpi-1', date: TUE, sessionIndex: 0 }),
        execution({ instance: 'wpi-1', date: THU, sessionIndex: 1 }),
        execution({ instance: 'wpi-1', date: SAT, sessionIndex: 2 }),
      ],
    })!;
    expect(result.weeklyTargets.get(MON)).toBe(3);
    // 3 of 3 in week 1, 0 of 5 in week 2.
    expect(result.validSessionCount).toBe(3);
    expect(result.expectedSessions).toBe(8);
  });

  it('não transporta progresso entre ciclos diferentes', () => {
    // A new cycle passes only its own window; the previous cycle's week is
    // simply not part of it, and effort from it has no target to pay into.
    const result = progression({
      windows: [window({ id: 'wpi-3', from: NEXT_MON, frequency: 3 })],
      today: NEXT_SUN,
      executions: [
        execution({ instance: 'wpi-1', date: TUE, sessionIndex: 0 }),
        execution({ instance: 'wpi-3', date: NEXT_TUE, sessionIndex: 0 }),
      ],
    })!;
    expect(result.cycleStartLocalDate).toBe(NEXT_MON);
    expect(result.activeTime.activeDays).toBe(7);
    expect(result.weeklyTargets.has(MON)).toBe(false);
    expect(result.validSessionCount).toBe(1);
  });

  it('não duplica um dia quando duas instâncias do mesmo ciclo têm registro na mesma data', () => {
    // Both instances hold a credited record for NEXT_MON — the ADAPT day.
    const overlapping = [
      window({ id: 'wpi-1', from: MON, to: NEXT_MON, frequency: 3 }),
      window({ id: 'wpi-2', from: NEXT_MON, frequency: 3 }),
    ];
    const result = progression({
      windows: overlapping,
      today: NEXT_SUN,
      executions: [
        execution({ instance: 'wpi-1', date: NEXT_MON, sessionIndex: 0 }),
        execution({ instance: 'wpi-2', date: NEXT_MON, sessionIndex: 1 }),
      ],
    })!;
    expect(result.trainedLocalDates).toEqual(new Set([NEXT_MON]));
    // One day credited in week 2, not two.
    expect(result.validSessionCount).toBe(1);
  });

  it('uma troca de dias mantendo a frequência não muda nada no cálculo', () => {
    // Same frequency, different recommended days => no ADAPT, one window.
    // The result is identical whichever days were recommended, because days
    // are not an input at all.
    const executions = [
      execution({ instance: 'wpi-1', date: TUE, sessionIndex: 0 }),
      execution({ instance: 'wpi-1', date: THU, sessionIndex: 1 }),
      execution({ instance: 'wpi-1', date: SAT, sessionIndex: 2 }),
    ];
    const before = progression({
      windows: [window({ id: 'wpi-1', from: MON, frequency: 3 })], today: SUN, executions,
    })!;
    const after = progression({
      windows: [window({ id: 'wpi-1', from: MON, frequency: 3 })], today: SUN, executions,
    })!;
    expect(after.adherence).toEqual(before.adherence);
    expect(after.activeTime).toEqual(before.activeTime);
    expect(after.cycleStartLocalDate).toBe(before.cycleStartLocalDate);
  });
});

describe('mudança de frequência no meio da semana', () => {
  it('a semana da virada recebe UMA única meta, nunca duas integrais', () => {
    // 3x until Wednesday, 5x from Thursday — one week, one goal.
    const result = progression({
      windows: [
        window({ id: 'wpi-1', from: MON, to: WED, frequency: 3 }),
        window({ id: 'wpi-2', from: THU, frequency: 5 }),
      ],
      today: SUN,
      executions: [],
    })!;
    expect(result.weeklyTargets.size).toBe(1);
    // `weeklyGoalForWeek`: 3x covered MON–WED (3 days), 5x covered THU–SUN
    // (4 days) — the instance that covered most of the week wins.
    expect(result.weeklyTargets.get(MON)).toBe(5);
    expect(result.expectedSessions).toBe(5);
  });

  it('créditos dos dois lados da virada somam no mesmo dia-unidade da semana', () => {
    const result = progression({
      windows: [
        window({ id: 'wpi-1', from: MON, to: WED, frequency: 3 }),
        window({ id: 'wpi-2', from: THU, frequency: 5 }),
      ],
      today: SUN,
      executions: [
        execution({ instance: 'wpi-1', date: MON, sessionIndex: 0 }),
        execution({ instance: 'wpi-1', date: WED, sessionIndex: 1 }),
        execution({ instance: 'wpi-2', date: FRI, sessionIndex: 2 }),
      ],
    })!;
    expect(result.trainedLocalDates).toEqual(new Set([MON, WED, FRI]));
    expect(result.validSessionCount).toBe(3);
    expect(result.expectedSessions).toBe(5);
    expect(result.adherence.ratio).toBeCloseTo(3 / 5, 10);
  });

  it('a semana parcial de início de ciclo só espera os dias que realmente teve', () => {
    // Cycle starts on Friday: that week has 3 active days, so a 5x goal is
    // capped at 3.
    const result = progression({
      windows: [window({ id: 'wpi-1', from: FRI, frequency: 5 })],
      today: SUN,
      executions: [
        execution({ instance: 'wpi-1', date: FRI, sessionIndex: 0 }),
        execution({ instance: 'wpi-1', date: SAT, sessionIndex: 1 }),
      ],
    })!;
    expect(result.expectedSessions).toBe(3);
    // Quantized to basis points by design: floor(20000/3) = 6666.
    expect(result.adherence.ratio).toBe(0.6666);
    expect(result.adherenceAtEarnBp).toBe(6666);
  });

  it('a semana em andamento não é cobrada por dias que ainda não aconteceram', () => {
    const result = progression({
      windows: [window({ id: 'wpi-1', from: MON, frequency: 6 })],
      today: TUE,
      executions: [
        execution({ instance: 'wpi-1', date: MON, sessionIndex: 0 }),
        execution({ instance: 'wpi-1', date: TUE, sessionIndex: 1 }),
      ],
    })!;
    expect(result.expectedSessions).toBe(2);
    expect(result.adherence.ratio).toBe(1);
  });
});

describe('semanas de segunda a domingo', () => {
  it('domingo fecha a semana que o precede e segunda abre a seguinte', () => {
    const result = progression({
      windows: [window({ id: 'wpi-1', from: MON, frequency: 1 })],
      today: NEXT_SUN,
      executions: [
        execution({ instance: 'wpi-1', date: SUN, sessionIndex: 0 }),
        execution({ instance: 'wpi-1', date: NEXT_MON, sessionIndex: 1 }),
      ],
    })!;
    expect([...result.weeklyTargets.keys()]).toEqual([MON, NEXT_MON]);
    expect(result.validSessionCount).toBe(2);
    expect(result.adherence.ratio).toBe(1);
  });

  it('um sétimo treino não compra de volta uma semana inteira perdida', () => {
    const result = progression({
      windows: [window({ id: 'wpi-1', from: MON, frequency: 3 })],
      today: NEXT_SUN,
      executions: [MON, TUE, WED, THU, FRI, SAT].map((date, index) =>
        execution({ instance: 'wpi-1', date, sessionIndex: index })),
    })!;
    expect(result.adherence.ratio).toBeCloseTo(0.5, 10);
  });
});

describe('pausa por inatividade e retorno', () => {
  it('congela o tempo ativo e o retoma sem perder os dias acumulados', () => {
    // 3x/week => 9 silent days are prolonged inactivity. Trained the first
    // week, vanished for three weeks, came back.
    const returnDate = addDaysLocal(MON, 28);
    const result = progression({
      windows: [window({ id: 'wpi-1', from: MON, frequency: 3 })],
      today: returnDate,
      executions: [
        execution({ instance: 'wpi-1', date: MON, sessionIndex: 0 }),
        execution({ instance: 'wpi-1', date: WED, sessionIndex: 1 }),
        execution({ instance: 'wpi-1', date: FRI, sessionIndex: 2 }),
        execution({ instance: 'wpi-1', date: returnDate, sessionIndex: 3 }),
      ],
    })!;
    expect(result.inactivityDayThreshold).toBe(9);
    // Froze on the 9th silent day after FRI and resumed on the return day:
    // the first week's days are all still there.
    expect(result.activeTime.pausedAt).toBeNull();
    expect(result.activeTime.activeDays).toBeGreaterThanOrEqual(13);
    expect(result.activeTime.activeDays).toBeLessThan(29);
    expect(result.countedDates.has(MON)).toBe(true);
    expect(result.countedDates.has(returnDate)).toBe(true);
    // The paused stretch owes no weekly target, so a silent week neither
    // expects nor credits anything.
    expect(result.weeklyTargets.has(addDaysLocal(MON, 14))).toBe(false);
  });

  it('a tolerância é a da frequência VIGENTE em cada dia, não a do ciclo', () => {
    // 2x até domingo, 6x a partir de segunda. Cada período é julgado pela
    // própria cadência — mudar a meta não reinterpreta o passado.
    const at = cycleInactivityDayThresholdAt([
      window({ id: 'a', from: MON, to: SUN, frequency: 2 }),
      window({ id: 'b', from: NEXT_MON, frequency: 6 }),
    ]);
    expect(at(WED)).toEqual({ status: 'RESOLVED', days: inactivityThresholdDays(2) });
    expect(at(SUN)).toEqual({ status: 'RESOLVED', days: inactivityThresholdDays(2) });
    // O dia da virada pertence às duas janelas; a mais recente vence, igual
    // ao desempate de `weeklyGoalForWeek`.
    expect(at(NEXT_MON)).toEqual({ status: 'RESOLVED', days: inactivityThresholdDays(6) });
    expect(at(NEXT_SUN)).toEqual({ status: 'RESOLVED', days: inactivityThresholdDays(6) });
  });

  it('sem frequência utilizável não há pausa possível', () => {
    expect(cycleInactivityDayThresholdAt([window({ id: 'a', from: MON, frequency: 0 })])(MON))
      .toEqual({ status: 'NO_SIGNAL' });
    const result = progression({
      windows: [window({ id: 'wpi-1', from: MON, frequency: 0 })],
      today: addDaysLocal(MON, 40),
      executions: [],
    })!;
    expect(result.activeTime.pausedAt).toBeNull();
    expect(result.activeTime.activeDays).toBe(41);
    // No usable goal means no target at all — never a fabricated 0%.
    expect(result.weeklyTargets.size).toBe(0);
    expect(result.expectedSessions).toBe(0);
    expect(result.adherence.ratio).toBe(0);
  });
});

describe('dados ausentes, duplicados e legados', () => {
  it('sem janelas não há progressão inventada', () => {
    expect(computeCycleProgression({
      windows: [], todayLocalDate: SUN, executions: [], scheduleEvents: [],
    })).toBeNull();
  });

  it('eventos de ledger duplicados não dobram o crédito', () => {
    const item = execution({ instance: 'wpi-1', date: TUE });
    const result = computeCycleProgression({
      windows: [window({ id: 'wpi-1', from: MON, frequency: 2 })],
      todayLocalDate: SUN,
      executions: [item, item],
      scheduleEvents: [ledger(item), ledger(item), ledger(item)],
    })!;
    expect(result.validSessionCount).toBe(1);
  });

  it('ignora execução de instância que não pertence à janela', () => {
    const foreign = execution({ instance: 'wpi-outro', date: TUE });
    const result = computeCycleProgression({
      windows: [window({ id: 'wpi-1', from: MON, frequency: 1 })],
      todayLocalDate: SUN,
      executions: [foreign],
      scheduleEvents: [ledger(foreign)],
    })!;
    expect(result.validSessionCount).toBe(0);
  });

  it('uma execução legada sem performedLocalDate cai no dia agendado', () => {
    const legacy = {
      programInstanceId: 'wpi-1',
      sessionIndex: 0,
      scheduledLocalDate: WED,
      status: 'COMPLETED' as const,
      exercises: [{
        exerciseIndex: 0,
        exerciseId: 'ex-0',
        sets: [0, 1, 2].map((setIndex) => ({ setIndex, status: 'COMPLETED' as const })),
      }],
    };
    const result = computeCycleProgression({
      windows: [window({ id: 'wpi-1', from: MON, frequency: 1 })],
      todayLocalDate: SUN,
      executions: [legacy],
      scheduleEvents: [ledger(legacy)],
    })!;
    expect(result.trainedLocalDates).toEqual(new Set([WED]));
  });
});

describe('buildCycleWeeklyTargets', () => {
  it('descarta semanas sem meta reconstruível em vez de inventar denominador', () => {
    const result = buildCycleWeeklyTargets({
      countedActiveDates: new Set([MON, TUE, NEXT_MON]),
      // Only week 2 is covered by a window.
      goalWindows: [{
        goal: 3, activatedAtLocalDate: NEXT_MON, supersededAtLocalDate: null,
        ...instantOfMs(Date.parse(`${NEXT_MON}T00:00:00.000Z`)), programInstanceId: 'wpi-1', previousProgramInstanceId: null,
      }],
    });
    expect([...result.targets.entries()]).toEqual([[NEXT_MON, 1]]);
    expect(result.ambiguousWeeks.size).toBe(0);
  });

  it('limita a meta aos dias ativos da semana', () => {
    const result = buildCycleWeeklyTargets({
      countedActiveDates: new Set([FRI, SAT, SUN]),
      goalWindows: [{
        goal: 5, activatedAtLocalDate: FRI, supersededAtLocalDate: null,
        ...instantOfMs(Date.parse(`${FRI}T00:00:00.000Z`)), programInstanceId: 'wpi-1', previousProgramInstanceId: null,
      }],
    });
    expect(result.targets.get(MON)).toBe(3);
  });

  it('reporta semanas ambíguas separadamente, nunca como "sem meta"', () => {
    const sameInstant = Date.parse('2026-10-19T12:00:00.000Z');
    const result = buildCycleWeeklyTargets({
      countedActiveDates: new Set([MON, TUE]),
      goalWindows: [
        { goal: 2, activatedAtLocalDate: MON, supersededAtLocalDate: null, ...instantOfMs(sameInstant), programInstanceId: 'x', previousProgramInstanceId: null },
        { goal: 6, activatedAtLocalDate: MON, supersededAtLocalDate: null, ...instantOfMs(sameInstant), programInstanceId: 'y', previousProgramInstanceId: null },
      ],
    });
    expect(result.targets.size).toBe(0);
    expect(result.ambiguousWeeks).toEqual(new Set([MON]));
  });
});

describe('fusos horários e a virada de domingo para segunda', () => {
  it('a semana é definida pelas datas civis locais já resolvidas pelo chamador', () => {
    // The caller resolves instants to local dates; the same civil Sunday
    // belongs to the same week regardless of which timezone produced it.
    const sundayInTokyo = SUN;
    const result = progression({
      windows: [window({ id: 'wpi-1', from: SUN, frequency: 1 })],
      today: NEXT_SAT,
      executions: [execution({ instance: 'wpi-1', date: sundayInTokyo, sessionIndex: 0 })],
    })!;
    // Sunday is a one-day partial week (target capped at 1) and it was met;
    // the following Monday opens a fresh week.
    expect([...result.weeklyTargets.entries()]).toEqual([[MON, 1], [NEXT_MON, 1]]);
    expect(result.validSessionCount).toBe(1);
  });

  it('atravessa o horário de verão contando datas civis, nunca durações', () => {
    const result = progression({
      windows: [window({ id: 'wpi-1', from: '2026-10-29', frequency: 3 })],
      today: '2026-11-06',
      executions: [],
    })!;
    expect(result.activeTime.activeDays).toBe(9);
  });
});

describe('jornada longa: um ciclo Intermediário de 85 dias com duas adaptações', () => {
  /**
   * 13 full weeks (91 days, past the 85-day Intermediate gate), frequency
   * 3 → 4 → 5, changing on week boundaries. The user trains exactly their
   * goal every week, on arbitrary days. Nothing but the goals changes, so the
   * cycle must end at 91 active days and 100%.
   */
  function journey() {
    const windows: CycleInstanceProgressionWindow[] = [
      window({ id: 'wpi-1', from: MON, to: addDaysLocal(MON, 27), frequency: 3 }),
      window({ id: 'wpi-2', from: addDaysLocal(MON, 28), to: addDaysLocal(MON, 55), frequency: 4 }),
      window({ id: 'wpi-3', from: addDaysLocal(MON, 56), frequency: 5 }),
    ];
    const executions: ReturnType<typeof execution>[] = [];
    let sessionIndex = 0;
    for (let week = 0; week < 13; week += 1) {
      const weekStartOffset = week * 7;
      const goal = weekStartOffset < 28 ? 3 : weekStartOffset < 56 ? 4 : 5;
      const instance = weekStartOffset < 28 ? 'wpi-1' : weekStartOffset < 56 ? 'wpi-2' : 'wpi-3';
      // Deliberately irregular days inside the week — never the "recommended"
      // ones, which do not exist as far as this calculation is concerned.
      const dayOffsets = [1, 3, 5, 6, 2].slice(0, goal);
      for (const dayOffset of dayOffsets) {
        executions.push(execution({
          instance,
          date: addDaysLocal(MON, weekStartOffset + dayOffset),
          sessionIndex: sessionIndex % 6,
        }));
        sessionIndex += 1;
      }
    }
    return { windows, executions };
  }

  it('acumula 91 dias ativos e 100% atravessando as duas adaptações', () => {
    const { windows, executions } = journey();
    const result = progression({ windows, today: addDaysLocal(MON, 90), executions })!;
    expect(result.cycleStartLocalDate).toBe(MON);
    expect(result.activeTime.activeDays).toBe(91);
    expect(result.activeTime.pausedAt).toBeNull();
    // 4 weeks x 3 + 4 weeks x 4 + 5 weeks x 5 = 12 + 16 + 25 = 53.
    expect(result.expectedSessions).toBe(53);
    expect(result.validSessionCount).toBe(53);
    expect(result.adherence.ratio).toBe(1);
    expect(result.adherence.quality).toBe('HIGH');
    // Every credited day is distinct: no instance paid for another's date.
    expect(result.trainedLocalDates.size).toBe(53);
  });

  it('reavaliar o mesmo estado dá exatamente o mesmo resultado', () => {
    const { windows, executions } = journey();
    const first = progression({ windows, today: addDaysLocal(MON, 90), executions })!;
    const second = progression({ windows, today: addDaysLocal(MON, 90), executions })!;
    expect(second).toEqual(first);
  });

  it('a ordem das janelas e das execuções não altera o resultado', () => {
    const { windows, executions } = journey();
    const straight = progression({ windows, today: addDaysLocal(MON, 90), executions })!;
    const shuffled = progression({
      windows: [...windows].reverse(),
      today: addDaysLocal(MON, 90),
      executions: [...executions].reverse(),
    })!;
    expect(shuffled.adherence).toEqual(straight.adherence);
    expect(shuffled.activeTime).toEqual(straight.activeTime);
    expect(shuffled.expectedSessions).toBe(straight.expectedSessions);
    expect(shuffled.validSessionCount).toBe(straight.validSessionCount);
  });
});

describe('os limiares de elegibilidade seguem intocados', () => {
  it('70% é mérito e 85% é classificação alta, sobre a nova base', () => {
    // 7 of 10 weekly day-credits is exactly the earning boundary.
    const sevenOfTen = progression({
      windows: [window({ id: 'wpi-1', from: MON, frequency: 5 })],
      today: NEXT_SUN,
      executions: [
        ...[MON, TUE, WED, THU].map((date, index) => execution({ instance: 'wpi-1', date, sessionIndex: index })),
        ...[NEXT_MON, NEXT_TUE, NEXT_WED].map((date, index) => execution({ instance: 'wpi-1', date, sessionIndex: index })),
      ],
    })!;
    expect(sevenOfTen.expectedSessions).toBe(10);
    expect(sevenOfTen.validSessionCount).toBe(7);
    expect(sevenOfTen.adherence.quality).toBe('GOOD');

    const nineOfTen = progression({
      windows: [window({ id: 'wpi-1', from: MON, frequency: 5 })],
      today: NEXT_SUN,
      executions: [
        ...[MON, TUE, WED, THU, FRI].map((date, index) => execution({ instance: 'wpi-1', date, sessionIndex: index })),
        ...[NEXT_MON, NEXT_TUE, NEXT_WED, NEXT_THU].map((date, index) => execution({ instance: 'wpi-1', date, sessionIndex: index })),
      ],
    })!;
    expect(nineOfTen.validSessionCount).toBe(9);
    expect(nineOfTen.adherence.quality).toBe('HIGH');
  });

  it('abaixo de 70% permanece BELOW_TARGET', () => {
    const result = progression({
      windows: [window({ id: 'wpi-1', from: MON, frequency: 5 })],
      today: NEXT_SUN,
      executions: [MON, TUE, WED, NEXT_MON, NEXT_TUE, NEXT_WED].map((date, index) =>
        execution({ instance: 'wpi-1', date, sessionIndex: index })),
    })!;
    expect(result.validSessionCount).toBe(6);
    expect(result.expectedSessions).toBe(10);
    expect(result.adherence.quality).toBe('BELOW_TARGET');
  });
});

/**
 * REGRESSION — a frequency change must never reinterpret a closed history.
 *
 * The audit proved that taking ONE inactivity tolerance for the whole cycle
 * (the lowest frequency it ever prescribed) let a later ADAPT un-pause old
 * silent stretches. Those weeks came back into the counted window carrying
 * their OWN historical goals with zero fulfilment, so adherence collapsed and
 * a Beginner who was eligible stopped being eligible — measured on this very
 * engine as 54 days / 89.36% becoming 70 days / 68.85%.
 *
 * These tests reproduce that exact scenario and fail if a single cycle-wide
 * threshold is ever reintroduced.
 */
describe('REGRESSÃO — ADAPT não reinterpreta inatividade antiga', () => {
  /** 6x/week for 10 weeks with a 20-day silence in weeks 5-7. */
  function sixTimesWithHole(): number[] {
    const offsets: number[] = [];
    for (let day = 0; day <= 69; day += 1) {
      if (day >= 28 && day <= 47) continue;   // the 20-day hole
      if (day % 7 === 6) continue;            // Sundays off => 6x/week
      offsets.push(day);
    }
    return offsets;
  }

  function cycle(windows: CycleInstanceProgressionWindow[], offsets: number[], todayOffset: number) {
    const executions = offsets.map((offset) => {
      const date = addDaysLocal(MON, offset);
      const owner = [...windows].reverse().find((item) =>
        date >= item.activatedAtLocalDate) ?? windows[0];
      return execution({ instance: owner.programInstanceId, date, sessionIndex: offset % 6 });
    });
    return computeCycleProgression({
      windows,
      todayLocalDate: addDaysLocal(MON, todayOffset),
      executions,
      scheduleEvents: executions.map(ledger),
    })!;
  }

  const offsets = sixTimesWithHole();
  const before = () => cycle([window({ id: 'wpi-1', from: MON, frequency: 6 })], offsets, 69);
  const afterAdaptDown = () => cycle([
    window({ id: 'wpi-1', from: MON, to: addDaysLocal(MON, 69), frequency: 6 }),
    window({ id: 'wpi-2', from: addDaysLocal(MON, 70), frequency: 1 }),
  ], offsets, 70);

  it('o histórico de 6x segue julgado pela tolerância de 6x após adaptar para 1x', () => {
    const b = before();
    const a = afterAdaptDown();
    // The pause the 20-day silence earned under 6x is still a pause.
    expect(b.activeTime.activeDays).toBe(54);
    expect(a.activeTime.activeDays).toBe(55);  // +1: only the new day elapsed
    // The closed history keeps its numerator AND its denominator.
    expect(b.validSessionCount).toBe(42);
    expect(b.expectedSessions).toBe(47);
    expect(a.validSessionCount).toBe(42);
    expect(a.expectedSessions).toBe(48);       // +1: the new 1x week's target
  });

  it('um Iniciante elegível NÃO perde a elegibilidade ao reduzir a frequência', () => {
    const earnedBeginner = (r: ReturnType<typeof before>) =>
      r.activeTime.activeDays >= 28 && r.adherence.ratio >= 0.7;
    expect(earnedBeginner(before())).toBe(true);
    // The exact regression: this used to flip to false (68.85%).
    expect(earnedBeginner(afterAdaptDown())).toBe(true);
    expect(afterAdaptDown().adherence.ratio).toBeGreaterThanOrEqual(0.7);
  });

  it('aumentar a frequência também não reinterpreta o passado', () => {
    const up = cycle([
      window({ id: 'wpi-1', from: MON, to: addDaysLocal(MON, 69), frequency: 6 }),
      window({ id: 'wpi-2', from: addDaysLocal(MON, 70), frequency: 7 }),
    ], offsets, 70);
    expect(up.validSessionCount).toBe(42);
    expect(up.activeTime.activeDays).toBe(55);
  });

  it('o mesmo histórico encerrado dá o mesmo resultado sob qualquer sequência de ADAPTs', () => {
    // Three different futures bolted onto one identical closed history: the
    // part already closed must be byte-identical in all of them.
    const futures = [1, 3, 7].map((frequency) => cycle([
      window({ id: 'wpi-1', from: MON, to: addDaysLocal(MON, 69), frequency: 6 }),
      window({ id: 'wpi-2', from: addDaysLocal(MON, 70), frequency }),
    ], offsets, 70));
    const closedWeeks = (r: ReturnType<typeof before>) =>
      [...r.weeklyTargets.entries()].filter(([week]) => week < addDaysLocal(MON, 70));
    expect(closedWeeks(futures[1])).toEqual(closedWeeks(futures[0]));
    expect(closedWeeks(futures[2])).toEqual(closedWeeks(futures[0]));
    for (const future of futures) expect(future.validSessionCount).toBe(42);
  });

  it('quem está realmente inativo continua pausando, e retoma sem perder o acumulado', () => {
    // Same 6x history, evaluated DURING the silence: the pause must be live.
    const during = cycle([window({ id: 'wpi-1', from: MON, frequency: 6 })], offsets, 40);
    expect(during.activeTime.pausedAt).not.toBeNull();
    // ...and after the return it is cleared, with the pre-pause days intact.
    const after = before();
    expect(after.activeTime.pausedAt).toBeNull();
    expect(after.countedDates.has(MON)).toBe(true);
    expect(after.activeTime.activeDays).toBeGreaterThan(during.activeTime.activeDays);
  });
});

/**
 * REGRESSION (Etapa 1B / A2) — chronology must come from the real activation
 * instant, never from `activatedAtLocalDate` (day-granularity) and never
 * from the position `windows` happens to arrive in. The audit reproduced a
 * real divergence with two instances of one cycle activated on the same
 * day — 2026-11-30 — I1 at 2x/week (immediately superseded) and I2 at
 * 6x/week (the one actually active): the "chronological" document order
 * gave 6 active days / pause on 05/12 / 6 expected opportunities, and the
 * reversed order gave 12 / 11/12 / 11 — a different, wrong answer, purely
 * from array order. These tests pin the single correct answer regardless of
 * input order.
 */
describe('REGRESSÃO — determinismo temporal entre ProgramInstances (Etapa 1B / A2)', () => {
  const ms = (localDate: string, hour: number) =>
    Date.parse(`${localDate}T${String(hour).padStart(2, '0')}:00:00.000Z`);

  it('reproduz o cenário da auditoria — 2x e 6x no mesmo dia, horários distintos — em qualquer ordem', () => {
    const AUDIT_DAY = '2026-11-30';
    const TODAY = '2026-12-14';
    const old2x = window({ id: 'old-2x', from: AUDIT_DAY, to: AUDIT_DAY, frequency: 2, ms: ms(AUDIT_DAY, 9) });
    const new6x = window({
      id: 'new-6x', from: AUDIT_DAY, frequency: 6,
      ms: ms(AUDIT_DAY, 15), previousProgramInstanceId: 'old-2x',
    });

    for (const windows of [[old2x, new6x], [new6x, old2x]]) {
      const result = progression({ windows, today: TODAY, executions: [] })!;
      // The audit's "ordem cronológica" row — the only correct answer.
      expect(result.inactivityDayThreshold).toBe(inactivityThresholdDays(6));
      expect(result.activeTime.pausedAt).toBe('2026-12-05');
      expect(result.activeTime.activeDays).toBe(6);
      expect(result.expectedSessions).toBe(6);
      expect(result.validSessionCount).toBe(0);
    }
  });

  it('o mesmo cenário com timestamps IDÊNTICOS (uma única transação ADAPT) resolve pelo lineage, não pela ordem', () => {
    const AUDIT_DAY = '2026-11-30';
    const TODAY = '2026-12-14';
    const sameInstant = ms(AUDIT_DAY, 12);
    const old2x = window({ id: 'old-2x', from: AUDIT_DAY, to: AUDIT_DAY, frequency: 2, ms: sameInstant });
    const new6x = window({
      id: 'new-6x', from: AUDIT_DAY, frequency: 6,
      ms: sameInstant, previousProgramInstanceId: 'old-2x',
    });
    for (const windows of [[old2x, new6x], [new6x, old2x]]) {
      const result = progression({ windows, today: TODAY, executions: [] })!;
      expect(result.inactivityDayThreshold).toBe(inactivityThresholdDays(6));
      expect(result.activeTime.pausedAt).toBe('2026-12-05');
      expect(result.activeTime.activeDays).toBe(6);
    }
  });

  it('três adaptações no mesmo dia: toda permutação produz o resultado completo IDÊNTICO', () => {
    const DAY = '2026-11-30';
    const TODAY = addDaysLocal(DAY, 10);
    const t = ms(DAY, 6);
    const a = window({ id: 'a', from: DAY, to: DAY, frequency: 1, ms: t });
    const b = window({
      id: 'b', from: DAY, to: DAY, frequency: 4, ms: t + 1000, previousProgramInstanceId: 'a',
    });
    const c = window({ id: 'c', from: DAY, frequency: 7, ms: t + 2000, previousProgramInstanceId: 'b' });
    const permutations = [[a, b, c], [a, c, b], [b, a, c], [b, c, a], [c, a, b], [c, b, a]];
    const results = permutations.map((windows) => progression({ windows, today: TODAY, executions: [] })!);
    for (const result of results) {
      expect(result.inactivityDayThreshold).toBe(inactivityThresholdDays(7));
      expect(result.activeTime.pausedAt).toBe(addDaysLocal(DAY, 2));
      expect(result.activeTime.activeDays).toBe(3);
    }
    // Not just the pinned fields above — the FULL result, byte for byte.
    for (const result of results.slice(1)) expect(result).toEqual(results[0]);
  });

  it('instâncias com datas de ativação distintas continuam corretas (o caso que já funcionava)', () => {
    const windows = [
      window({ id: 'wpi-1', from: MON, to: WED, frequency: 3 }),
      window({ id: 'wpi-2', from: THU, frequency: 5 }),
    ];
    const straight = progression({ windows, today: SUN, executions: [] })!;
    const reversed = progression({ windows: [...windows].reverse(), today: SUN, executions: [] })!;
    expect(reversed).toEqual(straight);
  });

  it('ambiguidade matematicamente irrelevante (mesmo instante, MESMA frequência) nunca bloqueia o cálculo', () => {
    // Two tied, unrelated instances that happen to prescribe the exact same
    // frequency: which one "wins" cannot change the threshold or the goal,
    // so this must resolve normally — never an unnecessary unavailability
    // (validação técnica achado 6).
    const DAY = '2026-11-30';
    const sameInstant = ms(DAY, 12);
    const unrelatedA = window({ id: 'x', from: DAY, frequency: 5, ms: sameInstant });
    const unrelatedB = window({ id: 'y', from: DAY, frequency: 5, ms: sameInstant });
    for (const windows of [[unrelatedA, unrelatedB], [unrelatedB, unrelatedA]]) {
      expect(cycleInactivityDayThresholdAt(windows)(addDaysLocal(DAY, 5)))
        .toEqual({ status: 'RESOLVED', days: inactivityThresholdDays(5) });
      const result = progression({ windows, today: addDaysLocal(DAY, 20), executions: [] });
      expect(result).not.toBeNull();
    }
  });

  it('uma ambiguidade genuína (mesmo instante, sem lineage, frequências diferentes) torna o ciclo indisponível — nunca inventa uma pausa', () => {
    const DAY = '2026-11-30';
    const sameInstant = ms(DAY, 12);
    const unrelatedA = window({ id: 'x', from: DAY, frequency: 2, ms: sameInstant });
    const unrelatedB = window({ id: 'y', from: DAY, frequency: 6, ms: sameInstant });
    for (const windows of [[unrelatedA, unrelatedB], [unrelatedB, unrelatedA]]) {
      const at = cycleInactivityDayThresholdAt(windows);
      expect(at(addDaysLocal(DAY, 5))).toEqual({ status: 'AMBIGUOUS', reason: 'EXACT_TIE_NO_LINEAGE' });
      expect(at(addDaysLocal(DAY, 40))).toEqual({ status: 'AMBIGUOUS', reason: 'EXACT_TIE_NO_LINEAGE' });
      // REGRESSION (validação técnica achado 2/5): an unresolvable day must
      // make the WHOLE cycle's progression unavailable — reusing the SAME
      // existing signal every other "cannot compute reliably" reason already
      // returns (`null`) — never a populated result with a silently
      // suppressed pause, and never zero/absence presented as a real answer.
      const result = progression({ windows, today: addDaysLocal(DAY, 40), executions: [] });
      expect(result).toBeNull();
    }
  });

  it('ramificação e ciclo de previousProgramInstanceId são tratados como ambiguidade, nunca como cronologia', () => {
    const DAY = '2026-11-30';
    const sameInstant = ms(DAY, 12);
    // Branching: two children claim the same predecessor.
    const root = window({ id: 'root', from: DAY, frequency: 2, ms: sameInstant });
    const left = window({
      id: 'left', from: DAY, frequency: 4, ms: sameInstant, previousProgramInstanceId: 'root',
    });
    const right = window({
      id: 'right', from: DAY, frequency: 6, ms: sameInstant, previousProgramInstanceId: 'root',
    });
    expect(cycleInactivityDayThresholdAt([root, left, right])(addDaysLocal(DAY, 5)))
      .toEqual({ status: 'AMBIGUOUS', reason: 'LINEAGE_BRANCHING' });
    expect(progression({ windows: [root, left, right], today: addDaysLocal(DAY, 5), executions: [] })).toBeNull();

    // Circular: two instances pointing at each other.
    const circularA = window({
      id: 'ca', from: DAY, frequency: 2, ms: sameInstant, previousProgramInstanceId: 'cb',
    });
    const circularB = window({
      id: 'cb', from: DAY, frequency: 6, ms: sameInstant, previousProgramInstanceId: 'ca',
    });
    expect(cycleInactivityDayThresholdAt([circularA, circularB])(addDaysLocal(DAY, 5)))
      .toEqual({ status: 'AMBIGUOUS', reason: 'LINEAGE_CYCLE' });
    expect(progression({ windows: [circularA, circularB], today: addDaysLocal(DAY, 5), executions: [] })).toBeNull();
  });

  it('timestamps reais diferindo por 1 nanossegundo, atravessando a meia-noite, nunca empatam — cycleStartLocalDate determinístico', () => {
    // Exercises the precision fix directly: these two instants are 1ns
    // apart, straddling a UTC midnight. A `toMillis()`-based comparison
    // (the pre-fix representation) collapsed them to the identical double,
    // making `cycleStartLocalDate` depend on array order (validação técnica
    // achado 1/3). Comparing raw seconds/nanoseconds, they are never tied.
    const midnightMs = Date.parse('2026-12-01T00:00:00.000Z');
    const beforeMidnight = {
      programInstanceId: 'early', activatedAtLocalDate: '2026-11-30', supersededAtLocalDate: null,
      activatedAtSeconds: midnightMs / 1000 - 1, activatedAtNanoseconds: 999999999,
      previousProgramInstanceId: null, prescribedTrainingFrequency: 3, prescribedSessions: SESSIONS,
    };
    const atMidnight = {
      programInstanceId: 'late', activatedAtLocalDate: '2026-12-01', supersededAtLocalDate: null,
      activatedAtSeconds: midnightMs / 1000, activatedAtNanoseconds: 0,
      previousProgramInstanceId: null, prescribedTrainingFrequency: 3, prescribedSessions: SESSIONS,
    };
    for (const windows of [[beforeMidnight, atMidnight], [atMidnight, beforeMidnight]]) {
      const result = progression({ windows, today: '2026-12-10', executions: [] })!;
      expect(result.cycleStartLocalDate).toBe('2026-11-30');
    }
  });
});

/**
 * VALIDAÇÃO TÉCNICA (revisão pós-aprovação) — reproduz os testes A e B da
 * validação pontual e cobre explicitamente as consequências do retorno
 * AMBIGUOUS em todo o fluxo (achados 2, 4, 5, 6), não apenas a existência do
 * retorno em si.
 */
describe('VALIDAÇÃO TÉCNICA — consequências da ambiguidade em todo o fluxo', () => {
  const ms = (localDate: string, hour: number) =>
    Date.parse(`${localDate}T${String(hour).padStart(2, '0')}:00:00.000Z`);

  it('TESTE A — histórico permanentemente ambíguo com treino perfeito nunca concede mérito (nunca "LOADING" vira "0% real")', () => {
    const DAY0 = '2026-11-30';
    const sameInstant = ms(DAY0, 12);
    const freq2 = window({ id: 'a', from: DAY0, frequency: 2, ms: sameInstant });
    const freq6 = window({ id: 'b', from: DAY0, frequency: 6, ms: sameInstant });
    const today = addDaysLocal(DAY0, 27); // exactly the 28-day Beginner minimum
    const executions = Array.from({ length: 28 }, (_, i) =>
      execution({ instance: 'a', date: addDaysLocal(DAY0, i), sessionIndex: i % 6 }));

    const ambiguous = progression({ windows: [freq2, freq6], today, executions });
    // The central guarantee: an unresolvable cycle NEVER produces a populated
    // result — not even a "0% adherence" one — regardless of how much the
    // user actually trained. `null` is the SAME existing "unavailable"
    // signal every other unresolvable reason already returns.
    expect(ambiguous).toBeNull();

    // Materiality check: the SAME training, attributed to whichever instance
    // is under test, resolved under either candidate alone produces a REAL,
    // non-zero signal — proving the ambiguity is genuine (not spuriously
    // blocking a case where it wouldn't matter).
    const executionsFor = (instance: string) => Array.from({ length: 28 }, (_, i) =>
      execution({ instance, date: addDaysLocal(DAY0, i), sessionIndex: i % 6 }));
    const resolvedAsFreq2 = progression({ windows: [freq2], today, executions: executionsFor('a') })!;
    const resolvedAsFreq6 = progression({ windows: [freq6], today, executions: executionsFor('b') })!;
    expect(resolvedAsFreq2.adherence.ratio).toBeGreaterThan(0);
    expect(resolvedAsFreq6.adherence.ratio).toBeGreaterThan(0);
  });

  it('TESTE B — ambiguidade limitada a UMA semana (ruim ou boa) invalida o ciclo inteiro, nunca eleva nem reduz a aderência', () => {
    const DAY0 = '2026-11-30'; // a Monday
    const sameInstant = ms(DAY0, 12);
    const C_DAY = addDaysLocal(DAY0, 7);
    const resolvedC = window({ id: 'c', from: C_DAY, frequency: 3 });

    // Week 1 (days 0-6) ambiguous between two unrelated, unlinked instances
    // with different frequencies; weeks 2-5 resolved normally under `c`.
    const ambiguousA = window({ id: 'a', from: DAY0, to: addDaysLocal(DAY0, 6), frequency: 2, ms: sameInstant });
    const ambiguousB = window({ id: 'b', from: DAY0, to: addDaysLocal(DAY0, 6), frequency: 6, ms: sameInstant });
    const today = addDaysLocal(DAY0, 34);

    // Variant 1: week 1 is a BAD week (zero training) — under the old,
    // pre-fix behaviour this used to RAISE the ratio by silently excluding a
    // dragging-down week (validação técnica achado 2: 14.28% -> 16.66%).
    const perfectFromWeek2 = [1, 2, 3, 4].flatMap((w) => [1, 3, 5].map((d) => addDaysLocal(DAY0, 7 * w + d)))
      .map((date, i) => execution({ instance: 'c', date, sessionIndex: i % 6 }));
    expect(progression({ windows: [ambiguousA, ambiguousB, resolvedC], today, executions: perfectFromWeek2 }))
      .toBeNull();

    // Variant 2: week 1 is a GOOD week (trained every day) — under the old
    // behaviour this would have LOWERED the ratio by excluding a week that
    // would have paid in full. Must ALSO be null, never a lowered number.
    const perfectWeek1 = [0, 1, 2, 3, 4, 5, 6].map((d) => execution({ instance: 'a', date: addDaysLocal(DAY0, d), sessionIndex: d % 6 }));
    const executionsVariant2 = [...perfectWeek1, ...perfectFromWeek2];
    expect(progression({ windows: [ambiguousA, ambiguousB, resolvedC], today, executions: executionsVariant2 }))
      .toBeNull();

    // Reference: the SAME weeks 2-5 history alone (no ambiguous week 1 at
    // all) resolves normally — proving the block is specific to the
    // ambiguous week, not a general failure of the engine on this data.
    const reference = progression({ windows: [resolvedC], today: addDaysLocal(C_DAY, 27), executions: perfectFromWeek2 });
    expect(reference).not.toBeNull();
  });

  it('usuários imediatamente ABAIXO e ACIMA do limiar de elegibilidade: a ambiguidade nunca decide a favor nem contra', () => {
    // Two unrelated, unlinked, exactly-tied instances with DIFFERENT
    // frequencies such that resolving the tie one way clears the 70%
    // earned-adherence bar and resolving it the other way does not —
    // exactly the "flip" scenario that must never be silently decided.
    const DAY0 = '2026-11-30';
    const sameInstant = ms(DAY0, 12);
    const loose = window({ id: 'loose', from: DAY0, frequency: 3 }); // goal 3/week x 4 weeks = 12
    const strict = window({ id: 'strict', from: DAY0, frequency: 7, ms: sameInstant }); // goal 7/week x 4 = 28
    const looseTied = { ...loose, activatedAtSeconds: strict.activatedAtSeconds, activatedAtNanoseconds: strict.activatedAtNanoseconds };
    const today = addDaysLocal(DAY0, 27);
    // 9 distinct trained days across 4 weeks.
    const trainedOffsets = [1, 3, 8, 10, 15, 17, 22, 24, 26];
    const executions = trainedOffsets.map((offset, i) =>
      execution({ instance: 'loose', date: addDaysLocal(DAY0, offset), sessionIndex: i % 6 }));

    const underLoose = progression({ windows: [looseTied], today, executions })!;
    const underStrict = progression({ windows: [strict], today, executions: trainedOffsets.map((offset, i) =>
      execution({ instance: 'strict', date: addDaysLocal(DAY0, offset), sessionIndex: i % 6 })) })!;
    const decisionLoose = evaluateProgressionV2({
      level: 'BEGINNER', activeTime: underLoose.activeTime, adherence: underLoose.adherence,
      earnedIntermediateCycleCount: 0, hasInProgressExecution: false, validSessionCount: underLoose.validSessionCount,
    }, PROGRESSION_V2_CONFIG);
    const decisionStrict = evaluateProgressionV2({
      level: 'BEGINNER', activeTime: underStrict.activeTime, adherence: underStrict.adherence,
      earnedIntermediateCycleCount: 0, hasInProgressExecution: false, validSessionCount: underStrict.validSessionCount,
    }, PROGRESSION_V2_CONFIG);
    // Proof the tie is MATERIAL: the two candidate resolutions genuinely disagree.
    expect(decisionLoose.type).toBe('LEVEL_PROMOTION_ELIGIBLE');
    expect(decisionStrict.type).not.toBe('LEVEL_PROMOTION_ELIGIBLE');

    // The REAL (ambiguous, unlinked) tie must never resolve to either answer.
    const ambiguous = progression({
      windows: [looseTied, { ...strict, programInstanceId: 'strict2' }], today, executions,
    });
    expect(ambiguous).toBeNull();
  });

  it('ambiguidade resolvida posteriormente ainda invalida o ciclo: o histórico ambíguo não desaparece ao ser "ultrapassado"', () => {
    // X and Y are tied and unrelated for days 0-9; Z resolves them from day
    // 10 onward with a strictly later, unique instant. Evaluating well AFTER
    // Z activates must NOT pretend the cycle is fine — the walk still
    // crosses the unresolved stretch.
    const DAY0 = '2026-11-30';
    const sameInstant = ms(DAY0, 12);
    const X = window({ id: 'x', from: DAY0, frequency: 2, ms: sameInstant });
    const Y = window({ id: 'y', from: DAY0, frequency: 6, ms: sameInstant });
    const Z_DAY = addDaysLocal(DAY0, 10);
    const Z = window({ id: 'z', from: Z_DAY, frequency: 3, ms: ms(Z_DAY, 0) });
    const todayWellAfterZ = addDaysLocal(DAY0, 60);

    // Z alone resolves unambiguously for its own dates.
    expect(cycleInactivityDayThresholdAt([X, Y, Z])(addDaysLocal(DAY0, 40)))
      .toEqual({ status: 'RESOLVED', days: inactivityThresholdDays(3) });
    // But the early, unresolved stretch is still ambiguous...
    expect(cycleInactivityDayThresholdAt([X, Y, Z])(addDaysLocal(DAY0, 3)))
      .toEqual({ status: 'AMBIGUOUS', reason: 'EXACT_TIE_NO_LINEAGE' });
    // ...and therefore the WHOLE cycle's progression remains unavailable,
    // long after `today` has moved past the point where it resolved.
    expect(progression({ windows: [X, Y, Z], today: todayWellAfterZ, executions: [] })).toBeNull();
  });

  it('o resultado não-ambíguo é preservado byte a byte quando não há nenhum empate genuíno', () => {
    // Sanity companion to the above: the SAME three-window shape, but with
    // Y removed (no genuine tie at all) must compute completely normally.
    const DAY0 = '2026-11-30';
    const X = window({ id: 'x', from: DAY0, frequency: 2 });
    const Z_DAY = addDaysLocal(DAY0, 10);
    const Z = window({ id: 'z', from: Z_DAY, frequency: 3, previousProgramInstanceId: 'x' });
    const result = progression({ windows: [X, Z], today: addDaysLocal(DAY0, 60), executions: [] });
    expect(result).not.toBeNull();
    expect(result!.activeTime.activeDays).toBeGreaterThan(0);
  });
});
