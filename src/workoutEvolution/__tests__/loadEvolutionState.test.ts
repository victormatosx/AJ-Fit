import { describe, expect, it, vi } from 'vitest';

import { loadEvolutionState, type EvolutionLoadDeps } from '../loadEvolutionState';

/**
 * `useWorkoutEvolution.load()` used to run the reconcile (11 sequential
 * Firestore round trips, one of them a full progression evaluation) and THEN
 * re-read everything again (a second full evaluation) before the Home could
 * leave its loading screen: 17 sequential round trips in total.
 *
 * `loadEvolutionState` reads the state ONCE, read-only and in parallel, and
 * only runs the reconcile first when that state proves it has work to do. The
 * Home still waits for a terminal, authoritative state — it is just reached in
 * ~5 round trips instead of 17 in the steady state every cold start is in.
 */

const NOW = new Date('2026-12-15T12:00:00.000Z');
const ts = (date: Date) => ({ toDate: () => date, toMillis: () => date.getTime() });

const BUNDLE = {
  lifecycle: { activeProgramInstanceId: 'pi-1', currentCycleId: 'cycle-1' },
  cycle: { cycleId: 'cycle-1', programInstanceId: 'pi-1' },
  programInstance: { programInstanceId: 'pi-1', cycleId: 'cycle-1' },
};

const PROGRESS = {
  type: 'PROGRESS_CONTINUES',
  reason: 'MINIMUM_ACTIVE_TIME_NOT_REACHED',
  activeDays: 3,
  adherence: { ratio: 0.8, quality: 'GOOD' },
  validSessionCount: 3,
};

function full(decision: unknown) {
  return { decision, snapshot: { activeTime: { pausedAt: null } }, expectedSessions: 4, cycleNumber: 1, policyMode: 'NORMAL' };
}

function pending(overrides: Record<string, unknown> = {}) {
  return {
    pendingEvolutionId: 'pe-1', status: 'READY', deferralCount: 0, nextPromptAt: null, autoActivateAt: null,
    sourceProgramInstanceId: 'pi-1', sourceCycleId: 'cycle-1', targetProgramInstanceId: 'pi-target',
    ...overrides,
  };
}

function event(type: string, idempotencyKey: string) {
  return { eventId: `${type}:${idempotencyKey}`, type, idempotencyKey, occurredAt: ts(NOW) };
}

function makeDeps(overrides: Partial<Record<keyof EvolutionLoadDeps, unknown>> = {}) {
  const deps = {
    now: vi.fn(() => NOW),
    loadLifecycle: vi.fn(async () => BUNDLE),
    loadPending: vi.fn(async () => null),
    evaluateFull: vi.fn(async () => full(PROGRESS)),
    listEvents: vi.fn(async () => [] as unknown[]),
    reconcile: vi.fn(async () => ({ prepared: false, autoActivated: false, staleClearedPendingEvolution: false })),
    ...overrides,
  };
  return deps as typeof deps & EvolutionLoadDeps;
}

const COLD = { uid: 'uid-1', trigger: 'COLD_START' as const };

describe('loadEvolutionState — steady state (nothing earned, pending or due)', () => {
  it('does NOT run the reconcile and reads each source exactly once', async () => {
    const deps = makeDeps();

    const state = await loadEvolutionState(deps, COLD);

    expect(deps.reconcile).not.toHaveBeenCalled();
    expect(deps.loadLifecycle).toHaveBeenCalledTimes(1);
    expect(deps.loadPending).toHaveBeenCalledTimes(1);
    expect(deps.evaluateFull).toHaveBeenCalledTimes(1);
    expect(deps.listEvents).toHaveBeenCalledTimes(1);
    expect(state.reconciled).toBe(false);
  });

  it('takes the decision from the single full evaluation instead of evaluating twice', async () => {
    const deps = makeDeps();

    const state = await loadEvolutionState(deps, COLD);

    expect(state.decision).toBe(PROGRESS);
    expect(state.progressionFull?.cycleNumber).toBe(1);
    expect(state.lifecycle).toBe(BUNDLE);
    expect(state.pending).toBeNull();
  });

  it('lists the events of the ACTIVE program instance', async () => {
    const deps = makeDeps();

    await loadEvolutionState(deps, COLD);

    expect(deps.listEvents).toHaveBeenCalledWith('uid-1', 'pi-1');
  });

  it('exposes the events it read, so the caller does not read them again', async () => {
    const events = [event('CYCLE_STARTED', 'k1')];
    const deps = makeDeps({ listEvents: vi.fn(async () => events) });

    const state = await loadEvolutionState(deps, COLD);

    expect(state.events).toBe(events);
  });

  it('a null evaluation (history unavailable) is a null decision, still without reconcile', async () => {
    const deps = makeDeps({ evaluateFull: vi.fn(async () => null) });

    const state = await loadEvolutionState(deps, COLD);

    expect(state.decision).toBeNull();
    expect(state.progressionFull).toBeNull();
    expect(deps.reconcile).not.toHaveBeenCalled();
  });

  it('an idle pending evolution (unlocked, waiting for the user) is also steady state', async () => {
    const deps = makeDeps({ loadPending: vi.fn(async () => pending()) });

    const state = await loadEvolutionState(deps, COLD);

    expect(deps.reconcile).not.toHaveBeenCalled();
    expect(state.pending).toMatchObject({ pendingEvolutionId: 'pe-1' });
  });
});

describe('loadEvolutionState — critical path', () => {
  it('requests the events as soon as the lifecycle arrives, without waiting for the evaluation', async () => {
    let finishEvaluation: (value: unknown) => void = () => undefined;
    const evaluation = new Promise((resolve) => { finishEvaluation = resolve; });
    const deps = makeDeps({ evaluateFull: vi.fn(() => evaluation) });

    const running = loadEvolutionState(deps, COLD);
    // Let the lifecycle read settle while the (slow) evaluation is still pending.
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(deps.listEvents).toHaveBeenCalledTimes(1);

    finishEvaluation(full(PROGRESS));
    await running;
  });

  it('starts the lifecycle, pending and evaluation reads together, not one after another', async () => {
    const started: string[] = [];
    const never = new Promise<never>(() => undefined);
    const deps = makeDeps({
      loadLifecycle: vi.fn(() => { started.push('lifecycle'); return never; }),
      loadPending: vi.fn(() => { started.push('pending'); return never; }),
      evaluateFull: vi.fn(() => { started.push('evaluation'); return never; }),
    });

    void loadEvolutionState(deps, COLD);
    await Promise.resolve();

    expect(started.sort()).toEqual(['evaluation', 'lifecycle', 'pending']);
  });
});

describe('loadEvolutionState — refresh without reconcile (Firestore listener path)', () => {
  it('never reconciles and evaluates once, even when an evolution is eligible', async () => {
    const deps = makeDeps({ evaluateFull: vi.fn(async () => full({ type: 'EVOLUTION_ELIGIBLE' })) });

    const state = await loadEvolutionState(deps, { ...COLD, skipReconcile: true });

    expect(deps.reconcile).not.toHaveBeenCalled();
    expect(deps.evaluateFull).toHaveBeenCalledTimes(1);
    expect(state.reconciled).toBe(false);
  });

  it('lets a lifecycle read error propagate untouched', async () => {
    const deps = makeDeps({ loadLifecycle: vi.fn(async () => { throw new Error('WORKOUT_LIFECYCLE_REFERENT_MISSING'); }) });

    await expect(loadEvolutionState(deps, { ...COLD, skipReconcile: true })).rejects.toThrow('REFERENT_MISSING');
    expect(deps.reconcile).not.toHaveBeenCalled();
  });
});

describe('loadEvolutionState — the reconcile still runs first when it has work to do', () => {
  it.each(['EVOLUTION_ELIGIBLE', 'LEVEL_PROMOTION_ELIGIBLE', 'MOTIVATIONAL_RENEWAL_AVAILABLE'])(
    'decision %s with nothing pending: reconcile prepares it, then the state is read again',
    async (type) => {
      const reads = [full({ type }), full(PROGRESS)];
      const deps = makeDeps({
        evaluateFull: vi.fn(async () => reads.shift()),
        reconcile: vi.fn(async () => ({ prepared: true, autoActivated: false, staleClearedPendingEvolution: false })),
        loadPending: vi.fn()
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce(pending()),
      });

      const state = await loadEvolutionState(deps, COLD);

      expect(deps.reconcile).toHaveBeenCalledTimes(1);
      expect(deps.reconcile).toHaveBeenCalledWith({ uid: 'uid-1', trigger: 'COLD_START' });
      expect(deps.evaluateFull).toHaveBeenCalledTimes(2);
      expect(state.pending).toMatchObject({ pendingEvolutionId: 'pe-1' });
      expect(state.decision).toBe(PROGRESS);
      expect(state.reconciled).toBe(true);
    },
  );

  it('an earned event that was never activated triggers the reconcile (crash recovery)', async () => {
    const deps = makeDeps({ listEvents: vi.fn(async () => [event('EVOLUTION_EARNED', 'earn-1')]) });

    await loadEvolutionState(deps, COLD);

    expect(deps.reconcile).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['already activated', { targetProgramInstanceId: 'pi-1' }],
    ['stale', { sourceProgramInstanceId: 'pi-old' }],
    ['due for auto-activation', { status: 'DEFERRED', deferralCount: 2, autoActivateAt: ts(new Date(NOW.getTime() - 1)) }],
  ])('a pending that is %s triggers the reconcile', async (_label, overrides) => {
    const deps = makeDeps({ loadPending: vi.fn(async () => pending(overrides)) });

    await loadEvolutionState(deps, COLD);

    expect(deps.reconcile).toHaveBeenCalledTimes(1);
  });

  it('no V2 lifecycle yet: the reconcile bootstraps it, then the state is read again', async () => {
    const deps = makeDeps({
      loadLifecycle: vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce(BUNDLE),
    });

    const state = await loadEvolutionState(deps, COLD);

    expect(deps.reconcile).toHaveBeenCalledTimes(1);
    expect(state.lifecycle).toBe(BUNDLE);
  });

  it('a lifecycle with a missing referent is repaired by the reconcile, then read again', async () => {
    const deps = makeDeps({
      loadLifecycle: vi.fn()
        .mockRejectedValueOnce(new Error('WORKOUT_LIFECYCLE_REFERENT_MISSING'))
        .mockResolvedValueOnce(BUNDLE),
    });

    const state = await loadEvolutionState(deps, COLD);

    expect(deps.reconcile).toHaveBeenCalledTimes(1);
    expect(state.lifecycle).toBe(BUNDLE);
  });

  it('any other read error propagates instead of silently falling back to a second, slower attempt', async () => {
    const deps = makeDeps({ loadPending: vi.fn(async () => { throw new Error('unavailable'); }) });

    await expect(loadEvolutionState(deps, COLD)).rejects.toThrow('unavailable');
    expect(deps.reconcile).not.toHaveBeenCalled();
  });

  it('a reconcile failure propagates (the hook keeps its existing error handling)', async () => {
    const deps = makeDeps({
      listEvents: vi.fn(async () => [event('EVOLUTION_EARNED', 'earn-1')]),
      reconcile: vi.fn(async () => { throw new Error('WORKOUT_LIFECYCLE_PARTIAL_STATE_UNRECOVERABLE'); }),
    });

    await expect(loadEvolutionState(deps, COLD)).rejects.toThrow('UNRECOVERABLE');
  });

  it('passes the caller trigger through to the reconcile', async () => {
    const deps = makeDeps({ listEvents: vi.fn(async () => [event('EVOLUTION_EARNED', 'earn-1')]) });

    await loadEvolutionState(deps, { uid: 'uid-1', trigger: 'FOREGROUND' });

    expect(deps.reconcile).toHaveBeenCalledWith({ uid: 'uid-1', trigger: 'FOREGROUND' });
  });
});

describe('loadEvolutionState — reusing the first read after a reconcile that wrote nothing', () => {
  it('skips the second read when the reconcile proves NO_ACTION (it reports the decision it used)', async () => {
    const deps = makeDeps({
      listEvents: vi.fn(async () => [event('EVOLUTION_EARNED', 'earn-1')]),
      reconcile: vi.fn(async () => ({
        prepared: false, autoActivated: false, staleClearedPendingEvolution: false,
        progressionDecision: PROGRESS, lifecycle: BUNDLE,
      })),
    });

    const state = await loadEvolutionState(deps, COLD);

    expect(deps.evaluateFull).toHaveBeenCalledTimes(1);
    expect(state.reconciled).toBe(true);
  });

  it('reads again when the reconcile reports no decision (it may have raced with another writer)', async () => {
    const deps = makeDeps({
      listEvents: vi.fn(async () => [event('EVOLUTION_EARNED', 'earn-1')]),
      reconcile: vi.fn(async () => ({ prepared: false, autoActivated: false, staleClearedPendingEvolution: false })),
    });

    await loadEvolutionState(deps, COLD);

    expect(deps.evaluateFull).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['prepared', { prepared: true, autoActivated: false, staleClearedPendingEvolution: false }],
    ['auto-activated', { prepared: false, autoActivated: true, staleClearedPendingEvolution: false }],
    ['stale-cleared', { prepared: false, autoActivated: false, staleClearedPendingEvolution: true }],
  ])('always reads again when the reconcile %s something', async (_label, result) => {
    const deps = makeDeps({
      listEvents: vi.fn(async () => [event('EVOLUTION_EARNED', 'earn-1')]),
      reconcile: vi.fn(async () => ({ ...result, progressionDecision: PROGRESS })),
    });

    await loadEvolutionState(deps, COLD);

    expect(deps.evaluateFull).toHaveBeenCalledTimes(2);
  });
});
