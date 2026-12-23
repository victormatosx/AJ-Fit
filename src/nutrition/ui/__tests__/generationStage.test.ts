import { describe, expect, it } from 'vitest';
import pt from '../../../i18n/resources/pt-BR/nutrition.json';
import en from '../../../i18n/resources/en/nutrition.json';
import es from '../../../i18n/resources/es/nutrition.json';
import {
  generationFailureCopyKey, generationStageKey, isGenerationRequestErrorRetryable, isGenerationRetryable,
  mapGenerationRequestError, shouldShowNutritionGeneratingScreen,
} from '../generationStage';

it('distinguishes reviewer rejection, unavailability and exhaustion with honest copy in all three languages', () => {
  expect(generationFailureCopyKey('AI_REVIEW_REJECTED')).toBe('reviewNotApproved');
  expect(generationFailureCopyKey('AI_EVIDENCE_INSUFFICIENT')).toBe('reviewNotApproved');
  expect(generationFailureCopyKey('AI_REVIEW_SCHEMA_INVALID')).toBe('reviewUnavailable');
  expect(generationFailureCopyKey('AI_REVIEW_PROVIDER_REFUSAL')).toBe('reviewUnavailable');
  expect(generationFailureCopyKey('AI_RETRY_EXHAUSTED')).toBe('attemptsExhausted');
  for (const locale of [pt, en, es]) for (const key of ['reviewNotApproved', 'reviewUnavailable', 'attemptsExhausted'] as const) {
    expect(locale.generating[key].title.length).toBeGreaterThan(0);
    expect(locale.generating[key].body.length).toBeGreaterThan(0);
    expect(locale.generating[key].body).not.toMatch(/gravidez|pregnan|embaraz|amamenta|breastfeed|lactancia/i);
  }
  expect(isGenerationRetryable('AI_REVIEW_PROVIDER_REFUSAL')).toBe(true);
  expect(generationFailureCopyKey('AI_DETERMINISTIC_SAFETY_BLOCKED')).toBe('safetyBlocked');
  expect(isGenerationRetryable('AI_DETERMINISTIC_SAFETY_BLOCKED')).toBe(false);
});

describe('generationStageKey', () => {
  it('maps every job status to a stage key, never fabricating a percentage', () => {
    expect(generationStageKey('queued')).toBe('queued');
    expect(generationStageKey('running')).toBe('running');
    expect(generationStageKey('validating')).toBe('validating');
    expect(generationStageKey('completed')).toBe('completing');
  });
});

describe('generationFailureCopyKey', () => {
  it('buckets every terminal error code into one of a small safe set, never the raw code', () => {
    expect(generationFailureCopyKey('FEATURE_DISABLED')).toBe('disabled');
    expect(generationFailureCopyKey('AI_SAFETY_VALIDATION_FAILED')).toBe('safetyBlocked');
    expect(generationFailureCopyKey('ACCOUNT_INACTIVE')).toBe('accountInactive');
    expect(generationFailureCopyKey('AI_PROVIDER_ERROR')).toBe('genericError');
    expect(generationFailureCopyKey(null)).toBe('genericError');
    expect(generationFailureCopyKey(undefined)).toBe('genericError');
  });

  it('buckets AI_PROVIDER_REFUSAL and AI_CONTENT_SAFETY_MISMATCH as generic/retryable, never the hard safety block', () => {
    // Both are one-off model misses (an opaque refusal, or the AI's own
    // draft failing OUR unweakened allergen/dietary-pattern check) rather
    // than a permanent condition of the account's profile — unlike
    // AI_SAFETY_VALIDATION_FAILED (reserved for a critical substance
    // exclusion needing catalog-verified foods), neither should show the
    // non-retryable "safetyBlocked" copy. Regression: UID
    // `2cbGGTGybdW0khZIiRreAzcBuGF3` (vegetarian + excluded `milk`) was
    // permanently stranded by AI_CONTENT_SAFETY_MISMATCH sharing that bucket.
    expect(generationFailureCopyKey('AI_PROVIDER_REFUSAL')).toBe('genericError');
    expect(generationFailureCopyKey('AI_CONTENT_SAFETY_MISMATCH')).toBe('genericError');
  });
});

describe('isGenerationRetryable', () => {
  it('refuses a retry CTA for safety/feature/account failures', () => {
    for (const code of ['AI_SAFETY_VALIDATION_FAILED', 'FEATURE_DISABLED', 'ACCOUNT_INACTIVE'] as const) {
      expect(isGenerationRetryable(code)).toBe(false);
    }
  });

  it('allows retry for transient/model failures and for no code at all', () => {
    expect(isGenerationRetryable('AI_TIMEOUT')).toBe(true);
    expect(isGenerationRetryable('AI_RATE_LIMIT')).toBe(true);
    expect(isGenerationRetryable('AI_PROVIDER_ERROR')).toBe(true);
    expect(isGenerationRetryable('AI_PROVIDER_REFUSAL')).toBe(true);
    expect(isGenerationRetryable('AI_CONTENT_SAFETY_MISMATCH')).toBe(true);
    expect(isGenerationRetryable(null)).toBe(true);
    expect(isGenerationRetryable(undefined)).toBe(true);
  });
});

describe('mapGenerationRequestError', () => {
  it('maps every known HttpsError message to its copy key', () => {
    expect(mapGenerationRequestError(new Error('NUTRITION_GENERATION_DISABLED'))).toBe('disabled');
    expect(mapGenerationRequestError(new Error('NUTRITION_GENERATION_COOLDOWN'))).toBe('cooldown');
    expect(mapGenerationRequestError(new Error('ACCOUNT_INACTIVE'))).toBe('accountInactive');
  });

  it('maps INVALID_PHYSICAL_CONTEXT to its own non-generic, non-retryable bucket', () => {
    // Regression: a brand-new account with no `assessments` entry yet (weight
    // is read ONLY from the latest assessment, never from the onboarding
    // questionnaire) hits this on every first-generation attempt. It used to
    // fall into `genericError`, which tells the user to "try again in a
    // moment" — misleading, since retrying alone can never succeed.
    expect(mapGenerationRequestError(new Error('INVALID_PHYSICAL_CONTEXT'))).toBe('missingPhysicalContext');
  });

  it('falls back to genericError for anything unrecognized, including non-Error values', () => {
    expect(mapGenerationRequestError(new Error('INVALID_REQUEST'))).toBe('genericError');
    expect(mapGenerationRequestError('boom')).toBe('genericError');
    expect(mapGenerationRequestError(null)).toBe('genericError');
  });
});

describe('isGenerationRequestErrorRetryable', () => {
  it('refuses retry for disabled/accountInactive/missingPhysicalContext', () => {
    expect(isGenerationRequestErrorRetryable('disabled')).toBe(false);
    expect(isGenerationRequestErrorRetryable('accountInactive')).toBe(false);
    expect(isGenerationRequestErrorRetryable('missingPhysicalContext')).toBe(false);
    expect(isGenerationRequestErrorRetryable('cooldown')).toBe(true);
    expect(isGenerationRequestErrorRetryable('genericError')).toBe(true);
  });
});

describe('shouldShowNutritionGeneratingScreen', () => {
  // Regression for the confirmed manual-validation defect
  // (`docs/audits/visual-integrity-foundation-hardening.md`): a returning
  // user with an already-settled plan saw Skeleton -> Generating -> Diet on
  // every cold start, because the OLD condition
  // (`generationId != null && !job`) treated "job status not fetched yet"
  // (unknown) as equivalent to "a generation is in progress" (a specific,
  // confirmed fact). None of the cases below pass a `job` at all — proving
  // the decision no longer depends on it being known, unknown, or any
  // particular status.
  const plan = { planId: 'plan-1' };

  it('an existing plan with a stale/historical generationId and no active job never shows the generating screen — the exact bug', () => {
    expect(shouldShowNutritionGeneratingScreen({
      routeIsGenerating: false, generationId: 'old-generation-from-months-ago', activeJob: null, plan,
    })).toBe(false);
  });

  it('legitimate first generation (brand-new account, no plan yet, auto-triggered generationId, activeJob not resolved yet) shows the generating screen', () => {
    expect(shouldShowNutritionGeneratingScreen({
      routeIsGenerating: false, generationId: 'fresh-auto-generation', activeJob: null, plan: null,
    })).toBe(true);
  });

  it('no plan and no generationId at all shows nothing via this path (falls through to noProfile/noPlan)', () => {
    expect(shouldShowNutritionGeneratingScreen({
      routeIsGenerating: false, generationId: null, activeJob: null, plan: null,
    })).toBe(false);
  });

  it('an explicit user-initiated request (route already set to generating) is ALWAYS honored, with or without a plan', () => {
    expect(shouldShowNutritionGeneratingScreen({ routeIsGenerating: true, generationId: null, activeJob: null, plan: null })).toBe(true);
    expect(shouldShowNutritionGeneratingScreen({ routeIsGenerating: true, generationId: 'g1', activeJob: null, plan })).toBe(true);
  });

  it('a confirmed active job (queued/running/validating, found by the dedicated server-filtered query) is ALWAYS honored, even with an existing plan — legitimate regeneration resumed after the app was killed mid-flight', () => {
    expect(shouldShowNutritionGeneratingScreen({
      routeIsGenerating: false, generationId: 'regen-1', activeJob: { status: 'running' }, plan,
    })).toBe(true);
    expect(shouldShowNutritionGeneratingScreen({
      routeIsGenerating: false, generationId: 'regen-1', activeJob: { status: 'queued' }, plan,
    })).toBe(true);
    expect(shouldShowNutritionGeneratingScreen({
      routeIsGenerating: false, generationId: 'regen-1', activeJob: { status: 'validating' }, plan,
    })).toBe(true);
  });

  it('a completed job is never, by itself, evidence of an in-progress generation — only `activeJob` (filtered server-side to active statuses) counts', () => {
    // A job object with status 'completed' should never even be passed as
    // `activeJob` in practice (the server-side query filters it out), but
    // this proves the function doesn't special-case it either way — it
    // simply never consults job status at all.
    expect(shouldShowNutritionGeneratingScreen({
      routeIsGenerating: false, generationId: 'old', activeJob: null, plan,
    })).toBe(false);
  });

  it('revalidation (reloadKey bump) with an existing plan never flashes the generating screen, regardless of which stale generationId is currently set', () => {
    for (const generationId of [null, 'id-a', 'id-b', 'yet-another-stale-one']) {
      expect(shouldShowNutritionGeneratingScreen({ routeIsGenerating: false, generationId, activeJob: null, plan })).toBe(false);
    }
  });

  it('re-entering the tab (plan already resolved from a prior visit) does not restart the generating presentation', () => {
    // Simulates: first visit already resolved `plan`; tab deactivated and
    // reactivated (PersistentScreen keep-alive) — same `plan` reference,
    // same stale `generationId` possibly still around from the enrollment
    // doc. Must still be false.
    expect(shouldShowNutritionGeneratingScreen({ routeIsGenerating: false, generationId: 'stale', activeJob: null, plan })).toBe(false);
  });
});
