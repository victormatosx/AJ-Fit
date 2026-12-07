import { describe, expect, it } from 'vitest';
import {
  normalizeDisplayName,
  validateDisplayName,
  validateProfileBirthDate,
  validateProfileHeight,
} from '../userProfileValidation';

function yearsAgo(years: number): Date {
  const date = new Date();
  date.setFullYear(date.getFullYear() - years);
  return date;
}

describe('user profile validation', () => {
  it.each([100, 120, 178, 230, 240])('accepts height %i cm', (height) => {
    expect(validateProfileHeight(height)).toBeNull();
  });

  it.each([99, 241])('rejects height %i cm outside the supported range', (height) => {
    expect(validateProfileHeight(height)).toEqual({
      code: 'heightRange', params: { min: 100, max: 240 },
    });
  });

  it('normalizes surrounding and repeated whitespace in names', () => {
    expect(normalizeDisplayName('  Ana   Maria  ')).toBe('Ana Maria');
  });

  it('rejects empty and one-character display names', () => {
    expect(validateDisplayName('   ')).toBeTruthy();
    expect(validateDisplayName('A')).toBeTruthy();
    expect(validateDisplayName('Ana')).toBeNull();
  });

  it('accepts birth dates inside the supported age range', () => {
    expect(validateProfileBirthDate(yearsAgo(30))).toBeNull();
  });

  it('rejects future and out-of-range birth dates', () => {
    const future = new Date();
    future.setDate(future.getDate() + 1);
    expect(validateProfileBirthDate(future)).toBeTruthy();
    expect(validateProfileBirthDate(yearsAgo(15))).toBeTruthy();
    expect(validateProfileBirthDate(yearsAgo(76))).toBeTruthy();
  });
});
