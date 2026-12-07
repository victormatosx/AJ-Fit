import { describe, expect, it } from 'vitest';
import type { EvolutionSummaryPresentationCache } from '../../lib/evolutionSummaryPresentationCache';
import { buildEvolutionTickerContent } from '../tickerItems';
import { nextViewModelAfterLoad } from '../loadReducer';
import {
  evolutionSummaryOf,
  viewModelFromEvolutionPresentationCache,
  viewModelWhileEvolutionRefreshes,
} from '../presentationCachePolicy';
import { buildEvolutionViewModel, type LifecycleContext } from '../viewModel';
import type { EvolutionViewModel } from '../types';

const cached: EvolutionSummaryPresentationCache = {
  schemaVersion: 1,
  uid: 'A',
  programInstanceId: 'program-A',
  updatedAt: 1,
  summary: {
    activeLevel: 'INTERMEDIATE', cycleNumber: 3, proximity: 'ON_TRACK',
    activeDays: 12, sessionsCompleted: 7, adherenceQuality: 'GOOD',
  },
};
const t = (key: string) => key;

describe('Evolution presentation cache policy', () => {
  it('feeds the existing SUMMARY_READY visual path and cannot produce a CTA', () => {
    const viewModel = viewModelFromEvolutionPresentationCache(cached);
    expect(viewModel).toMatchObject({ kind: 'SUMMARY_READY', source: 'CACHE' });
    expect(buildEvolutionTickerContent(viewModel, t).mode).toBe('MARQUEE');
    expect(viewModel.kind === 'SUMMARY_READY' && viewModel.summary.earnedLevel).toBeNull();
  });

  it('keeps cached content on a remote error, marks it unavailable, and never becomes authoritative', () => {
    const viewModel = viewModelFromEvolutionPresentationCache(cached);
    expect(nextViewModelAfterLoad(viewModel, { status: 'failure' })).toEqual({
      ...viewModel,
      noticeUnavailable: true,
    });
  });

  it.each(['EVOLUTION_READY', 'EVOLUTION_DEFERRED', 'AUTO_ACTIVATION_NOTICE'] as const)(
    'turns stale %s into actionless SUMMARY_READY during post-workout/foreground refresh',
    (kind) => {
      const summary = { ...viewModelFromEvolutionPresentationCache(cached).summary, earnedLevel: 'INTERMEDIATE' as const };
      const pending = {
        type: 'CYCLE_EVOLUTION' as const, quality: 'GOOD' as const,
        fromLevel: 'INTERMEDIATE' as const, toLevel: 'INTERMEDIATE' as const,
        deferralCount: 0 as const, nextPromptAt: null, autoActivateAt: null,
        sessionsCompletedAtEarn: 7,
      };
      const actionable = (kind === 'EVOLUTION_READY'
        ? { kind, summary, pending, canDefer: true }
        : kind === 'EVOLUTION_DEFERRED'
          ? { kind, summary, pending }
          : { kind, summary, activatedType: 'CYCLE_EVOLUTION', activationEventId: 'event-1' }
      ) satisfies EvolutionViewModel;
      expect(viewModelWhileEvolutionRefreshes(actionable)).toEqual({
        kind: 'SUMMARY_READY', source: 'CURRENT_SESSION', summary,
      });
    },
  );

  it('does not turn LOADING, ERROR, or cached SUMMARY_READY into a different source', () => {
    const cacheView = viewModelFromEvolutionPresentationCache(cached);
    for (const viewModel of [
      { kind: 'LOADING' },
      { kind: 'ERROR', message: 'offline' },
      cacheView,
    ] as EvolutionViewModel[]) {
      expect(viewModelWhileEvolutionRefreshes(viewModel)).toBe(viewModel);
    }
  });

  // "Home indicators hidden during active workout" root-cause fix — a disk
  // cache entry written BEFORE the fix (or written while reopening the app
  // with an execution still IN_PROGRESS) can legitimately hold a masked
  // summary (`activeDays`/`sessionsCompleted`/`adherenceQuality` all null).
  // The fix does not special-case the cache at all: it relies on the NEXT
  // authoritative `useWorkoutEvolution.ts` write-through
  // (`writeEvolutionSummaryPresentationCache`, gated on
  // `evolutionSummaryOf(authoritativeViewModel)` being truthy) to overwrite
  // it with corrected values. This proves that write-through input is now
  // correct even while `hasInProgressExecution` is still true.
  it('self-heals a previously-contaminated cache entry: the next authoritative commit carries real numbers, ready to overwrite it', () => {
    const contaminatedCacheEntry: EvolutionSummaryPresentationCache['summary'] = {
      activeLevel: 'BEGINNER', cycleNumber: 2, proximity: null,
      activeDays: null, sessionsCompleted: null, adherenceQuality: null,
    };
    expect(contaminatedCacheEntry.activeDays).toBeNull(); // the masked value this fix eliminates going forward

    const lifecycle: LifecycleContext = { earnedLevel: 'BEGINNER', activeLevel: 'BEGINNER', cycleNumber: 2, isHistoryComplete: true };
    const nextAuthoritativeViewModel = buildEvolutionViewModel({
      now: new Date('2026-06-01T00:00:00.000Z'), lifecycle, pending: null, autoActivationNotice: null,
      decision: { type: 'NO_ACTION', reason: 'IN_PROGRESS_EXECUTION' },
      consolidatedProgress: { activeDays: 19, validSessionCount: 14, adherenceRatio: 0.92, adherenceQuality: 'HIGH' },
    });
    const summaryToPersist = evolutionSummaryOf(nextAuthoritativeViewModel);
    expect(summaryToPersist).not.toBeNull();
    expect(summaryToPersist).toMatchObject({ activeDays: 19, sessionsCompleted: 14, adherenceQuality: 'HIGH' });
  });
});
