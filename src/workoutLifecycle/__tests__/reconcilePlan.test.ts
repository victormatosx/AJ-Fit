import { describe, expect, it } from 'vitest';

import {
  classifyPendingForReconcile,
  hasOutstandingEarnedCandidate,
  reconcileIsNoOp,
} from '../reconcilePlan';

/**
 * `reconcileWorkoutLifecycle` is the only writer on the cold-start path, and in
 * steady state (nothing earned, nothing pending, nothing due) it writes
 * NOTHING — it only re-reads what the Home already reads. These tests pin the
 * predicate that proves "steady state" from data the Home has already loaded,
 * so the cold start can show the Evolution without waiting for that no-op.
 *
 * The predicate is deliberately conservative: whenever it is not certain the
 * reconcile would do nothing, it says the reconcile IS needed (today's
 * behaviour). A false "no-op" would hide an earned evolution; a false "needed"
 * only costs the old latency.
 */

const NOW = new Date('2026-12-15T12:00:00.000Z');
const ts = (date: Date) => ({ toDate: () => date, toMillis: () => date.getTime() });

function bundle(overrides: {
  activeProgramInstanceId?: string;
  currentCycleId?: string;
  cycleProgramInstanceId?: string;
  instanceCycleId?: string;
  snapshotId?: string;
} = {}) {
  const active = overrides.activeProgramInstanceId ?? 'pi-1';
  const cycleId = overrides.currentCycleId ?? 'cycle-1';
  return {
    lifecycle: { activeProgramInstanceId: active, currentCycleId: cycleId },
    cycle: { cycleId, programInstanceId: overrides.cycleProgramInstanceId ?? active },
    programInstance: {
      programInstanceId: active,
      cycleId: overrides.instanceCycleId ?? cycleId,
      ...(overrides.snapshotId ? { prescriptionInputSnapshot: { snapshotId: overrides.snapshotId } } : {}),
    },
  };
}

function pendingEvolution(overrides: Record<string, unknown> = {}) {
  return {
    pendingEvolutionId: 'pe-1',
    status: 'READY',
    deferralCount: 0,
    nextPromptAt: null,
    autoActivateAt: null,
    sourceProgramInstanceId: 'pi-1',
    sourceCycleId: 'cycle-1',
    sourcePrescriptionInputSnapshotId: undefined,
    targetProgramInstanceId: 'pi-target',
    ...overrides,
  };
}

function event(type: string, idempotencyKey: string, occurredAtMs = 1) {
  return { eventId: `${type}:${idempotencyKey}`, type, idempotencyKey, occurredAt: ts(new Date(occurredAtMs)) };
}

describe('classifyPendingForReconcile', () => {
  it('ALREADY_ACTIVATED when the pending target is already the active instance', () => {
    const result = classifyPendingForReconcile({
      lifecycle: bundle(),
      pending: pendingEvolution({ targetProgramInstanceId: 'pi-1' }) as never,
      now: NOW,
    });
    expect(result).toEqual({ kind: 'ALREADY_ACTIVATED' });
  });

  it('STALE (PROGRAM_INSTANCE) when the pending was prepared from another instance', () => {
    const result = classifyPendingForReconcile({
      lifecycle: bundle(),
      pending: pendingEvolution({ sourceProgramInstanceId: 'pi-old' }) as never,
      now: NOW,
    });
    expect(result).toEqual({ kind: 'STALE', reason: 'PROGRAM_INSTANCE' });
  });

  it('STALE (CYCLE) when the instance matches but the cycle moved on', () => {
    const result = classifyPendingForReconcile({
      lifecycle: bundle(),
      pending: pendingEvolution({ sourceCycleId: 'cycle-old' }) as never,
      now: NOW,
    });
    expect(result).toEqual({ kind: 'STALE', reason: 'CYCLE' });
  });

  it('STALE (INPUT_SNAPSHOT) when the explicit snapshot id no longer matches the active instance', () => {
    const result = classifyPendingForReconcile({
      lifecycle: bundle({ snapshotId: 'snap-new' }),
      pending: pendingEvolution({ sourcePrescriptionInputSnapshotId: 'snap-old' }) as never,
      now: NOW,
    });
    expect(result).toEqual({ kind: 'STALE', reason: 'INPUT_SNAPSHOT' });
  });

  it('compares a legacy pending snapshot id against `legacy:<instanceId>` when the instance has no snapshot', () => {
    const matching = classifyPendingForReconcile({
      lifecycle: bundle(),
      pending: pendingEvolution({ sourcePrescriptionInputSnapshotId: 'legacy:pi-1' }) as never,
      now: NOW,
    });
    expect(matching).toEqual({ kind: 'IDLE' });
  });

  it('AUTO_ACTIVATION_DUE once the second deferral window has elapsed', () => {
    const result = classifyPendingForReconcile({
      lifecycle: bundle(),
      pending: pendingEvolution({
        status: 'DEFERRED',
        deferralCount: 2,
        autoActivateAt: ts(new Date(NOW.getTime() - 1000)),
      }) as never,
      now: NOW,
    });
    expect(result).toEqual({ kind: 'AUTO_ACTIVATION_DUE' });
  });

  it('IDLE for a READY pending that is not stale and not due (the long-lived "evolution unlocked" state)', () => {
    const result = classifyPendingForReconcile({
      lifecycle: bundle(),
      pending: pendingEvolution() as never,
      now: NOW,
    });
    expect(result).toEqual({ kind: 'IDLE' });
  });

  it('IDLE for a deferred pending whose auto-activation deadline is still in the future', () => {
    const result = classifyPendingForReconcile({
      lifecycle: bundle(),
      pending: pendingEvolution({
        status: 'DEFERRED',
        deferralCount: 2,
        autoActivateAt: ts(new Date(NOW.getTime() + 60_000)),
      }) as never,
      now: NOW,
    });
    expect(result).toEqual({ kind: 'IDLE' });
  });
});

describe('hasOutstandingEarnedCandidate', () => {
  it('false when the active instance has no earned event at all', () => {
    expect(hasOutstandingEarnedCandidate([])).toBe(false);
    expect(hasOutstandingEarnedCandidate([event('CYCLE_STARTED', 'k0'), event('PROGRAM_STARTED', 'k1')] as never)).toBe(false);
  });

  it('true for an EVOLUTION_EARNED with no matching activation', () => {
    expect(hasOutstandingEarnedCandidate([event('EVOLUTION_EARNED', 'earn-1')] as never)).toBe(true);
  });

  it('true for an unactivated MOTIVATIONAL_RENEWAL_OFFERED', () => {
    expect(hasOutstandingEarnedCandidate([event('MOTIVATIONAL_RENEWAL_OFFERED', 'offer-1')] as never)).toBe(true);
  });

  it('false once the earned event has its `activation:<key>` counterpart', () => {
    const events = [
      event('EVOLUTION_EARNED', 'earn-1'),
      event('EVOLUTION_ACTIVATED', 'activation:earn-1'),
    ];
    expect(hasOutstandingEarnedCandidate(events as never)).toBe(false);
  });

  it('still true when only some of several earned events were activated', () => {
    const events = [
      event('EVOLUTION_EARNED', 'earn-1'),
      event('EVOLUTION_ACTIVATED', 'activation:earn-1'),
      event('EVOLUTION_EARNED', 'earn-2'),
    ];
    expect(hasOutstandingEarnedCandidate(events as never)).toBe(true);
  });

  it('recognises LEVEL_PROMOTED and MOTIVATIONAL_RENEWAL_ACTIVATED as activations too', () => {
    expect(hasOutstandingEarnedCandidate([
      event('EVOLUTION_EARNED', 'earn-1'),
      event('LEVEL_PROMOTED', 'activation:earn-1'),
    ] as never)).toBe(false);
    expect(hasOutstandingEarnedCandidate([
      event('MOTIVATIONAL_RENEWAL_OFFERED', 'offer-1'),
      event('MOTIVATIONAL_RENEWAL_ACTIVATED', 'activation:offer-1'),
    ] as never)).toBe(false);
  });
});

describe('reconcileIsNoOp', () => {
  const noAction = { type: 'NO_ACTION', reason: 'IN_PROGRESS_EXECUTION' };
  const progress = {
    type: 'PROGRESS_CONTINUES',
    reason: 'MINIMUM_ACTIVE_TIME_NOT_REACHED',
    activeDays: 3,
    adherence: { ratio: 0.8, quality: 'GOOD' },
    validSessionCount: 3,
  };

  const base = { lifecycle: bundle(), pending: null, events: [] as never[], now: NOW };

  it('true in steady state: no pending, no earned event, decision NO_ACTION', () => {
    expect(reconcileIsNoOp({ ...base, decision: noAction as never })).toBe(true);
  });

  it('true in steady state: decision PROGRESS_CONTINUES', () => {
    expect(reconcileIsNoOp({ ...base, decision: progress as never })).toBe(true);
  });

  it('true when the progression could not be evaluated (null decision is a no-op for prepare)', () => {
    expect(reconcileIsNoOp({ ...base, decision: null })).toBe(true);
  });

  it.each(['EVOLUTION_ELIGIBLE', 'LEVEL_PROMOTION_ELIGIBLE', 'MOTIVATIONAL_RENEWAL_AVAILABLE'])(
    'false when the decision is %s and nothing is pending yet (reconcile must prepare it)',
    (type) => {
      expect(reconcileIsNoOp({ ...base, decision: { type } as never })).toBe(false);
    },
  );

  it('false when an earned event is outstanding even though the decision looks idle (crash-recovery of an unpersisted pending)', () => {
    expect(reconcileIsNoOp({
      ...base,
      decision: progress as never,
      events: [event('EVOLUTION_EARNED', 'earn-1')] as never,
    })).toBe(false);
  });

  it('true when a pending exists and is IDLE, whatever the decision says', () => {
    expect(reconcileIsNoOp({
      ...base,
      pending: pendingEvolution() as never,
      decision: { type: 'EVOLUTION_ELIGIBLE' } as never,
    })).toBe(true);
  });

  it.each([
    ['already activated', { targetProgramInstanceId: 'pi-1' }],
    ['stale', { sourceProgramInstanceId: 'pi-old' }],
    ['auto-activation due', { status: 'DEFERRED', deferralCount: 2, autoActivateAt: ts(new Date(NOW.getTime() - 1)) }],
  ])('false when the pending is %s', (_label, overrides) => {
    expect(reconcileIsNoOp({
      ...base,
      pending: pendingEvolution(overrides) as never,
      decision: progress as never,
    })).toBe(false);
  });

  it('false when the lifecycle pointer, cycle and instance disagree (reconcile throws UNRECOVERABLE there)', () => {
    expect(reconcileIsNoOp({
      ...base,
      lifecycle: bundle({ cycleProgramInstanceId: 'pi-other' }),
      decision: noAction as never,
    })).toBe(false);
    expect(reconcileIsNoOp({
      ...base,
      lifecycle: bundle({ instanceCycleId: 'cycle-other' }),
      decision: noAction as never,
    })).toBe(false);
  });
});
