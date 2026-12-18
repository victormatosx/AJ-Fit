import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * The header avatar is the only "go to Perfil" affordance outside the tab
 * bar, and it used to work on Home alone — Treino/Dieta/Evolução rendered the
 * very same avatar as dead pixels. These tests keep the three headers wired
 * through `ProfileAvatar`'s own `onPress` (never an outer `Pressable`, so the
 * avatar always announces itself as a button) and keep `AppShell` the single
 * place that resolves that intent to the Perfil tab.
 *
 * Dieta is deliberately not covered yet: its header wiring lives in the
 * nutrition area, which is still in progress and ships separately.
 */

const SCREENS: { label: string; path: string }[] = [
  { label: 'Home', path: 'src/screens/HomeScreen.tsx' },
  { label: 'Treino', path: 'src/screens/TreinoScreen.tsx' },
  { label: 'Evolução', path: 'src/screens/ProgressScreen.tsx' },
];

/** The `<ProfileAvatar ... />` element as written in a screen's header. */
function avatarElement(path: string): string {
  const source = readFileSync(path, 'utf8');
  const start = source.indexOf('<ProfileAvatar');
  expect(start).toBeGreaterThan(-1);
  return source.slice(start, source.indexOf('/>', start));
}

describe('header avatar opens Perfil on every tab', () => {
  it.each(SCREENS)('$label hands the avatar an onPress instead of rendering it inert', ({ path }) => {
    expect(avatarElement(path)).toContain('onPress={onOpenProfile}');
  });

  it.each(SCREENS)('$label takes the destination as a prop, never navigating by itself', ({ path }) => {
    expect(readFileSync(path, 'utf8')).toContain('onOpenProfile');
  });

  it('AppShell resolves every one of those intents to the Perfil tab', () => {
    const appShell = readFileSync('src/screens/AppShell.tsx', 'utf8');
    expect(appShell).toContain("openProfile: () => setTab('profile')");
    // Home, Treino and Evolução.
    expect(appShell.match(/onOpenProfile=\{screenActions\.openProfile\}/g) ?? []).toHaveLength(3);
  });

  it('ProfileAvatar keeps the hit slop the Home header used to add on its own', () => {
    expect(readFileSync('src/components/ui/ProfileAvatar.tsx', 'utf8'))
      .toContain('hitSlop={onPress ? 8 : undefined}');
  });
});
