import { describe, expect, it } from 'vitest';
import { defaultQuiz } from '../../state/AppState';
import {
  assertMinimumAgeEligibility,
  assertNewAccountEligibility,
  RegistrationEligibilityError,
  resolveSocialAccountAdmission,
} from '../registrationEligibility';

const referenceDate = new Date(2026, 8, 13);
// A quiz that was actually filled in — unlike `defaultQuiz`, which has no
// meaningful answers at all (see `hasMeaningfulAnswers`).
const answeredQuiz = { ...defaultQuiz, goal: 'lose_fat' as const };

describe('new account eligibility', () => {
  it('accepts an adult who accepted the legal documents', () => {
    expect(() => assertNewAccountEligibility({
      answers: { ...answeredQuiz, birthDate: new Date(2008, 8, 13) },
      legalAccepted: true,
      referenceDate,
    })).not.toThrow();
  });

  it('rejects anyone under 18 at the account-creation boundary', () => {
    expect(() => assertNewAccountEligibility({
      answers: { ...answeredQuiz, birthDate: new Date(2008, 8, 14) },
      legalAccepted: true,
      referenceDate,
    })).toThrowError(expect.objectContaining({ code: 'registrationUnderage' }));
  });

  it('rejects a filled-in quiz missing its birth date, and rejects missing legal acceptance', () => {
    expect(() => assertNewAccountEligibility({ answers: answeredQuiz, legalAccepted: true, referenceDate }))
      .toThrowError(expect.objectContaining({ code: 'registrationBirthDateRequired' }));
    expect(() => assertNewAccountEligibility({
      answers: { ...answeredQuiz, birthDate: new Date(1990, 0, 1) },
      legalAccepted: false,
      referenceDate,
    })).toThrow(RegistrationEligibilityError);
  });

  it('admits a brand-new account that has not answered the quiz yet, with no birth date at all', () => {
    // The whole point of decoupling account creation from onboarding: a
    // user who taps "Sign in with Apple"/"Google" or signs up by email
    // before ever touching the questionnaire must still get an account.
    // Age is validated later, when the questionnaire supplies a birth date
    // (`assertMinimumAgeEligibility`, called from `addQuestionnaire`).
    expect(() => assertNewAccountEligibility({
      answers: defaultQuiz,
      legalAccepted: true,
      referenceDate,
    })).not.toThrow();
    expect(() => assertNewAccountEligibility({
      answers: null,
      legalAccepted: true,
      referenceDate,
    })).not.toThrow();
  });

  it('still requires legal acceptance even with no quiz answers yet', () => {
    expect(() => assertNewAccountEligibility({
      answers: defaultQuiz,
      legalAccepted: false,
      referenceDate,
    })).toThrowError(expect.objectContaining({
      code: 'registrationLegalAcceptanceRequired',
    }));
  });

  it.each(['Google', 'Apple'])(
    '%s new user requires legal acceptance before provisioning',
    () => {
      expect(() => resolveSocialAccountAdmission({
        isNewUser: true,
        hasProfile: false,
        answers: { ...answeredQuiz, birthDate: new Date(1990, 0, 1) },
        legalAccepted: false,
        referenceDate,
      })).toThrowError(expect.objectContaining({
        code: 'registrationLegalAcceptanceRequired',
      }));
    },
  );

  it.each(['Google', 'Apple'])(
    '%s new user with no onboarding answers yet is admitted for provisioning',
    () => {
      expect(resolveSocialAccountAdmission({
        isNewUser: true,
        hasProfile: false,
        answers: null,
        legalAccepted: true,
        referenceDate,
      })).toBe('requires-provisioning');
    },
  );

  it.each(['Google', 'Apple'])(
    '%s existing AJ Fit user logs in without retroactive acceptance',
    () => {
      expect(resolveSocialAccountAdmission({
        isNewUser: false,
        hasProfile: true,
        legalAccepted: false,
        referenceDate,
      })).toBe('existing');
    },
  );

  it('keeps an unprovisioned identity gated on later sign-ins', () => {
    expect(() => resolveSocialAccountAdmission({
      isNewUser: false,
      hasProfile: false,
      legalAccepted: false,
      referenceDate,
    })).toThrowError(expect.objectContaining({
      code: 'registrationLegalAcceptanceRequired',
    }));
  });
});

describe('assertMinimumAgeEligibility', () => {
  it('accepts a valid adult birth date', () => {
    expect(() => assertMinimumAgeEligibility(new Date(2008, 8, 13), referenceDate)).not.toThrow();
  });

  it('rejects a missing or invalid birth date', () => {
    expect(() => assertMinimumAgeEligibility(null, referenceDate))
      .toThrowError(expect.objectContaining({ code: 'registrationBirthDateRequired' }));
    expect(() => assertMinimumAgeEligibility(undefined, referenceDate))
      .toThrowError(expect.objectContaining({ code: 'registrationBirthDateRequired' }));
  });

  it('rejects anyone under 18, counting day/month/year precisely', () => {
    // Exactly 18 the day before the reference date — allowed.
    expect(() => assertMinimumAgeEligibility(new Date(2008, 8, 12), referenceDate)).not.toThrow();
    // Turns 18 the day AFTER the reference date — still 17, rejected.
    expect(() => assertMinimumAgeEligibility(new Date(2008, 8, 14), referenceDate))
      .toThrowError(expect.objectContaining({ code: 'registrationUnderage' }));
  });

  it('rejects an implausibly old birth date', () => {
    expect(() => assertMinimumAgeEligibility(new Date(1900, 0, 1), referenceDate))
      .toThrowError(expect.objectContaining({ code: 'registrationBirthDateInvalid' }));
  });

  it('rejects a birth date in the future (as underage, since its computed age is negative)', () => {
    expect(() => assertMinimumAgeEligibility(new Date(2026, 8, 14), referenceDate))
      .toThrowError(expect.objectContaining({ code: 'registrationUnderage' }));
  });
});
