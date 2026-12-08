import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Tapping the week strip while a workout is in progress used to silently do
 * nothing (`TreinoWeekStrip`'s native `disabled` blocked the press before
 * `onPress` ever ran). The Agenda's own block on opening while a workout runs
 * is UNCHANGED — this only replaces the silence with the app's existing
 * shared notice component. No render harness exists for these screens in
 * this suite; these pin the wiring.
 */
describe('Treino week strip — visible feedback while a workout is in progress', () => {
  const strip = readFileSync(resolve(__dirname, '../../components/treino/TreinoWeekStrip.tsx'), 'utf8');
  const screen = readFileSync(resolve(__dirname, '../TreinoScreen.tsx'), 'utf8');

  it('the strip itself no longer blocks the press — that decision moved to the caller', () => {
    expect(strip).not.toContain('disabled={disabled}');
    expect(strip).not.toContain('accessibilityState={{ disabled }}');
  });

  it('the screen still never opens the agenda while a workout is running', () => {
    const fnStart = screen.indexOf('const handleWeekStripPress = () => {');
    expect(fnStart).toBeGreaterThan(-1);
    const fn = screen.slice(fnStart, screen.indexOf('\n  };', fnStart));
    expect(fn).toContain('if (workoutInProgress) {');
    expect(fn).not.toMatch(/if \(workoutInProgress\)[^}]*onOpenAgendaEditor\(\)/s);
    expect(fn).toContain('onOpenAgendaEditor();');
  });

  it('shows the shared in-app notification component instead of nothing', () => {
    expect(screen).toContain('import { InAppNotificationBanner }');
    expect(screen).toContain('<InAppNotificationBanner');
    expect(screen).toContain("title={t('agenda.lockedNoticeTitle')}");
    expect(screen).toContain("body={t('agenda.lockedNoticeBody')}");
  });

  it('the notice is transient — it clears itself and on explicit dismissal', () => {
    expect(screen).toContain('setTimeout(() => setAgendaLockedNoticeVisible(false), 3200)');
    expect(screen).toContain('onDismiss={dismissAgendaLockedNotice}');
    expect(screen).toContain('onPress={dismissAgendaLockedNotice}');
  });

  it('every locale carries the exact required message', () => {
    const ptBR = JSON.parse(readFileSync(resolve(__dirname, '../../i18n/resources/pt-BR/treino.json'), 'utf8'));
    expect(ptBR.agenda.lockedNoticeBody).toBe('Finalize seu treino para acessar a agenda.');
    for (const locale of ['en', 'es', 'pt-BR']) {
      const data = JSON.parse(readFileSync(resolve(__dirname, `../../i18n/resources/${locale}/treino.json`), 'utf8'));
      expect(typeof data.agenda.lockedNoticeTitle).toBe('string');
      expect(typeof data.agenda.lockedNoticeBody).toBe('string');
      expect(typeof data.agenda.lockedNoticeAction).toBe('string');
      expect(typeof data.agenda.lockedNoticeDismiss).toBe('string');
    }
  });
});
