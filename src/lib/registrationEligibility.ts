import type { Quiz } from '../state/AppState';
import { computeAge } from './ageCalculator';
import { PROFILE_MAX_AGE, PROFILE_MIN_AGE } from './userProfileValidation';

export type RegistrationEligibilityCode =
  | 'registrationBirthDateRequired'
  | 'registrationUnderage'
  | 'registrationBirthDateInvalid'
  | 'registrationLegalAcceptanceRequired';

export class RegistrationEligibilityError extends Error {
  readonly code: RegistrationEligibilityCode;

  constructor(code: RegistrationEligibilityCode) {
    super(code);
    this.name = 'RegistrationEligibilityError';
    this.code = code;
  }
}

/**
 * Whether the onboarding answers are real (the user actually completed the
 * questionnaire) vs. untouched defaults. Decides whether a Firebase identity
 * is allowed to provision WITHOUT a birth date yet (no quiz answered at all
 * — the questionnaire, birth date included, is still ahead of it) vs. one
 * that must already carry a valid one (a quiz that was actually filled in,
 * which on every current path always includes `birthDate`). Deliberately
 * excludes `birthDate` itself from this check — that field's presence is
 * exactly the question `assertMinimumAgeEligibility` answers next.
 */
export function hasMeaningfulAnswers(answers?: Quiz | null): boolean {
  return !!(
    answers &&
    (answers.sex !== null ||
      answers.goal !== null ||
      answers.level !== null ||
      answers.frequency !== null ||
      answers.place !== null)
  );
}

/**
 * The one check every path that persists a birth date for the first time —
 * new-account provisioning with answers already in hand, or a questionnaire
 * completed after the fact (`addQuestionnaire`) — must pass before that
 * birth date is written. Never bypassable by skipping the quiz: the account
 * can exist without a birth date, but nothing downstream can persist one
 * that fails this.
 */
export function assertMinimumAgeEligibility(
  birthDate: Date | null | undefined,
  referenceDate?: Date,
): void {
  if (!(birthDate instanceof Date) || Number.isNaN(birthDate.getTime())) {
    throw new RegistrationEligibilityError('registrationBirthDateRequired');
  }

  const age = computeAge(birthDate, referenceDate);
  if (age < PROFILE_MIN_AGE) {
    throw new RegistrationEligibilityError('registrationUnderage');
  }
  if (age > PROFILE_MAX_AGE || birthDate.getTime() > (referenceDate ?? new Date()).getTime()) {
    throw new RegistrationEligibilityError('registrationBirthDateInvalid');
  }
}

/**
 * Domain boundary for every path that can provision a new AJ Fit account.
 *
 * Account creation must never depend on data the questionnaire has not
 * collected yet (docs/onboarding_funnel_architecture.md §Auth/Registration):
 * a brand-new identity with no onboarding answers at all is admitted on
 * legal acceptance alone, and completes the age check later, the moment a
 * real questionnaire (and therefore a birth date) actually exists —
 * `addQuestionnaire` enforces that boundary for the post-auth funnel the
 * same way `provisionNewUser` does here for the pre-auth one. An account
 * that already has REAL answers (the ordinary quiz-first flow) is held to
 * the full check immediately, exactly as before.
 */
export function assertNewAccountEligibility(input: {
  answers?: Quiz | null;
  legalAccepted?: boolean;
  referenceDate?: Date;
}): void {
  if (!input.legalAccepted) {
    throw new RegistrationEligibilityError('registrationLegalAcceptanceRequired');
  }
  if (!hasMeaningfulAnswers(input.answers)) return;
  assertMinimumAgeEligibility(input.answers?.birthDate, input.referenceDate);
}

/**
 * Classifies a federated sign-in without retroactively gating established AJ
 * Fit accounts. Missing profiles are treated as incomplete registrations so a
 * failed cleanup can never turn into an "existing user" bypass on retry.
 */
export function resolveSocialAccountAdmission(input: {
  isNewUser: boolean;
  hasProfile: boolean;
  answers?: Quiz | null;
  legalAccepted?: boolean;
  referenceDate?: Date;
}): 'existing' | 'requires-provisioning' {
  if (!input.isNewUser && input.hasProfile) return 'existing';

  assertNewAccountEligibility(input);
  return 'requires-provisioning';
}
