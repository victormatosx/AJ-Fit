import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const HOOK = readFileSync('src/home/useFrequencyWindow.ts', 'utf8');

/**
 * A10 — a failed `listCompletedWorkoutDatesInRange` read must never be
 * treated as "this window has no activity", on the first read or any
 * later one. Marking an unread range as covered would silently present an
 * empty heatmap for days that were never actually read, not verified
 * empty — exactly the "incomplete history read presented as complete
 * progress" failure mode Etapa 1B's unavailability contract exists to
 * prevent elsewhere.
 */
describe('useFrequencyWindow — A10: a failed page/window read is never presented as a verified-empty one', () => {
  const catchBlock = () => {
    const start = HOOK.indexOf("} catch (error) {\n      logWarn('home_frequency'");
    expect(start).toBeGreaterThan(-1);
    return HOOK.slice(start, HOOK.indexOf('} finally {', start));
  };

  it('never advances coveredFromRef on a failed read — not even the first one', () => {
    const block = catchBlock();
    expect(block).not.toContain('coveredFromRef.current =');
    expect(block).not.toContain('mergeCoveredFrom');
    expect(block).not.toContain('setCompletedDates');
  });

  it('still flips a genuine first-load failure to ERROR (never stuck at PENDING forever)', () => {
    const block = catchBlock();
    expect(block).toContain("setInitialStatus((previous) => previous === 'PENDING' ? 'ERROR' : previous);");
  });

  it('a page failure leaves coveredFromRef untouched — isCovered then stays false for that window', () => {
    // The render-time promotion gate below requires `isCovered` before ever
    // calling `setDisplayedViewModel` — pinning that this gate still exists
    // is what makes "coveredFromRef untouched on failure" actually prevent
    // the empty view from being promoted, not just a dead assertion.
    expect(HOOK).toContain('const isCovered = coveredFromRef.current !== null && startLocalDate >= coveredFromRef.current;');
    expect(HOOK).toContain('if (frequencyWindowNeedsPromotion({');
  });
});
