import { NAV_PERF_BUILD, navigationPerf } from '../../lib/navigationPerf';
import type { AjBotPhase } from '../aj/AjBot';
import { AJ_BOT_HOP, AJ_BOT_NOD } from '../aj/ajBotMotion';

export const NU_GENERATION_WAIT_CYCLE_MS = 3600;
export const NU_GENERATION_CELEBRATION_MS = 1500;
export const NU_GENERATION_READY_HOLD_MS = NU_GENERATION_CELEBRATION_MS + 250;

export interface GenerationMascotPose {
  phase: AjBotPhase;
  look: readonly [number, number];
}

/** Uses the same gaze changes and acknowledgement phases as AnalysisAjRing. */
const WAIT_POSES = [
  { at: 0, phase: 'nod', look: [-4, 1] },
  { at: AJ_BOT_NOD.durationMs, phase: 'idle', look: [-4, 1] },
  { at: 1000, phase: 'idle', look: [4, -2] },
  { at: 1800, phase: 'nod', look: [0, 3] },
  { at: 1800 + AJ_BOT_NOD.durationMs, phase: 'idle', look: [0, 3] },
  { at: 2800, phase: 'idle', look: [0, 0] },
] as const;
const READY_POSES = [
  { at: 0, phase: 'hop', look: [0, 0] },
  { at: AJ_BOT_HOP.durationMs, phase: 'idle', look: [0, 0] },
  { at: 720, phase: 'hop', look: [0, 0] },
  { at: 720 + AJ_BOT_HOP.durationMs, phase: 'idle', look: [0, 0] },
] as const;

/** All timers belong to this presentation and are cancelled on mode change/unmount. */
export function startGenerationMascotSequence(settled: boolean, emit: (pose: GenerationMascotPose) => void) {
  const finishTrace = NAV_PERF_BUILD ? navigationPerf.loop('nutrition', 'generation-pose') : undefined;
  let cancelled = false;
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const later = (callback: () => void, delay: number) => {
    const timer = setTimeout(() => {
      timers.delete(timer);
      if (!cancelled) { if (NAV_PERF_BUILD) navigationPerf.work('nutrition', 'generation-pose'); callback(); }
    }, delay);
    timers.add(timer);
  };
  const play = () => {
    const poses = settled ? READY_POSES : WAIT_POSES;
    poses.forEach(({ at, phase, look }) => {
      if (at === 0) emit({ phase, look });
      else later(() => emit({ phase, look }), at);
    });
    if (!settled) later(play, NU_GENERATION_WAIT_CYCLE_MS);
  };
  play();
  return () => {
    finishTrace?.();
    cancelled = true;
    timers.forEach(clearTimeout);
    timers.clear();
  };
}
