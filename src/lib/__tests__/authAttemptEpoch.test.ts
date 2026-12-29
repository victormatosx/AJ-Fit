import { describe, expect, it } from 'vitest';
import { bumpAuthEpoch, currentAuthEpoch, isCurrentAuthEpoch } from '../authAttemptEpoch';

describe('authAttemptEpoch', () => {
  it('starts consistent with currentAuthEpoch and increments monotonically', () => {
    const before = currentAuthEpoch();
    const bumped = bumpAuthEpoch();
    expect(bumped).toBe(before + 1);
    expect(currentAuthEpoch()).toBe(bumped);
  });

  it('isCurrentAuthEpoch is true only for the exact epoch captured, never for an older one', () => {
    const captured = bumpAuthEpoch();
    expect(isCurrentAuthEpoch(captured)).toBe(true);

    bumpAuthEpoch();
    expect(isCurrentAuthEpoch(captured)).toBe(false);
    expect(isCurrentAuthEpoch(currentAuthEpoch())).toBe(true);
  });

  it('every bump invalidates ALL previously captured epochs, not just the immediately preceding one', () => {
    const first = bumpAuthEpoch();
    const second = bumpAuthEpoch();
    const third = bumpAuthEpoch();

    expect(isCurrentAuthEpoch(first)).toBe(false);
    expect(isCurrentAuthEpoch(second)).toBe(false);
    expect(isCurrentAuthEpoch(third)).toBe(true);
  });
});
