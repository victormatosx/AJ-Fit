import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const HOOK = readFileSync('src/workoutPrescription/useWorkoutPrescription.ts', 'utf8');

/**
 * A9 — a mutation made on another device (e.g. an ADAPT frequency change)
 * never pushes to this one. Without a foreground re-check, `prescription`
 * could stay stale for the whole session. This pins the fix: the EXACT same
 * foreground-transition pattern `useWorkoutSchedule.ts`'s own
 * `reloadAfterCompletion` already uses, reusing `reload()` rather than a new
 * mechanism — one bounded read per real foreground transition, never a
 * listener or polling loop.
 */
describe('useWorkoutPrescription — A9: reloads on foreground, not just on identity change', () => {
  it('subscribes to AppState and calls the existing reload() on background->active', () => {
    expect(HOOK).toContain("AppState.addEventListener('change'");
    expect(HOOK).toContain("if (nextState === 'active' && previousState !== 'active') void reload();");
  });

  it('unsubscribes on cleanup, like every other AppState listener in this codebase', () => {
    const listenerBlock = HOOK.slice(HOOK.indexOf('const appStateRef ='), HOOK.indexOf('const generate = useCallback'));
    expect(listenerBlock).toContain('return () => subscription.remove();');
  });

  it('keeps the mount-time reload (identity/questionnaire change) unchanged', () => {
    expect(HOOK).toContain('useEffect(() => { void reload(); }, [reload]);');
  });
});
