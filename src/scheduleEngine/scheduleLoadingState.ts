/**
 * Whether a `WorkoutScheduleController`'s `resolution`/`config` are still
 * the placeholder/stale values — `resolution` starts at
 * `PROGRAM_NOT_AVAILABLE` and `useWorkoutSchedule`'s own `reload()` has a
 * real async gap (`await loadScheduleConfig(uid)`), not a same-tick
 * resolution. Shared by every presentation that must not render from the
 * schedule before it settles — `src/home/homeInitialReadiness.ts` (Home's
 * `homeInitialVisualReady` gate) and `AppShell.tsx`'s own `FullScreenLoading`
 * overlay for the Treino tab both call this on the same controller, instead
 * of re-deriving the same two-field check independently in each place
 * (confirmed duplication was the actual bug: Treino's copy was simply
 * missing until `docs/audits/visual-integrity-foundation-hardening.md`'s
 * post-Etapa-2.2 manual validation found the artifact it caused).
 *
 * Kept in its own module (no `react-native` import) rather than inside
 * `useWorkoutSchedule.ts` so it can be unit-tested directly — this
 * project's Vitest config is scoped to pure TS domain logic with zero
 * React Native runtime involved.
 */
export function isWorkoutScheduleLoading(schedule: { loading: boolean; matchesActiveProgram: boolean }): boolean {
  return schedule.loading || !schedule.matchesActiveProgram;
}
