import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Etapa 4 (A3/A11) — functional redesign of the Agenda bottom sheet. No
 * render harness exists for this sheet in this suite (see
 * `agendaWeeklyDayBounds.test.ts`'s own doc comment); these pin the WIRING
 * each explicit requirement depends on.
 */
describe('TreinoAgendaSheet — Etapa 4 redesign wiring', () => {
  const source = readFileSync(resolve(__dirname, '../TreinoAgendaSheet.tsx'), 'utf8');

  it('keeps a separate draft per mode and syncs it from every edit (preservação do rascunho)', () => {
    expect(source).toContain('const fixedDraftRef = useRef<Weekday[]>(');
    expect(source).toContain('const flexibleDraftRef = useRef<number | null>(');
    const effectStart = source.indexOf("useEffect(() => {\n    if (value.scheduleMode === 'fixed') fixedDraftRef.current");
    expect(effectStart).toBeGreaterThan(-1);
  });

  it('the mode switch RESTORES the target mode\'s own draft, never resets it to empty', () => {
    const fnStart = source.indexOf('const switchMode = (nextMode: ScheduleMode) => {');
    expect(fnStart).toBeGreaterThan(-1);
    const fn = source.slice(fnStart, source.indexOf('const selectFrequency', fnStart));
    expect(fn).toContain('fixedDraftRef.current');
    expect(fn).toContain('flexibleDraftRef.current');
    // Never the old reset-to-empty helpers.
    expect(fn).not.toContain('selectFixedSchedule()');
  });

  it('the explicit frequency selector renders unconditionally — available in BOTH modes', () => {
    const modeSwitchIndex = source.indexOf('<ModeSwitch');
    const frequencyRowIndex = source.indexOf('{frequencyOptions.map((count) =>');
    const fixedOnlyBlockIndex = source.indexOf('{!flexible && (');
    expect(modeSwitchIndex).toBeGreaterThan(-1);
    expect(frequencyRowIndex).toBeGreaterThan(-1);
    expect(fixedOnlyBlockIndex).toBeGreaterThan(-1);
    // The frequency row sits between the mode switch and the fixed-only
    // weekday block — i.e. outside any `!flexible` guard.
    expect(frequencyRowIndex).toBeGreaterThan(modeSwitchIndex);
    expect(frequencyRowIndex).toBeLessThan(fixedOnlyBlockIndex);
  });

  it('the weekday grid (which days) renders ONLY in fixed mode', () => {
    const fixedOnlyBlockStart = source.indexOf('{!flexible && (');
    const fixedOnlyBlockEnd = source.indexOf('\n              )}', fixedOnlyBlockStart);
    const block = source.slice(fixedOnlyBlockStart, fixedOnlyBlockEnd);
    expect(block).toContain('weekDays.map((day) =>');
    expect(block).toContain('toggleFixedTrainingDay(value, day.weekday, maxDays)');
  });

  it('a frequency change (either mode) still routes through ADAPT; same-frequency edits still preserve the program', () => {
    // Unchanged routing logic — agendaChangeRequiresAdaptation decides
    // onSave vs onChangeFrequency regardless of how the count was reached.
    expect(source).toContain('agendaChangeRequiresAdaptation(value, currentFrequency)');
    expect(source).toContain('if (frequencyChanged) {');
    expect(source).toContain('await onChangeFrequency({');
    expect(source).toContain('await onSave({');
  });

  it('a frequency change still clearly announces a new split will be generated', () => {
    expect(source).toContain("t('agenda.liveFrequencyChange'");
    expect(source).toContain("t('agenda.frequencyChangeBody'");
  });

  it('invalid or unchanged configurations still block Salvar', () => {
    expect(source).toContain('const canSave = complete && !submitting;');
    expect(source).toContain('const canSubmit = canSave && selectionChanged;');
  });
});
