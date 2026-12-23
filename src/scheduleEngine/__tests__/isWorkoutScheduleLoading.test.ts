import { describe, expect, it } from 'vitest';
import { isWorkoutScheduleLoading } from '../scheduleLoadingState';

describe('isWorkoutScheduleLoading', () => {
  it('is true while the schedule reload has not completed, regardless of matchesActiveProgram', () => {
    expect(isWorkoutScheduleLoading({ loading: true, matchesActiveProgram: true })).toBe(true);
    expect(isWorkoutScheduleLoading({ loading: true, matchesActiveProgram: false })).toBe(true);
  });

  it('is true when the resolved projection does not match the CURRENT active program scope, even if loading already flipped false', () => {
    // The exact "new program arrived before its schedule reload reset the
    // old projection" window the field's own doc comment names.
    expect(isWorkoutScheduleLoading({ loading: false, matchesActiveProgram: false })).toBe(true);
  });

  it('is false only once loading has finished AND the projection matches the current program scope', () => {
    expect(isWorkoutScheduleLoading({ loading: false, matchesActiveProgram: true })).toBe(false);
  });
});
