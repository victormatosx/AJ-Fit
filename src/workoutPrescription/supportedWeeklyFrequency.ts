import { MIN_WEEKLY_DAYS, maxWeeklyDaysForTrainingLevel } from '../onboarding/weeklyDayAllowance';
import { questionnaireLevelForCurrentLevel } from '../workoutLifecycle/prescriptionInputs';
import type { CurrentTrainingLevel } from '../workoutLifecycle/types';
import { prescribeTrainingFrequency } from './frequency';
import type { PrescriptionGenerationVersion } from './generationVersion';
import { effectiveTemplateDays } from './selectorV127';
import type { Population, QuestionnaireAnswers } from './types';

/**
 * A12 — the weekly-frequency ceiling the Agenda offers (and the fast
 * client-side ADAPT gate re-checks) must never exceed what the ACTIVE
 * program's own version and population actually honour. A pregnant
 * intermediate account, for example, is not level-restricted
 * (`maxWeeklyDaysForTrainingLevel` alone returns 6), but both engines
 * already cap special populations at generation time — `frequency.ts`'s
 * `prescribeTrainingFrequency` for v2, `selectorV127.ts`'s
 * `effectiveTemplateDays` for v1.27 — so offering 5 or 6 let the UI accept a
 * selection the authoritative pipeline would immediately clamp, producing a
 * `requestedDays`/`weeklySchedule` mismatch that ADAPT rejects at
 * persistence.
 *
 * Both population caps are reused verbatim here, never re-derived: this
 * only asks, per candidate day count climbing from `MIN_WEEKLY_DAYS`,
 * whether the version-appropriate authoritative function would honour it
 * unclamped, and stops at the first one it would not. A plain ceiling
 * (rather than a sparse allow-list) is all the Agenda's weekday-toggle grid
 * needs — every population/version branch the two reused functions support
 * honours a contiguous range starting at `MIN_WEEKLY_DAYS` today, so this
 * never discards a value in the middle of an otherwise-valid range.
 */
export function maxSupportedWeeklyDays(input: {
  currentTrainingLevel: CurrentTrainingLevel | null | undefined;
  population: Population | null | undefined;
  version: PrescriptionGenerationVersion;
}): number {
  // A program sealed before `population` existed on `FinalWorkoutPlan` (a
  // legacy account `isProgramSnapshot` never actually re-validates this
  // field against) would read as `undefined` here despite the type saying
  // otherwise. Treating anything other than a recognized special population
  // as `'conventional'` — the least-restrictive branch of both reused
  // functions below — is the same "unknown must never tighten below
  // entitlement" rule `maxWeeklyDaysForTrainingLevel` already applies to an
  // unknown level, and keeps a legacy account's ceiling exactly as wide as
  // it was before this etapa.
  const population: Population = input.population === 'pregnancy'
    || input.population === 'postpartum'
    || input.population === 'frailty'
    ? input.population
    : 'conventional';
  const levelCeiling = maxWeeklyDaysForTrainingLevel(input.currentTrainingLevel);
  // Unknown level falls back to the same INTERMEDIATE tier the frequency
  // policy already treats as its baseline (`frequency.ts`'s own default
  // branch) — never BEGINNER's narrower one, never ADVANCED's wider one.
  const level = questionnaireLevelForCurrentLevel(input.currentTrainingLevel ?? 'INTERMEDIATE');
  const honoured = (days: number): boolean => (
    input.version === 'v1.27'
      ? effectiveTemplateDays(population, days) === days
      // `prescribeTrainingFrequency` only ever reads `.days`/`.level` off its
      // `QuestionnaireAnswers` parameter (verified in `frequency.ts`) — this
      // minimal cast supplies exactly those two fields, never a duplicated
      // literal of the thresholds it computes.
      : prescribeTrainingFrequency({ days, level } as QuestionnaireAnswers, population)
        .prescribedTrainingFrequency === days
  );
  let ceiling = MIN_WEEKLY_DAYS;
  for (let days = MIN_WEEKLY_DAYS; days <= levelCeiling; days += 1) {
    if (!honoured(days)) break;
    ceiling = days;
  }
  return ceiling;
}
