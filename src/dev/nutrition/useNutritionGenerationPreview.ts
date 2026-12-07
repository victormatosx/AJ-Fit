import { useCallback, useEffect, useRef, useState } from 'react';
import { Timestamp } from 'firebase/firestore';
import type { NutritionGenerationJobDoc } from '../../services/nutritionGeneration';
import {
  NUTRITION_GENERATION_PREVIEW_REVEAL_HOLD_MS, nutritionGenerationPreviewSteps,
  type NutritionGenerationPreviewMode,
} from './nutritionGenerationPreviewSequence';

export type NutritionGenerationPreviewStage = 'running' | 'revealed';

export interface NutritionGenerationPreviewState {
  /** `null` whenever no preview is active — the real screen underneath is untouched either way. */
  mode: NutritionGenerationPreviewMode | null;
  stage: NutritionGenerationPreviewStage | null;
  /** Shape-compatible with the real job doc, entirely in-memory — never read from or written to Firestore. */
  job: NutritionGenerationJobDoc | null;
  start: (mode: NutritionGenerationPreviewMode) => void;
  stop: () => void;
}

const PREVIEW_GENERATION_ID = 'dev-preview';

function fakeJob(status: NutritionGenerationJobDoc['status']): NutritionGenerationJobDoc {
  return {
    generationId: PREVIEW_GENERATION_ID,
    operationType: 'full_plan',
    status,
    requestedAt: Timestamp.now(),
    retryCount: 0,
  };
}

/**
 * Drives the `__DEV__`-only generation preview entirely with local timers —
 * no Firestore reads/writes, no AI calls, no change to the real active
 * plan. See `NutritionGenerationDevTools.tsx` for where this renders.
 */
export function useNutritionGenerationPreview(): NutritionGenerationPreviewState {
  const [mode, setMode] = useState<NutritionGenerationPreviewMode | null>(null);
  const [stage, setStage] = useState<NutritionGenerationPreviewStage | null>(null);
  const [job, setJob] = useState<NutritionGenerationJobDoc | null>(null);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);

  const clearTimers = useCallback(() => {
    timers.current.forEach(clearTimeout);
    timers.current = [];
  }, []);

  const stop = useCallback(() => {
    clearTimers();
    setMode(null);
    setStage(null);
    setJob(null);
  }, [clearTimers]);

  const start = useCallback((nextMode: NutritionGenerationPreviewMode) => {
    clearTimers();
    setMode(nextMode);
    setStage('running');
    let elapsed = 0;
    for (const step of nutritionGenerationPreviewSteps(nextMode)) {
      timers.current.push(setTimeout(() => setJob(fakeJob(step.status)), elapsed));
      elapsed += step.holdMs;
    }
    timers.current.push(setTimeout(() => setStage('revealed'), elapsed));
    // The reveal itself is a beat with nothing new to show — the real
    // screen underneath already has whatever it had before the preview
    // started — then the preview ends on its own, same as a real
    // generation handing control back to the Home route.
    timers.current.push(setTimeout(stop, elapsed + NUTRITION_GENERATION_PREVIEW_REVEAL_HOLD_MS));
  }, [clearTimers, stop]);

  useEffect(() => clearTimers, [clearTimers]);

  return { mode, stage, job, start, stop };
}
