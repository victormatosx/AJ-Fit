import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  NU_GENERATION_CELEBRATION_MS, NU_GENERATION_READY_HOLD_MS,
  NU_GENERATION_WAIT_CYCLE_MS, startGenerationMascotSequence,
} from '../nuGenerationMotion';
import { AJ_BOT_HOP } from '../../aj/ajBotMotion';
import { nutritionGenerationPreviewSteps } from '../../../dev/nutrition/nutritionGenerationPreviewSequence';

afterEach(() => vi.useRealTimers());

describe('nutrition generation choreography', () => {
  it('keeps changing gaze and acknowledging while waiting, and cancels every timer on exit', () => {
    vi.useFakeTimers();
    const emit = vi.fn();
    const stop = startGenerationMascotSequence(false, emit);
    expect(emit).toHaveBeenLastCalledWith({ phase: 'nod', look: [-4, 1] });
    vi.advanceTimersByTime(1000);
    expect(emit).toHaveBeenLastCalledWith({ phase: 'idle', look: [4, -2] });
    vi.advanceTimersByTime(NU_GENERATION_WAIT_CYCLE_MS * 2);
    expect(emit.mock.calls.length).toBeGreaterThan(12);
    stop();
    const count = emit.mock.calls.length;
    vi.advanceTimersByTime(NU_GENERATION_WAIT_CYCLE_MS * 2);
    expect(emit).toHaveBeenCalledTimes(count);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('interrupts waiting and plays two separate jumps before returning to a happy resting pose', () => {
    vi.useFakeTimers();
    const waiting = vi.fn();
    const stopWaiting = startGenerationMascotSequence(false, waiting);
    vi.advanceTimersByTime(200);
    stopWaiting();
    const ready = vi.fn();
    const stopReady = startGenerationMascotSequence(true, ready);
    expect(ready).toHaveBeenLastCalledWith({ phase: 'hop', look: [0, 0] });
    vi.advanceTimersByTime(AJ_BOT_HOP.durationMs);
    expect(ready).toHaveBeenLastCalledWith({ phase: 'idle', look: [0, 0] });
    vi.advanceTimersByTime(720 - AJ_BOT_HOP.durationMs);
    expect(ready).toHaveBeenLastCalledWith({ phase: 'hop', look: [0, 0] });
    vi.advanceTimersByTime(NU_GENERATION_READY_HOLD_MS);
    expect(ready).toHaveBeenLastCalledWith({ phase: 'idle', look: [0, 0] });
    expect(waiting).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    stopReady();
  });

  it('allows the complete celebration to finish before navigation or either development preview ends', () => {
    expect(NU_GENERATION_READY_HOLD_MS).toBeGreaterThan(NU_GENERATION_CELEBRATION_MS);
    for (const mode of ['walkthrough', 'fastForward'] as const) {
      const steps = nutritionGenerationPreviewSteps(mode);
      expect(steps.at(-1)?.status).toBe('completed');
      expect(steps.at(-1)?.holdMs).toBeGreaterThan(NU_GENERATION_READY_HOLD_MS);
    }
    const walkthrough = nutritionGenerationPreviewSteps('walkthrough');
    expect(walkthrough.reduce((sum, step) => sum + step.holdMs, 0)).toBe(19000);
    expect(walkthrough.find((step) => step.status === 'running')!.holdMs).toBeGreaterThan(NU_GENERATION_WAIT_CYCLE_MS * 2);
  });
});
