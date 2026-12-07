import type { NutritionGenerationStatus } from '../../types/nutrition';

/**
 * Pure, React-free timing data for the `__DEV__`-only generation preview —
 * same split already used for `ajMomentTiming.ts`/`circularProgressGeometry.ts`,
 * so the sequence itself stays unit-testable without rendering anything.
 *
 * `walkthrough` mirrors the real job's own stage order
 * (`src/nutrition/ui/generationStage.ts`'s `queued -> running -> validating
 * -> completing`); `fastForward` jumps straight to the final beat, for
 * previewing just the generating -> ready transition without sitting
 * through every stage.
 */
export type NutritionGenerationPreviewMode = 'walkthrough' | 'fastForward';

export interface NutritionGenerationPreviewStep {
  status: NutritionGenerationStatus;
  holdMs: number;
}

const WALKTHROUGH_STEPS: readonly NutritionGenerationPreviewStep[] = [
  { status: 'queued', holdMs: 3500 },
  { status: 'running', holdMs: 8000 },
  { status: 'validating', holdMs: 4500 },
  { status: 'completed', holdMs: 3000 },
];

const FAST_FORWARD_STEPS: readonly NutritionGenerationPreviewStep[] = [
  { status: 'completed', holdMs: 3000 },
];

/** Pause after the last step's status settles, before the overlay reveals whatever the real screen already shows underneath. */
export const NUTRITION_GENERATION_PREVIEW_REVEAL_HOLD_MS = 750;

export function nutritionGenerationPreviewSteps(
  mode: NutritionGenerationPreviewMode,
): readonly NutritionGenerationPreviewStep[] {
  return mode === 'walkthrough' ? WALKTHROUGH_STEPS : FAST_FORWARD_STEPS;
}
