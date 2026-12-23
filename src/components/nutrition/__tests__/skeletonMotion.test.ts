import { describe, expect, it } from 'vitest';
import { restingSkeletonOpacity, shouldAnimateSkeleton } from '../skeletonMotion';

describe('shouldAnimateSkeleton', () => {
  it('animates only while the screen is active and motion is not reduced', () => {
    expect(shouldAnimateSkeleton(true, false)).toBe(true);
  });
  it('stops when the screen becomes inactive (tab switched away) — Nutrition stays mounted, so this is the only thing that halts the loop', () => {
    expect(shouldAnimateSkeleton(false, false)).toBe(false);
  });
  it('stops when reduced motion is on, even while active', () => {
    expect(shouldAnimateSkeleton(true, true)).toBe(false);
  });
  it('stops when both conditions say to stop', () => {
    expect(shouldAnimateSkeleton(false, true)).toBe(false);
  });
});

describe('restingSkeletonOpacity', () => {
  it('freezes at full opacity (no pulse) under reduced motion', () => {
    expect(restingSkeletonOpacity(true)).toBe(1);
  });
  it('freezes at the loop\'s own resting value otherwise (inactive screen)', () => {
    expect(restingSkeletonOpacity(false)).toBe(0.55);
  });
});
