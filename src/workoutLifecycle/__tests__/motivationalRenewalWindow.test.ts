import { describe, expect, it, vi } from 'vitest';
import { addDaysLocal } from '../../scheduleEngine/calendar';
import { computeCycleProgression, type CycleInstanceProgressionWindow } from '../../progressionEngineV2/cycleProgression';
import { PROGRESSION_V2_CONFIG } from '../../progressionEngineV2/config';
import { lifecycleEventId, programInstanceIdForOperation } from '../domain';
import { computeMotivationalRenewalWindow } from '../motivationalRenewalWindow';

const config = PROGRESSION_V2_CONFIG;
function renewal(previous: string, start: string) {
  const key = `evolution:${previous}:MOTIVATIONAL_RENEWAL`;
  const id = programInstanceIdForOperation(`activation:${key}`);
  return {
    instance: { programInstanceId: id, previousProgramInstanceId: previous },
    window: window(id, start),
    eventId: lifecycleEventId('MOTIVATIONAL_RENEWAL_ACTIVATED', `activation:${key}`),
    event: { type: 'MOTIVATIONAL_RENEWAL_ACTIVATED', cycleId: 'cycle', programInstanceId: id, idempotencyKey: `activation:${key}` },
  };
}
function window(id: string, start: string, previousProgramInstanceId: string | null = null): CycleInstanceProgressionWindow {
  return {
    programInstanceId: id, activatedAtLocalDate: start, supersededAtLocalDate: null,
    activatedAtSeconds: Date.parse(`${start}T00:00:00.000Z`) / 1000, activatedAtNanoseconds: 0, previousProgramInstanceId,
    prescribedTrainingFrequency: 4, prescribedSessions: [{ exercises: [{ exerciseId: 'squat', setCount: 1 }] }],
  };
}
function inputs(windows: CycleInstanceProgressionWindow[], days: number) {
  const last = windows[windows.length - 1];
  // Engagement with no qualified completion keeps the existing inactivity
  // rule active, without fabricating adherence credit.
  const executions = windows.flatMap(w => Array.from({ length: days + 1 }, (_, i) => ({
    programInstanceId: w.programInstanceId, scheduledLocalDate: addDaysLocal(w.activatedAtLocalDate, i),
    sessionIndex: 0, status: 'ABANDONED' as const, exercises: [],
  })));
  return { windows, todayLocalDate: addDaysLocal(last.activatedAtLocalDate, days), executions, scheduleEvents: [] };
}

describe('completed motivational renewal accounting window', () => {
  it('keeps the first window unchanged and performs no ledger read for an initial program or ADAPT', async () => {
    const readEvent = vi.fn();
    const progression = inputs([window('initial', '2026-01-01'), window('adapt', '2026-04-01')], 120);
    await expect(computeMotivationalRenewalWindow({ cycleId: 'cycle', activeProgramInstanceId: 'adapt',
      instances: [{ programInstanceId: 'initial' }, { programInstanceId: 'adapt', previousProgramInstanceId: 'initial' }],
      progression, readEvent }, config)).resolves.toBeNull();
    expect(readEvent).not.toHaveBeenCalled();
  });

  it.each([0, 57, 58, 114, 115, 120])('reuses the original active-time calculation at %i days after completion', async days => {
    const r = renewal('old', '2026-05-01');
    const progression = inputs([window('old', '2026-01-01'), r.window], days);
    const original = structuredClone(progression);
    const expected = computeCycleProgression({ ...progression, windows: [r.window],
      executions: progression.executions.filter(e => e.programInstanceId === r.instance.programInstanceId) }, config);
    const readEvent = vi.fn(async () => r.event);
    const actual = await computeMotivationalRenewalWindow({ cycleId: 'cycle',
      activeProgramInstanceId: r.instance.programInstanceId,
      instances: [{ programInstanceId: 'old' }, r.instance], progression, readEvent }, config);
    expect(actual).toEqual(expected);
    expect(actual!.activeTime.activeDays).toBe(days + 1);
    expect(actual!.adherenceAtEarnBp).toBe(0);
    expect(readEvent).toHaveBeenCalledExactlyOnceWith(r.eventId);
    expect(progression).toEqual(original);
    expect(computeCycleProgression(progression, config)!.activeTime.activeDays).toBeGreaterThan(actual!.activeTime.activeDays);
  });

  it('selects the latest completed renewal, retains subsequent ADAPT progress and excludes same-day older instances', async () => {
    const first = renewal('old', '2026-03-01');
    const second = renewal(first.instance.programInstanceId, '2026-07-01');
    const adapt = { programInstanceId: 'adapt', previousProgramInstanceId: second.instance.programInstanceId };
    const progression = inputs([window('old', '2026-01-01'), first.window, second.window, window('adapt', '2026-07-01')], 120);
    const readEvent = vi.fn(async () => second.event);
    const actual = await computeMotivationalRenewalWindow({ cycleId: 'cycle', activeProgramInstanceId: 'adapt',
      instances: [{ programInstanceId: 'old' }, first.instance, second.instance, adapt], progression, readEvent }, config);
    expect(actual!.cycleStartLocalDate).toBe('2026-07-01');
    expect(actual!.activeTime.activeDays).toBe(121);
    expect(readEvent).toHaveBeenCalledExactlyOnceWith(second.eventId);
  });

  it.each(['missing', 'offered', 'other-cycle', 'other-instance', 'other-key'])('does not reopen a consumed window with an invalid %s ledger', async defect => {
    const r = renewal('old', '2026-05-01');
    const event = defect === 'missing' ? undefined : { ...r.event,
      ...(defect === 'offered' ? { type: 'MOTIVATIONAL_RENEWAL_OFFERED' } : {}),
      ...(defect === 'other-cycle' ? { cycleId: 'other' } : {}),
      ...(defect === 'other-instance' ? { programInstanceId: 'other' } : {}),
      ...(defect === 'other-key' ? { idempotencyKey: 'other' } : {}),
    };
    await expect(computeMotivationalRenewalWindow({ cycleId: 'cycle', activeProgramInstanceId: r.instance.programInstanceId,
      instances: [{ programInstanceId: 'old' }, r.instance], progression: inputs([r.window], 120),
      readEvent: async () => event }, config)).rejects.toThrow('motivational_renewal_activation_event_invalid');
  });
});
