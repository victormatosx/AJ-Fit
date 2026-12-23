/**
 * Pure decision extracted from `SkeletonBlock` (`NutritionPrimitives.tsx`)
 * so its activation/reduced-motion contract is directly testable —
 * `docs/audits/visual-integrity-and-navigation-audit.md` §8 explicitly
 * warns against treating the mere presence of `useIsScreenActive()` in the
 * source as proof of correct behavior; this is the actual decision table.
 */
export function shouldAnimateSkeleton(isScreenActive: boolean, reduceMotion: boolean): boolean {
  return isScreenActive && !reduceMotion;
}

/** The static opacity to freeze at when the loop is not running. */
export function restingSkeletonOpacity(reduceMotion: boolean): number {
  return reduceMotion ? 1 : 0.55;
}
