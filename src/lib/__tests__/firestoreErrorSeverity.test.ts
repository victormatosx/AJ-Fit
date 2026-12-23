import { describe, expect, it } from 'vitest';
import { isDefinitiveFirestoreError } from '../firestoreErrorSeverity';

describe('isDefinitiveFirestoreError', () => {
  it('treats permission-denied and unauthenticated as definitive', () => {
    expect(isDefinitiveFirestoreError({ code: 'permission-denied' })).toBe(true);
    expect(isDefinitiveFirestoreError({ code: 'unauthenticated' })).toBe(true);
  });

  it('treats every other known Firestore error code as transient, not definitive', () => {
    for (const code of ['unavailable', 'deadline-exceeded', 'cancelled', 'aborted', 'resource-exhausted', 'internal', 'unknown', 'not-found', 'already-exists', 'failed-precondition']) {
      expect(isDefinitiveFirestoreError({ code })).toBe(false);
    }
  });

  it('defaults to not-definitive for errors with no code at all (e.g. a plain rejection from resolveNutritionPhysicalContext)', () => {
    expect(isDefinitiveFirestoreError(new Error('network blip'))).toBe(false);
    expect(isDefinitiveFirestoreError('a plain string rejection')).toBe(false);
    expect(isDefinitiveFirestoreError(null)).toBe(false);
    expect(isDefinitiveFirestoreError(undefined)).toBe(false);
  });
});
