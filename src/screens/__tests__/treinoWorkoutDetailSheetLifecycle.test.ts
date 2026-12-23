import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const treinoScreen = readFileSync('src/screens/TreinoScreen.tsx', 'utf8');

describe('TreinoScreen — detail sheet closes when the tab becomes inactive', () => {
  // Regression for a confirmed Etapa 3 finding (`docs/audits/
  // visual-integrity-foundation-hardening.md` §27): `TreinoWorkoutDetailSheet`
  // renders a native `<Modal>`, which presents through its own native host —
  // it does NOT inherit the opacity/pointerEvents hiding `PersistentScreen`
  // applies to this screen's JS tree when it becomes inactive. A push/deep-
  // link intent that calls `setTab(...)` (`AppShell.tsx`'s unguarded
  // `campaign-tab`/`nutrition-tab` branches) while this sheet was open left
  // it floating, fully interactive, over whichever tab the user was sent to.
  it('uses useScreenFocusEffect to close detailWorkout on deactivation, the same idiom ProgressScreen already uses for its own teardown', () => {
    expect(treinoScreen).toContain("import { useScreenFocusEffect } from '../state/ScreenActivity';");
    expect(treinoScreen).toContain('useScreenFocusEffect(() => () => setDetailWorkout(null));');
  });

  it('the detail sheet is still gated on detailWorkout (local state), not removed from the render tree', () => {
    expect(treinoScreen).toMatch(/\{detailWorkout\s*&&\s*\(/);
    expect(treinoScreen).toContain('<TreinoWorkoutDetailSheet');
  });
});
