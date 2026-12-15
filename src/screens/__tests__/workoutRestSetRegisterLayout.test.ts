import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * The rest overlay's set register (reps + load).
 *
 * This is a VISUAL redesign: one block headed "SÉRIE N · opcional", two
 * columns (Repetições | Carga) with big values and round −/+ steppers, flat
 * hairlines instead of a card. Nothing about how the values are read, edited,
 * validated or registered changed, so the handlers below are pinned VERBATIM.
 * Source-level checks, same convention as the other WorkoutScreen guards (no
 * RN runtime and no hook-testing harness exist in this project).
 */
const SOURCE = readFileSync(new URL('../WorkoutScreen.tsx', import.meta.url), 'utf8');
const overlay = SOURCE.slice(SOURCE.indexOf('function RestOverlay('), SOURCE.indexOf('\nfunction PROverlay('));
const registerStart = overlay.indexOf('{/* Set register');
const registerEnd = overlay.indexOf("flexDirection: 'row', alignItems: 'stretch'", registerStart);
const register = overlay.slice(registerStart, registerEnd);

describe('rest overlay set register — structure', () => {
  it('is found, as a single block ahead of the action buttons', () => {
    expect(registerStart).toBeGreaterThan(-1);
    expect(registerEnd).toBeGreaterThan(registerStart);
  });

  it('is headed by "SÉRIE N" and the optional tag, through the existing i18n keys', () => {
    expect(register).toContain("t('sets.number', { number: setNumber })");
    expect(register).toContain("t('rest.optional')");
  });

  it('lays reps and load out as two columns of one grid, separated by a vertical divider', () => {
    expect(register).toContain('registerGridStyle');
    expect(register).toContain('registerDividerStyle');
    expect(register.match(/registerColumnStyle/g)?.length).toBe(2);
    expect(register).toContain("t('editSet.repetitions')");
    expect(register).toContain("t('editSet.load')");
  });

  it('shows the reps column — and the divider that belongs to it — only for reps exercises', () => {
    const gated = register.slice(register.indexOf("doseKind === 'reps' && ("));
    expect(register).toContain("doseKind === 'reps' && (");
    expect(gated.indexOf("t('editSet.repetitions')")).toBeGreaterThan(-1);
    expect(gated.indexOf('registerDividerStyle')).toBeGreaterThan(gated.indexOf("t('editSet.repetitions')"));
    // The load column comes after the gated fragment closes, so it always renders.
    expect(register.indexOf("t('editSet.load')")).toBeGreaterThan(register.indexOf('registerDividerStyle'));
  });

  it('keeps the single shared typing hint', () => {
    expect(register).toContain("t('rest.inputHint')");
  });

  it('is flat: no card background, no hardcoded colors — only theme tokens', () => {
    expect(register).not.toContain('inputBackgroundSubtle');
    expect(register).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(register).not.toMatch(/rgba?\(/);
  });
});

describe('rest overlay set register — logic is unchanged', () => {
  it('reps input: same placeholder (the prescribed range, never pre-filled), keyboard and digit sanitising', () => {
    expect(register).toContain("value={regReps != null ? String(regReps) : ''}");
    expect(register).toContain('placeholder={prescribedReps}');
    expect(register).toContain('keyboardType="number-pad"');
    expect(register).toContain("const digits = txt.replace(/[^0-9]/g, '');");
    expect(register).toContain("setRegReps(digits === '' ? null : parseInt(digits, 10));");
  });

  it('reps steppers: same decrement (never below 1 → empty), same increment, both flag unregistered input', () => {
    expect(register).toContain('if (regReps != null) setHasUnregisteredInput(true);');
    expect(register).toContain('const next = (reps ?? 0) - 1;');
    expect(register).toContain('return next > 0 ? next : null;');
    expect(register).toContain('setRegReps((reps: number | null) => (reps ?? 0) + 1);');
  });

  it('load input: same value, placeholder from the previous load, focus tracking and unit-aware parsing', () => {
    expect(register).toContain('value={weightText}');
    expect(register).toContain("previousLoadKg != null ? formatWorkoutLoadFromKg(previousLoadKg, resolvedUnits) : '—'");
    expect(register).toContain('keyboardType="decimal-pad"');
    expect(register).toContain('weightInputFocusedRef.current = true;');
    expect(register).toContain('weightInputFocusedRef.current = false;');
    expect(register).toContain('setWeightText(formatWeightDraft(regWeight));');
    expect(register).toContain('const normalized = normalizeDecimalInput(text, 2);');
    expect(register).toContain('workoutLoadToKg(displayedWeight, resolvedUnits)');
  });

  it('load steppers: same ±1 step in the active unit, same draft sync', () => {
    expect(register).toContain('if (regWeight > 0) setHasUnregisteredInput(true);');
    expect(register).toContain('adjustWorkoutLoadKg(regWeight, -1, resolvedUnits)');
    expect(register).toContain('adjustWorkoutLoadKg(regWeight, 1, resolvedUnits)');
    expect(register.match(/setWeightText\(formatWeightDraft\(next\)\);/g)?.length).toBe(2);
  });

  it('still shows the active load unit next to the load value', () => {
    expect(register).toContain('{loadUnit}');
  });
});

describe('rest overlay set register — accessibility', () => {
  it('gives every icon-only stepper a role and a label, reusing the existing edit-set strings', () => {
    expect(register.match(/accessibilityRole="button"/g)?.length).toBe(4);
    expect(register).toContain("t('editSet.accessibility.decreaseReps')");
    expect(register).toContain("t('editSet.accessibility.increaseReps')");
    expect(register).toContain("t('editSet.accessibility.decreaseLoad', { unit: loadUnit })");
    expect(register).toContain("t('editSet.accessibility.increaseLoad', { unit: loadUnit })");
  });

  it('labels each field with the copy the visible headers used to carry (and the logic-intact guard still requires)', () => {
    expect(register).toMatch(/accessibilityLabel=\{t\('rest\.repsLabel', \{ setNumber \}\)\}/);
    expect(register).toMatch(/accessibilityLabel=\{t\('rest\.logLoad', \{ setNumber \}\)\}/);
  });
});
