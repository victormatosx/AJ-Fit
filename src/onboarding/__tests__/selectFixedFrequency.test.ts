import { describe, expect, it } from 'vitest';
import type { Weekday } from '../../state/AppState';
import { selectFixedFrequency, toggleFixedTrainingDay, type WeeklyScheduleValue } from '../weeklyScheduleSelection';

/**
 * Etapa 4 (A3/A11) — the Agenda's explicit frequency selector's fixed-mode
 * tap target: jump straight to N days, built entirely from
 * `toggleFixedTrainingDay` (never a second validity rule).
 */
describe('selectFixedFrequency', () => {
  it('grows the selection, preserving every already-selected day', () => {
    let value: WeeklyScheduleValue = { days: null, scheduleMode: 'fixed', trainingDays: [] };
    value = toggleFixedTrainingDay(value, 'MON', 6);
    value = toggleFixedTrainingDay(value, 'WED', 6);
    const grown = selectFixedFrequency(value, 4, 6);
    expect(grown.trainingDays).toHaveLength(4);
    expect(grown.trainingDays).toEqual(expect.arrayContaining(['MON', 'WED'] as Weekday[]));
    expect(grown.days).toBe(4);
  });

  it('shrinks the selection by removing the latest-ordered day first', () => {
    let value: WeeklyScheduleValue = { days: null, scheduleMode: 'fixed', trainingDays: [] };
    for (const day of ['MON', 'TUE', 'WED', 'THU'] as Weekday[]) value = toggleFixedTrainingDay(value, day, 6);
    const shrunk = selectFixedFrequency(value, 2, 6);
    expect(shrunk.trainingDays).toEqual(['MON', 'TUE']);
    expect(shrunk.days).toBe(2);
  });

  it('switches scheduleMode to fixed even when starting from flexible', () => {
    const flexible: WeeklyScheduleValue = { days: 3, scheduleMode: 'flexible', trainingDays: null };
    const result = selectFixedFrequency(flexible, 3, 6);
    expect(result.scheduleMode).toBe('fixed');
    expect(result.trainingDays).toHaveLength(3);
  });

  it('is a no-op above the ceiling — never silently clamped', () => {
    const value: WeeklyScheduleValue = { days: 2, scheduleMode: 'fixed', trainingDays: ['MON', 'TUE'] };
    const result = selectFixedFrequency(value, 5, 4);
    expect(result).toBe(value);
  });

  it('is idempotent at the current count', () => {
    let value: WeeklyScheduleValue = { days: null, scheduleMode: 'fixed', trainingDays: [] };
    value = toggleFixedTrainingDay(value, 'TUE', 6);
    value = toggleFixedTrainingDay(value, 'FRI', 6);
    const result = selectFixedFrequency(value, 2, 6);
    expect(result.trainingDays).toEqual(value.trainingDays);
  });
});
