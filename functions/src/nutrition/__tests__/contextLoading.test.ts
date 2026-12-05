import { HttpsError } from 'firebase-functions/v2/https';
import { describe, expect, it } from 'vitest';
import { nutritionContextFailureReason } from '../generation/context';

describe('closed deterministic context classification', () => {
  it.each(['INVALID_NUTRITION_PROFILE', 'INVALID_PHYSICAL_CONTEXT', 'INVALID_WORKOUT_CONTEXT'])('recognizes %s', reason => {
    expect(nutritionContextFailureReason(new HttpsError('failed-precondition', reason))).toBe(reason);
  });
  it.each(['INVALID_MEAL_TARGET_SNAPSHOT', 'MACRO_ALLOCATION_INFEASIBLE'])('preserves cause %s', reason => {
    expect(nutritionContextFailureReason(new HttpsError('failed-precondition', 'INVALID_NUTRITION_CONTEXT', { reason }))).toBe(reason);
  });
  it('never persists arbitrary details, messages or provider errors as context causes', () => {
    expect(nutritionContextFailureReason(new HttpsError('failed-precondition', 'INVALID_NUTRITION_CONTEXT', { reason: 'weight=150' }))).toBe('INVALID_NUTRITION_CONTEXT');
    expect(nutritionContextFailureReason(new Error('private data'))).toBeNull();
    expect(nutritionContextFailureReason(new Error('AI_PROVIDER_ERROR'))).toBeNull();
  });
});
