import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const appShell = readFileSync('src/screens/AppShell.tsx', 'utf8');

/** The props AppShell hands the Progress tab, read off its own element. */
const progressElement = appShell.slice(
  appShell.indexOf('<ProgressScreen'),
  appShell.indexOf('/>', appShell.indexOf('<ProgressScreen')),
);

describe('AppShell Progress tab wiring', () => {
  it('wires the same single start-workout entry point into the Progress tab', () => {
    expect(progressElement).toContain('onOpenAssessment={screenActions.openAssessment}');
    expect(progressElement).toContain('onStartWorkout={requestStartWorkout}');
  });

  it('wires the header avatar to the Perfil tab, same as every other tab', () => {
    expect(progressElement).toContain("onOpenProfile={screenActions.openProfile}");
  });
});
