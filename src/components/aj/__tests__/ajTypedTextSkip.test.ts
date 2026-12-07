import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * Source-text structural guard for `useAjTypedText`'s `skip()` — the same
 * convention `ajMomentStructure.test.ts` already uses for this file (no
 * React Native render harness in this suite). Covers the tap-to-reveal
 * behaviour `AjSpeechText`/`PlanReadyScreen` build on: skip must be
 * idempotent, must clear exactly the timers the effect itself would have
 * cleared, and must never fire `onDone` twice for one line.
 */
const typed = readFileSync(new URL('../useAjTypedText.ts', import.meta.url), 'utf8');

describe('useAjTypedText — skip()', () => {
  it('is exposed from the hook, alongside the existing revealed/typing pair', () => {
    expect(typed).toContain('revealed: number; typing: boolean; skip: () => void');
    expect(typed).toContain('return { revealed, typing: enabled && revealed < text.length, skip };');
  });

  it('is idempotent: a second call after conclusion does nothing', () => {
    const skipBody = typed.slice(typed.indexOf('const skip = useCallback(() => {'), typed.indexOf('}, [enabled]);'));
    expect(skipBody).toContain('if (!enabled || concludedRef.current) return;');
    expect(skipBody).toContain('concludedRef.current = true;');
  });

  it('clears both the pending start timer and the running interval, the same pair the effect cleans up', () => {
    const skipBody = typed.slice(typed.indexOf('const skip = useCallback(() => {'), typed.indexOf('}, [enabled]);'));
    expect(skipBody).toContain('if (startTimerRef.current) clearTimeout(startTimerRef.current);');
    expect(skipBody).toContain('if (intervalRef.current) clearInterval(intervalRef.current);');
    expect(skipBody).toContain('setRevealed(textRef.current.length);');
    expect(skipBody).toContain('onDoneRef.current?.();');
  });

  it('marks conclusion exactly where the line actually finishes — both the natural path and skip', () => {
    // Natural completion (count reaches the end) and the Reduce-Motion /
    // empty-text path both set the same flag `skip` checks.
    expect(typed).toContain('concludedRef.current = true;');
    expect((typed.match(/concludedRef\.current = true;/g) ?? []).length).toBeGreaterThanOrEqual(3);
    // Reset exactly once per line, at the top of the effect.
    expect(typed).toContain('concludedRef.current = false;');
  });

  it('still clears the same timer handles the pre-existing cleanup guard already required', () => {
    expect(typed).toContain('clearTimeout(start);');
    expect(typed).toContain('if (interval) clearInterval(interval);');
  });
});
