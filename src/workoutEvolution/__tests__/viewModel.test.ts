import { describe, expect, it } from 'vitest';
import type { ProgressionDecision } from '../../progressionEngineV2/types';
import {
  buildEvolutionViewModel,
  buildProvisionalEvolutionViewModel,
  isResolvedEvolutionViewModel,
  proximityFromDecision,
  type LifecycleContext,
} from '../viewModel';
import type { ConsolidatedProgress } from '../consolidatedProgress';
import type { EvolutionViewModel, PendingEvolutionSummary } from '../types';

const NOW = new Date('2026-06-01T00:00:00.000Z');
const NO_NOTICE = { autoActivationNotice: null } as const;
const IN_PROGRESS_EXECUTION: ProgressionDecision = { type: 'NO_ACTION', reason: 'IN_PROGRESS_EXECUTION' };

function lifecycle(overrides: Partial<LifecycleContext> = {}): LifecycleContext {
  return { earnedLevel: 'BEGINNER', activeLevel: 'BEGINNER', cycleNumber: 1, isHistoryComplete: true, ...overrides };
}

function progressing(overrides: Partial<Extract<ProgressionDecision, { type: 'PROGRESS_CONTINUES' }>> = {}): ProgressionDecision {
  return { type: 'PROGRESS_CONTINUES', reason: 'MINIMUM_ACTIVE_TIME_NOT_REACHED', activeDays: 0,
    adherence: { ratio: 0, quality: 'BELOW_TARGET' }, validSessionCount: 0, ...overrides };
}

function pending(overrides: Partial<PendingEvolutionSummary> = {}): PendingEvolutionSummary {
  return { type: 'CYCLE_EVOLUTION', quality: 'GOOD', fromLevel: 'INTERMEDIATE', toLevel: 'INTERMEDIATE',
    deferralCount: 0, nextPromptAt: null, autoActivateAt: null, sessionsCompletedAtEarn: 20, ...overrides };
}

function consolidated(overrides: Partial<ConsolidatedProgress> = {}): ConsolidatedProgress {
  return { activeDays: 19, validSessionCount: 14, adherenceRatio: 0.92, adherenceQuality: 'HIGH', ...overrides };
}

describe('truthful lifecycle boundary', () => {
  it('does not invent lifecycle while loading or on error', () => {
    expect(buildEvolutionViewModel({ now: NOW, lifecycle: null, decision: null, pending: null, ...NO_NOTICE })).toEqual({ kind: 'LOADING' });
    expect(buildEvolutionViewModel({ now: NOW, lifecycle: lifecycle(), decision: null, pending: null, error: 'boom', ...NO_NOTICE }))
      .toEqual({ kind: 'ERROR', message: 'boom' });
  });

  it('surfaces real dimensions and exposes no synthetic progress field', () => {
    const vm = buildEvolutionViewModel({ now: NOW, lifecycle: lifecycle(), pending: null, ...NO_NOTICE,
      decision: progressing({ activeDays: 12, validSessionCount: 8, adherence: { ratio: 0.64, quality: 'BELOW_TARGET' } }) });
    expect(vm.kind).toBe('PROGRESSING');
    if (vm.kind !== 'PROGRESSING') return;
    expect(vm.summary).toMatchObject({ activeDays: 12, sessionsCompleted: 8, adherenceQuality: 'BELOW_TARGET', proximity: 'BUILDING' });
    expect(vm.summary).not.toHaveProperty('displayProgress');
    expect(vm.summary).not.toHaveProperty('consistencyPercent');
  });

  it('surfaces the real adherence ratio and the engine-derived active-day requirement', () => {
    const vm = buildEvolutionViewModel({ now: NOW, lifecycle: lifecycle(), pending: null, ...NO_NOTICE,
      decision: progressing({ activeDays: 12, validSessionCount: 8, adherence: { ratio: 0.64, quality: 'BELOW_TARGET' } }) });
    expect(vm.kind).toBe('PROGRESSING');
    if (vm.kind !== 'PROGRESSING') return;
    expect(vm.summary.adherenceRatio).toBe(0.64);
    expect(vm.summary.requiredActiveDays).toBe(28); // BEGINNER
  });

  it('surfaces pausedAtLocalDate and intermediateCyclesEarned only when the caller supplies them', () => {
    const vm = buildEvolutionViewModel({ now: NOW, lifecycle: lifecycle({ activeLevel: 'INTERMEDIATE' }), pending: null, ...NO_NOTICE,
      decision: progressing(), pausedAtLocalDate: '2026-05-20', intermediateCyclesEarned: 2 });
    expect(vm.kind).toBe('PROGRESSING');
    if (vm.kind !== 'PROGRESSING') return;
    expect(vm.summary.pausedAtLocalDate).toBe('2026-05-20');
    expect(vm.summary.intermediateCyclesEarned).toBe(2);
    expect(vm.summary.requiredActiveDays).toBe(85); // INTERMEDIATE
  });

  it('defaults pausedAtLocalDate/intermediateCyclesEarned to null when the caller omits them', () => {
    const vm = buildEvolutionViewModel({ now: NOW, lifecycle: lifecycle(), pending: null, ...NO_NOTICE, decision: progressing() });
    expect(vm.kind).toBe('PROGRESSING');
    if (vm.kind !== 'PROGRESSING') return;
    expect(vm.summary.pausedAtLocalDate).toBeNull();
    expect(vm.summary.intermediateCyclesEarned).toBeNull();
  });

  it('does not fabricate zeroes while an in-progress execution blocks evaluation', () => {
    const vm = buildEvolutionViewModel({ now: NOW, lifecycle: lifecycle(), pending: null, ...NO_NOTICE,
      decision: { type: 'NO_ACTION', reason: 'IN_PROGRESS_EXECUTION' } });
    expect(vm.kind).toBe('PROGRESSING');
    if (vm.kind !== 'PROGRESSING') return;
    expect(vm.summary).toMatchObject({ proximity: null, activeDays: null, sessionsCompleted: null, adherenceQuality: null });
  });

  it('maps proximity only from authoritative decision outcomes', () => {
    expect(proximityFromDecision(progressing())).toBe('BUILDING');
    expect(proximityFromDecision(progressing({ reason: 'ADHERENCE_BELOW_THRESHOLD' }))).toBe('ON_TRACK');
    expect(proximityFromDecision({ type: 'NO_ACTION', reason: 'IN_PROGRESS_EXECUTION' })).toBeNull();
  });
});

describe('consolidated progress survives an in-progress execution (Home indicators hidden during active workout — root cause fix)', () => {
  it('preserves already-earned activeDays/sessions/adherence while a session is in progress, but still suppresses proximity', () => {
    const vm = buildEvolutionViewModel({
      now: NOW, lifecycle: lifecycle(), pending: null, ...NO_NOTICE,
      decision: IN_PROGRESS_EXECUTION,
      consolidatedProgress: consolidated({ activeDays: 19, validSessionCount: 14, adherenceRatio: 0.92, adherenceQuality: 'HIGH' }),
    });
    expect(vm.kind).toBe('PROGRESSING');
    if (vm.kind !== 'PROGRESSING') return;
    expect(vm.summary).toMatchObject({
      activeDays: 19, sessionsCompleted: 14, adherenceRatio: 0.92, adherenceQuality: 'HIGH',
      // Eligibility-facing field: must stay null so no evolution/promotion/
      // cycle change is ever anticipated while a session is active, even
      // though the consolidated numbers above are now shown.
      proximity: null,
    });
  });

  it('falls back to null (previous behavior) when no consolidated snapshot is available, e.g. a stale/mismatched program scope', () => {
    const vm = buildEvolutionViewModel({
      now: NOW, lifecycle: lifecycle(), pending: null, ...NO_NOTICE,
      decision: IN_PROGRESS_EXECUTION,
      consolidatedProgress: null,
    });
    expect(vm.kind).toBe('PROGRESSING');
    if (vm.kind !== 'PROGRESSING') return;
    expect(vm.summary).toMatchObject({ proximity: null, activeDays: null, sessionsCompleted: null, adherenceQuality: null, adherenceRatio: null });
  });

  it('is identical to omitting consolidatedProgress entirely (backward-compatible default)', () => {
    const withOmitted = buildEvolutionViewModel({ now: NOW, lifecycle: lifecycle(), pending: null, ...NO_NOTICE, decision: IN_PROGRESS_EXECUTION });
    const withExplicitNull = buildEvolutionViewModel({ now: NOW, lifecycle: lifecycle(), pending: null, ...NO_NOTICE, decision: IN_PROGRESS_EXECUTION, consolidatedProgress: null });
    expect(withOmitted).toEqual(withExplicitNull);
  });

  it('never lets consolidatedProgress leak into or override any OTHER decision outcome — every other state keeps reading its numbers from the decision itself', () => {
    const withConsolidated = buildEvolutionViewModel({
      now: NOW, lifecycle: lifecycle(), pending: null, ...NO_NOTICE,
      decision: progressing({ activeDays: 3, validSessionCount: 1, adherence: { ratio: 0.2, quality: 'BELOW_TARGET' } }),
      consolidatedProgress: consolidated({ activeDays: 999, validSessionCount: 999, adherenceRatio: 1, adherenceQuality: 'HIGH' }),
    });
    expect(withConsolidated.kind).toBe('PROGRESSING');
    if (withConsolidated.kind !== 'PROGRESSING') return;
    // Decision's own 3/1/0.2 win, never the (deliberately absurd) 999/999/1
    // consolidatedProgress stand-in — proves the new field is scoped strictly
    // to the NO_ACTION/IN_PROGRESS_EXECUTION branch.
    expect(withConsolidated.summary).toMatchObject({ activeDays: 3, sessionsCompleted: 1, adherenceRatio: 0.2 });
  });

  it('restricts the exception to IN_PROGRESS_EXECUTION specifically — any other NO_ACTION reason keeps the pre-fix null-everything behavior, even when a consolidated snapshot is available', () => {
    for (const reason of [
      'MINIMUM_ACTIVE_TIME_NOT_REACHED', 'ADHERENCE_BELOW_THRESHOLD',
      'EARNED_CYCLE_READY', 'LEVEL_PROMOTION_READY', 'MOTIVATIONAL_EXTENSION_REACHED',
    ] as const) {
      const vm = buildEvolutionViewModel({
        now: NOW, lifecycle: lifecycle(), pending: null, ...NO_NOTICE,
        decision: { type: 'NO_ACTION', reason },
        consolidatedProgress: consolidated(),
      });
      expect(vm.kind).toBe('PROGRESSING');
      if (vm.kind !== 'PROGRESSING') continue;
      expect(vm.summary).toMatchObject({
        proximity: null, activeDays: null, sessionsCompleted: null, adherenceQuality: null, adherenceRatio: null,
      });
    }
  });

  it('does not fabricate eligibility: a consolidated snapshot alone never produces EVOLUTION_READY/DEFERRED/AUTO_ACTIVATION_NOTICE', () => {
    const vm = buildEvolutionViewModel({
      now: NOW, lifecycle: lifecycle(), pending: null, ...NO_NOTICE,
      decision: IN_PROGRESS_EXECUTION,
      consolidatedProgress: consolidated(),
    });
    expect(vm.kind).toBe('PROGRESSING');
  });

  it('keeps the provisional (progressive-rendering) path coherent with the terminal commit for the same inputs', () => {
    const input = {
      lifecycle: lifecycle(), decision: IN_PROGRESS_EXECUTION,
      consolidatedProgress: consolidated({ activeDays: 7, validSessionCount: 5, adherenceRatio: 0.71, adherenceQuality: 'GOOD' }),
    };
    const provisional = buildProvisionalEvolutionViewModel(input);
    const terminal = buildEvolutionViewModel({ now: NOW, pending: null, ...NO_NOTICE, ...input });
    expect(provisional).toEqual({
      kind: 'SUMMARY_READY',
      source: 'CURRENT_SESSION',
      summary: terminal.kind === 'PROGRESSING' ? terminal.summary : undefined,
    });
    if (terminal.kind !== 'PROGRESSING') throw new Error('expected PROGRESSING');
    expect(terminal.summary).toMatchObject({ activeDays: 7, sessionsCompleted: 5, adherenceRatio: 0.71, adherenceQuality: 'GOOD', proximity: null });
  });
});

describe('earned, renewal, deferral and career state', () => {
  it('represents earned target separately from the still-active prescription', () => {
    const vm = buildEvolutionViewModel({ now: NOW, decision: null, ...NO_NOTICE,
      lifecycle: lifecycle({ earnedLevel: 'INTERMEDIATE', activeLevel: 'BEGINNER' }),
      pending: pending({ type: 'LEVEL_PROMOTION', fromLevel: 'BEGINNER', toLevel: 'INTERMEDIATE' }) });
    expect(vm.kind).toBe('EVOLUTION_READY');
    if (vm.kind !== 'EVOLUTION_READY') return;
    expect(vm.summary).toMatchObject({ earnedLevel: 'INTERMEDIATE', activeLevel: 'BEGINNER' });
  });

  it.each([10, 57, 999])('renders Advanced cycle %i without an artificial cap', (cycleNumber) => {
    const vm = buildEvolutionViewModel({ now: NOW, lifecycle: lifecycle({ earnedLevel: 'ADVANCED', activeLevel: 'ADVANCED', cycleNumber }),
      decision: progressing(), pending: null, ...NO_NOTICE });
    expect(vm.kind === 'PROGRESSING' && vm.summary.cycleNumber).toBe(cycleNumber);
  });

  it('keeps renewal neutral and on the same level/cycle', () => {
    const vm = buildEvolutionViewModel({ now: NOW, lifecycle: lifecycle({ cycleNumber: 7 }), decision: null, ...NO_NOTICE,
      pending: pending({ type: 'MOTIVATIONAL_RENEWAL', quality: 'BELOW_TARGET', fromLevel: 'BEGINNER', toLevel: 'BEGINNER' }) });
    expect(vm.kind).toBe('EVOLUTION_READY');
    if (vm.kind !== 'EVOLUTION_READY') return;
    expect(vm.pending.fromLevel).toBe(vm.pending.toLevel);
    expect(vm.summary.cycleNumber).toBe(7);
  });

  it('keeps manual Start representable during first and second deferral', () => {
    for (const deferred of [
      pending({ deferralCount: 1, nextPromptAt: new Date('2026-06-15T00:00:00Z') }),
      pending({ deferralCount: 2, autoActivateAt: new Date('2026-06-15T00:00:00Z') }),
    ]) {
      const vm = buildEvolutionViewModel({ now: NOW, lifecycle: lifecycle(), decision: null, pending: deferred, ...NO_NOTICE });
      expect(vm.kind).toBe('EVOLUTION_DEFERRED');
      if (vm.kind !== 'EVOLUTION_DEFERRED') continue;
      expect(vm.pending.type).toBe('CYCLE_EVOLUTION');
    }
  });

  it('uses nextPromptAt only to restore the defer prompt, not activation permission', () => {
    const vm = buildEvolutionViewModel({ now: new Date('2026-06-15T00:00:00Z'), lifecycle: lifecycle(), decision: null, ...NO_NOTICE,
      pending: pending({ deferralCount: 1, nextPromptAt: new Date('2026-06-15T00:00:00Z') }) });
    expect(vm.kind).toBe('EVOLUTION_READY');
  });
});

describe('isResolvedEvolutionViewModel — resilience hardening', () => {
  it('LOADING and ERROR are not resolved — nothing worth preserving over a fresh failure', () => {
    expect(isResolvedEvolutionViewModel({ kind: 'LOADING' })).toBe(false);
    expect(isResolvedEvolutionViewModel({ kind: 'ERROR', message: 'x' })).toBe(false);
  });

  it('UNAVAILABLE is resolved — a legitimate "no lifecycle" determination, not a failure', () => {
    expect(isResolvedEvolutionViewModel({ kind: 'UNAVAILABLE' })).toBe(true);
  });

  it.each<EvolutionViewModel['kind']>([
    'PROGRESSING', 'EVOLUTION_READY', 'EVOLUTION_DEFERRED', 'AUTO_ACTIVATION_NOTICE',
  ])('%s is resolved — a refresh failure must preserve it, never fall back to ERROR', (kind) => {
    const summary = { earnedLevel: 'BEGINNER', activeLevel: 'BEGINNER', cycleNumber: 1, isHistoryComplete: true,
      proximity: null, activeDays: null, sessionsCompleted: null, adherenceQuality: null } as const;
    const vm = (kind === 'PROGRESSING'
      ? { kind, summary }
      : kind === 'EVOLUTION_READY'
        ? { kind, summary, pending: pending(), canDefer: true }
        : kind === 'EVOLUTION_DEFERRED'
          ? { kind, summary, pending: pending() }
          : { kind, summary, activatedType: 'CYCLE_EVOLUTION', activationEventId: 'event-1' }
    ) as EvolutionViewModel;
    expect(isResolvedEvolutionViewModel(vm)).toBe(true);
  });
});

describe('buildProvisionalEvolutionViewModel — progressive rendering (Fase 5.2)', () => {
  it('carries the exact same summary a terminal PROGRESSING commit would carry, given the same lifecycle+decision', () => {
    const decision = progressing({ activeDays: 12, validSessionCount: 8, adherence: { ratio: 0.64, quality: 'BELOW_TARGET' } });
    const provisional = buildProvisionalEvolutionViewModel({ lifecycle: lifecycle(), decision });
    const terminal = buildEvolutionViewModel({ now: NOW, lifecycle: lifecycle(), decision, pending: null, ...NO_NOTICE });
    expect(provisional).toEqual({
      kind: 'SUMMARY_READY',
      source: 'CURRENT_SESSION',
      summary: terminal.kind === 'PROGRESSING' ? terminal.summary : undefined,
    });
  });

  it('never fabricates a decision-derived field when decision is not yet known', () => {
    const vm = buildProvisionalEvolutionViewModel({ lifecycle: lifecycle(), decision: null });
    expect(vm).toEqual({
      kind: 'SUMMARY_READY',
      source: 'CURRENT_SESSION',
      summary: { earnedLevel: 'BEGINNER', activeLevel: 'BEGINNER', cycleNumber: 1, isHistoryComplete: true,
        proximity: null, activeDays: null, sessionsCompleted: null, adherenceQuality: null,
        adherenceRatio: null, requiredActiveDays: 28, pausedAtLocalDate: null, intermediateCyclesEarned: null },
    });
  });

  it('is resolved for the purposes of surviving a subsequent transient refresh failure', () => {
    const vm = buildProvisionalEvolutionViewModel({ lifecycle: lifecycle(), decision: progressing() });
    expect(isResolvedEvolutionViewModel(vm)).toBe(true);
  });
});

describe('persisted auto-activation notice', () => {
  it.each(['LEVEL_PROMOTION', 'CYCLE_EVOLUTION', 'MOTIVATIONAL_RENEWAL'] as const)('represents %s with a persisted event id', (type) => {
    const vm = buildEvolutionViewModel({ now: NOW, lifecycle: lifecycle(), decision: progressing(), pending: null,
      autoActivationNotice: { eventId: `event-${type}`, type } });
    expect(vm).toMatchObject({ kind: 'AUTO_ACTIVATION_NOTICE', activatedType: type, activationEventId: `event-${type}` });
  });

  it('propagates incomplete-history truth without inventing prior cycles', () => {
    const vm = buildEvolutionViewModel({ now: NOW, lifecycle: lifecycle({ isHistoryComplete: false }), decision: progressing(), pending: null, ...NO_NOTICE });
    expect(vm.kind === 'PROGRESSING' && vm.summary.isHistoryComplete).toBe(false);
  });
});
