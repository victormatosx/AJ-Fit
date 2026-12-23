import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * The two celebrations of the workout — a new weight record and "exercise
 * done, here is the next one" — are FULL-SCREEN moments: a dimmed backdrop, a
 * pulsing badge, a big headline. They were briefly replaced by small floating
 * cards at the top of the screen; this pins the full-screen version back, and
 * the standalone hand-off banner before cardio, so they cannot drift again.
 *
 * Only the presentation is pinned here. How and when a set is persisted, and
 * when the overlays are mounted/dismissed, is owned by the set-progression
 * tests (`workoutSetTransitions`, `workoutOptimisticSetStructure`).
 *
 * Source-level checks, same convention as the other WorkoutScreen guards (no
 * RN runtime and no component-testing harness exist in this project).
 */
const SOURCE = readFileSync(new URL('../WorkoutScreen.tsx', import.meta.url), 'utf8');

function fn(name: string): string {
  const start = SOURCE.indexOf(`function ${name}(`);
  expect(start).toBeGreaterThan(-1);
  const end = SOURCE.indexOf('\n}\n', start);
  expect(end).toBeGreaterThan(start);
  return SOURCE.slice(start, end + 3);
}

describe('PROverlay — new weight record', () => {
  const body = fn('PROverlay');

  it('covers the whole screen with the workout backdrop, instead of floating as a card', () => {
    expect(body).toContain('top: 0,');
    expect(body).toContain('bottom: 0,');
    expect(body).toContain('backgroundColor: theme.colors.workoutOverlay,');
    expect(body).toContain('zIndex: 28,');
    expect(body).not.toContain('top: 88');
    expect(body).not.toContain('surfaceElevated');
  });

  it('is a modal moment: it is not click-through', () => {
    expect(body).not.toContain('pointerEvents');
  });

  it('keeps the celebration stack: confetti, pulsing rings and a large trophy badge', () => {
    expect(body).toContain('<Confetti />');
    expect(body).toContain('<PulseRings />');
    expect(body).toContain('<PopBadge>');
    expect(body).toContain('<Icon name="trophy" size={46}');
  });

  it('headlines the new record with the weight in a large display size and its unit beside it', () => {
    expect(body).toContain("t('record.new').toUpperCase()");
    expect(body).toContain('<Display size={46}>{displayedWeight}</Display>');
    expect(body).toContain('loadUnit.toUpperCase()');
  });

  it('shows the previous record and the gain underneath', () => {
    expect(body).toContain("t('record.previousContext', { exName, previous: displayedPrevious, unit: loadUnit })");
    expect(body).toContain("t('record.gain', { delta: displayedDelta, unit: loadUnit })");
  });
});

describe('ExerciseDoneOverlay — exercise done, next exercise up', () => {
  const body = fn('ExerciseDoneOverlay');

  it('covers the whole screen with the strong workout backdrop, instead of floating as a banner', () => {
    expect(body).toContain('top: 0,');
    expect(body).toContain('bottom: 0,');
    expect(body).toContain('backgroundColor: theme.colors.workoutOverlayStrong,');
    expect(body).toContain('zIndex: 26,');
    expect(body).not.toContain('top: 88');
    expect(body).not.toContain('surfaceElevated');
  });

  it('is a modal moment: it is not click-through', () => {
    expect(body).not.toContain('pointerEvents');
  });

  it('keeps the pulsing rings and a large check badge', () => {
    expect(body).toContain('<PulseRings />');
    expect(body).toContain('<PopBadge>');
    expect(body).toContain('<Icon name="check" size={48}');
  });

  it('headlines the finished exercise name in a large centered display', () => {
    expect(body).toContain('<Display size={30} style={{ textAlign:');
  });

  it('presents the next exercise as its own highlighted chip with an arrow', () => {
    expect(body).toContain("t('exerciseDone.nextLabel').toUpperCase()");
    expect(body).toContain('<Icon name="arrow-right"');
    expect(body).toContain('{nextName}');
    expect(body).toContain('theme.colors.controlBackground');
  });
});

describe('last strength exercise → cardio hand-off', () => {
  const earlyStart = SOURCE.indexOf('if (exComplete?.continuesToCardio) {');
  const cardioStart = SOURCE.indexOf('if (showCardioFinisher && cardioFinisher) {');

  it('plays the exercise-done banner as a standalone full-screen state BEFORE the cardio screen is shown', () => {
    expect(earlyStart).toBeGreaterThan(-1);
    expect(cardioStart).toBeGreaterThan(-1);
    expect(earlyStart).toBeLessThan(cardioStart);
    const early = SOURCE.slice(earlyStart, SOURCE.indexOf('\n  }\n', earlyStart));
    expect(early).toContain('<ScreenBg>');
    expect(early).toContain('<ExerciseDoneOverlay name={exComplete.name} nextName={exComplete.nextName} />');
  });

  it('does not stack celebration overlays on top of the cardio screen', () => {
    const cardio = SOURCE.slice(cardioStart, SOURCE.indexOf('\n  }\n', cardioStart));
    expect(cardio).toContain('<CardioScreen');
    expect(cardio).not.toContain('<ExerciseDoneOverlay');
    expect(cardio).not.toContain('<PROverlay');
  });
});

describe('celebration lifetimes', () => {
  it('the record stays up for 2.6 s and the exercise-done screen for 2 s', () => {
    expect(SOURCE).toContain('setTimeout(() => setPr(null), 2600)');
    expect(SOURCE).toContain('setTimeout(');
    expect(SOURCE).toMatch(/setExComplete\(null\)[\s\S]{0,200}2000|2000[\s\S]{0,200}setExComplete\(null\)/);
  });
});
