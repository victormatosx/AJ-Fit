import { describe, expect, it } from 'vitest';
import { maxSupportedWeeklyDays } from '../supportedWeeklyFrequency';

describe('maxSupportedWeeklyDays — Etapa 2C (A12)', () => {
  it('a conventional account is bounded only by its level, for either version', () => {
    expect(maxSupportedWeeklyDays({ currentTrainingLevel: 'BEGINNER', population: 'conventional', version: 'v1.27' })).toBe(3);
    expect(maxSupportedWeeklyDays({ currentTrainingLevel: 'INTERMEDIATE', population: 'conventional', version: 'v1.27' })).toBe(6);
    expect(maxSupportedWeeklyDays({ currentTrainingLevel: 'ADVANCED', population: 'conventional', version: 'v1.27' })).toBe(6);
  });

  it('v2 conventional still follows its own experience tiering above 5 days (unchanged, pre-existing rule)', () => {
    // `frequency.ts`: availability<=5 is honoured directly; above that,
    // intermediate caps at 5 and only advanced reaches 6.
    expect(maxSupportedWeeklyDays({ currentTrainingLevel: 'INTERMEDIATE', population: 'conventional', version: 'v2' })).toBe(5);
    expect(maxSupportedWeeklyDays({ currentTrainingLevel: 'ADVANCED', population: 'conventional', version: 'v2' })).toBe(6);
  });

  it('the audit scenario: a pregnant intermediate account is capped at 4 regardless of version, never 5', () => {
    expect(maxSupportedWeeklyDays({ currentTrainingLevel: 'INTERMEDIATE', population: 'pregnancy', version: 'v1.27' })).toBe(4);
    expect(maxSupportedWeeklyDays({ currentTrainingLevel: 'INTERMEDIATE', population: 'pregnancy', version: 'v2' })).toBe(4);
  });

  it('postpartum is capped the same way as pregnancy (4), for either version', () => {
    expect(maxSupportedWeeklyDays({ currentTrainingLevel: 'INTERMEDIATE', population: 'postpartum', version: 'v1.27' })).toBe(4);
    expect(maxSupportedWeeklyDays({ currentTrainingLevel: 'INTERMEDIATE', population: 'postpartum', version: 'v2' })).toBe(4);
  });

  it('frailty is version-dependent: v2 caps at 3 (its own dedicated rule), v1.27 caps at 4 like every other special population', () => {
    expect(maxSupportedWeeklyDays({ currentTrainingLevel: 'INTERMEDIATE', population: 'frailty', version: 'v2' })).toBe(3);
    expect(maxSupportedWeeklyDays({ currentTrainingLevel: 'INTERMEDIATE', population: 'frailty', version: 'v1.27' })).toBe(4);
  });

  it('a special-population cap never exceeds the level ceiling either (beginner pregnancy stays at 3)', () => {
    expect(maxSupportedWeeklyDays({ currentTrainingLevel: 'BEGINNER', population: 'pregnancy', version: 'v1.27' })).toBe(3);
  });

  it('legacy preservation: a program sealed before `population` existed (undefined/null) is never tightened', () => {
    expect(maxSupportedWeeklyDays({ currentTrainingLevel: 'INTERMEDIATE', population: undefined, version: 'v1.27' })).toBe(6);
    expect(maxSupportedWeeklyDays({ currentTrainingLevel: 'INTERMEDIATE', population: null, version: 'v2' })).toBe(5);
  });

  it('an unknown/not-yet-loaded level falls back to the INTERMEDIATE tier, never BEGINNER’s narrower one', () => {
    expect(maxSupportedWeeklyDays({ currentTrainingLevel: null, population: 'pregnancy', version: 'v1.27' })).toBe(4);
    expect(maxSupportedWeeklyDays({ currentTrainingLevel: undefined, population: 'conventional', version: 'v2' })).toBe(5);
  });
});
