import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const HOOK = readFileSync('src/scheduleEngine/useWorkoutSchedule.ts', 'utf8');

/**
 * Etapa 2B (A5) — `sessionCount` feeds every rotation/index computation
 * (`selectSession`, `resolveFreeSchedule`, `detectMissedSessionNotice`,
 * `completedSessionIndexForLocalDate`, `resolveMiss`) and must be the real
 * number of sessions in the active split, never the prescribed WEEKLY
 * frequency. A five-session split with a four-day frequency previously
 * collapsed `sessionCount` to 4, invalidating session E (index 4).
 */
describe('useWorkoutSchedule — sessionCount is the real rotation size, not the weekly frequency', () => {
  it('derives sessionCount from the shared prescribedSessionCount helper', () => {
    expect(HOOK).toContain("import { prescribedSessionCount, resolveEffectiveCalendarAuthority } from './calendarAuthority';");
    expect(HOOK).toContain('const sessionCount = program ? prescribedSessionCount(program) : 0;');
  });

  it('never reintroduces the frequency-first inline formula this etapa removed', () => {
    expect(HOOK).not.toMatch(/program\.prescribedTrainingFrequency\s*\?\?\s*program\.prescribedStructuredDays\s*\?\?\s*program\.sessions\.length/);
  });
});
