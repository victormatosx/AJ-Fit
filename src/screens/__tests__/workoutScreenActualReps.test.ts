import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// Optional actual-reps registration alongside the existing load registration
// flow. `actualReps` is already the authoritative field end to end
// (recordSetExecution/hydration) — this only wires the UI capture that was
// missing, through the exact same completeSet/advanceAfterRest transition
// weight already goes through. See workoutScreenPlan.test.ts and
// hydration.test.ts for the pure-logic (sanitizeActualReps/
// resolveDisplayedReps/deriveWorkoutHydration) coverage.
const source = readFileSync(new URL('../WorkoutScreen.tsx', import.meta.url), 'utf8');
const appShell = readFileSync(new URL('../AppShell.tsx', import.meta.url), 'utf8');

function block(startMarker: string, endMarker: string): string {
  const start = source.indexOf(startMarker);
  expect(start).toBeGreaterThan(-1);
  const end = source.indexOf(endMarker, start);
  expect(end).toBeGreaterThan(start);
  return source.slice(start, end);
}

describe('WorkoutScreen — actual reps capture', () => {
  it('prefills regReps from another already-logged set of the same exercise, mirroring regWeight', () => {
    const completeSetBlock = block('const completeSet = async (acceptedAt: number) => {', 'const skipRest = () => {');
    expect(completeSetBlock).toContain('lastEnteredForExercise(ex, setIdx).reps');
    expect(completeSetBlock).toContain('setRegReps(prefilledReps);');
    // Never pulled from the prescription itself — only from logged data.
    expect(completeSetBlock).not.toContain('ex.sets[setIdx].r');
  });

  it('sanitizes and gates reps by doseKind before persisting, never overwriting the prescription', () => {
    const advanceBlock = block('const advanceAfterRest = async (', 'const finishedSet = transitionPending.setIdx + 1;');
    expect(advanceBlock).toContain("exercises[transitionPending.exIdx].doseKind === 'reps'");
    expect(advanceBlock).toContain('sanitizeActualReps(transitionReps)');
    expect(advanceBlock).toContain('setLoggedReps((current) => (');
    expect(advanceBlock).not.toContain('.sets[transitionPending.setIdx].r'); // never touches the prescribed field
  });

  it('threads actualReps through onSetLogged, same transition as weight', () => {
    const advanceBlock = block('const advanceAfterRest = async (', 'const finishedSet = transitionPending.setIdx + 1;');
    expect(advanceBlock).toContain('await onSetLogged?.(transitionPending.exIdx, transitionPending.setIdx, transitionWeight, finalReps);');
  });

  it('resets regReps alongside regWeight when a transition completes', () => {
    const advanceBlock = block('const advanceAfterRest = async (', 'if (settledSetCount >= ex.sets.length)');
    const weightResetIdx = advanceBlock.indexOf('setRegWeight(0);');
    const repsResetIdx = advanceBlock.indexOf('setRegReps(null);', weightResetIdx);
    expect(weightResetIdx).toBeGreaterThan(-1);
    expect(repsResetIdx).toBeGreaterThan(weightResetIdx);
  });

  it('AppShell forwards actualReps straight to execution.recordSet — the already-authoritative field, no parallel persistence', () => {
    expect(appShell).toContain('onSetLogged={(exerciseIndex, setIndex, weightKg, actualReps) =>');
    expect(appShell).toContain('execution.recordSet(exerciseIndex, setIndex, weightKg, actualReps ?? null)');
  });
});

describe('WorkoutScreen — set row displays actual reps over the prescription', () => {
  function setListBlock(): string {
    return block('{/* set list */}', '{/* CTAs */}');
  }

  it('resolves displayed reps via loggedReps, gated to doseKind === "reps"', () => {
    const setList = setListBlock();
    expect(setList).toContain("ex.doseKind === 'reps'");
    expect(setList).toContain("resolveDisplayedReps(loggedReps[`${ex.id}-${i}`], s0.r)");
  });

  it('a duration/distance/cycles exercise keeps rendering its own prescribed dose, untouched by displayReps', () => {
    const setList = setListBlock();
    const nonRepsBranch = setList.slice(
      setList.indexOf("ex.doseKind !== 'reps'"),
      setList.indexOf('t(`prescription.${ex.doseKind}`)') + 40,
    );
    expect(nonRepsBranch).toContain('s0.r'); // the raw prescription, not displayReps
    expect(nonRepsBranch).not.toContain('displayReps');
  });

  it('feeds the resolved reps into both the weighted and bodyweight summary templates', () => {
    const setList = setListBlock();
    expect(setList).toContain('count: pluralCountForReps(displayReps)');
    expect(setList).toContain('reps: displayReps,');
    expect(setList).toContain('t(\'sets.summaryReps\', { count: pluralCountForReps(displayReps), reps: displayReps }');
  });
});

describe('WorkoutScreen — RestOverlay reps input (one block with the load, symmetric)', () => {
  function overlayBody(): string {
    return block('function RestOverlay({', 'function PROverlay({');
  }

  it('only renders the reps row for reps-doseKind exercises', () => {
    const body = overlayBody();
    expect(body).toContain("{doseKind === 'reps' && (");
  });

  it('parses digits-only input, treats an empty field as "not informed" (null), never a forced zero', () => {
    const body = overlayBody();
    expect(body).toContain("txt.replace(/[^0-9]/g, '')");
    expect(body).toContain("setRegReps(digits === '' ? null : parseInt(digits, 10));");
  });

  it('shows the prescribed range only as a placeholder — never a separate hint line, never substituted into regReps', () => {
    const body = overlayBody();
    expect(body).toContain('placeholder={prescribedReps}');
    expect(body).not.toContain('rest.prescribedReps');
  });

  it('names the set number and the "optional" tag ONCE for both fields, and still labels the reps field with its own set-numbered copy', () => {
    const body = overlayBody();
    // One header for the whole block carries the set number and the tag...
    expect(body.match(/t\('sets\.number', \{ number: setNumber \}\)/g)?.length).toBe(1);
    expect(body.match(/t\('rest\.optional'\)/g)?.length).toBe(1);
    // ...and each field keeps its descriptive, set-numbered label for assistive tech.
    const repsRow = body.slice(body.indexOf("{doseKind === 'reps' && ("));
    expect(repsRow).toContain("accessibilityLabel={t('rest.repsLabel', { setNumber })}");
  });

  it('passes doseKind/prescribedReps/regReps/previousLoadKg from the current pending set, mirroring how regWeight is resolved', () => {
    const callSiteStart = source.indexOf('{/* REST OVERLAY */}');
    const callSiteEnd = source.indexOf('/>', source.indexOf('<RestOverlay', callSiteStart));
    const callSite = source.slice(callSiteStart, callSiteEnd);
    expect(callSite).toContain('regReps={regReps}');
    expect(callSite).toContain('onDraftChanged={(weightKg, actualReps) =>');
    expect(callSite).toContain('doseKind={ex.doseKind}');
    expect(callSite).toContain('prescribedReps={ex.sets[pending ? pending.setIdx : setIdx].r}');
    // The user's own last-registered load for this exact exercise/set — same
    // source `previousSetLoads[ex.db]` the "next set" card already reads,
    // index-aligned by the same pending-or-current setIndex.
    expect(callSite).toContain('previousLoadKg={previousSetLoads[ex.db]?.[pending ? pending.setIdx : setIdx] ?? undefined}');
  });
});

describe('WorkoutScreen — RestOverlay layout: symmetric load/reps columns, one merged block, one shared hint', () => {
  function overlayBody(): string {
    return block('function RestOverlay({', 'function PROverlay({');
  }

  it('uses the previous load only as the weight field placeholder — never a separate text line, never pre-filling regWeight', () => {
    const body = overlayBody();
    expect(body).toContain("placeholder={previousLoadKg != null ? formatWorkoutLoadFromKg(previousLoadKg, resolvedUnits) : '—'}");
    // No standalone "Carga anterior: X" copy anywhere — that text/key is gone.
    expect(body).not.toContain('rest.previousLoad');
    // regWeight itself must never be seeded from the previous load; only the
    // placeholder reads it.
    expect(body).not.toContain('setRegWeight(previousLoadKg');
  });

  it('renders exactly one logging block containing both load and reps, not two', () => {
    const body = overlayBody();
    expect(body.match(/style=\{registerGridStyle\}/g)?.length).toBe(1);
    // The old bordered card chrome is gone — the block is flat hairlines.
    expect(body).not.toContain('inputBackgroundSubtle');
    const gridStart = body.indexOf('style={registerGridStyle}');
    const gridEnd = body.indexOf("t('rest.inputHint')", gridStart);
    const grid = body.slice(gridStart, gridEnd);
    expect(grid).toContain("t('rest.logLoad'");
    expect(grid).toContain("doseKind === 'reps'");
    expect(grid).toContain("t('rest.repsLabel'");
  });

  it('shares one stepper style, one label style and one value style between load and reps — no per-column overrides', () => {
    const body = overlayBody();
    for (const name of [
      'registerHeaderStyle', 'registerCaptionStyle', 'registerOptionalStyle', 'registerGridStyle',
      'registerDividerStyle', 'registerColumnStyle', 'registerLabelStyle', 'registerValueRowStyle',
      'registerNumberStyle', 'registerUnitStyle', 'registerStepsStyle', 'registerStepButtonStyle',
      'registerStepPressedStyle',
    ]) {
      expect(body).toContain(`const ${name} = {`);
    }
    // Both +/- stepper pairs (load and reps) use the same shared button
    // style object — never a distinct smaller one for reps.
    expect(body.match(/\[registerStepButtonStyle, pressed && registerStepPressedStyle\]/g)?.length).toBe(4);
    // Both value inputs, both labels, both columns and both rows reuse the same shared styles.
    expect(body.match(/style=\{registerNumberStyle\}/g)?.length).toBe(2);
    expect(body.match(/style=\{registerLabelStyle\}/g)?.length).toBe(2);
    expect(body.match(/style=\{registerColumnStyle\}/g)?.length).toBe(2);
    expect(body.match(/style=\{registerValueRowStyle\}/g)?.length).toBe(2);
    expect(body.match(/style=\{registerStepsStyle\}/g)?.length).toBe(2);
    // The header (caption + optional tag) and the divider exist once for the whole block.
    expect(body.match(/style=\{registerHeaderStyle\}/g)?.length).toBe(1);
    expect(body.match(/style=\{registerCaptionStyle\}/g)?.length).toBe(1);
    expect(body.match(/style=\{registerOptionalStyle\}/g)?.length).toBe(1);
    expect(body.match(/style=\{registerDividerStyle\}/g)?.length).toBe(1);
    // No leftover per-row style forks from the earlier asymmetric layout.
    expect(body).not.toContain('repsButtonStyle');
  });

  it('renders exactly one shared typing hint, positioned after both columns — never duplicated per field', () => {
    const body = overlayBody();
    const hintOccurrences = body.match(/t\('rest\.inputHint'\)/g) ?? [];
    expect(hintOccurrences.length).toBe(1);
    // Comes after the load column's unit — the last element of the grid — i.e. below both controls.
    const loadUnitIdx = body.indexOf('{loadUnit}');
    const hintIdx = body.indexOf("t('rest.inputHint')");
    expect(loadUnitIdx).toBeGreaterThan(-1);
    expect(hintIdx).toBeGreaterThan(loadUnitIdx);
  });
});
