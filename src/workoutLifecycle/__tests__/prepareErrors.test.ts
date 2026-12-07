import { FirebaseError } from 'firebase/app';
import { describe, expect, it } from 'vitest';

import { PrepareStateConflict, originalPrepareError, prepareErrorCategory, prepareErrorIsRetryable } from '../prepareErrors';

describe('PREPARE conservative recovery policy', () => {
  it.each(['unavailable', 'deadline-exceeded', 'functions/unavailable', 'functions/deadline-exceeded', 'firestore/aborted'])(
    'accepts a recognized transient SDK code: %s', code => {
      expect(prepareErrorIsRetryable(new FirebaseError(code, 'Transaction failed temporarily.'))).toBe(true);
    },
  );

  it.each(['stale_lifecycle_authority_base', 'stale_prescription_inputs'])(
    'accepts the backend confirmed conflict %s', reason => {
      expect(prepareErrorIsRetryable(new FirebaseError('functions/aborted', reason))).toBe(true);
    },
  );

  it.each(['WORKOUT_LIFECYCLE_STALE_PREPARE_BASE', 'WORKOUT_LIFECYCLE_STALE_PREPARE_INPUTS'])(
    'accepts the transaction confirmed conflict %s', reason => {
      expect(prepareErrorIsRetryable(new Error(reason))).toBe(true);
    },
  );

  it.each(['permission-denied', 'functions/permission-denied', 'unauthenticated', 'invalid-argument',
    'failed-precondition', 'not-found', 'internal', 'unknown', 'cancelled', 'resource-exhausted'])(
    'does not retry permanent or unproven failure %s, even with a stale-looking message', code => {
      expect(prepareErrorIsRetryable(new FirebaseError(code, 'stale_prescription_inputs'))).toBe(false);
    },
  );

  it.each(['WORKOUT_LIFECYCLE_CANONICAL_IDENTITY_INVALID', 'WORKOUT_LIFECYCLE_PENDING_IDENTITY_INCONSISTENT',
    'WORKOUT_LIFECYCLE_CANONICAL_RESPONSE_INVALID', 'WORKOUT_TEMPLATE_NOT_FOUND', 'WORKOUT_LIFECYCLE_SOURCE_INSTANCE_MISSING'])(
    'preserves permanent invariant %s in diagnostics without retrying', reason => {
      const error = new Error(reason);
      expect(prepareErrorIsRetryable(error)).toBe(false);
      expect(originalPrepareError(error)).toBe(error);
      expect(prepareErrorCategory(error)).toBe(reason);
    },
  );

  it('does not assume an arbitrary callable ABORTED is a recoverable race', () => {
    expect(prepareErrorIsRetryable(new FirebaseError('functions/aborted', 'Some other failure.'))).toBe(false);
  });

  it('does not retry a known permanent invariant even if paired with a transient code', () => {
    expect(prepareErrorIsRetryable(new FirebaseError('functions/unavailable', 'WORKOUT_LIFECYCLE_CANONICAL_IDENTITY_INVALID'))).toBe(false);
  });

  it('preserves the exact original error after a separately confirmed state conflict', () => {
    const original = new FirebaseError('permission-denied', 'Commit rejected.');
    const conflict = new PrepareStateConflict(original);
    expect(prepareErrorIsRetryable(conflict)).toBe(true);
    expect(originalPrepareError(conflict)).toBe(original);
    expect(prepareErrorCategory(conflict)).toBe('PERMISSION-DENIED');
  });

  it('does not send free-form exception messages to telemetry', () => {
    const error = new Error('Invalid data for person@example.com token=private-value');
    expect(prepareErrorCategory(error)).toBe('ERROR');
    expect(prepareErrorIsRetryable(error)).toBe(false);
    expect(prepareErrorCategory(new Error('WORKOUT_LIFECYCLE_CANONICAL_RESPONSE_MISSING:PREPARE')))
      .toBe('WORKOUT_LIFECYCLE_CANONICAL_RESPONSE_MISSING');
  });

  it('retains the backend semantic reason when it belongs to the diagnostic allowlist', () => {
    const error = new FirebaseError('functions/permission-denied', 'prepare_requires_persisted_earned_fact');
    expect(prepareErrorCategory(error)).toBe('PREPARE_REQUIRES_PERSISTED_EARNED_FACT');
    expect(prepareErrorIsRetryable(error)).toBe(false);
  });

  it('does not turn an intentional circuit-breaker block into connection retries', () => {
    const error = new FirebaseError('functions/unavailable', 'workout_lifecycle_circuit_breaker_open');
    expect(prepareErrorIsRetryable(error)).toBe(false);
    expect(prepareErrorCategory(error)).toBe('WORKOUT_LIFECYCLE_CIRCUIT_BREAKER_OPEN');
  });
});
