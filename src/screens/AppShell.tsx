import { workoutJournal, flushRecoveredWorkoutJournal } from '../services/workoutJournal';
import { NAV_PERF_BUILD, navigationPerf } from '../lib/navigationPerf';
import { useNavigationSelectionPerf, useNavbarNavigationPerf, useNavigationVisibilityPerf, useScreenNavigationPerf } from '../components/navigation/useNavigationPerf';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, StyleSheet, View, Text, Pressable, Modal } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import { randomUUID } from 'expo-crypto';
import { useTranslation } from 'react-i18next';
import { Icon, IconName } from '../components/ui/Icon';
import { Card, HudCorners } from '../components/ui/Card';
import { Display, MonoLabel, Slash } from '../components/ui/Display';
import { OutlineNumber } from '../components/ui/OutlineNumber';
import { CtaButton } from '../components/ui/CtaButton';
import { ScreenBg } from '../components/ui/ScreenBg';
import { darkTheme, useTheme } from '../theme';
import { useAppState, TabId, type Sex, type ScheduleMode, type Weekday } from '../state/AppState';
import { useAuth } from '../state/AuthContext';
import { PremiumActionProvider } from '../state/PremiumActionContext';
import { PremiumAction } from '../components/premium/PremiumAction';
import { versionedPhotoURL } from '../lib/profilePhotoUrl';
import { PASSWORD_PROVIDER_ID } from '../lib/authProviders';
import { HomeScreen } from './HomeScreen';
import { WorkoutScreen } from './WorkoutScreen';
import { ProgressScreen } from './ProgressScreen';
import { NutritionShell } from './nutrition/NutritionShell';
import { useNutritionEnabled } from '../nutrition/useNutritionEnabled';
import { useHomeDiet } from '../hooks/useHomeDiet';
import { ProfileScreen } from './ProfileScreen';
import { AssessmentScreen } from './AssessmentScreen';
import { SettingsScreen } from './SettingsScreen';
import { NotificationSettingsScreen } from './NotificationSettingsScreen';
import { ConnectedAppsScreen } from './ConnectedAppsScreen';
import { HealthIntegrationScreen } from './HealthIntegrationScreen';
import { AccountSettingsScreen } from './AccountSettingsScreen';
import { SecurityScreen } from './SecurityScreen';
import { ChangePasswordScreen } from './ChangePasswordScreen';
import { DeleteAccountScreen } from './DeleteAccountScreen';
import { EditProfileScreen } from './EditProfileScreen';
import { MyPlanScreen } from './MyPlanScreen';
import { PaywallScreen } from './PaywallScreen';
import { SubscriptionCenterScreen } from './SubscriptionCenterScreen';
import { HelpCenterScreen } from './HelpCenterScreen';
import { HelpArticleScreen } from './HelpArticleScreen';
import { SupportFormScreen } from './SupportFormScreen';
import { SupportSuccessScreen } from './SupportSuccessScreen';
import { SupportCasesScreen } from './SupportCasesScreen';
import { SupportCaseDetailScreen } from './SupportCaseDetailScreen';
import { useUnreadSupportCasesCount } from '../hooks/useUnreadSupportCasesCount';
import { useHealthWeightSync } from '../hooks/useHealthWeightSync';
import { useHealthWorkoutExport } from '../hooks/useHealthWorkoutExport';
import { usePendingHealthIntegrationConfirmation } from '../hooks/usePendingHealthIntegrationConfirmation';
import { PendingHealthIntegrationConfirmationSheet } from '../components/health/PendingHealthIntegrationConfirmationSheet';
import { setForegroundSupportCaseId } from '../services/pushNotifications';
import type { HelpArticle, SupportTicketType } from '../types/support';
import { PersistentScreen } from '../components/navigation/PersistentScreen';
import { LoadProgressProvider } from '../loadProgress/LoadProgressContext';
import { usePrewarmQueue } from '../components/navigation/usePrewarmQueue';
import { useSubscription } from '../hooks/useSubscription';
import {
  INITIAL_PAYWALL_PREMIUM_RETURN_STATE,
  resolvePaywallPremiumReturn,
} from '../lib/paywallPremiumReturn';
import { useWorkoutPrescription } from '../workoutPrescription/useWorkoutPrescription';
import type { FinalWorkoutPlan, PrescriptionResult } from '../workoutPrescription/types';
import { canRetryGeneration, prescriptionOutcomeKey } from '../workoutPrescription/uiOutcome';
import { loadWorkoutProgramSnapshot, type WorkoutProgramSnapshot } from '../services/workoutPrograms';
import {
  localDateInTimezone,
  advancedWorkoutTarget,
  useWorkoutSchedule,
  isWorkoutScheduleLoading,
  weekdayOfLocalDate,
  type MissDecision,
  type MissedSessionDecisionIdentity,
  type ScheduleResolution,
  type AdvancedWorkoutTarget,
} from '../scheduleEngine';
import {
  missedDecisionIdentity,
  sameMissedDecision,
} from '../scheduleEngine/missedDecisionResolution';
import { MissedSessionDecisionModal } from '../components/schedule/MissedSessionDecisionModal';
import { TreinoScreen, type RepositionOutcome } from './TreinoScreen';
import { TreinoAgendaSheet, type AgendaSaveOutcome } from './TreinoAgendaSheet';
import { AnalyzingScreen, type PlanBuildTaskResult } from './AnalyzingScreen';
import { WorkoutSwapPreviewScreen } from './WorkoutSwapPreviewScreen';
import { AjFunnelStage } from '../components/onboarding/AjFunnelStage';
import { effectiveNextSessionIndex } from '../scheduleEngine/effectiveNextSessionIndex';
import { WorkoutExecutionPendingModal } from '../components/workout/WorkoutExecutionPendingModal';
import { FullScreenLoading } from '../components/ui/FullScreenLoading';
import { useWorkoutExecution, type WorkoutExecutionStartError } from '../workoutExecution/useWorkoutExecution';
import { useWorkoutSessionRecovery } from '../workoutExecution/useWorkoutSessionRecovery';
import { WorkoutSessionRecoveryModal } from '../components/workout/WorkoutSessionRecoveryModal';
import {
  abandonWorkoutExecution,
  loadWorkoutExecution,
  type PersistedWorkoutExecution,
} from '../services/workoutExecutions';
import {
  applyWorkoutCompletionNavigation,
  recoveryFinalizationMode,
  runWorkoutHomeProjectionSync,
  runWorkoutCompletionFollowUp,
  runWorkoutCompletionAttempt,
  runWorkoutCompletionSingleFlight,
  runWorkoutDiscardFlow,
  shouldRetryWorkoutCompletionOnForeground,
  type WorkoutCompletionResult,
} from '../workoutLifecycle/finishFlow';
import {
  classifyWorkoutFinalizationError,
  type WorkoutFinalizationErrorCategory,
} from '../workoutLifecycle/finalizationErrorClassification';
import {
  finalizeWorkoutSession,
  workoutFinalizationFailureStage,
  type FinalizeWorkoutSessionResult,
  type WorkoutFinalizationMode,
} from '../services/finalizeWorkoutSession';
import { subscribeToWorkoutFinalizationProgress } from '../services/workoutFinalizationProgress';
import { hasScheduledSessionCompletion, repositionScheduleCursor, saveScheduleConfig } from '../services/workoutSchedule';
import {
  furthestWorkoutFinalizationStage,
  type WorkoutFinalizationProgressStage,
} from '../workoutLifecycle/finalizationProgress';
import {
  createWorkoutFinalizationProgressAttempt,
  runWorkoutFinalizationWithBestEffortProgress,
  type WorkoutFinalizationProgressAttempt,
} from '../workoutLifecycle/finalizationRuntime';
import {
  loadAuthoritativelyCommittedFinalization,
  resolveAuthoritativeCardioFinisherPresence,
} from '../workoutLifecycle/finalizationRecovery';
import { clearCardioSession } from '../services/cardioSessionStorage';
import { useWorkoutEvolution } from '../workoutEvolution/useWorkoutEvolution';
import { useWorkoutActivitySnapshot } from '../home/useWorkoutActivitySnapshot';
import { useFrequencyWindow } from '../home/useFrequencyWindow';
import { useHomeStreak } from '../home/useHomeStreak';
import { useDailyActivityStreak } from '../home/useDailyActivityStreak';
import { subscribeToNutritionActivity } from '../nutrition/streakActivitySignal';
import type { DailyActivityStreak } from '../home/dailyActivityStreak';
import {
  resolveStreakMilestoneCelebration,
  type StreakMilestoneCelebration,
} from '../home/streakFlameTiers';
import {
  claimStreakMilestoneCelebration,
  pruneStreakMilestoneCelebrations,
  readCelebratedStreakMilestones,
} from '../services/streakCelebrationStorage';
import { StreakEvolveScreen } from '../components/streak/StreakEvolveScreen';
import { useWidgetSnapshotSync } from '../widgets/useWidgetSnapshotSync';
import { deriveHomeInitialReadiness } from '../home/homeInitialReadiness';
import { useHomeInitialVisualReady } from '../home/useHomeInitialVisualReady';
import { canUseTodayActions, canWriteHomePresentationSnapshot, chooseHomeFrequencyPresentation, shouldUseSnapshotPlaceholders } from '../home/homePresentationPolicy';
import { generationVersionForActiveProgram } from '../workoutPrescription/generationVersion';
import { maxSupportedWeeklyDays } from '../workoutPrescription/supportedWeeklyFrequency';
import { adaptWorkoutProgram, processWorkoutLifecycleAfterSession } from '../services/workoutLifecycleApplication';
import {
  applyExerciseSubstitution,
  loadManualSubstitutionUserContext,
} from '../services/exerciseSubstitution';
import type { ManualSubstitutionUserContext } from '../services/exerciseSubstitutionCandidates';
import { workoutExercisesFromPlan, type ManualSubstitutionContextStatus } from './workoutScreenPlan';
import { EvolutionUnlockScreen } from './EvolutionUnlockScreen';
import { EvolutionCelebration } from '../components/evolution/EvolutionCelebration';
import { EvolutionDebugPanel } from '../components/dev/EvolutionDebugPanel';
import { AjDebugPanel } from '../components/dev/AjDebugPanel';
import { NutritionGenerationDevTools } from '../components/dev/NutritionGenerationDevTools';
import type { EvolutionDebugPreset } from '../home/evolutionDebugPresets';
import { NewPlanRevealScreen } from './NewPlanRevealScreen';
import type { PendingEvolutionType } from '../workoutLifecycle/types';
import type { PrescriptionDiffSummary } from '../workoutEvolution/diff';
import { errorClass, errorCode, errorReason, logError, logInfo, logWarn } from '../lib/logger';
import { resolveSessionDisplayName, type LooseTranslate } from '../workoutPrescription/sessionPresentation';
import { useReducedMotionPreference } from '../lib/reducedMotion';
import { useDeepLinkIntent } from '../state/DeepLinkContext';
import { RestSessionProvider, useRestSession } from '../state/RestSessionContext';
import { recordPerfMark } from '../lib/perf';
import {
  projectCachedFrequency,
  readHomePresentationSnapshot,
  writeHomePresentationSnapshot,
  type HomePresentationSnapshot,
} from '../lib/homePresentationSnapshot';

type SupportRoute =
  | { name: 'help' }
  | { name: 'article'; article: HelpArticle }
  | { name: 'form'; type: SupportTicketType; subject?: string }
  | { name: 'success' }
  | { name: 'cases'; origin: 'home' | 'help' }
  | { name: 'case'; caseId: string; casesOrigin: 'home' | 'help' };

/** Logs the first committed workout-tab surface for one confirm attempt. */
function WorkoutStartVisibilityMetric({
  attempt,
  onMeasured,
}: {
  attempt: { id: number; requestedAtMs: number; sessionIndex: number };
  onMeasured: () => void;
}) {
  useEffect(() => {
    const visibleAtMs = Date.now();
    logInfo('workout_execution', 'start_surface_visible', {
      attemptId: attempt.id,
      sessionIndex: attempt.sessionIndex,
      durationMs: visibleAtMs - attempt.requestedAtMs,
    });
    if (typeof __DEV__ !== 'undefined' && __DEV__) {
      logInfo('workout_performance', 'preparing_visible', {
        timestampMs: visibleAtMs,
        attemptId: attempt.id,
        sessionIndex: attempt.sessionIndex,
        durationMs: visibleAtMs - attempt.requestedAtMs,
      });
    }
    onMeasured();
  }, [attempt.id, attempt.requestedAtMs, attempt.sessionIndex, onMeasured]);
  return null;
}

function deviceTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

/**
 * Shared full-viewport geometry for every persistent screen — tabs and
 * overlays alike (docs/23_navegacao_e_lifecycle.md §3/§14). Defined once so
 * `activeStyle` and the `materialized` inactive geometry PersistentScreen
 * derives from it can never drift apart per screen (the exact class of bug
 * "prewarm layout A, then a different layout B on activation" would
 * reintroduce). Tabs need no `zIndex` — at most one of them is ever opaque
 * (`active`) at a time, and `opacity: 0` siblings never occlude regardless
 * of stacking order. Overlays add their own `zIndex` on top of this base.
 */
/** Debounce after a food entry: long enough that a burst of additions
 * settles into one refresh, short enough to feel immediate. */
const NUTRITION_STREAK_SETTLE_MS = 1200;

const FULL_BLEED = StyleSheet.create({
  tab: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 },
  overlayZ40: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, zIndex: 40 },
  overlayZ50: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, zIndex: 50 },
  overlayZ60: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, zIndex: 60 },
  overlayZ70: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, zIndex: 70 },
  overlayZ80: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, zIndex: 80 },
});

/**
 * FASE 4 (docs/13_assinaturas_e_billing.md): `showPremium` — the on-demand
 * Paywall mount this file already had (originally only reachable from the
 * Subscription Center's "renovar") — now lives in this thin outer
 * component so `PremiumActionProvider` can wire its `onRequestUpgrade` to
 * the exact same trigger, instead of mounting a second `<PaywallScreen>`.
 * Everything else about AppShell is unchanged and lives in
 * `AppShellContent`, which reads `usePremiumAction()` from the provider
 * this wraps it in.
 */
export function AppShell({ onHomeReady }: { onHomeReady?: () => void }) {
  const [showPremium, setShowPremium] = useState(false);
  const { user, questionnaire } = useAuth();
  const sex = questionnaire?.answers.sex;

  // App.tsx normally guarantees this before mounting AppShell. Keep this
  // defensive boundary neutral so an unexpected intermediate/legacy state
  // can never flash the male anatomy before the questionnaire resolves.
  if (!sex) return <FullScreenLoading />;

  return (
    <PremiumActionProvider onRequestUpgrade={() => setShowPremium(true)}>
      <LoadProgressProvider uid={user?.uid ?? null}>
        <RestSessionProvider key={user?.uid ?? 'signed-out'}>
          <AppShellContent
            sex={sex}
            showPremium={showPremium}
            setShowPremium={setShowPremium}
            onHomeReady={onHomeReady}
          />
        </RestSessionProvider>
      </LoadProgressProvider>
    </PremiumActionProvider>
  );
}

function AppShellContent({
  sex,
  showPremium,
  setShowPremium,
  onHomeReady,
}: {
  sex: Sex;
  showPremium: boolean;
  setShowPremium: (value: boolean) => void;
  onHomeReady?: () => void;
}) {
  useScreenNavigationPerf('shell', 'ready', true);
  const { theme } = useTheme();
  useEffect(() => {
    recordPerfMark('appshell_mount');
  }, []);
  // 'evolution' is a second declared namespace (not the default) solely so
  // the typed `t` overload accepts the namespace-qualified
  // `evolution:level.*` lookup below (celebration/reveal `levelLabel`) —
  // every existing bare `t(...)` call in this file keeps resolving against
  // 'workout', the first/default namespace, unchanged.
  const { t, i18n } = useTranslation(['workout', 'evolution']);
  const reduceMotion = useReducedMotionPreference();
  const { tab, setTab } = useAppState();
  useNavigationSelectionPerf(tab);
  const { user, linkedProviders } = useAuth();
  const healthWeightSync = useHealthWeightSync(user?.uid ?? null);
  const healthWorkoutExport = useHealthWorkoutExport(user?.uid ?? null);
  // Fase 5 — one-time confirmation for a "Conectar" choice made during the
  // pre-auth questionnaire. Never auto-opens the native permission dialog;
  // `PendingHealthIntegrationConfirmationSheet` only calls `connect()` after
  // its own explicit tap.
  const pendingHealthIntegrationConfirmation = usePendingHealthIntegrationConfirmation(user?.uid ?? null);
  // Gates the tab itself, not just its content — an unresolved/off flag
  // must never show the tab icon at all (round brief §3).
  const nutritionEnabled = useNutritionEnabled(user?.uid ?? null);
  useEffect(() => {
    if (tab === 'nutrition' && nutritionEnabled === false) setTab('home');
  }, [tab, nutritionEnabled, setTab]);
  // The Home's "DIETA · HOJE" block: same documents the Dieta tab reads, and
  // nothing is read while nutrition is off for the account.
  const homeDiet = useHomeDiet(user?.uid ?? null, nutritionEnabled);
  const {
    prescription,
    loading: prescriptionLoading,
    generating: generatingWorkout,
    generate: generateWorkout,
    reload: reloadPrescription,
  } = useWorkoutPrescription();
  // `prescription.plan` is always the full `WorkoutProgramSnapshot` at
  // runtime here — `useWorkoutPrescription` only ever assigns it from
  // `loadActiveWorkoutProgram`/`generateAndPersistWorkoutProgram`, which
  // return the full snapshot, even though the type is widened to
  // `FinalWorkoutPlan` for the Prescription Engine's own contract.
  const activeProgram = prescription.status === 'SUCCESS'
    ? (prescription.plan as WorkoutProgramSnapshot)
    : null;
  // A recovered session renders its OWN immutable content, never a guessed
  // instance of the currently active program.
  const [recoveredSessionPlan, setRecoveredSessionPlan] = useState<WorkoutProgramSnapshot | null>(null);
  // Latch for the TREINO hub (`TreinoScreen`), docs/23 §8 pattern: once
  // persistent+materialized, it must never render with a null `plan` just
  // because `prescription` transiently isn't SUCCESS (e.g. the brief window
  // before the very first resolution) — the last real plan survives that
  // window instead of unmounting the screen's content.
  const treinoHubPlanRef = useRef<WorkoutProgramSnapshot | null>(null);
  if (activeProgram) treinoHubPlanRef.current = activeProgram;
  const treinoHubPlan = treinoHubPlanRef.current;
  const schedule = useWorkoutSchedule(activeProgram);
  const execution = useWorkoutExecution(activeProgram, schedule.config?.timezone, schedule.config?.scheduleMode);
  const [manualSubstitutionContextState, setManualSubstitutionContextState] = useState<{
    status: ManualSubstitutionContextStatus;
    context: ManualSubstitutionUserContext | null;
  }>({ status: 'loading', context: null });
  const [manualSubstitutionContextRetry, setManualSubstitutionContextRetry] = useState(0);
  const retryManualSubstitutionContext = useCallback(() => {
    setManualSubstitutionContextState({ status: 'loading', context: null });
    setManualSubstitutionContextRetry((current) => current + 1);
  }, []);
  useEffect(() => {
    if (!user || !activeProgram) {
      setManualSubstitutionContextState({ status: 'loading', context: null });
      return;
    }
    let cancelled = false;
    setManualSubstitutionContextState({ status: 'loading', context: null });
    loadManualSubstitutionUserContext(user.uid, activeProgram.environment, activeProgram.templateSourceVersion)
      .then((context) => {
        if (!cancelled) setManualSubstitutionContextState(
          context ? { status: 'ready', context } : { status: 'error', context: null },
        );
      })
      .catch(() => {
        if (!cancelled) setManualSubstitutionContextState({ status: 'error', context: null });
      });
    return () => { cancelled = true; };
  }, [user, activeProgram, manualSubstitutionContextRetry]);
  // Workout Recovery / Resume após process death — proactive, uid-scoped
  // bootstrap check for `workoutExecutionState/current`, independent of the
  // user ever tapping "Iniciar treino" (docs §4/§13).
  const recovery = useWorkoutSessionRecovery(user?.uid ?? null);
  const orphanRecoveryInProgressRef = useRef(false);
  const [recoveryAction, setRecoveryAction] = useState<'idle' | 'resuming' | 'finishing' | 'discarding'>('idle');
  const recoveryFinishInFlightRef = useRef(false);
  const [recoveryFinishError, setRecoveryFinishError] = useState(false);
  const [recoveryDiscardError, setRecoveryDiscardError] = useState(false);
  // Fase 5 — single canonical evolution view-model/actions for the whole
  // app (docs product §144/§146); reconciles once per AppShell mount.
  const evolution = useWorkoutEvolution(activeProgram?.programInstanceId ?? null);
  // Home's "esta semana"/"sua frequência" sections — same authoritative
  // trainingDays/activeRecoveryDays/timezone the Schedule Engine itself
  // resolved (`schedule.config`), never a second computation of them.
  const activatedAtLocalDate = (() => {
    const authoritativeActivatedAt = activeProgram?.programInstanceActivatedAt ?? activeProgram?.activatedAt;
    return authoritativeActivatedAt
      ? localDateInTimezone(authoritativeActivatedAt.toDate(), schedule.config?.timezone ?? deviceTimezone())
      : null;
  })();
  const activitySnapshot = useWorkoutActivitySnapshot({
    timezone: schedule.config?.timezone ?? deviceTimezone(),
    scheduleMode: schedule.config?.scheduleMode ?? activeProgram?.scheduleMode ?? 'fixed',
    prescribedTrainingFrequency: activeProgram?.prescribedTrainingFrequency ?? activeProgram?.prescribedStructuredDays,
    trainingDays: schedule.config?.trainingDays ?? [],
    activeRecoveryDays: schedule.config?.activeRecoveryDays ?? [],
    activatedAtLocalDate,
  });
  // "Sua frequência" — independently paginated (30-day blocks), same
  // canonical `workoutExecutions` completion source, own bounded/cached read.
  const frequencyWindow = useFrequencyWindow(schedule.config?.timezone ?? deviceTimezone());
  // Home Screen Widgets (Phase 2) — reuses the exact same resolved schedule
  // inputs as `activitySnapshot` above, but owns its own bounded completion
  // read (see `useWidgetSnapshotSync`'s doc comment for why `activitySnapshot`/
  // `frequencyWindow`'s already-loaded state isn't sufficient for streak).
  const widgetSnapshotSync = useWidgetSnapshotSync({
    timezone: schedule.config?.timezone ?? deviceTimezone(),
    sex,
    hasActiveProgram: activeProgram !== null,
    scheduleMode: schedule.config?.scheduleMode ?? activeProgram?.scheduleMode ?? 'fixed',
    prescribedTrainingFrequency: activeProgram?.prescribedTrainingFrequency ?? activeProgram?.prescribedStructuredDays,
    trainingDays: schedule.config?.trainingDays ?? [],
    activeRecoveryDays: schedule.config?.activeRecoveryDays ?? [],
    activatedAtLocalDate,
    sessions: activeProgram?.sessions ?? [],
    scheduleResolution: schedule.matchesActiveProgram ? schedule.resolution : null,
    programIdentity: activeProgram?.programInstanceId ?? activeProgram?.programId ?? null,
  });
  // Home-only streak read — deliberately separate from `widgetSnapshotSync`
  // above; reuses the same resolved schedule inputs but owns its own bounded
  // Firestore read (see `useHomeStreak`'s doc comment for why it can't reuse
  // `widgetSnapshotSync`'s already-loaded streak state).
  const { streak: homeStreak, reload: reloadHomeStreak } = useHomeStreak({
    timezone: schedule.config?.timezone ?? deviceTimezone(),
    hasActiveProgram: activeProgram !== null,
    scheduleMode: schedule.config?.scheduleMode ?? activeProgram?.scheduleMode ?? 'fixed',
    prescribedTrainingFrequency: activeProgram?.prescribedTrainingFrequency ?? activeProgram?.prescribedStructuredDays,
    trainingDays: schedule.config?.trainingDays ?? [],
    activeRecoveryDays: schedule.config?.activeRecoveryDays ?? [],
  });
  // Streak-flame milestone celebration (visual only — see
  // `src/home/streakFlameTiers.ts`). `streakAfterCompletionRef` holds the
  // authoritative streak read by THIS completion's projection sync, and is
  // the only thing allowed to start a celebration: a value merely rehydrated
  // on app open or re-rendered from state can never reach it, which is what
  // keeps "reopened the app at 30 days" silent.
  const streakAfterCompletionRef = useRef<DailyActivityStreak | null>(null);
  // Holds the ~250ms delay between durable completion and the celebration, so
  // it can never fire into an unmounted tree or survive an account switch.
  const streakCelebrationTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [streakCelebration, setStreakCelebration] = useState<{
    celebration: StreakMilestoneCelebration;
  } | null>(null);
  // An account switch must never carry one user's pending milestone (or an
  // on-screen celebration) into another's session. The persisted claim is
  // already uid-scoped; this clears the in-memory half.
  useEffect(() => {
    streakAfterCompletionRef.current = null;
    setStreakCelebration(null);
    return () => {
      if (streakCelebrationTimerRef.current) {
        clearTimeout(streakCelebrationTimerRef.current);
        streakCelebrationTimerRef.current = null;
      }
    };
  }, [user?.uid]);
  // Daily activity streak — consecutive days with a workout OR a food entry.
  // Drives the flame, the "Sequência" number and the ticker. Deliberately a
  // SEPARATE read from `useHomeStreak` above (obligations/weeks), which still
  // feeds adherence and the schedule surfaces and must not change semantics.
  // Canonical timezone: the schedule's persisted zone, with the same device
  // fallback every other Home read already uses — stable across travel.
  const { streak: dailyStreak, reload: reloadDailyStreak } = useDailyActivityStreak({
    timezone: schedule.config?.timezone ?? deviceTimezone(),
  });
  // __DEV__-only Home evolution preview (EvolutionDebugPanel) — stays `null`
  // forever in any build where the panel itself never mounts, so this has
  // zero effect outside local development.
  const [evolutionDebugPreset, setEvolutionDebugPreset] = useState<EvolutionDebugPreset | null>(null);
  // __DEV__-only: forces the Home flame to a given day count for visual
  // inspection. Never written outside the debug panel, never persisted, and
  // never consulted by the celebration path — purely a render override.
  const [streakFlamePreviewDays, setStreakFlamePreviewDays] = useState<number | null>(null);
  // __DEV__-only: mounts the real transformation screen with synthetic data,
  // deliberately BYPASSING `claimStreakMilestoneCelebration` so the six buttons
  // stay repeatable and never touch the real per-milestone claim.
  const triggerStreakEvolveDebug = useCallback((milestone: number) => {
    const celebration = resolveStreakMilestoneCelebration({
      current: milestone, complete: true, alreadyCelebrated: [],
    });
    if (celebration) setStreakCelebration({ celebration });
  }, []);
  const homeEvolutionViewModel = evolutionDebugPreset?.viewModel ?? evolution.viewModel;
  const homeStreakForDisplay = evolutionDebugPreset?.streak ?? homeStreak;
  // __DEV__ flame preview overrides the real value without touching Firestore.
  const dailyStreakForDisplay = streakFlamePreviewDays === null
    ? dailyStreak
    : { current: streakFlamePreviewDays, complete: true };
  const { pendingIntent, consumeIntent } = useDeepLinkIntent();
  const [nutritionNavigationRequest, setNutritionNavigationRequest] = useState<{
    destination: 'plan' | 'diary' | 'weekly' | 'register';
    nonce: number;
  } | null>(null);
  const {
    status: restStatus,
    rest: activeRest,
    beginWorkoutSession,
    endWorkoutSession,
  } = useRestSession();
  const [activeSessionIndex, setActiveSessionIndex] = useState(0);
  const [workoutInProgress, setWorkoutInProgress] = useState(false);
  const [workoutExecutionVisible, setWorkoutExecutionVisible] = useState(false);

  const beginPersistedWorkoutSession = (
    started: PersistedWorkoutExecution,
    sessionIndex: number,
    sessionPlan: WorkoutProgramSnapshot | null = activeProgram,
  ) => {
    if (!sessionPlan) return;
    const effectiveExerciseIds = new Map(
      started.exercises.map((exercise) => [exercise.exerciseIndex, exercise.exerciseId]),
    );
    const materializedExercises = workoutExercisesFromPlan(
      sessionPlan,
      i18n.language,
      sessionIndex,
      effectiveExerciseIds,
    );
    const tLoose = t as unknown as LooseTranslate;
    const session = sessionPlan.sessions[sessionIndex];
    const workoutName = session
      ? resolveSessionDisplayName(tLoose, session.name, session.type, session.displayName)
      : '';
    beginWorkoutSession({
      executionId: started.executionId,
      startedAt: started.startedAt.toMillis(),
      workoutName,
      exercises: started.exercises.map((exercise) => ({
        exerciseName: materializedExercises[exercise.exerciseIndex]?.name ?? exercise.exerciseId,
        settledSets: (() => {
          const firstPendingSet = exercise.sets.findIndex((set) => set.status === 'PENDING');
          return firstPendingSet === -1 ? exercise.sets.length : firstPendingSet;
        })(),
        totalSets: exercise.sets.length,
      })),
    });
  };
  // Visual-only optimistic entry state. The real WorkoutScreen is never
  // mounted from this flag; it merely owns the actionless preparing surface
  // while execution.start() acquires the durable Firestore mutex.
  const [workoutStartPending, setWorkoutStartPending] = useState(false);
  const [workoutStartAttempt, setWorkoutStartAttempt] = useState<{
    id: number;
    requestedAtMs: number;
    sessionIndex: number;
  } | null>(null);
  const workoutStartAttemptSequenceRef = useRef(0);
  const clearWorkoutStartAttempt = useCallback(() => setWorkoutStartAttempt(null), []);
  // React state does not update synchronously. This ref is the same-tick
  // re-entrancy guard that makes a double confirm a no-op before the first
  // `workoutStartPending` render has committed.
  const workoutStartInFlightRef = useRef(false);
  const lastWorkoutStartKindRef = useRef<'normal' | 'advanced'>('normal');
  const [startWorkoutError, setStartWorkoutError] = useState<WorkoutExecutionStartError | null>(null);
  /**
   * Session to start, when it must NOT be re-read from the rotation pointer.
   *
   * Recovering a missed session consumes it off the rotation immediately (the
   * selection rule), so `schedule.resolution.sessionIndex` already points at
   * the NEXT one. Without this the user would answer "refazer o A" and start
   * B. Cleared whenever the start flow leaves, so it can never leak into an
   * ordinary start.
   */
  const [startSessionOverride, setStartSessionOverride] = useState<number | null>(null);
  const [resolvingPendingExecution, setResolvingPendingExecution] = useState(false);
  // The visual completion screen renders as soon as its last set is done,
  // before the durable Execution -> Schedule -> Lifecycle chain necessarily
  // finishes. Keep that chain available to the Done CTA so Profile can never
  // open with the previous IN_PROGRESS evaluation still cached.
  const workoutCompletionRef = useRef<Promise<WorkoutCompletionResult> | null>(null);
  const workoutFinalizationInputRef = useRef<{
    actualCardioDurationSeconds?: number;
    mode: WorkoutFinalizationMode;
  }>({ mode: 'NORMAL' });
  const workoutFinalizationProgressAttemptRef = useRef<WorkoutFinalizationProgressAttempt | null>(null);
  const appShellMountedRef = useRef(true);
  const [workoutFinalizationProgress, setWorkoutFinalizationProgress] =
    useState<WorkoutFinalizationProgressStage>('WAITING');
  const workoutCompletionFollowUpRef = useRef<Promise<unknown> | null>(null);
  const workoutHomeSyncRef = useRef<Promise<unknown> | null>(null);
  // True from the instant `onSessionCompleted` fires until the durable
  // atomic finalizer settles (lifecycle remains a later follow-up) — drives
  // the "Finalizando treino..." state so the
  // success screen never lets the user believe (or navigate away on) an
  // unconfirmed completion (docs — Cardio Finisher Completion Recovery
  // hardening). Deliberately separate from `workoutCompletionRef` (a plain
  // ref, not observable by React) even though they're set/cleared together.
  const [finishingSession, setFinishingSession] = useState(false);
  const [workoutCompletionResult, setWorkoutCompletionResult] = useState<WorkoutCompletionResult | null>(null);
  // Deliberately NOT cleared when a new attempt starts (only when its outcome
  // is known) — while `finishingSession` is true, a still-set category from
  // the previous attempt is exactly what tells the UI "this is a retry, not
  // the first try" without any extra plumbing.
  const [workoutCompletionFailureCategory, setWorkoutCompletionFailureCategory] =
    useState<WorkoutFinalizationErrorCategory | null>(null);
  const [durableCompletionReachedAtMs, setDurableCompletionReachedAtMs] = useState<number | null>(null);

  const advanceWorkoutFinalizationProgress = useCallback((stage: WorkoutFinalizationProgressStage) => {
    setWorkoutFinalizationProgress((current) => furthestWorkoutFinalizationStage(current, stage));
  }, []);

  useEffect(() => {
    appShellMountedRef.current = true;
    return () => {
      appShellMountedRef.current = false;
      workoutFinalizationProgressAttemptRef.current?.dispose();
      workoutFinalizationProgressAttemptRef.current = null;
    };
  }, []);
  // Re-entrancy guard for `finishWorkoutSession` — the composer's "Back to
  // home" CTA is already disabled while `finishingSession`/awaiting, but this closes the
  // same-tick gap between a tap and that state committing.
  const finishSessionInFlightRef = useRef(false);
  const { isPremium } = useSubscription();
  const paywallPremiumReturnState = useRef(INITIAL_PAYWALL_PREMIUM_RETURN_STATE);
  // Single centralized prewarm schedule (docs/23_navegacao_e_lifecycle.md
  // §8/§14) — PREWARM_ROUTE_IDS in src/lib/prewarmRoutes.ts is the only
  // place route order/membership is declared; nothing here chains
  // `usePrewarm` calls by hand anymore.
  const prewarmed = usePrewarmQueue();
  const [showAssessment, setShowAssessment] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [showSecurity, setShowSecurity] = useState(false);
  const [showNotificationSettings, setShowNotificationSettings] = useState(false);
  const [showConnectedApps, setShowConnectedApps] = useState(false);
  const [showHealthIntegration, setShowHealthIntegration] = useState(false);
  const [showAccountSettings, setShowAccountSettings] = useState(false);
  const [showChangePassword, setShowChangePassword] = useState(false);
  const [showDeleteAccount, setShowDeleteAccount] = useState(false);
  const [showEditProfile, setShowEditProfile] = useState(false);
  const [showMyPlan, setShowMyPlan] = useState(false);
  const [showSubscriptionCenter, setShowSubscriptionCenter] = useState(false);
  // Single state machine for the whole "iniciar treino" flow — the Missed
  // Session decision (when a decision is pending) and the Start
  // confirmation are two steps of ONE flow, never two independently-toggled
  // booleans. That construction makes MissedSessionDecisionModal and
  // StartWorkoutConfirmation structurally unable to both be `visible` at
  // once (previously possible: `showWorkoutConfirmation` had no relation to
  // the Schedule Engine's resolution status, so a tap on the Workout tab
  // while a miss decision was showing could mount a second native `Modal`
  // on top of it — a documented cause of a stuck/unresponsive overlay).
  const [startWorkoutFlow, setStartWorkoutFlow] = useState<'idle' | 'missedDecision' | 'missedResolved' | 'confirmation'>('idle');
  /**
   * The committed outcome of a missed-session decision, captured so AJ can
   * state what changed. Purely for presentation: the decision is already
   * resolved and the Schedule Engine's own `SESSION_READY.sessionIndex` is
   * the only source for which session is now today's.
   */
  const [missedResolved, setMissedResolved] = useState<{ decision: MissDecision; sessionIndex: number } | null>(null);
  const [showAdvanceWorkoutConfirmation, setShowAdvanceWorkoutConfirmation] = useState(false);
  const [agendaEditorOpen, setAgendaEditorOpen] = useState(false);
  /**
   * Program swap (changing how many days a week the user trains).
   *
   * `running` shows the existing "Montando plano" screen retitled "Trocando
   * treino" while the real ADAPT runs; `newPlan` fills in only when ADAPT has
   * actually activated and persisted the new program. `preview` then shows the
   * complete new plan. The preview is only ever reachable with a `newPlan` in
   * hand, so it can never render the superseded one.
   *
   * Non-null is folded into `overlayOpen` below: the swap owns the screen end
   * to end, so the TabBar must be inert and the unprompted AJ moments must stay
   * quiet for exactly as long as any other full-screen overlay there.
   */
  const [workoutSwap, setWorkoutSwap] = useState<
    | { phase: 'running'; request: { scheduleMode: ScheduleMode; trainingDays: Weekday[]; days: number }; previousPlan: WorkoutProgramSnapshot; newPlan: WorkoutProgramSnapshot | null }
    | { phase: 'preview'; previousPlan: WorkoutProgramSnapshot; newPlan: WorkoutProgramSnapshot }
    | null
  >(null);
  const [missedDecisionPending, setMissedDecisionPending] = useState<MissDecision | null>(null);
  const [missedDecisionError, setMissedDecisionError] = useState(false);
  const [missedDecisionContext, setMissedDecisionContext] = useState<MissedSessionDecisionIdentity | null>(null);
  const missDecisionTapInFlightRef = useRef(false);
  const [showEvolutionUnlock, setShowEvolutionUnlock] = useState(false);
  // Fase 5 (Home redesign) — celebration + new-plan reveal flow. A frozen
  // snapshot of the plan pair at the moment `evolution.start()` was invoked:
  // once it resolves, `prescription.plan` is already the new plan and
  // `evolution.pendingPlan` is cleared, so neither of those live values can
  // drive this UI — only this captured state can.
  const [evolutionCelebration, setEvolutionCelebration] = useState<{
    type: PendingEvolutionType;
    cycleNumber: number;
    levelLabel: string;
    currentPlan: FinalWorkoutPlan;
    newPlan: FinalWorkoutPlan;
    exerciseReplacements: PrescriptionDiffSummary['exerciseReplacements'];
    swapCount: number;
    phase: 'celebrating' | 'reveal';
  } | null>(null);
  // Stable identity (matches this file's existing convention, e.g.
  // `clearWorkoutStartAttempt` above) — not required for correctness once
  // `EvolutionCelebration` stops depending on `onDone`'s identity, but keeps
  // this call site consistent with the rest of the file.
  const handleEvolutionCelebrationDone = useCallback(() => {
    setEvolutionCelebration((current) => current ? { ...current, phase: 'reveal' } : null);
  }, []);
  // Home cycle-ring "evolution reached" celebration (visual only — see
  // `useEvoRingCelebration`'s doc comment). `ringCelebrationRequest` bumping
  // is what `CycleProgressBlock` watches to play it; the full-screen
  // celebration/reveal flow above is deliberately NOT started until the ring
  // animation finishes (`handleRingCelebrationFinished`), so the two never
  // play at once.
  const [ringCelebrationRequest, setRingCelebrationRequest] = useState<{ token: number } | null>(null);
  const onRingCelebrationFinishedRef = useRef<(() => void) | null>(null);
  const handleRingCelebrationFinished = useCallback(() => {
    onRingCelebrationFinishedRef.current?.();
    onRingCelebrationFinishedRef.current = null;
  }, []);
  // __DEV__-only trigger (EvolutionDebugPanel) for the celebration/reveal
  // overlay above — reuses the real current plan as a stand-in `newPlan`
  // (no real evolution activated, so there is no real diff) purely to
  // preview the animation/layout without needing a real pending evolution.
  const triggerEvolutionCelebrationDebug = useCallback((phase: 'celebrating' | 'reveal') => {
    if (prescription.status !== 'SUCCESS') return;
    setEvolutionCelebration({
      type: 'CYCLE_EVOLUTION',
      cycleNumber: 2,
      levelLabel: t('evolution:level.INTERMEDIATE'),
      currentPlan: prescription.plan,
      newPlan: prescription.plan,
      exerciseReplacements: [],
      swapCount: 0,
      phase,
    });
  }, [prescription, t]);
  // __DEV__-only trigger for the ring celebration alone — same path a real
  // activation uses (`setTab('home')` + `ringCelebrationRequest`), except
  // what runs when it finishes is the debug full-screen trigger above
  // instead of a real captured plan pair.
  const triggerRingCelebrationDebug = useCallback(() => {
    setTab('home');
    onRingCelebrationFinishedRef.current = () => triggerEvolutionCelebrationDebug('celebrating');
    setRingCelebrationRequest({ token: Date.now() });
  }, [triggerEvolutionCelebrationDebug, setTab]);
  const [supportRoute, setSupportRoute] = useState<SupportRoute | null>(null);
  // Realtime, Firestore-backed unread count for the Home support icon's
  // badge (see useUnreadSupportCasesCount) — no locally tracked counter.
  const unreadSupportCases = useUnreadSupportCasesCount(user?.uid);
  const [homePresentationSnapshot, setHomePresentationSnapshot] = useState<HomePresentationSnapshot | null>(null);
  const [snapshotVisualReady, setSnapshotVisualReady] = useState(false);
  const snapshotFrameRef = useRef<number | null>(null);
  const snapshotLayoutRef = useRef(false);
  const snapshotOverlayMarkRef = useRef(false);
  const authoritativeReadyMarkRef = useRef(false);
  useEffect(() => {
    const uid = user?.uid;
    if (!uid) return;
    let cancelled = false;
    recordPerfMark('home_snapshot_read_start');
    void readHomePresentationSnapshot(uid).then((snapshot) => {
      if (cancelled) return;
      if (!snapshot || !projectCachedFrequency(snapshot, new Date())) {
        recordPerfMark('home_snapshot_miss');
        return;
      }
      recordPerfMark('home_snapshot_hit');
      setHomePresentationSnapshot(snapshot);
      recordPerfMark('home_snapshot_applied');
    });
    return () => {
      cancelled = true;
      if (snapshotFrameRef.current !== null) cancelAnimationFrame(snapshotFrameRef.current);
    };
  }, [user?.uid]);
  const homeInitialReadiness = deriveHomeInitialReadiness({
    prescriptionLoading,
    generatingWorkout,
    prescriptionStatus: prescription.status,
    scheduleLoading: isWorkoutScheduleLoading(schedule),
    scheduleStatus: schedule.resolution.status,
    scheduleRefreshFailed: schedule.refreshError !== null,
    evolutionKind: evolution.viewModel.kind,
    evolutionNoticeUnavailable: evolution.viewModel.kind === 'SUMMARY_READY'
      && Boolean(evolution.viewModel.noticeUnavailable),
    activityStatus: activitySnapshot.initialStatus,
    weekOverviewAvailable: activitySnapshot.week !== null,
    frequencyStatus: frequencyWindow.initialStatus,
    frequencyWindowAvailable: frequencyWindow.viewModel !== null,
    frequencyLoading: frequencyWindow.loading,
    supportInboxStatus: unreadSupportCases.initialStatus,
  });
  const {
    homeInitialDataSettled,
    homeInitialVisualReady,
    onInitialLayoutCommitted,
  } = useHomeInitialVisualReady(homeInitialReadiness.allRequiredDataSettled);
  const snapshotToday = homePresentationSnapshot
    ? localDateInTimezone(new Date(), homePresentationSnapshot.sections.frequency.timezone) : null;
  const cachedFrequency = useMemo(() => homePresentationSnapshot && homePresentationSnapshot.uid === user?.uid
    ? projectCachedFrequency(homePresentationSnapshot, new Date()) : null,
  // snapshotToday invalidates this existing presentation projection at midnight.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  [homePresentationSnapshot, user?.uid, snapshotToday]);
  const snapshotPathAvailable = Boolean(cachedFrequency && !homeInitialVisualReady);
  const onSnapshotLayoutCommitted = useCallback(() => {
    if (!snapshotPathAvailable || snapshotLayoutRef.current || snapshotVisualReady) return;
    snapshotLayoutRef.current = true;
    recordPerfMark('home_snapshot_layout_committed');
    snapshotFrameRef.current = requestAnimationFrame(() => {
      snapshotFrameRef.current = null;
      recordPerfMark('home_snapshot_visual_ready');
      setSnapshotVisualReady(true);
    });
  }, [snapshotPathAvailable, snapshotVisualReady]);
  const homeVisible = homeInitialVisualReady || snapshotVisualReady;
  // Deliberately NOT the same as `homeVisible`. `homeVisible` ORs in the
  // cached-snapshot fast path — legitimate for making the Home content tree
  // interactive/accessible quickly, but a stale/partial snapshot still
  // shows visible "still updating" copy (today's card, frequency) until the
  // authoritative read lands. The root splash (see App.tsx/WordmarkSplash)
  // must wait for that authoritative terminal state — success, empty, or a
  // handled error, never a mid-refresh snapshot — so it never uncovers a
  // Home that is about to visibly change under the user.
  const homeInitialRevealReady = homeInitialVisualReady;
  // Reports readiness up to the single root splash — never from the
  // snapshot-satisfied `homeVisible` alone. `onHomeReady` is optional and a
  // no-op once the process's cold start is already done (see App.tsx); the
  // caller-side latch is what makes repeat calls (e.g. after a later
  // logout/login) harmless.
  useEffect(() => {
    if (homeInitialRevealReady) onHomeReady?.();
  }, [homeInitialRevealReady, onHomeReady]);
  useEffect(() => {
    if (snapshotVisualReady && !homeInitialVisualReady && !snapshotOverlayMarkRef.current) {
      snapshotOverlayMarkRef.current = true;
      recordPerfMark('home_snapshot_overlay_hidden');
    }
  }, [snapshotVisualReady, homeInitialVisualReady]);
  const authoritativeHomeValid = canWriteHomePresentationSnapshot({
    uid: user?.uid ?? null,
    programInstanceId: activeProgram?.programInstanceId ?? null,
    timezone: schedule.config?.timezone ?? null,
    readiness: homeInitialReadiness,
    activityLoading: activitySnapshot.loading,
    frequencyLoading: frequencyWindow.loading,
    frequency: frequencyWindow.viewModel,
  });
  const snapshotPresentationActive = shouldUseSnapshotPlaceholders({
    snapshotAvailable: Boolean(cachedFrequency),
    authoritativeNow: authoritativeHomeValid,
    authoritativeReachedOnce: authoritativeReadyMarkRef.current,
  });
  const frequencyPresentation = chooseHomeFrequencyPresentation({
    current: frequencyWindow.viewModel,
    currentReadSucceeded: frequencyWindow.initialStatus === 'SUCCESS',
    cached: cachedFrequency,
  });
  useEffect(() => {
    if (homeInitialReadiness.allRequiredDataSettled) recordPerfMark('home_authoritative_data_settled');
  }, [homeInitialReadiness.allRequiredDataSettled]);
  useEffect(() => {
    if (homeInitialVisualReady && authoritativeHomeValid && !authoritativeReadyMarkRef.current) {
      authoritativeReadyMarkRef.current = true;
      recordPerfMark('home_authoritative_ready');
    }
  }, [homeInitialVisualReady, authoritativeHomeValid]);
  useEffect(() => {
    if (!user?.uid || !homeInitialVisualReady || !authoritativeHomeValid ||
        !frequencyWindow.viewModel || !schedule.config?.timezone) return;
    void writeHomePresentationSnapshot({
      uid: user.uid,
      timezone: schedule.config.timezone,
      frequency: frequencyWindow.viewModel,
    });
  }, [user?.uid, homeInitialVisualReady, authoritativeHomeValid, frequencyWindow.viewModel, schedule.config?.timezone]);
  useEffect(() => {
    setForegroundSupportCaseId(supportRoute?.name === 'case' ? supportRoute.caseId : null);
    return () => setForegroundSupportCaseId(null);
  }, [supportRoute]);
  // HelpArticleScreen/SupportFormScreen are persistent+materialized but
  // can't be prewarmed with no real data (docs/23_navegacao_e_lifecycle.md
  // §14, "Suporte") — they need a valid `article`/`type` prop even while
  // `inactive`, so the last one the user actually opened is latched here
  // instead of read straight off `supportRoute` (which goes back to 'help'
  // or null the moment the user navigates away).
  const [lastArticle, setLastArticle] = useState<HelpArticle | null>(null);
  const [lastFormRoute, setLastFormRoute] = useState<{
    type: SupportTicketType;
    subject?: string;
  }>({ type: 'SUPPORT' });
  const canChangePassword = linkedProviders.includes(PASSWORD_PROVIDER_ID);
  // Workout Recovery has precedence over every other start-workout surface
  // (docs §14) — while it's open, `requestStartWorkout` bails out to it
  // instead of ever reaching the Missed Session decision, and `overlayOpen`
  // keeps every other modal (evolution unlock, on-demand paywall, etc.) from
  // opening on top of it.
  const recoveryModalOpen = recovery.state.status === 'pending' || recovery.state.status === 'inconsistent' || recovery.state.status === 'legacy_multiple';
  // The one-day "adiantar treino" exception, pilot-gated.
  //
  // ENROLLED: retired. Any session may be started on any day, so there is no
  // special advance target left to offer — `null` keeps every consumer's
  // "advance not available" branch, which is then the only reachable one.
  //
  // NOT ENROLLED: the published computation, unchanged. A legacy account's
  // resolver still produces the REST_DAY/SESSION_READY shapes this reads, and
  // removing it would silently take the feature away from everyone.
  const advanceToday = schedule.config ? localDateInTimezone(new Date(), schedule.config.timezone) : null;
  const advanceTarget = useMemo(() => !schedule.pilotEnrolled && activeProgram && schedule.config
    ? advancedWorkoutTarget({
        scheduleMode: schedule.config?.scheduleMode ?? activeProgram.scheduleMode ?? 'fixed',
        resolution: schedule.resolution,
        todayLocalDate: advanceToday!,
        sessionCount: activeProgram.sessions.length,
        hasIncompatibleExecution: workoutInProgress
          || workoutStartPending
          || execution.starting
          || recovery.state.status !== 'none',
      })
    : null, [schedule.pilotEnrolled, activeProgram, schedule.config, schedule.resolution, advanceToday,
      workoutInProgress, workoutStartPending, execution.starting, recovery.state.status]);
  const overlayOpen =
    showAssessment ||
    showSettings ||
    showSecurity ||
    showNotificationSettings ||
    showConnectedApps ||
    showHealthIntegration ||
    showAccountSettings ||
    showChangePassword ||
    showEditProfile ||
    showMyPlan ||
    workoutSwap !== null ||
    showSubscriptionCenter ||
    showDeleteAccount ||
    showPremium ||
    startWorkoutFlow !== 'idle' ||
    showAdvanceWorkoutConfirmation ||
    !!startWorkoutError ||
    !!supportRoute ||
    recoveryModalOpen;
  /**
   * "Home is the surface the user is actually looking at, and nothing else
   * owns the screen" — the single gate for AJ's paused-cycle moment, the one
   * AJ moment that appears without the user tapping anything (the missed
   * decision and session recovery keep their original triggers untouched).
   *
   * `overlayOpen` already folds in the whole start-workout flow (missed
   * decision + confirmation), session recovery, support and every settings
   * sheet; the remaining terms are the full-screen surfaces that are
   * deliberately NOT part of `overlayOpen` (it drives the TabBar's inertness,
   * not "a Modal is up"), plus the live-workout and still-booting cases.
   * HomeScreen cannot see any of this, so the decision belongs here.
   */
  const ajMomentsAllowed = tab === 'home'
    && homeInitialVisualReady
    && !snapshotPresentationActive
    && !overlayOpen
    && !workoutInProgress
    && !workoutExecutionVisible
    && !workoutStartPending
    && !execution.starting
    && !showEvolutionUnlock
    && evolutionCelebration === null
    && ringCelebrationRequest === null
    && !pendingHealthIntegrationConfirmation.visible;
  useEffect(() => {
    if (showAdvanceWorkoutConfirmation && !advanceTarget) setShowAdvanceWorkoutConfirmation(false);
  }, [advanceTarget, showAdvanceWorkoutConfirmation]);
  useEffect(() => {
    if (!canChangePassword) setShowChangePassword(false);
  }, [canChangePassword]);

  // Explain a persisted AUTO activation at the next safe app surface. Never
  // interrupt a live workout, a confirmation, or another overlay —
  // `overlayOpen` already covers the whole start-workout flow (miss
  // decision + confirmation), so a single check here is enough to keep this
  // Modal from ever coexisting with either of those.
  useEffect(() => {
    if (
      evolution.viewModel.kind === 'AUTO_ACTIVATION_NOTICE'
      && homeInitialVisualReady
      && tab !== 'workout'
      && !overlayOpen
    ) {
      // Hydrate the ProgramInstance that the persisted event says is active,
      // but only after leaving the live Workout surface.
      void reloadPrescription();
      setShowEvolutionUnlock(true);
    }
  }, [evolution.viewModel.kind, homeInitialVisualReady, overlayOpen, reloadPrescription, tab]);

  // The root Paywall is closed by resolvePremiumGate, but this on-demand
  // Paywall is an AppShell overlay. Close that overlay only after the same
  // RevenueCat-backed source of truth has actually transitioned false -> true
  // while it is open. Clearing showPremium reveals the already-mounted screen
  // underneath; no route reconstruction or fixed destination is involved.
  useEffect(() => {
    const transition = resolvePaywallPremiumReturn(paywallPremiumReturnState.current, {
      visible: showPremium,
      isPremium,
    });
    paywallPremiumReturnState.current = transition.state;
    if (transition.shouldClose) setShowPremium(false);
  }, [isPremium, setShowPremium, showPremium]);

  // Single real entry point into starting/resuming a workout (docs
  // §Bloqueio real) — TabBar, Home's card, the deep-link intent effect and
  // WorkoutRestHeaderStatus all funnel through this instead of setting
  // `startWorkoutFlow` directly, so there is exactly one place that decides
  // whether the flow opens on MISSED_SESSION_DECISION_REQUIRED first. The
  // Schedule Engine resolution — not this function — is still what actually
  // gates `execution.start` inside `startWorkout` below; this only decides
  // which overlay step to show first.
  const requestStartWorkout = useCallback(() => {
    if (workoutStartInFlightRef.current || workoutStartPending) return;
    if (workoutInProgress) {
      setWorkoutExecutionVisible(true);
      setTab('workout');
      return;
    }
    // Workout Recovery precedence (docs §14): a pending/inconsistent
    // recovery pointer must be resolved (Continuar/Descartar) before any
    // other start-workout decision — including Missed Session — is ever
    // shown. The recovery modal is already rendered independent of this
    // function (proactively, at bootstrap); this just stops a tap from
    // opening a second, contradictory overlay on top of it.
    if (recoveryModalOpen) return;
    // Decision 2.b, pilot-gated. For an ENROLLED account nothing is ever
    // owed, so no decision may stand between the user and training — and the
    // resolver cannot report a missed session, which makes this branch dead
    // for them anyway. For every OTHER account the diversion must stay: it is
    // the only entry point into the decision modal, so dropping it would
    // leave a real pending miss with no way to be resolved.
    if (schedule.resolution.status === 'MISSED_SESSION_DECISION_REQUIRED') {
      setMissedDecisionError(false);
      setMissedDecisionContext(missedDecisionIdentity(schedule.resolution));
      setStartWorkoutFlow('missedDecision');
      return;
    }
    // PILOT — the same Jotinha notice, reached from the same tap and driven by
    // the same `startWorkoutFlow` state, so there is exactly one modal and one
    // animation. The difference is that nothing is owed: `schedule.resolution`
    // is already SESSION_READY, so dismissing this lands straight on a normal
    // start rather than back into a block.
    if (schedule.missedNotice) {
      setMissedDecisionError(false);
      setStartWorkoutFlow('missedDecision');
      return;
    }
    setStartWorkoutFlow('confirmation');
  }, [workoutInProgress, workoutStartPending, recoveryModalOpen, schedule.resolution, schedule.missedNotice, setTab]);

  /** Separate intent for V1's one-day fixed-schedule exception. */
  const requestAdvanceWorkout = useCallback(() => {
    if (!advanceTarget || workoutStartInFlightRef.current || overlayOpen) return;
    setShowAdvanceWorkoutConfirmation(true);
  }, [advanceTarget, overlayOpen]);

  // TREINO Nav Bar tab now navigates to the hub screen instead of
  // immediately opening the start-workout confirmation (docs §Nova tela
  // TREINO) — starting a workout is still reached through the SAME single
  // entry point (`requestStartWorkout`), just from the hub's own CTA instead
  // of from the tab tap itself.
  useNavigationVisibilityPerf(overlayOpen || !homeInitialVisualReady, workoutExecutionVisible);

  const selectTab = useCallback((nextTab: TabId) => {
    if (NAV_PERF_BUILD) navigationPerf.handler(nextTab);
    if (nextTab === 'workout' && workoutInProgress) setWorkoutExecutionVisible(false);
    setTab(nextTab);
  }, [setTab, workoutInProgress]);

  /**
   * Manual sequence reposition (docs §Escolha manual de treino). The Schedule
   * Engine's own already-resolved `resolution` is the only source for "where
   * the rotation currently is" — never recomputed a second way here.
   */
  const requestReposition = useCallback(async (targetSessionIndex: number): Promise<RepositionOutcome> => {
    if (!user || !activeProgram || !schedule.config) return 'ERROR';
    // Keeping this guard: changing the rotation under a session that is being
    // recorded right now is the one case that was never about the calendar.
    if (workoutInProgress || workoutStartPending || execution.starting) return 'BLOCKED_IN_PROGRESS';
    if (!schedule.pilotEnrolled) {
      // LEGACY — the published grant-based cursor move, unchanged. The Rules
      // still accept it for every non-enrolled account.
      const expectedCurrentNextSessionIndex = effectiveNextSessionIndex(schedule.resolution);
      if (expectedCurrentNextSessionIndex === null) return 'ERROR';
      try {
        await repositionScheduleCursor({
          uid: user.uid,
          programId: activeProgram.programId,
          programInstanceId: activeProgram.programInstanceId,
          sessionCount: activeProgram.sessions.length,
          scheduleMode: schedule.config.scheduleMode ?? 'fixed',
          targetSessionIndex,
          todayLocalDate: localDateInTimezone(new Date(), schedule.config.timezone),
          expectedCurrentNextSessionIndex,
        });
        await schedule.reload();
        return 'OK';
      } catch (error) {
        const code = errorCode(error);
        const reason = errorReason(error);
        logWarn('workout_schedule', 'reposition_schedule_cursor_failed', {
          errorCode: code,
          errorReason: reason,
          errorClass: errorClass(error),
          targetSessionIndex,
          expectedCurrentNextSessionIndex,
          sessionCount: activeProgram.sessions.length,
          scheduleMode: schedule.config.scheduleMode ?? 'fixed',
          scheduledLocalDate: localDateInTimezone(new Date(), schedule.config.timezone),
          hasProgramInstanceId: Boolean(activeProgram.programInstanceId),
        });
        if (reason === 'reposition_target_already_completed_today') return 'ALREADY_COMPLETED_TODAY';
        if (reason === 'reposition_blocked_by_in_progress_execution') return 'BLOCKED_IN_PROGRESS';
        return 'ERROR';
      }
    }
    // NEW TRAINING MODEL — intentional selection.
    //
    // Replaces `repositionScheduleCursor`, which needed a server-issued grant
    // because it moved `cursorDate` (a completion-derived fact). Selection
    // moves only the SUGGESTION: picking B advances it to C immediately,
    // without concluding anything, and the Rules refuse any write that would
    // touch `cursorDate`/`lastCompletedAt`/`lastPerformedLocalDate`.
    //
    // Deliberately still allowed once today's workout is already credited:
    // the user may choose what they intend to train TOMORROW. Starting is
    // what the daily limit blocks, not choosing.
    const next = await schedule.selectSession(targetSessionIndex);
    if (next === null) {
      logWarn('workout_schedule', 'session_selection_rejected', {
        targetSessionIndex,
        sessionCount: activeProgram.sessions.length,
        workoutCreditedToday: schedule.workoutCreditedToday,
      });
      return 'ERROR';
    }
    // Same reason as the recovered-session case: selecting CONSUMES the
    // session off the rotation, so `schedule.resolution.sessionIndex` now
    // points at the NEXT one. The legacy cursor move had the opposite shape —
    // it made the chosen session BECOME today's — so the caller could start
    // without saying which. Here it must say, or "Fazer agora" on F opens the
    // confirmation for A.
    setStartSessionOverride(targetSessionIndex);
    return 'OK';
  }, [user, activeProgram, schedule, workoutInProgress, workoutStartPending, execution.starting]);

  /** Same N days -> other N days, or fixed <-> flexible with no frequency change (docs §Alteração de agenda). Never touches the program. */
  const handleSaveAgenda = useCallback(async (value: { scheduleMode: ScheduleMode; trainingDays: Weekday[] }): Promise<AgendaSaveOutcome> => {
    if (!user || !schedule.config) return 'ERROR';
    if (workoutInProgress || workoutStartPending || execution.starting) return 'ERROR';
    try {
      // Decision #5 precedent (resolving a pending miss never requires the
      // user to answer "recover or skip" first): switching modes while a
      // miss decision is pending must not leave it orphaned either — resolve
      // it as CONTINUE_SEQUENCE (preserves adherence, never SKIPPED) before
      // the mode that can no longer see it (`flexible`) takes over.
      // No pending miss can exist to orphan: changing modality is now just a
      // change of RECOMMENDED days, and recommendations owe nothing.
      await saveScheduleConfig(user.uid, {
        scheduleMode: value.scheduleMode,
        trainingDays: value.trainingDays,
        timezone: schedule.config.timezone,
      });
      await schedule.reload();
      return 'OK';
    } catch (error) {
      logWarn('workout_schedule', 'save_schedule_config_failed', { errorCode: errorCode(error), errorClass: errorClass(error) });
      return 'ERROR';
    }
  }, [user, schedule, workoutInProgress, workoutStartPending, execution.starting]);

  /**
   * The real ADAPT call, unchanged in substance from when it ran inline inside
   * `handleChangeFrequency` — same `idempotencyKey`, same `updatedFields`,
   * same `reason`, same post-success `reloadPrescription()`, same warn log. It
   * is only lifted out so the "Trocando treino" screen can be the thing that
   * awaits it and the new snapshot can be handed straight to the preview.
   *
   * Returns the Prescription Engine's own result vocabulary because that is
   * what `AnalyzingScreen` already presents. `adaptWorkoutProgram` collapses
   * every failure into `FAILED` + `reasonCodes` (it does not surface the
   * underlying prescription status), so there is no safety/answer outcome left
   * to preserve here: `INVALID_CONFIGURATION` is the honest mapping — generic
   * technical copy, and a retry that is harmless because ADAPT is idempotent
   * on the same key.
   */
  const runProgramSwap = useCallback(async (
    value: { scheduleMode: ScheduleMode; trainingDays: Weekday[]; days: number },
    previousPlan: WorkoutProgramSnapshot,
  ): Promise<PlanBuildTaskResult> => {
    if (!user) return { status: 'INVALID_CONFIGURATION', reasonCodes: ['NO_USER'] };
    try {
      const idempotencyKey = `agenda-frequency:${previousPlan.programInstanceId ?? previousPlan.programId}:${value.scheduleMode}:${value.days}:${[...value.trainingDays].sort().join('-')}`;
      const result = await adaptWorkoutProgram({
        uid: user.uid,
        updatedFields: { days: value.days, scheduleMode: value.scheduleMode, trainingDays: value.scheduleMode === 'fixed' ? value.trainingDays : null },
        reason: 'AVAILABILITY',
        idempotencyKey,
      });
      if (result.status !== 'SUCCESS') {
        logWarn('workout_lifecycle', 'adapt_workout_program_frequency_failed', {
          errorReason: result.reasonCodes[0],
        });
        return { status: 'INVALID_CONFIGURATION', reasonCodes: result.reasonCodes };
      }
      // ScheduleConfig is reconciled inside ADAPT before success returns.
      // Reload the prescription first; useWorkoutSchedule's program-scoped
      // effect then resolves the new instance, avoiding an eager reload that
      // still closes over the superseded program.
      await reloadPrescription();
      // Only now is the operation genuinely finished: the new program is
      // active, persisted and loaded. `AnalyzingScreen` releases its ramp to
      // 100% and calls `onDone` off the back of this, never before.
      setWorkoutSwap((current) => (current && current.phase === 'running'
        ? { ...current, newPlan: result.program }
        : current));
      return { status: 'SUCCESS' };
    } catch (error) {
      logWarn('workout_lifecycle', 'adapt_workout_program_frequency_failed', {
        errorCode: errorCode(error), errorClass: errorClass(error), errorReason: errorReason(error),
      });
      return { status: 'INVALID_CONFIGURATION', reasonCodes: ['EXCEPTION'] };
    }
  }, [user, reloadPrescription]);

  /**
   * Frequency actually changed (docs §Alteração de frequência) — the
   * authoritative ADAPT trail, never a manual template swap.
   *
   * Hands the work off to the "Trocando treino" screen instead of awaiting it
   * behind the sheet's button spinner. Returning `'OK'` is what closes the
   * sheet (its own `if (outcome === 'OK') onClose()`); the operation itself has
   * not run yet at that point, and its success or failure is presented by the
   * loading screen, which is also what gates the preview.
   */
  const handleChangeFrequency = useCallback(async (value: { scheduleMode: ScheduleMode; trainingDays: Weekday[]; days: number }): Promise<AgendaSaveOutcome> => {
    if (!user || !activeProgram) return 'ERROR';
    if (workoutInProgress || workoutStartPending || execution.starting) return 'ERROR';
    // Frozen before anything is activated: once ADAPT resolves, `activeProgram`
    // is already the NEW program, so the antes→depois needs its own snapshot of
    // the outgoing one — the same reason the evolution reveal captures its pair
    // up front.
    setWorkoutSwap({ phase: 'running', request: value, previousPlan: activeProgram, newPlan: null });
    return 'OK';
  }, [user, activeProgram, workoutInProgress, workoutStartPending, execution.starting]);

  useEffect(() => {
    // RootNavigator and the workout-readiness gate have already resolved by
    // the time AppShell mounts. Native taps still reuse the canonical start
    // confirmation and Schedule Engine decision; a deep link never creates
    // or materializes a workout session on its own.
    if (!pendingIntent || showEvolutionUnlock) return;

    if (pendingIntent.type === 'active-workout') {
      if (overlayOpen) return;
      if (tab !== 'workout' && startWorkoutFlow === 'idle') {
        requestStartWorkout();
      }
      consumeIntent(pendingIntent);
    } else if (pendingIntent.type === 'support-case') {
      setSupportRoute({ name: 'case', caseId: pendingIntent.caseId, casesOrigin: 'home' });
      consumeIntent(pendingIntent);
    } else if (pendingIntent.type === 'campaign-tab') {
      setTab(pendingIntent.tab);
      consumeIntent(pendingIntent);
    } else if (pendingIntent.type === 'nutrition-tab') {
      if (pendingIntent.recipientUid && pendingIntent.recipientUid !== user?.uid) { consumeIntent(pendingIntent); return; }
      // A cold-start push must survive the asynchronous feature-rollout read.
      if (nutritionEnabled === null) return;
      if (nutritionEnabled === true) {
        setNutritionNavigationRequest((current) => ({
          destination: pendingIntent.destination,
          nonce: (current?.nonce ?? 0) + 1,
        }));
        setTab('nutrition');
      }
      consumeIntent(pendingIntent);
    }
  }, [
    consumeIntent,
    overlayOpen,
    pendingIntent,
    nutritionEnabled,
    user?.uid,
    requestStartWorkout,
    showEvolutionUnlock,
    startWorkoutFlow,
    setTab,
    tab,
    workoutInProgress,
  ]);

  const handleMissDecision = async (decision: MissDecision) => {
    if (missDecisionTapInFlightRef.current || missedDecisionPending || schedule.loading) return;
    // PILOT branch. `missedDecisionContext` is the LEGACY decision identity and
    // is never latched for an enrolled account, so this runs first and the
    // legacy path below stays untouched.
    if (schedule.missedNotice) {
      missDecisionTapInFlightRef.current = true;
      setMissedDecisionError(false);
      setMissedDecisionPending(decision);
      try {
        const sessionIndex = await schedule.decideMissedNotice(decision);
        if (sessionIndex === null) {
          // Only FOLLOW_SCHEDULE can fail (it writes); it stays retryable and
          // the notice is deliberately not recorded as answered.
          setMissedDecisionError(true);
          return;
        }
        // Same confirmation beat as the legacy flow: AJ states what changed
        // and hands over to the existing start confirmation. Nothing is
        // started here.
        setMissedResolved({ decision, sessionIndex });
        // The rotation has already moved past the recovered session, so the
        // session to start is carried explicitly from here on.
        setStartSessionOverride(sessionIndex);
        setStartWorkoutFlow('missedResolved');
      } finally {
        missDecisionTapInFlightRef.current = false;
        setMissedDecisionPending(null);
      }
      return;
    }
    if (!missedDecisionContext) return;
    missDecisionTapInFlightRef.current = true;
    const expected = missedDecisionContext;
    setMissedDecisionError(false);
    setMissedDecisionPending(decision);
    try {
      const outcome = await schedule.resolveMiss(decision, expected);
      const currentDecision = outcome.resolution
        ? missedDecisionIdentity(outcome.resolution)
        : null;
      if (currentDecision && !sameMissedDecision(expected, currentDecision)) {
        // The old choice was scoped to `expected`; keep the modal on the new
        // canonical decision without ever applying that choice to it.
        setMissedDecisionContext(currentDecision);
        setMissedDecisionError(false);
        setStartWorkoutFlow('missedDecision');
      } else if (outcome.status === 'FAILED') {
        // A real transport/backend failure, or the server still reporting
        // the exact same decision after rejecting it, remains retryable.
        setMissedDecisionError(true);
      } else if (outcome.resolution.status === 'SESSION_READY') {
        // The decision is committed and the engine has already published the
        // session that is now today's. AJ acknowledges that outcome before
        // the start confirmation, which is still the only place a workout is
        // actually started — this step adds a beat, never a second path.
        setMissedDecisionContext(null);
        setMissedResolved({ decision, sessionIndex: outcome.resolution.sessionIndex });
        setStartWorkoutFlow('missedResolved');
      } else {
        setMissedDecisionContext(null);
        setStartWorkoutFlow('idle');
      }
    } finally {
      missDecisionTapInFlightRef.current = false;
      setMissedDecisionPending(null);
    }
  };

  // A foreground/completion reload may invalidate the displayed decision
  // before the user taps. Reconcile the open modal as soon as the newest
  // server-authoritative projection publishes; do not leave a stale modal
  // interactive between reload completion and the next start attempt.
  useEffect(() => {
    if (startWorkoutFlow !== 'missedDecision' || missedDecisionPending) return;
    // LEGACY reconciliation only. It exists to replace a stale legacy decision
    // with the current canonical one, and it reads that decision off
    // `schedule.resolution`. The pilot's notice is NOT derived from the
    // resolution — which is always `SESSION_READY` for an enrolled account —
    // so without this guard the `else` below would fire on the very first
    // render (both identities are null, and `sameMissedDecision(null, null)`
    // is false), closing the notice and jumping straight to the start
    // confirmation. The notice would never be visible at all.
    if (schedule.missedNotice) return;
    const currentDecision = missedDecisionIdentity(schedule.resolution);
    if (sameMissedDecision(missedDecisionContext, currentDecision)) return;
    setMissedDecisionError(false);
    if (currentDecision) {
      setMissedDecisionContext(currentDecision);
    } else {
      setMissedDecisionContext(null);
      setStartWorkoutFlow(schedule.resolution.status === 'SESSION_READY' ? 'confirmation' : 'idle');
    }
  }, [missedDecisionContext, missedDecisionPending, schedule.missedNotice, schedule.resolution, startWorkoutFlow]);

  // Backdrop-tap dismissal only — there is no "not now" button, and this
  // never resolves/skips the pending decision. It just returns to idle;
  // `pendingMissDecision` is untouched, so the next "Iniciar treino" tap
  // reopens the same modal.
  const cancelMissDecision = () => {
    if (missedDecisionPending) return;
    setMissedDecisionError(false);
    // PILOT: dismissing beat 1 is an answer too ("not now, and stop asking
    // about Saturday"), and it leaves the rotation exactly as it was — only
    // the local "already asked" record moves. Dismissing beat 2 ("Depois")
    // drops the explicit start target; the decision it describes is already
    // durable, so there is nothing to undo.
    if (schedule.missedNotice) schedule.dismissMissedNotice();
    setStartSessionOverride(null);
    setMissedDecisionContext(null);
    // Also the "Depois" out of the confirmation beat. Dropping the captured
    // outcome is presentation-only: the decision it describes is already
    // durable, so there is nothing here to undo.
    setMissedResolved(null);
    setStartWorkoutFlow('idle');
  };

  // FASE 3→5 (docs/13_assinaturas_e_billing.md): START_WORKOUT is a Premium
  // capability. `selectTab` below always routes a tap on the Workout icon
  // through the same confirmation flow, so this is the single real entry
  // point into the Workout tab — `<PremiumAction>` inside
  // `StartWorkoutConfirmation` gates it (Fase 5), meaning this function
  // itself now knows nothing about capabilities: it only runs at all when
  // already allowed. REGISTER_WORKOUT/REGISTER_LOAD/"registrar série" have
  // no independent entry point today — they only exist once inside the
  // session this call opens — so that same gate is also what protects them
  // (see Fase 3 report, "Decisão sobre REGISTER_SET").
  // P0 integrity fix (2026-09, docs/workout-lifecycle/ — production
  // incident: `workoutInProgress` (this component's own local state) used to
  // flip to `true`, and `WorkoutScreen` mount synchronously, BEFORE
  // `execution.start()` — the actual persisted, authoritative start —
  // resolved (it was fired with `void`, fully decoupled from this
  // function's control flow). If that persisted start failed (offline, a
  // conflict, a legacy pending execution), the user still landed on a live
  // WorkoutScreen with no durable execution behind it — a "phantom" session
  // (docs §9). `startWorkout` is now async and strictly sequential: an inert
  // Preparing surface may appear immediately, but the authoritative start
  // must SUCCEED before the mutable WorkoutScreen can mount.
  const startWorkout = async () => {
    if (prescription.status !== 'SUCCESS') {
      if (typeof __DEV__ !== 'undefined' && __DEV__) {
        logInfo('workout_performance', 'start_workout_guard_exit', {
          reason: 'PRESCRIPTION_NOT_READY',
          prescriptionStatus: prescription.status,
          scheduleStatus: schedule.resolution.status,
          scheduleLoading: schedule.loading,
          workoutStartPending,
          hasAppShellActiveAttempt: workoutStartInFlightRef.current,
        });
      }
      return;
    }
    // BLOQUEIO REAL (docs/workout-lifecycle/03_SCHEDULE_ENGINE.md §Bloqueio
    // real): the Schedule Engine resolution — not this button, not whatever
    // tab the user happened to land on — is what decides whether a session
    // may start. Only SESSION_READY ever calls `execution.start`; REST_DAY,
    // TODAY_COMPLETED, SCHEDULE_SETUP_REQUIRED, PROGRAM_NOT_AVAILABLE and a
    // pending miss decision all fall through to the Workout tab's own
    // blocked-state render below instead of a live session — a stale
    // confirmation, a deep link or a re-tap can reach this function in any
    // of those states and still can never open a second session for a day
    // already resolved (idempotent otherwise: a double tap or a cold-start
    // reopen resumes the same execution, docs §22-25).
    if (schedule.resolution.status !== 'SESSION_READY') {
      if (typeof __DEV__ !== 'undefined' && __DEV__) {
        logInfo('workout_performance', 'start_workout_guard_exit', {
          reason: 'SCHEDULE_NOT_READY',
          prescriptionStatus: prescription.status,
          scheduleStatus: schedule.resolution.status,
          scheduleLoading: schedule.loading,
          workoutStartPending,
          hasAppShellActiveAttempt: workoutStartInFlightRef.current,
        });
      }
      return;
    }
    if (workoutStartInFlightRef.current) {
      if (typeof __DEV__ !== 'undefined' && __DEV__) {
        logInfo('workout_performance', 'start_workout_guard_exit', {
          reason: 'ATTEMPT_ACTIVE',
          prescriptionStatus: prescription.status,
          scheduleStatus: schedule.resolution.status,
          scheduleLoading: schedule.loading,
          workoutStartPending,
          hasAppShellActiveAttempt: workoutStartInFlightRef.current,
        });
      }
      return;
    }
    lastWorkoutStartKindRef.current = 'normal';
    workoutStartInFlightRef.current = true;
    const requestedAtMs = Date.now();
    const sessionIndex = startSessionOverride ?? schedule.resolution.sessionIndex;
    const attemptId = ++workoutStartAttemptSequenceRef.current;
    logInfo('workout_execution', 'start_user_confirmed', { attemptId, sessionIndex });
    if (typeof __DEV__ !== 'undefined' && __DEV__) {
      logInfo('workout_performance', 'start_workout_confirmed', {
        timestampMs: requestedAtMs,
        attemptId,
        sessionIndex,
      });
    }
    workoutCompletionRef.current = null;
    workoutHomeSyncRef.current = null;
    setWorkoutCompletionResult(null);
    setWorkoutCompletionFailureCategory(null);
    setDurableCompletionReachedAtMs(null);
    setFinishingSession(false);
    setStartWorkoutFlow('idle');
    setStartWorkoutError(null);
    setActiveSessionIndex(sessionIndex);
    setWorkoutStartAttempt({ id: attemptId, requestedAtMs, sessionIndex });
    setWorkoutStartPending(true);
    setWorkoutExecutionVisible(true);
    // Navigation is deliberately before the first await. Only the inert
    // preparing surface can render until the authoritative start succeeds.
    setTab('workout');
    try {
      const { execution: started, error } = await execution.start(sessionIndex, {
        manualSubstitutionContext: manualSubstitutionContextState.context,
        manualSubstitutionContextStatus: manualSubstitutionContextState.status,
        // Stamps the execution with the suggestion version it was started
        // from, so a finalize arriving after a newer intentional selection
        // leaves that newer intent standing.
        startedFromSuggestionVersion: schedule.suggestionVersion,
      });
      const durationMs = Date.now() - requestedAtMs;
      if (!started) {
        // Roll back the optimistic surface atomically. Since WorkoutScreen
        // never mounted, there is no local set/rest/finish state to unwind.
        setWorkoutStartPending(false);
        setWorkoutInProgress(false);
        setRecoveredSessionPlan(null);
        setWorkoutExecutionVisible(false);
        setWorkoutStartAttempt(null);
        setStartSessionOverride(null);
        setTab('home');
        setStartWorkoutError(error);
        if (error.code === 'LEGACY_PENDING' || error.code === 'CONFLICT') {
          const pending = await recovery.recheck().catch(() => null);
          if (pending?.status === 'pending' || pending?.status === 'legacy_multiple') setStartWorkoutError(null);
        }
        if (error.code === 'STALE_PROGRAM' || error.code === 'PROGRAM_CHANGE_PENDING') {
          await reloadPrescription();
        }
        logWarn('workout_execution', 'start_ui_rolled_back', {
          attemptId,
          sessionIndex,
          durationMs,
          errorCode: error.code,
        });
        return;
      }
      // Persisted start succeeded. This single render swaps the preparing
      // surface for WorkoutScreen in place, without another navigation.
      setWorkoutInProgress(true);
      setWorkoutStartPending(false);
      // The persisted execution now carries the session identity; keeping the
      // override alive could only leak into a later ordinary start.
      setStartSessionOverride(null);
      beginPersistedWorkoutSession(started, sessionIndex);
      void widgetSnapshotSync.resyncNow();
      logInfo('workout_execution', 'start_ui_confirmed', { attemptId, sessionIndex, durationMs });
    } catch (error) {
      // useWorkoutExecution currently converts failures to typed results;
      // this boundary keeps a future unexpected throw from stranding the UI.
      setWorkoutStartPending(false);
      setWorkoutInProgress(false);
      setRecoveredSessionPlan(null);
      setWorkoutExecutionVisible(false);
      setWorkoutStartAttempt(null);
      setStartSessionOverride(null);
      setTab('home');
      setStartWorkoutError({ code: 'UNKNOWN' });
      logWarn('workout_execution', 'start_ui_rolled_back', {
        attemptId,
        sessionIndex,
        durationMs: Date.now() - requestedAtMs,
        error,
      });
    } finally {
      workoutStartInFlightRef.current = false;
    }
  };

  /**
   * Explicit V1 advance path. It re-derives the target immediately before
   * persistence and never weakens `startWorkout`'s SESSION_READY gate.
   */
  const startAdvancedWorkout = async () => {
    if (prescription.status !== 'SUCCESS' || !activeProgram || !schedule.config) return;
    const target = advancedWorkoutTarget({
      scheduleMode: schedule.config?.scheduleMode ?? activeProgram.scheduleMode ?? 'fixed',
      resolution: schedule.resolution,
      todayLocalDate: localDateInTimezone(new Date(), schedule.config.timezone),
      sessionCount: activeProgram.sessions.length,
      hasIncompatibleExecution: workoutInProgress
        || workoutStartPending
        || execution.starting
        || recovery.state.status !== 'none',
    });
    if (!target || workoutStartInFlightRef.current) return;

    lastWorkoutStartKindRef.current = 'advanced';
    workoutStartInFlightRef.current = true;
    const requestedAtMs = Date.now();
    const { sessionIndex } = target;
    const attemptId = ++workoutStartAttemptSequenceRef.current;
    logInfo('workout_execution', 'advanced_start_user_confirmed', { attemptId, sessionIndex });
    workoutCompletionRef.current = null;
    workoutHomeSyncRef.current = null;
    setWorkoutCompletionResult(null);
    setWorkoutCompletionFailureCategory(null);
    setDurableCompletionReachedAtMs(null);
    setFinishingSession(false);
    setShowAdvanceWorkoutConfirmation(false);
    setStartWorkoutError(null);
    setActiveSessionIndex(sessionIndex);
    setWorkoutStartAttempt({ id: attemptId, requestedAtMs, sessionIndex });
    setWorkoutStartPending(true);
    setWorkoutExecutionVisible(true);
    setTab('workout');
    try {
      const { execution: started, error } = await execution.startAdvanced(schedule.resolution);
      const durationMs = Date.now() - requestedAtMs;
      if (!started) {
        setWorkoutStartPending(false);
        setWorkoutInProgress(false);
        setRecoveredSessionPlan(null);
        setWorkoutExecutionVisible(false);
        setWorkoutStartAttempt(null);
        setTab('home');
        setStartWorkoutError(error);
        if (error.code === 'LEGACY_PENDING' || error.code === 'CONFLICT') {
          const pending = await recovery.recheck().catch(() => null);
          if (pending?.status === 'pending' || pending?.status === 'legacy_multiple') setStartWorkoutError(null);
        }
        if (error.code === 'STALE_PROGRAM' || error.code === 'PROGRAM_CHANGE_PENDING') await reloadPrescription();
        logWarn('workout_execution', 'advanced_start_ui_rolled_back', {
          attemptId, sessionIndex, durationMs, errorCode: error.code,
        });
        return;
      }
      setWorkoutInProgress(true);
      setWorkoutStartPending(false);
      beginPersistedWorkoutSession(started, sessionIndex);
      void widgetSnapshotSync.resyncNow();
      logInfo('workout_execution', 'advanced_start_ui_confirmed', { attemptId, sessionIndex, durationMs });
    } catch (error) {
      setWorkoutStartPending(false);
      setWorkoutInProgress(false);
      setRecoveredSessionPlan(null);
      setWorkoutExecutionVisible(false);
      setWorkoutStartAttempt(null);
      setTab('home');
      setStartWorkoutError({ code: 'UNKNOWN' });
      logWarn('workout_execution', 'advanced_start_ui_rolled_back', {
        attemptId, sessionIndex, durationMs: Date.now() - requestedAtMs, error,
      });
    } finally {
      workoutStartInFlightRef.current = false;
    }
  };

  /** Resolves a CONFLICT/LEGACY_PENDING `startWorkoutError` by abandoning the offending pending execution, then retries `startWorkout` (docs §11/§12). Never offers "resume" — see `WorkoutExecutionPendingModal`'s doc comment. */
  const resolvePendingExecutionAndRetry = async (executionId: string) => {
    setResolvingPendingExecution(true);
    try {
      await execution.abandonExecutionById(executionId);
      void widgetSnapshotSync.resyncNow();
      setStartWorkoutError(null);
      if (lastWorkoutStartKindRef.current === 'advanced') await startAdvancedWorkout();
      else await startWorkout();
    } catch (error) {
      logWarn('workout_execution', 'pending_execution_resolution_failed', { error });
    } finally {
      setResolvingPendingExecution(false);
    }
  };

  // Recovery uses the execution's own immutable program content. The action
  // re-reads it before rendering; an active-instance change never rebinds it.
  const recoveryExecution = recovery.state.status === 'pending' || recovery.state.status === 'inconsistent'
    ? recovery.state.execution
    : null;
  /**
   * One credited workout per day makes a stale execution UNRECOVERABLE when
   * the day it belongs to is already claimed by another completion: the
   * backend will refuse `workout_daily_limit_reached` forever, so offering
   * "Continuar"/"Finalizar" would be offering an action that can only fail.
   * Discarding stays available, which is the honest way out — and it never
   * touches the legitimate completion that claimed the day.
   *
   * Compared on the execution's OWN performed day, not on "today", so this
   * also covers reopening the app the next morning with yesterday's orphan.
   */
  const recoveryDayAlreadyCredited = !!recoveryExecution
    // Unbound V1 history never claims or duplicates V2 cycle/day authority.
    // Its compatibility finalizer preserves that original contract.
    && typeof recoveryExecution.programInstanceId === 'string'
    && schedule.workoutCreditedToday
    && (recoveryExecution.performedLocalDate ?? recoveryExecution.scheduledLocalDate)
      === localDateInTimezone(new Date(), schedule.config?.timezone ?? deviceTimezone());
  const recoveryCanResume = recovery.state.status === 'pending' && !!activeProgram
    && !recoveryDayAlreadyCredited
    && !!recovery.state.execution.programId;
  const recoveryCanFinalize = !!recoveryExecution && !!activeProgram
    && !recoveryDayAlreadyCredited
    && ['IN_PROGRESS', 'COMPLETED', 'PARTIALLY_COMPLETED'].includes(recoveryExecution.status)
    && !!recoveryExecution.programId;

  const handleResumeRecovery = async () => {
    if (recovery.state.status !== 'pending' || recoveryAction !== 'idle' || !user) return;
    setRecoveryAction('resuming');
    setRecoveryFinishError(false);
    setRecoveryDiscardError(false);
    try {
      // Re-validate freshness immediately before acting — another device
      // could have finished or discarded this exact session while the modal
      // was open (docs §12). A stale view here must never hydrate a dead
      // session; just re-run the check and let the modal reflect whatever
      // is actually true now.
      const fresh = await loadWorkoutExecution(user.uid, recovery.state.pointer.executionId);
      if (!fresh || fresh.status !== 'IN_PROGRESS') {
        await recovery.recheck();
        return;
      }
      const originalPlan = await loadWorkoutProgramSnapshot(user.uid, fresh.programId);
      if (!originalPlan || !originalPlan.sessions[fresh.sessionIndex]) {
        setRecoveryFinishError(true);
        return;
      }
      setRecoveredSessionPlan(originalPlan);
      orphanRecoveryInProgressRef.current = recovery.state.untracked === true;
      const restored = await execution.adoptExecution(fresh);
      workoutCompletionRef.current = null;
      workoutHomeSyncRef.current = null;
      setWorkoutCompletionResult(null);
      setWorkoutCompletionFailureCategory(null);
      setDurableCompletionReachedAtMs(null);
      setFinishingSession(false);
      setActiveSessionIndex(fresh.sessionIndex);
      setWorkoutInProgress(true);
      setWorkoutExecutionVisible(true);
      setTab('workout');
      beginPersistedWorkoutSession(restored, restored.sessionIndex, originalPlan);
      recovery.resolve();
      void widgetSnapshotSync.resyncNow();
    } finally {
      setRecoveryAction('idle');
    }
  };

  const handleDiscardRecovery = async () => {
    if (recoveryAction !== 'idle' || !user) return;
    if (recovery.state.status !== 'pending' && recovery.state.status !== 'inconsistent') return;
    const { pointer } = recovery.state;
    setRecoveryAction('discarding');
    setRecoveryFinishError(false);
    setRecoveryDiscardError(false);
    try {
      // Safe in every case reachable here: if the execution is already
      // terminal, `abandonWorkoutExecution` only clears the dangling
      // `current` pointer (Rules allow that once the tracked execution is
      // non-IN_PROGRESS) — it never rewrites/resurrects a finished record,
      // and never touches schedule/lifecycle (docs §11).
      await abandonWorkoutExecution(user.uid, pointer.executionId);
      void workoutJournal.clear(user.uid, pointer.executionId).catch(error => logWarn('workout_execution', 'journal_cleanup_failed', { error }));
      await recovery.recheck();
      void widgetSnapshotSync.resyncNow();
    } catch (error) {
      logWarn('workout_execution', 'session_recovery_discard_failed', { error });
      setRecoveryDiscardError(true);
    } finally {
      setRecoveryAction('idle');
    }
  };

  const acknowledgeMissingRecovery = () => {
    if (recoveryAction !== 'idle') return;
    if (recovery.state.status !== 'inconsistent'
      || recovery.state.reason !== 'EXECUTION_MISSING'
      || recovery.state.execution !== null) return;
    setRecoveryFinishError(false);
    setRecoveryDiscardError(false);
    recovery.resolve();
  };

  const runWorkoutCompletion = (
    recovery: boolean,
    actualCardioDurationSeconds?: number,
    mode: WorkoutFinalizationMode = 'NORMAL',
    recoveredExecution?: PersistedWorkoutExecution,
  ): Promise<WorkoutCompletionResult> => {
    if (workoutCompletionRef.current) {
      return workoutCompletionRef.current;
    }
    workoutFinalizationInputRef.current = {
      ...(actualCardioDurationSeconds === undefined ? {} : { actualCardioDurationSeconds }),
      mode,
    };
    setWorkoutFinalizationProgress('WAITING');
    setWorkoutCompletionResult(null);
    setDurableCompletionReachedAtMs(null);
    setFinishingSession(true);
    logInfo('workout_performance', 'finalization_started', { timestampMs: Date.now() });
    const targetExecution = recoveredExecution ?? execution.execution;
    const targetSessionIndex = targetExecution?.sessionIndex ?? activeSessionIndex;
    const hasCardioFinisher = !!activeProgram?.sessions[targetSessionIndex]?.cardioFinisher;
    if (!hasCardioFinisher) {
      logInfo('workout_performance', 'finish_ui_transition_started', { timestampMs: Date.now(), source: 'strength' });
    }
    // Cardio keeps the shared Live Activity in its completed state until the
    // user leaves the success screen, including completion recovery after a
    // process restart. Strength-only behavior is unchanged.
    if (!hasCardioFinisher || mode === 'EARLY') endWorkoutSession();
    const programId = targetExecution?.programId ?? activeProgram?.programId;
    const executionId = targetExecution?.executionId;
    logInfo('workout', 'workout_finish_requested', {
      executionId,
      programId,
      sessionIndex: targetSessionIndex,
      recovery,
      mode,
      stage: 'EXECUTION',
    });
    logInfo('workout', recovery ? 'workout_finish_recovery_started' : 'workout_finish_started', {
      executionId,
      programId,
      sessionIndex: targetSessionIndex,
    });

    return runWorkoutCompletionAttempt(workoutCompletionRef, () => runWorkoutFinalizationWithBestEffortProgress({
      createProgressAttempt: () => {
        workoutFinalizationProgressAttemptRef.current?.dispose();
        workoutFinalizationProgressAttemptRef.current = null;
        if (!appShellMountedRef.current) {
          return { attemptId: null, reportCheckpoint: () => undefined, dispose: () => undefined };
        }
        return createWorkoutFinalizationProgressAttempt({
          createAttemptId: randomUUID,
          subscribe: user
            ? (attemptId, onStage, onError) => subscribeToWorkoutFinalizationProgress(
                user.uid,
                attemptId,
                onStage,
                onError,
              )
            : undefined,
          onStage: (stage) => {
            if (appShellMountedRef.current) advanceWorkoutFinalizationProgress(stage);
          },
          onInfrastructureError: (phase, error) => {
            logWarn('workout', 'finalization_progress_infrastructure_failed', { phase, error });
          },
        });
      },
      onAttemptStarted: (attempt) => {
        if (appShellMountedRef.current) workoutFinalizationProgressAttemptRef.current = attempt;
        else attempt.dispose();
      },
      onAttemptFinished: (attempt) => {
        if (workoutFinalizationProgressAttemptRef.current === attempt) {
          workoutFinalizationProgressAttemptRef.current = null;
        }
      },
      onInfrastructureError: (phase, error) => {
        logWarn('workout', 'finalization_progress_runtime_failed', { phase, error });
      },
      isAuthoritativelyCommitted: (result) => result === 'COMPLETED'
        || result === 'LIFECYCLE_FOLLOW_UP_FAILED',
      runAuthoritative: async (attemptId, reportCheckpoint): Promise<WorkoutCompletionResult> => {
        const finishFlowStartedAtMs = Date.now();
        logInfo('workout_performance', 'finalize_request_start', { timestampMs: finishFlowStartedAtMs });
        try {
        let finalized: { ok: true; result: FinalizeWorkoutSessionResult } | { ok: false; error: unknown };
        if (recoveredExecution) {
          try {
            if (!user) throw new Error('NO_AUTHENTICATED_USER');
            await flushRecoveredWorkoutJournal(user.uid, recoveredExecution);
            reportCheckpoint('CLIENT_READY');
            finalized = {
              ok: true,
              result: await finalizeWorkoutSession({
                executionId: recoveredExecution.executionId,
                ...(attemptId ? { attemptId } : {}),
                ...(mode === 'NORMAL' ? {} : { mode }),
                ...(actualCardioDurationSeconds === undefined ? {} : {
                  cardio: { actualDurationSeconds: actualCardioDurationSeconds },
                }),
              }),
            };
          } catch (error) {
            finalized = { ok: false, error };
          }
        } else {
          finalized = await execution.finalize(actualCardioDurationSeconds, mode, {
            ...(attemptId ? { attemptId } : {}),
            onCheckpoint: reportCheckpoint,
          });
        }
        if (!finalized.ok) {
          // The one place the raw callable failure itself is recorded, with
          // enough to correlate across attempts (executionId, retry vs first
          // try, which boundary rejected it, how long it took) — everything
          // downstream only sees the coarser EXECUTION_FAILED/SCHEDULE_FAILED
          // result. Always-on (logError), unlike the dev-only perf timers
          // above: a production retry that fails silently is exactly the gap
          // this closes.
          logError('workout_finalize_callable', finalized.error, {
            executionId,
            isRetry: recovery,
            stage: workoutFinalizationFailureStage(finalized.error),
            errorClass: errorClass(finalized.error),
            durationMs: Date.now() - finishFlowStartedAtMs,
          });
        }
        // A timeout/disconnect can lose the successful callable response
        // after the transaction committed. Before surfacing an error, verify
        // both durable authorities (terminal execution + deterministic
        // schedule event). This read-only reconciliation makes retries and
        // foreground recovery converge without inventing success.
        if (!finalized.ok && user && targetExecution) {
          try {
            const terminal = await loadAuthoritativelyCommittedFinalization({
              executionId: targetExecution.executionId,
              loadExecution: (targetExecutionId) => loadWorkoutExecution(user.uid, targetExecutionId),
              hasCompletionEvent: (candidate) => hasScheduledSessionCompletion({
                uid: user.uid,
                programId: candidate.programId,
                programInstanceId: candidate.programInstanceId,
                sessionIndex: candidate.sessionIndex,
                scheduledLocalDate: candidate.scheduledLocalDate,
                occurrence: candidate.occurrence,
              }),
            });
            if (terminal) {
              if (appShellMountedRef.current) await execution.adoptExecution(terminal);
              finalized = {
                ok: true,
                result: {
                  status: 'COMPLETED',
                  executionStatus: terminal.status,
                  cardioStatus: terminal.cardio?.status === 'COMPLETED'
                    ? 'COMPLETED'
                    : terminal.cardio?.status === 'SKIPPED' ? 'SKIPPED' : 'NOT_APPLICABLE',
                  scheduleStatus: 'COMPLETED',
                  completion: terminal.completion,
                },
              };
              // Always-on: this means the callable's response was lost even
              // though the backend actually committed — worth seeing in
              // production, not just __DEV__.
              logWarn('workout', 'finalization_response_reconciled_from_authority', {
                executionId: terminal.executionId,
              });
            } else {
              logWarn('workout', 'finalization_response_reconciliation_not_found', {
                executionId: targetExecution.executionId,
              });
            }
          } catch (reconciliationError) {
            logWarn('workout', 'finalization_response_reconciliation_failed', { reconciliationError });
          }
        }
        if (appShellMountedRef.current) {
          setWorkoutCompletionFailureCategory(
            finalized.ok ? null : classifyWorkoutFinalizationError(finalized.error),
          );
        }
        const result: WorkoutCompletionResult = finalized.ok
          ? 'COMPLETED'
          : workoutFinalizationFailureStage(finalized.error) === 'SCHEDULE'
            ? 'SCHEDULE_FAILED' : 'EXECUTION_FAILED';
        // Recovery storage cleanup is a durable-success side effect, not a UI
        // setter. It remains safe even if AppShell unmounted while the callable
        // was in flight; clearCardioSession already serializes and logs storage
        // failures internally.
        if (result === 'COMPLETED' && hasCardioFinisher) void clearCardioSession();
        if (!appShellMountedRef.current) return result;
        if (result === 'COMPLETED') {
          // Health export is a non-blocking sidecar of the already-committed
          // backend transaction. It never participates in workout success or
          // summary navigation, and re-verifies both durable authority facts.
          if (executionId) void healthWorkoutExport.enqueueConfirmed(executionId);
          const durableReachedAtMs = Date.now();
          setDurableCompletionReachedAtMs(durableReachedAtMs);
          logInfo('workout_performance', 'durable_completion_reached', {
            timestampMs: durableReachedAtMs,
            durationMs: durableReachedAtMs - finishFlowStartedAtMs,
          });
          const homeSyncStartedAtMs = Date.now();
          logInfo('workout_performance', 'home_sync_start', { timestampMs: homeSyncStartedAtMs });
          // Widget resync is intentionally separate from
          // `runWorkoutHomeProjectionSync` below: it is not part of that
          // sync's success/failure accounting (`outcome`) and must never
          // block or be blocked by it — it already has its own internal
          // failure handling (`useWidgetSnapshotSync`'s `resyncNow` swallows
          // and logs, never throws). Fired only here, after `result ===
          // 'COMPLETED'` — never optimistically before this point.
          // The execution is already terminal but Schedule is refreshed just
          // below. Publish a neutral workout state now so the widget stops
          // saying "in progress" without briefly advertising the old cursor.
          void widgetSnapshotSync.resyncNow({ scheduleResolution: null });
          workoutHomeSyncRef.current = runWorkoutHomeProjectionSync({
            refreshSchedule: schedule.reload,
            refreshWeek: activitySnapshot.reload,
            refreshFrequency: frequencyWindow.reload,
            // Captures the post-completion streak for the milestone check in
            // `finishWorkoutSession`. Reading the resolved value here (rather
            // than the `homeStreak` state) is what ties a celebration to THIS
            // completion instead of to whatever the UI happens to hold.
            refreshStreak: async () => {
              // Both are refreshed: `reloadHomeStreak` keeps the existing
              // obligations/weeks projection coherent (adherence, widget),
              // while the DAILY streak is what the flame and the milestone
              // check read. Only the daily value is captured for the
              // celebration — it is the one this feature is about.
              const [, daily] = await Promise.all([reloadHomeStreak(), reloadDailyStreak()]);
              streakAfterCompletionRef.current = daily;
              return daily;
            },
          }).then((outcome) => {
            logInfo('workout_performance', 'home_sync_end', {
              timestampMs: Date.now(),
              durationMs: Date.now() - homeSyncStartedAtMs,
              success: Object.values(outcome).every((status) => status === 'COMPLETED'),
            });
            // The streak celebration belongs HERE, not after navigation: it
            // must land on top of (and therefore be dismissed before) the
            // end-of-workout summary, and every completion path — normal,
            // retry and cold-start recovery — funnels through this sync, so
            // none of them can silently skip the milestone.
            streakCelebrationTimerRef.current = setTimeout(() => {
              void maybeCelebrateStreakMilestone();
            }, 250);
            return outcome;
          });
          let autoActivated = false;
          workoutCompletionFollowUpRef.current = runWorkoutCompletionFollowUp({
            reconcileLifecycle: async () => {
              if (!user) return;
              const lifecycleStartedAtMs = Date.now();
              logInfo('workout_performance', 'lifecycle_start', { timestampMs: lifecycleStartedAtMs });
              try {
                const lifecycleResult = await processWorkoutLifecycleAfterSession({ uid: user.uid });
                autoActivated = lifecycleResult.autoActivated;
                logInfo('workout_performance', 'lifecycle_end', {
                  timestampMs: Date.now(),
                  durationMs: Date.now() - lifecycleStartedAtMs,
                  success: true,
                });
              } catch (error) {
                logInfo('workout_performance', 'lifecycle_end', {
                  timestampMs: Date.now(),
                  durationMs: Date.now() - lifecycleStartedAtMs,
                  success: false,
                });
                throw error;
              }
            },
            refreshProjections: async () => {
              const refreshStartedAtMs = Date.now();
              logInfo('workout_performance', 'post_finish_refresh_start', { timestampMs: refreshStartedAtMs });
              const refreshes = [
                evolution.refreshProjection(),
                ...(autoActivated ? [reloadPrescription()] : []),
              ];
              const outcomes = await Promise.allSettled(refreshes);
              const failure = outcomes.find((outcome) => outcome.status === 'rejected');
              logInfo('workout_performance', 'post_finish_refresh_end', {
                timestampMs: Date.now(),
                durationMs: Date.now() - refreshStartedAtMs,
                success: !failure,
              });
              if (failure?.status === 'rejected') throw failure.reason;
            },
            onLifecycleFailure: (error) => {
              logWarn('workout', 'workout_finish_lifecycle_follow_up_failed', { error });
            },
            onProjectionFailure: (error) => {
              logWarn('workout', 'workout_finish_projection_refresh_failed', { error });
            },
          });
        }
        logInfo('workout_performance', 'finalize_request_end', {
          timestampMs: Date.now(),
          durationMs: Date.now() - finishFlowStartedAtMs,
          result,
        });
        setWorkoutCompletionResult(result);
        if (result === 'COMPLETED') {
          logInfo('workout', 'workout_finish_succeeded', {
            executionId, programId, sessionIndex: targetSessionIndex, stage: 'COMPLETE', result,
          });
          logInfo('workout', recovery ? 'workout_finish_recovery_completed' : 'workout_finish_completed', {
            executionId, programId, sessionIndex: targetSessionIndex, result,
          });
        } else {
          const stage = result === 'EXECUTION_FAILED'
            ? 'EXECUTION'
            : result === 'SCHEDULE_FAILED' ? 'SCHEDULE' : 'LIFECYCLE_FOLLOW_UP';
          logWarn('workout', 'workout_finish_incomplete', {
            executionId, programId, sessionIndex: targetSessionIndex, stage, result,
          });
          logWarn('workout', recovery ? 'workout_finish_recovery_failed' : 'workout_finish_failed', {
            executionId, programId, sessionIndex: targetSessionIndex, stage, result,
          });
        }
        return result;
        } finally {
          if (appShellMountedRef.current) setFinishingSession(false);
        }
      },
    }));
  };

  const handleFinishRecovery = () => {
    if (recoveryFinishInFlightRef.current || recoveryAction !== 'idle' || !user || !activeProgram) return;
    if (recovery.state.status !== 'pending' && recovery.state.status !== 'inconsistent') return;
    if (!recovery.state.execution) return;

    const recoveredPointer = recovery.state.pointer;
    orphanRecoveryInProgressRef.current = recovery.state.status === 'pending' && recovery.state.untracked === true;
    recoveryFinishInFlightRef.current = true;
    setRecoveryAction('finishing');
    setRecoveryFinishError(false);
    setRecoveryDiscardError(false);

    void (async () => {
      try {
        // The modal snapshot may be minutes old. Re-read the exact execution
        // named by the durable pointer immediately before finalization so a
        // retry/other-device completion always converges on server state.
        let fresh = await loadWorkoutExecution(user.uid, recoveredPointer.executionId);
        if (!fresh || fresh.status === 'ABANDONED') {
          await recovery.recheck();
          return;
        }
        const originalPlan = await loadWorkoutProgramSnapshot(user.uid, fresh.programId).catch(() => null);
        if (originalPlan) setRecoveredSessionPlan(originalPlan);

        // `recoveryFinalizationMode`'s own short-circuit order
        // (finalizationMode -> hasPendingSet -> cardioSettled) means an
        // authoritative cardio-finisher lookup only ever changes the
        // outcome in the one remaining case: every strength set already
        // settled AND cardio not yet durably COMPLETED/SKIPPED. Mirroring
        // that same order here — rather than always reading the program —
        // means a routine recovery (no cardio finisher, or cardio already
        // settled) never pays for an extra Firestore read it doesn't need.
        const hasPendingSet = fresh.exercises.some((exercise) =>
          exercise.sets.some((set) => set.status === 'PENDING'));
        const cardioSettled = fresh.cardio?.status === 'COMPLETED' || fresh.cardio?.status === 'SKIPPED';
        let hasCardioFinisher = false;
        if (!fresh.finalizationMode && !hasPendingSet && !cardioSettled) {
          // Root-cause fix (2026-10 audit): this used to read
          // `activeProgram.sessions[fresh.sessionIndex]?.cardioFinisher` —
          // AppShell's in-memory cache, which can diverge from the
          // `workoutPrograms/{programId}` document the backend's own
          // preflight re-reads. That divergence is exactly what let the
          // client send `mode=NORMAL` with no cardio payload while the
          // backend still required one, producing `CARDIO_COMPLETION_REQUIRED`
          // on every identical retry. Reading the same authoritative source
          // the backend uses removes the divergence at its source.
          const presence = await resolveAuthoritativeCardioFinisherPresence({
            programId: fresh.programId,
            sessionIndex: fresh.sessionIndex,
            loadProgram: (programId) => loadWorkoutProgramSnapshot(user.uid, programId),
          });
          if (presence === null) {
            // Never guess NORMAL on a failed/ambiguous read — that is the
            // exact divergence this fix removes. Forcing EARLY instead
            // mirrors the already-safe "cardio genuinely pending" branch:
            // idempotent, and — because EARLY only ever writes a cardio
            // field when the session's own fresh read found one — harmless
            // even if this session turns out to have no cardio finisher at
            // all once the next successful read confirms it.
            logWarn('workout_execution', 'recovery_cardio_finisher_lookup_failed', {
              executionId: fresh.executionId,
            });
            hasCardioFinisher = true;
          } else {
            hasCardioFinisher = presence;
          }
        }
        if (fresh.status === 'IN_PROGRESS') fresh = await flushRecoveredWorkoutJournal(user.uid, fresh);
        const mode = recoveryFinalizationMode(fresh, hasCardioFinisher);
        const result = await runWorkoutCompletion(true, undefined, mode, fresh);
        if (result !== 'COMPLETED' && result !== 'LIFECYCLE_FOLLOW_UP_FAILED') {
          setRecoveryFinishError(true);
          return;
        }

        // The callable result is the durable authority. This follow-up read
        // exists only to feed the regular completed-workout UI with the real
        // terminal document (completion facts, swept sets and timestamps) —
        // never a client-invented summary projection.
        let terminal: PersistedWorkoutExecution | null = null;
        try {
          const loaded = await loadWorkoutExecution(user.uid, fresh.executionId);
          if (loaded && ['COMPLETED', 'PARTIALLY_COMPLETED'].includes(loaded.status)) terminal = loaded;
        } catch (error) {
          logWarn('workout_execution', 'session_recovery_terminal_reload_failed', { error });
        }

        if (terminal && originalPlan) {
          await execution.adoptExecution(terminal);
          setActiveSessionIndex(terminal.sessionIndex);
          setWorkoutInProgress(true);
          setWorkoutExecutionVisible(true);
          setTab('workout');
        } else {
          // Completion is already durable, so a secondary read failure must
          // not resurrect the recovery modal. Without an authoritative
          // terminal snapshot there is no honest summary to render; wait for
          // the same projections the normal summary CTA awaits, then reveal
          // Home instead.
          await Promise.all([
            workoutHomeSyncRef.current,
            workoutCompletionFollowUpRef.current,
          ]);
          endWorkoutSession();
          if (orphanRecoveryInProgressRef.current) {
            orphanRecoveryInProgressRef.current = false;
            void recovery.recheck().catch(() => undefined);
          }
          setWorkoutInProgress(false);
          setRecoveredSessionPlan(null);
          setWorkoutExecutionVisible(false);
          setTab('home');
        }
        recovery.resolve();
      } catch (error) {
        logWarn('workout_execution', 'session_recovery_finish_failed', { error });
        setRecoveryFinishError(true);
      } finally {
        recoveryFinishInFlightRef.current = false;
        setRecoveryAction('idle');
      }
    })();
  };

  const retryWorkoutCompletion = async () => {
    const retryStartedAtMs = Date.now();
    const executionId = execution.execution?.executionId;
    logInfo('workout_retry', 'retry_pressed', {
      timestamp: retryStartedAtMs,
      executionId,
      etapa: 'RETRY',
      durationMs: 0,
    });
    logInfo('workout_retry', 'retry_existing_completion_ref', {
      timestamp: Date.now(),
      executionId,
      etapa: 'SINGLE_FLIGHT',
      durationMs: Date.now() - retryStartedAtMs,
      existing: workoutCompletionRef.current !== null,
    });
    logInfo('workout_retry', 'retry_execution_status', {
      timestamp: Date.now(),
      executionId,
      etapa: 'EXECUTION',
      durationMs: Date.now() - retryStartedAtMs,
      status: execution.execution?.status ?? 'UNKNOWN',
    });
    logInfo('workout_retry', 'retry_flow_started', {
      timestamp: Date.now(),
      executionId,
      etapa: 'FLOW',
      durationMs: Date.now() - retryStartedAtMs,
    });
    try {
      const retryInput = workoutFinalizationInputRef.current;
      const result = await runWorkoutCompletion(
        true,
        retryInput.actualCardioDurationSeconds,
        retryInput.mode,
      );
      logInfo('workout_retry', 'retry_result', {
        timestamp: Date.now(),
        executionId,
        etapa: 'COMPLETE',
        durationMs: Date.now() - retryStartedAtMs,
        result,
        errorCode: result === 'COMPLETED' ? undefined : result,
      });
    } catch (error) {
      // Unlike a normal EXECUTION_FAILED/SCHEDULE_FAILED result (already
      // logWarn'd inside runWorkoutCompletion itself), reaching this catch
      // means the retry attempt threw before even producing a result —
      // exactly the kind of failure that used to vanish behind a dev-only
      // logInfo with no trace in production.
      logError('workout_retry', error, {
        executionId,
        durationMs: Date.now() - retryStartedAtMs,
      });
    }
  };

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (!shouldRetryWorkoutCompletionOnForeground({
        appState: state,
        workoutInProgress,
        finishing: finishingSession,
        result: workoutCompletionResult,
      })) return;
      // Retrying the same immutable execution is idempotent. A new sidecar
      // attempt is created, while execution/event identities remain stable.
      void retryWorkoutCompletion();
    });
    return () => subscription.remove();
    // retryWorkoutCompletion intentionally captures the latest execution and
    // exact cardio/mode input; the listener is renewed when those states move.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [finishingSession, workoutCompletionResult, workoutInProgress]);

  /**
   * Shows the streak transformation screen when — and only when — the
   * completion that just became durable landed exactly on a milestone.
   *
   * Every condition the feature requires is enforced here or in the pure
   * helpers it calls:
   *  - the streak value comes from `streakAfterCompletionRef`, which is set
   *    only inside this completion's projection sync (never from rehydrated
   *    or optimistic state), and is consumed exactly once;
   *  - `resolveStreakMilestoneCelebration` requires an EXACT milestone hit
   *    and refuses an inexact (`complete: false`) streak;
   *  - `claimStreakMilestoneCelebration` is an atomic read-prune-write, so a
   *    duplicate finalize callback, a re-sync or an app restart loses the
   *    claim and stays silent — while a broken-and-rebuilt streak releases
   *    its milestones and can legitimately celebrate again.
   *
   * Everything is best-effort: the workout is already durable, so any
   * failure here is swallowed and simply costs the animation.
   */
  const maybeCelebrateStreakMilestone = async () => {
    const streakAfter = streakAfterCompletionRef.current;
    // Consume it immediately: a second call for the same completion (retry,
    // duplicate callback) must not find a value to act on.
    streakAfterCompletionRef.current = null;
    if (!streakAfter || !user) return;
    try {
      const candidate = resolveStreakMilestoneCelebration({
        current: streakAfter.current,
        complete: streakAfter.complete,
        alreadyCelebrated: await readCelebratedStreakMilestones(user.uid),
      });
      if (!candidate) {
        // Not a milestone, but still a confirmed completion: let a streak
        // that broke release its old milestones now, so the next real
        // milestone is not silently blocked by a previous run's record.
        await pruneStreakMilestoneCelebrations({ uid: user.uid, current: streakAfter.current });
        return;
      }
      const claimed = await claimStreakMilestoneCelebration({
        uid: user.uid,
        milestone: candidate.milestone,
        current: streakAfter.current,
      });
      if (!claimed || !appShellMountedRef.current) return;
      setStreakCelebration({ celebration: candidate });
    } catch (error) {
      logWarn('workout', 'streak_milestone_celebration_failed', { error });
    }
  };

  // A food entry is the OTHER way a day becomes valid. The signal is
  // debounced so a user adding several foods in a row gets at most one
  // refresh and one celebration, and so nothing pops while they are still
  // mid-entry. The streak is always RE-DERIVED, never incremented.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const unsubscribe = subscribeToNutritionActivity(() => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        void reloadDailyStreak().then((refreshed) => {
          if (!refreshed) return;
          streakAfterCompletionRef.current = refreshed;
          return maybeCelebrateStreakMilestone();
        });
      }, NUTRITION_STREAK_SETTLE_MS);
    });
    return () => {
      if (timer) clearTimeout(timer);
      unsubscribe();
    };
    // `maybeCelebrateStreakMilestone` and `reloadDailyStreak` are stable
    // enough for this subscription's lifetime; re-subscribing on every
    // render would drop in-flight debounces.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reloadDailyStreak]);

  const finishWorkoutSession = async () => {
    await runWorkoutCompletionSingleFlight(finishSessionInFlightRef, async () => {
      if (!workoutInProgress) {
        setTab('home');
        return;
      }
      // On the success surface the durable result is already authoritative;
      // the Home CTA must not start a second completion merely because the
      // in-flight-only ref was correctly released after settlement.
      const result = workoutCompletionResult
        ?? (workoutCompletionRef.current
          ? await workoutCompletionRef.current
          : await runWorkoutCompletion(false));
      if (result === 'COMPLETED' || result === 'LIFECYCLE_FOLLOW_UP_FAILED') {
        await Promise.all([
          workoutHomeSyncRef.current,
          workoutCompletionFollowUpRef.current,
        ]);
        logInfo('workout_performance', 'home_ready_after_completion', {
          timestampMs: Date.now(),
          durationFromDurableMs: durableCompletionReachedAtMs === null
            ? null
            : Date.now() - durableCompletionReachedAtMs,
        });
      }
      const navigated = applyWorkoutCompletionNavigation(result, () => {
        logInfo('workout', 'workout_done_navigation_allowed', {
          executionId: execution.execution?.executionId,
          sessionIndex: activeSessionIndex,
          result,
        });
        endWorkoutSession();
        if (orphanRecoveryInProgressRef.current) {
          orphanRecoveryInProgressRef.current = false;
          void recovery.recheck().catch(() => undefined);
        }
        setWorkoutInProgress(false);
        setRecoveredSessionPlan(null);
        setWorkoutExecutionVisible(false);
        setWorkoutStartAttempt(null);
        setTab('home');
      });
      if (navigated) {
        workoutCompletionRef.current = null;
        workoutFinalizationInputRef.current = { mode: 'NORMAL' };
        workoutFinalizationProgressAttemptRef.current?.dispose();
        workoutFinalizationProgressAttemptRef.current = null;
        setWorkoutFinalizationProgress('WAITING');
        workoutHomeSyncRef.current = null;
        setWorkoutCompletionResult(null);
        setWorkoutCompletionFailureCategory(null);
        setDurableCompletionReachedAtMs(null);
      }
    });
  };

  // Abandon is already the terminal domain mutation. It must only tear down
  // the local workout surface; routing it through finishWorkoutSession would
  // ask the finalizer to finish an ABANDONED record; server authority
  // correctly rejects that as execution_not_finishable.
  const discardWorkout = async () => {
    const result = await runWorkoutDiscardFlow({
      abandon: execution.abandon,
      refreshProjection: evolution.refreshProjection,
      onProjectionFailure: (error) => {
        logWarn('workout_evolution', 'discard_projection_refresh_failed', {
          errorCode: errorCode(error),
        });
      },
    });
    if (result.ok) void widgetSnapshotSync.resyncNow();
    return result;
  };

  const leaveDiscardedWorkout = async () => {
    endWorkoutSession();
    if (orphanRecoveryInProgressRef.current) {
      orphanRecoveryInProgressRef.current = false;
      void recovery.recheck().catch(() => undefined);
    }
    setWorkoutInProgress(false);
    setRecoveredSessionPlan(null);
    setWorkoutExecutionVisible(false);
    setWorkoutStartAttempt(null);
    workoutCompletionRef.current = null;
    workoutFinalizationInputRef.current = { mode: 'NORMAL' };
    workoutFinalizationProgressAttemptRef.current?.dispose();
    workoutFinalizationProgressAttemptRef.current = null;
    setWorkoutFinalizationProgress('WAITING');
    workoutHomeSyncRef.current = null;
    setWorkoutCompletionResult(null);
    setWorkoutCompletionFailureCategory(null);
    setDurableCompletionReachedAtMs(null);
    setFinishingSession(false);
    setTab('home');
  };

  // Stable setter intents keep unrelated persistent screens out of tab updates.
  const screenActions = useMemo(() => ({
    openAssessment: () => setShowAssessment(true),
    closeAssessment: () => setShowAssessment(false),
    openSettings: () => setShowSettings(true),
    closeSettings: () => setShowSettings(false),
    openSecurity: () => setShowSecurity(true),
    closeSecurity: () => setShowSecurity(false),
    openNotificationSettings: () => setShowNotificationSettings(true),
    closeNotificationSettings: () => setShowNotificationSettings(false),
    openConnectedApps: () => setShowConnectedApps(true),
    closeConnectedApps: () => setShowConnectedApps(false),
    openAccountSettings: () => setShowAccountSettings(true),
    closeAccountSettings: () => setShowAccountSettings(false),
    openChangePassword: () => setShowChangePassword(true),
    closeChangePassword: () => setShowChangePassword(false),
    openDeleteAccount: () => setShowDeleteAccount(true),
    closeDeleteAccount: () => setShowDeleteAccount(false),
    openEditProfile: () => setShowEditProfile(true),
    closeEditProfile: () => setShowEditProfile(false),
    openMyPlan: () => setShowMyPlan(true),
    closeMyPlan: () => setShowMyPlan(false),
    openSubscriptionCenter: () => setShowSubscriptionCenter(true),
    closeSubscriptionCenter: () => setShowSubscriptionCenter(false),
    openEvolutionUnlock: () => setShowEvolutionUnlock(true),
    closeEvolutionUnlock: () => setShowEvolutionUnlock(false),
    openProfile: () => setTab('profile'),
    openProgress: () => setTab('progress'),
    openAgenda: () => setAgendaEditorOpen(true),
    closeAgenda: () => setAgendaEditorOpen(false),
    openHomeCases: () => setSupportRoute({ name: 'cases', origin: 'home' }),
    openHelp: () => setSupportRoute({ name: 'help' }),
    closeSupport: () => setSupportRoute(null),
    supportSuccess: () => setSupportRoute({ name: 'success' }),
    reportProblem: () => { setLastFormRoute({ type: 'BUG' }); setSupportRoute({ name: 'form', type: 'BUG' }); },
    sendSuggestion: () => { setLastFormRoute({ type: 'FEEDBACK' }); setSupportRoute({ name: 'form', type: 'FEEDBACK' }); },
    renewSubscription: () => { setShowSubscriptionCenter(false); setShowPremium(true); },
    openArticle: (article: HelpArticle) => { setLastArticle(article); setSupportRoute({ name: 'article', article }); },
    openTicket: (subject: string) => { setLastFormRoute({ type: 'SUPPORT', subject }); setSupportRoute({ name: 'form', type: 'SUPPORT', subject }); },
    openHelpCases: () => setSupportRoute({ name: 'cases', origin: 'help' }),
    talkToSupport: () => { setLastFormRoute({ type: 'SUPPORT' }); setSupportRoute({ name: 'form', type: 'SUPPORT' }); },
  }), [setTab, setShowPremium]);

  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.background }}>
      {/*
        Main-tab lifecycle policy (docs/23_navegacao_e_lifecycle.md): Home,
        Progress and Profile are lazy-mounted + kept alive + materialized
        via `PersistentScreen` — each mounts (Progress/Profile: prewarmed
        ahead of the user's tap) and then stays mounted AND laid out
        (`inactiveMode="materialized"`, never `display:'none'`), only
        toggling opacity/interactivity, so switching tabs back and forth
        never re-triggers a mount *or* a first-layout/paint cycle. Home
        needs no `prewarm` — it's active from the very first render, so it's
        never in a "not yet laid out" state to begin with. Workout uses a
        narrower lifecycle: it mounts only for a real active session, then
        remains mounted while minimized so its exercise/set state and timer
        survive the trip to Home. Do NOT change any of the three below back to a bare
        `tab === 'x' && <Screen/>`, and do NOT give them `inactiveMode`
        `'detached'` — both are exactly the patterns that caused the
        intermittent entry flicker this architecture replaces.
      */}
      <View
        style={{ flex: 1 }}
        pointerEvents={homeVisible ? 'auto' : 'none'}
        accessibilityElementsHidden={!homeVisible}
        importantForAccessibility={homeVisible ? 'auto' : 'no-hide-descendants'}
      >
        <PersistentScreen traceScreen="home" active={tab === 'home'} activeStyle={FULL_BLEED.tab} inactiveMode="materialized">
          <HomeScreen
            prescription={prescription}
            loading={prescriptionLoading && prescription.status !== 'SUCCESS'}
            generating={generatingWorkout}
            scheduleResolution={schedule.resolution}
            workoutInProgress={workoutInProgress}
            activeWorkoutSessionIndex={activeSessionIndex}
            activeRest={activeRest}
            restRunning={restStatus === 'running' && activeRest !== null}
            onStart={requestStartWorkout}
            advanceWorkoutTarget={advanceTarget}
            onAdvanceWorkout={requestAdvanceWorkout}
            onOpenProfile={screenActions.openProfile}
            onOpenSupportCases={screenActions.openHomeCases}
            unreadSupportCasesCount={unreadSupportCases.count}
            evolutionViewModel={homeEvolutionViewModel}
            evolutionDiff={evolution.diff}
            onOpenEvolution={screenActions.openEvolutionUnlock}
            frequencyWindow={frequencyPresentation.source === 'AUTHORITATIVE' ? frequencyPresentation.value : null}
            weeklyFrequency={activitySnapshot.weeklyFrequency}
            frequencyLoading={frequencyWindow.loading}
            frequencySource={frequencyPresentation.source === 'CACHE' ? 'CACHE'
              : frequencyWindow.loading ? 'CURRENT_SESSION' : 'AUTHORITATIVE'}
            frequencyCanGoNext={frequencyWindow.canGoNext}
            onFrequencyPrev={frequencyWindow.goPrev}
            onFrequencyNext={frequencyWindow.goNext}
            dietState={homeDiet.state}
            onOpenDiet={() => selectTab('nutrition')}
            onLogMeal={() => {
              // Straight into the Dieta tab's own register-meal flow, through
              // the same navigation request deep links and notifications use.
              setNutritionNavigationRequest((current) => ({
                destination: 'register',
                nonce: (current?.nonce ?? 0) + 1,
              }));
              selectTab('nutrition');
            }}
            onRetryDiet={homeDiet.retry}
            snapshotFrequencyWindow={frequencyPresentation.source === 'CACHE' ? frequencyPresentation.value : null}
            snapshotFrequencyThrough={cachedFrequency ? homePresentationSnapshot?.sections.frequency.throughLocalDate : undefined}
            snapshotPresentationActive={snapshotPresentationActive}
            todayActionsReady={canUseTodayActions({
              snapshotExists: Boolean(cachedFrequency),
              todayStatus: homeInitialReadiness.today,
              programInstanceId: activeProgram?.programInstanceId ?? null,
              scheduleMatchesActiveProgram: schedule.matchesActiveProgram,
            })}
            todayStatus={homeInitialReadiness.today}
            onSnapshotLayoutCommitted={onSnapshotLayoutCommitted}
            homeInitialDataSettled={homeInitialDataSettled}
            homeInitialVisualReady={homeInitialVisualReady}
            onInitialLayoutCommitted={onInitialLayoutCommitted}
            streak={homeStreakForDisplay}
            dailyStreak={dailyStreakForDisplay}
            ringCelebrationRequest={ringCelebrationRequest}
            onRingCelebrationFinished={handleRingCelebrationFinished}
            ajMomentsAllowed={ajMomentsAllowed}
          />
        </PersistentScreen>
        <PersistentScreen traceScreen="nutrition" active={tab === 'nutrition' && nutritionEnabled === true} activeStyle={FULL_BLEED.tab} inactiveMode="materialized">
          {/* Keyed on uid, same reasoning as `RestSessionProvider`/
              `NotificationSettingsScreen` above: an account switch must fully
              unmount/remount this subtree so no profile/plan/diary data from
              the previous account can ever be visible under the new one —
              structural guarantee via React's mount contract, not a
              render-phase workaround (`docs/audits/
              visual-integrity-foundation-hardening.md` §2, Etapa 2.2). */}
          <NutritionShell
            key={user?.uid ?? 'signed-out'}
            navigationRequest={nutritionNavigationRequest}
            onOpenProgress={screenActions.openProgress}
          />
        </PersistentScreen>
        <NutritionGenerationDevTools visible={tab === 'nutrition'} />
        <EvolutionDebugPanel
          visible={tab === 'home'}
          activePresetId={evolutionDebugPreset?.id ?? null}
          onSelect={setEvolutionDebugPreset}
          canTriggerCelebration={prescription.status === 'SUCCESS'}
          onTriggerCelebration={triggerEvolutionCelebrationDebug}
          onTriggerRingCelebration={triggerRingCelebrationDebug}
          streakFlamePreviewDays={streakFlamePreviewDays}
          onPreviewStreakFlame={setStreakFlamePreviewDays}
          onTriggerStreakEvolve={triggerStreakEvolveDebug}
        />
        {/*
          __DEV__-only preview of the AJ assistant's three moments. Gated by
          the SAME `ajMomentsAllowed` the real paused-cycle moment uses, so a
          preview can never mount a second native Modal on top of a real
          overlay (the missed decision, session recovery, a confirmation, a
          settings sheet) — exactly what `startWorkoutFlow`'s single state
          machine exists to prevent.
        */}
        <AjDebugPanel visible={ajMomentsAllowed} />
        {tab === 'workout' && workoutStartAttempt && (
          <WorkoutStartVisibilityMetric
            key={workoutStartAttempt.id}
            attempt={workoutStartAttempt}
            onMeasured={clearWorkoutStartAttempt}
          />
        )}
        {tab === 'workout' && (workoutStartPending || execution.starting || (workoutInProgress && !execution.execution)) && (
          <FullScreenLoading accessibilityLabel={t('preparing.title')} />
        )}
        {/* Covers TreinoScreen until BOTH `prescription` AND `schedule` have
            settled — not just `prescription`. `schedule.resolution` starts
            at a placeholder (`PROGRAM_NOT_AVAILABLE`, see
            `useWorkoutSchedule.ts`) and only resolves after `reload()`'s own
            `await loadScheduleConfig(uid)` — a real async gap, same shape as
            every other source Home's `homeInitialReadiness` already waits
            for (`scheduleLoading: schedule.loading || !schedule.matchesActiveProgram`,
            identical expression reused here on purpose). Without this,
            TreinoScreen activated as soon as `prescription` alone succeeded,
            rendering `TreinoTodayBlock` from the placeholder resolution
            first (no session, no muscle map, generic card) and visibly
            swapping to the real session/muscle representation a moment
            later — the confirmed Treino artifact from manual validation
            (`docs/audits/visual-integrity-foundation-hardening.md`,
            validação pós-Etapa-2.2). */}
        {tab === 'workout' && !workoutInProgress && !workoutStartPending && !execution.starting
          && (prescription.status !== 'SUCCESS' || isWorkoutScheduleLoading(schedule)) && (
          <FullScreenLoading accessibilityLabel={t('preparing.title')} />
        )}
        {/* TREINO hub: persistent+materialized like Home/Nutrition above —
            docs/23_navegacao_e_lifecycle.md §15. Previously a bare
            `tab === 'workout' && <TreinoScreen/>`, which remounted (and
            re-laid-out) the header/ticker on every single tab entry — the
            exact "artefato de navegação" the rest of this file's
            `PersistentScreen` usages already eliminated elsewhere. `active`
            keeps the same gating the old conditional used (not starting, a
            resolved plan, and not covered by the full-screen execution
            surface); the screen itself never needs `prewarm` since
            `prescription` already resolves before the user can reach this
            tab from Home. */}
        <PersistentScreen
          traceScreen="workout"
          active={tab === 'workout' && !workoutStartPending && prescription.status === 'SUCCESS'
            && (!workoutInProgress || !workoutExecutionVisible)}
          activeStyle={FULL_BLEED.tab}
          inactiveMode="materialized"
        >
          {treinoHubPlan && (
            <TreinoScreen
              sex={sex}
              plan={treinoHubPlan}
              resolution={schedule.resolution}
              completedTodaySessionIndex={schedule.completedTodaySessionIndex}
              scheduleConfig={schedule.config}
              workoutInProgress={workoutInProgress}
              startPending={workoutStartPending || execution.starting}
              onStart={requestStartWorkout}
              onOpenAgendaEditor={screenActions.openAgenda}
              onReposition={requestReposition}
              onOpenProfile={screenActions.openProfile}
              pilotEnrolled={schedule.pilotEnrolled}
              evolutionViewModel={evolution.viewModel}
              weekOverview={activitySnapshot.week}
              // The same target/intent Home's Today card gets, so "adiantar
              // treino" is one decision and one confirmation, reachable from
              // either screen.
              advanceWorkoutTarget={advanceTarget}
              onAdvanceWorkout={requestAdvanceWorkout}
            />
          )}
        </PersistentScreen>
        {tab === 'workout' && !workoutInProgress && agendaEditorOpen && activeProgram && (
          <TreinoAgendaSheet
            initialScheduleMode={schedule.config?.scheduleMode ?? 'fixed'}
            initialTrainingDays={schedule.config?.trainingDays ?? []}
            currentFrequency={activeProgram.prescribedTrainingFrequency ?? activeProgram.prescribedStructuredDays ?? activeProgram.sessions.length}
            // Keyed on the LIFECYCLE's current level, never the (possibly
            // years-old) questionnaire answer: a promotion lifts the ceiling
            // the moment `currentTrainingLevel` moves, with nothing to migrate.
            // A12 (Etapa 2C): also keyed on the active program's own sealed
            // `population`/`templateSourceVersion` (zero new reads — both
            // already loaded), so a special-population account (e.g.
            // pregnancy) is never offered a frequency its own catalog would
            // silently clamp at generation time, only to have ADAPT reject it.
            maxDays={maxSupportedWeeklyDays({
              currentTrainingLevel: evolution.currentTrainingLevel,
              population: activeProgram.population,
              version: generationVersionForActiveProgram(activeProgram.templateSourceVersion),
            })}
            // Same week, same letters and same "próximo treino" the faixa da
            // semana (`TreinoScreen`) is already showing behind the sheet —
            // the inputs, not a second reading of them.
            weekOverview={activitySnapshot.week}
            sessions={activeProgram.sessions}
            resolution={schedule.resolution}
            nextSessionIndex={effectiveNextSessionIndex(schedule.resolution)}
            todayLocalDate={localDateInTimezone(new Date(), schedule.config?.timezone ?? deviceTimezone())}
            onClose={screenActions.closeAgenda}
            onSave={handleSaveAgenda}
            onChangeFrequency={handleChangeFrequency}
          />
        )}
        {workoutInProgress && !workoutStartPending && !execution.starting && execution.execution && prescription.status === 'SUCCESS' && (
          <View
            pointerEvents={tab === 'workout' && workoutExecutionVisible ? 'auto' : 'none'}
            accessibilityElementsHidden={tab !== 'workout' || !workoutExecutionVisible}
            importantForAccessibility={tab === 'workout' && workoutExecutionVisible ? 'auto' : 'no-hide-descendants'}
            style={[
              FULL_BLEED.tab,
              {
                opacity: tab === 'workout' && workoutExecutionVisible ? 1 : 0,
                zIndex: tab === 'workout' && workoutExecutionVisible ? 1 : 0,
              },
            ]}
          >
            <WorkoutScreen
              sex={sex}
              key={execution.execution.executionId}
              navigationPerfActive={tab === 'workout' && workoutExecutionVisible}
              plan={recoveredSessionPlan ?? prescription.plan}
              sessionIndex={activeSessionIndex}
              recoveredDraft={execution.recoveredDraft}
              reconciliationRevision={execution.reconciliationRevision}
              execution={execution.execution}
              workoutStartedAtMs={execution.workoutStartedAtMs}
              syncingSets={execution.syncingSets}
              hasUnreconciledMutations={execution.hasUnreconciledMutations}
              onDone={finishWorkoutSession}
              onRetryCompletion={() => { void retryWorkoutCompletion(); }}
              onDiscarded={leaveDiscardedWorkout}
              onMinimize={() => { setWorkoutExecutionVisible(false); setTab('home'); }}
              // Docs §8: `WorkoutScreen` awaits this before navigating away
              // (then calls `onDiscarded`, never the finish callback) —
              // abandon must be a durable, persisted fact before the UI
              // treats the session as gone. Never fire-and-forget here.
              onAbandon={discardWorkout}
              onCardioCompleted={async (actualDurationSeconds) => {
                const result = await runWorkoutCompletion(false, actualDurationSeconds, 'NORMAL');
                return result === 'COMPLETED'
                  ? { ok: true as const }
                  : { ok: false as const, error: new Error(result) };
              }}
              onEarlyFinish={async () => {
                const result = await runWorkoutCompletion(false, undefined, 'EARLY');
                return result === 'COMPLETED'
                  ? { ok: true as const }
                  : { ok: false as const, error: new Error(result) };
              }}
              onSetLogged={(exerciseIndex, setIndex, weightKg, actualReps) =>
                execution.recordSet(exerciseIndex, setIndex, weightKg, actualReps ?? null)}
              onCompletedSetEdited={(exerciseIndex, setIndex, patch) =>
                execution.editCompletedSet(exerciseIndex, setIndex, patch)}
              manualSubstitutionContext={manualSubstitutionContextState.context}
              manualSubstitutionContextStatus={manualSubstitutionContextState.status}
              onRetryManualSubstitutionContext={retryManualSubstitutionContext}
              onApplySubstitution={async ({ exerciseIndex, requestedExerciseId, scope }) => {
                if (!execution.execution) {
                  return { ok: false, error: new Error('NO_ACTIVE_EXECUTION') };
                }
                try {
                  await applyExerciseSubstitution({
                    executionId: execution.execution.executionId,
                    exerciseIndex,
                    requestedExerciseId,
                    scope,
                  });
                  return { ok: true };
                } catch (error) {
                  // Diagnostic hotfix (2026-09 QA): the previous log here
                  // ({ exerciseIndex } only) hid the actual `httpsCallable`
                  // failure reason behind a generic "exercise_substitution_failed"
                  // — indistinguishable from a callable that doesn't exist yet
                  // (functions/not-found), an App Check rejection, an auth
                  // failure, or a genuine candidate rejection from the server
                  // resolver. `code`/`message` are the Firebase Functions SDK's
                  // own closed, non-PII error surface (same extraction pattern
                  // as `accountDeletionReauth.ts`'s `getFirebaseErrorCode`) —
                  // never the request payload, never a stack trace.
                  const code = typeof error === 'object' && error !== null && 'code' in error
                    ? String((error as { code: unknown }).code)
                    : 'unknown';
                  const message = typeof error === 'object' && error !== null && 'message' in error
                    ? String((error as { message: unknown }).message)
                    : 'unknown';
                  logWarn('workout', 'exercise_substitution_failed', { exerciseIndex, scope, code, message });
                  return { ok: false, error };
                }
              }}
              finishing={finishingSession}
              finalizationProgress={workoutFinalizationProgress}
              completionConfirmed={workoutCompletionResult === 'COMPLETED'
                || workoutCompletionResult === 'LIFECYCLE_FOLLOW_UP_FAILED'}
              durableCompletionReachedAtMs={durableCompletionReachedAtMs}
              completionFailed={workoutCompletionResult === 'EXECUTION_FAILED'
                || workoutCompletionResult === 'SCHEDULE_FAILED'}
              completionFailureCategory={workoutCompletionFailureCategory}
              onSessionCompleted={({ recovery, mode }) => {
                void runWorkoutCompletion(recovery, undefined, mode);
              }}
            />
          </View>
        )}
        <PersistentScreen
          traceScreen="progress"
          active={tab === 'progress'}
          prewarm={prewarmed.PROGRESS}
          activeStyle={FULL_BLEED.tab}
          inactiveMode="materialized"
        >
          <ProgressScreen
            onOpenAssessment={screenActions.openAssessment}
            onStartWorkout={requestStartWorkout}
            onOpenProfile={screenActions.openProfile}
          />
        </PersistentScreen>
        <PersistentScreen
          traceScreen="profile"
          active={tab === 'profile'}
          prewarm={prewarmed.PROFILE}
          activeStyle={FULL_BLEED.tab}
          inactiveMode="materialized"
        >
          <ProfileScreen
            onOpenAssessment={screenActions.openAssessment}
            onOpenEditProfile={screenActions.openEditProfile}
            onOpenSettings={screenActions.openSettings}
            onOpenMyPlan={screenActions.openMyPlan}
            evolutionViewModel={evolution.viewModel}
            onOpenEvolution={screenActions.openEvolutionUnlock}
          />
        </PersistentScreen>
      </View>
      {/*
        Always mounted (when not on Workout) instead of gated by
        `!overlayOpen`: unmounting the tab bar shrinks its flex-sibling by
        the tab bar's height, so the screen underneath an overlay resized
        (~758px -> ~874px) every time an overlay opened/closed — see
        docs/23_navegacao_e_lifecycle.md "Overlays: estabilidade de
        geometria". Overlays are always fully opaque + position:absolute
        covering the whole viewport, so the tab bar staying laid out (just
        untouchable/inaccessible) underneath is never visible.
      */}
      {!(tab === 'workout' && (workoutExecutionVisible || workoutStartPending || execution.starting)) && (
        <View
          pointerEvents={overlayOpen || !homeInitialVisualReady ? 'none' : 'auto'}
          accessibilityElementsHidden={overlayOpen || !homeInitialVisualReady}
          importantForAccessibility={overlayOpen || !homeInitialVisualReady ? 'no-hide-descendants' : 'auto'}
        >
          <TabBar tab={tab} setTab={selectTab} nutritionVisible={nutritionEnabled === true} />
        </View>
      )}
      <StartWorkoutConfirmation
        visible={startWorkoutFlow === 'confirmation' && !workoutInProgress}
        prescription={prescription}
        resolution={schedule.resolution}
        sessionIndex={startSessionOverride ?? (schedule.resolution.status === 'SESSION_READY'
          ? schedule.resolution.sessionIndex
          : 0)}
        loading={prescriptionLoading}
        onCancel={() => { setStartSessionOverride(null); setStartWorkoutFlow('idle'); }}
        onConfirm={startWorkout}
        generating={generatingWorkout}
        onGenerate={() => { void generateWorkout(); }}
      />
      <AdvanceWorkoutConfirmation
        visible={showAdvanceWorkoutConfirmation && advanceTarget !== null && !workoutInProgress}
        target={advanceTarget}
        onCancel={() => setShowAdvanceWorkoutConfirmation(false)}
        onConfirm={() => { void startAdvancedWorkout(); }}
      />
      {/*
        Only ever opened from `requestStartWorkout` (a real "iniciar treino"
        attempt) — never auto-shown on Home mount just because the Schedule
        Engine detected a gap (docs/workout-lifecycle/03_SCHEDULE_ENGINE.md
        §Sessão perdida). Detection/persistence of `pendingMissDecision`
        still happens eagerly inside `resolveTodaysSchedule` regardless of
        whether this is visible — only the DECISION's timing moved, not the
        detection's. Same `startWorkoutFlow` state as
        StartWorkoutConfirmation above, so the two can never both be
        `visible` at once.
      */}
      <WorkoutExecutionPendingModal
        error={startWorkoutError}
        resolving={resolvingPendingExecution}
        onAbandonPrevious={(id) => { void resolvePendingExecutionAndRetry(id); }}
        onContactSupport={() => {
          setStartWorkoutError(null);
          setSupportRoute({ name: 'form', type: 'SUPPORT', subject: t('pendingExecution.supportSubject') });
        }}
        onCancel={() => setStartWorkoutError(null)}
      />
      {/*
        Workout Recovery / Resume após process death (docs) — proactive,
        bootstrap-time detection, rendered independent of `startWorkoutFlow`
        so it can appear before the user taps anything at all. Takes
        precedence over Missed Session and every other overlay (see
        `overlayOpen`/`requestStartWorkout` above).
      */}
      {homeInitialVisualReady ? (
        <WorkoutSessionRecoveryModal
          state={recovery.state}
          canResume={recoveryCanResume}
          canFinalize={recoveryCanFinalize}
          resuming={recoveryAction === 'resuming'}
          finishing={recoveryAction === 'finishing'}
          discarding={recoveryAction === 'discarding'}
          finishError={recoveryFinishError}
          evidenceRequired={workoutCompletionFailureCategory === 'EVIDENCE_REQUIRED'}
          discardError={recoveryDiscardError}
          onResume={() => { void handleResumeRecovery(); }}
          onFinish={handleFinishRecovery}
          onDiscard={() => { void handleDiscardRecovery(); }}
          onAcknowledgeMissing={acknowledgeMissingRecovery}
          onChooseLegacy={(executionId) => { void recovery.chooseLegacyExecution(executionId); }}
        />
      ) : null}
      {/*
        Both beats of the missed-session conversation (ask, then confirm the
        committed outcome) are ONE overlay on purpose. Handing over between
        two native Modals would mean presenting one while the other is still
        dismissing — iOS drops that, and the second screen never appears.
        `missedResolved` is still its own `startWorkoutFlow` value, so this
        can never be `visible` alongside StartWorkoutConfirmation.
      */}
      {/* Decision 2.b, pilot-gated by construction rather than by a flag.
          For an ENROLLED account `resolveFreeSchedule` never reports
          `MISSED_SESSION_DECISION_REQUIRED`, so `startWorkoutFlow` has no path
          to `missedDecision` and this stays closed — nothing is owed, so there
          is nothing to decide. For every OTHER account the legacy resolver can
          still produce that status, and the modal must still open and be
          actionable (see `resolveMiss`'s own gate). */}
      <MissedSessionDecisionModal
        /*
         * BOTH beats of the same AjMoment, which is why this is not just
         * `=== 'missedDecision'`. The component renders beat 2 from its
         * `resolved` prop (`step={letter ? 'resolved' : 'decision'}`), and
         * that prop is only non-null while `startWorkoutFlow` is
         * `missedResolved` — so gating visibility on the decision beat alone
         * made the modal vanish at the exact moment it should have said what
         * changed and offered to start the session. Found in the Simulator:
         * answering "Sim, refazer hoje" closed everything and the Home fell
         * back to the rotation pointer, offering the NEXT session instead of
         * the recovered one.
         *
         * `StartWorkoutConfirmation` is gated on `'confirmation'`, so the two
         * overlays still can never be visible at once.
         */
        visible={startWorkoutFlow === 'missedDecision' || startWorkoutFlow === 'missedResolved'}
        pending={missedDecisionPending}
        refreshing={schedule.loading}
        error={missedDecisionError}
        resolved={startWorkoutFlow === 'missedResolved' ? missedResolved : null}
        onChoose={(decision) => { void handleMissDecision(decision); }}
        onCancel={cancelMissDecision}
        onStartResolved={() => {
          setMissedResolved(null);
          setStartWorkoutFlow('confirmation');
        }}
      />
      {pendingHealthIntegrationConfirmation.visible && user && (
        <PendingHealthIntegrationConfirmationSheet
          uid={user.uid}
          onResolved={pendingHealthIntegrationConfirmation.resolve}
        />
      )}
      <Modal
        visible={showEvolutionUnlock
          && (evolution.viewModel.kind === 'EVOLUTION_READY'
            || evolution.viewModel.kind === 'EVOLUTION_DEFERRED'
            || evolution.viewModel.kind === 'AUTO_ACTIVATION_NOTICE')}
        animationType={reduceMotion ? 'none' : 'slide'}
        presentationStyle="pageSheet"
        onRequestClose={() => {
          if (evolution.viewModel.kind === 'AUTO_ACTIVATION_NOTICE') {
            void evolution.acknowledgeAutoActivation();
          }
          setShowEvolutionUnlock(false);
        }}
      >
        {(evolution.viewModel.kind === 'EVOLUTION_READY'
          || evolution.viewModel.kind === 'EVOLUTION_DEFERRED'
          || evolution.viewModel.kind === 'AUTO_ACTIVATION_NOTICE') ? (
          <EvolutionUnlockScreen
            viewModel={evolution.viewModel}
            diff={evolution.diff}
            currentPlan={prescription.status === 'SUCCESS' ? prescription.plan : null}
            pendingPlan={evolution.pendingPlan}
            actionPending={evolution.actionPending}
            actionError={evolution.actionError}
            onStart={() => {
              // Capture the plan pair BEFORE activating — once `evolution.start()`
              // resolves, `prescription.plan` will already be the new plan and
              // `evolution.pendingPlan` will be cleared, so the celebration/reveal
              // flow needs its own frozen snapshot, not a live read.
              const capturedCurrentPlan = prescription.status === 'SUCCESS' ? prescription.plan : null;
              const capturedPendingPlan = evolution.pendingPlan;
              const capturedDiff = evolution.diff;
              const capturedViewModel = evolution.viewModel;
              void evolution.start().then(async (activated) => {
                if (!activated) return;
                await reloadPrescription();
                setShowEvolutionUnlock(false);
                if (capturedCurrentPlan && capturedPendingPlan
                  && (capturedViewModel.kind === 'EVOLUTION_READY' || capturedViewModel.kind === 'EVOLUTION_DEFERRED')) {
                  // Visual-only prologue: play the Home cycle ring's
                  // "evolution reached" celebration first; the existing
                  // full-screen celebration/reveal flow (unchanged) only
                  // starts once that finishes (`handleRingCelebrationFinished`).
                  setTab('home');
                  onRingCelebrationFinishedRef.current = () => {
                    setEvolutionCelebration({
                      type: capturedViewModel.pending.type,
                      cycleNumber: capturedViewModel.summary.cycleNumber,
                      levelLabel: t(`evolution:level.${capturedViewModel.pending.toLevel}`),
                      currentPlan: capturedCurrentPlan,
                      newPlan: capturedPendingPlan,
                      exerciseReplacements: capturedDiff?.exerciseReplacements ?? [],
                      swapCount: capturedDiff?.exerciseReplacements.length ?? 0,
                      phase: 'celebrating',
                    });
                  };
                  setRingCelebrationRequest({ token: Date.now() });
                }
              });
            }}
            onDefer={() => {
              void evolution.defer().then((deferred) => {
                if (deferred) setShowEvolutionUnlock(false);
              });
            }}
            onClose={() => {
              if (evolution.viewModel.kind === 'AUTO_ACTIVATION_NOTICE') {
                void evolution.acknowledgeAutoActivation();
              }
              setShowEvolutionUnlock(false);
            }}
          />
        ) : null}
      </Modal>
      {streakCelebration && (
        <View style={{ position: 'absolute', inset: 0, zIndex: FULL_BLEED.overlayZ80.zIndex }}>
          <StreakEvolveScreen
            celebration={streakCelebration.celebration}
            onContinue={() => setStreakCelebration(null)}
          />
        </View>
      )}
      {evolutionCelebration?.phase === 'celebrating' && (
        <View style={{ position: 'absolute', inset: 0, zIndex: FULL_BLEED.overlayZ80.zIndex }}>
          <EvolutionCelebration
            type={evolutionCelebration.type}
            cycleNumber={evolutionCelebration.cycleNumber}
            levelLabel={evolutionCelebration.levelLabel}
            swapCount={evolutionCelebration.swapCount}
            onDone={handleEvolutionCelebrationDone}
          />
        </View>
      )}
      {evolutionCelebration?.phase === 'reveal' && (
        <View style={{ position: 'absolute', inset: 0, zIndex: FULL_BLEED.overlayZ80.zIndex }}>
          <NewPlanRevealScreen
            type={evolutionCelebration.type}
            cycleNumber={evolutionCelebration.cycleNumber}
            levelLabel={evolutionCelebration.levelLabel}
            currentPlan={evolutionCelebration.currentPlan}
            newPlan={evolutionCelebration.newPlan}
            locale={i18n.language}
            exerciseReplacements={evolutionCelebration.exerciseReplacements}
            onClose={() => setEvolutionCelebration(null)}
            onBegin={() => setEvolutionCelebration(null)}
          />
        </View>
      )}
      {/*
        Settings, Security, Assessment, EditProfile, Consistency, Support
        (help/success halves) and SubscriptionCenter are the secondary
        screens audited safe for prewarm + materialized keep-alive so far
        (docs/23_navegacao_e_lifecycle.md §5/§14) — each either has zero
        `useEffect`, or had its mount-tied effect migrated to
        `useScreenFocusEffect` (see AssessmentScreen/SubscriptionCenterScreen)
        and its form fields migrated to an explicit activation reset (see
        EditProfileScreen/SupportFormScreen). Every other secondary screen
        below is still a bare `{showX && (...)}` conditional (ephemeral) —
        each needs its own audit before it can move to this pattern.
      */}
      <PersistentScreen
        active={showAssessment}
        prewarm={prewarmed.ASSESSMENT}
        activeStyle={FULL_BLEED.overlayZ40}
        inactiveMode="materialized"
      >
        <AssessmentScreen onBack={screenActions.closeAssessment} />
      </PersistentScreen>
      <PersistentScreen
        active={showSettings}
        prewarm={prewarmed.SETTINGS}
        activeStyle={FULL_BLEED.overlayZ40}
        inactiveMode="materialized"
      >
        <SettingsScreen
          onBack={screenActions.closeSettings}
          onOpenEditProfile={screenActions.openEditProfile}
          onOpenSecurity={screenActions.openSecurity}
          onOpenNotifications={screenActions.openNotificationSettings}
          onOpenConnectedApps={screenActions.openConnectedApps}
          onOpenAccount={screenActions.openAccountSettings}
          onOpenHelpCenter={screenActions.openHelp}
          onReportProblem={screenActions.reportProblem}
          onSendSuggestion={screenActions.sendSuggestion}
        />
      </PersistentScreen>
      {/* NotificationSettingsScreen (docs/23_navegacao_e_lifecycle.md §6):
          migrated from the bare conditional above to PersistentScreen —
          it was added after that doc's migration round and had simply never
          been audited into the pattern, the exact class of entry-flicker
          the doc describes (mount always pays real native layout/paint cost
          synchronously with the tap that reveals it). `key={uid}` stays on
          the screen itself, not the wrapper: it still forces a full remount
          on account switch (unrelated to, and unaffected by, this wrapper's
          own permanent-once-mounted tracking). */}
      <PersistentScreen
        active={showNotificationSettings}
        prewarm={prewarmed.NOTIFICATION_SETTINGS}
        activeStyle={FULL_BLEED.overlayZ50}
        inactiveMode="materialized"
      >
        <NotificationSettingsScreen key={user?.uid ?? 'signed-out'} onBack={screenActions.closeNotificationSettings} />
      </PersistentScreen>
      {showConnectedApps ? (
        <View style={FULL_BLEED.overlayZ50}>
          <ConnectedAppsScreen
            key={user?.uid ?? 'signed-out'}
            onBack={screenActions.closeConnectedApps}
            onOpenHealthIntegration={() => setShowHealthIntegration(true)}
          />
        </View>
      ) : null}
      {/* Migrated from the bare conditional below to `PersistentScreen`
          (Etapa 3.1, `docs/audits/visual-integrity-global-adoption.md`) —
          confirmed on every reopen the screen's own `useHealthIntegration`
          hook unconditionally re-ran two native round-trips
          (`checkHealthAvailability`/`getGrantedHealthPermissions`) before
          `loading` flipped false, so a full-screen spinner covered a
          screen whose state was already known a second earlier. The
          screen already calls `refresh()` via its own `useScreenFocusEffect`
          (see `useHealthIntegration.ts`'s own doc comment), so it was
          already prepared for keep-alive — only the mount strategy lagged
          behind. `key={uid}` stays on the screen itself for identity
          safety, same convention as `NotificationSettingsScreen`. */}
      <PersistentScreen
        active={showHealthIntegration}
        activeStyle={FULL_BLEED.overlayZ50}
        inactiveMode="materialized"
      >
        <HealthIntegrationScreen
          key={user?.uid ?? 'signed-out'}
          weightSync={healthWeightSync}
          workoutExport={healthWorkoutExport}
          onBack={() => setShowHealthIntegration(false)}
        />
      </PersistentScreen>
      {showAccountSettings ? (
        <View style={FULL_BLEED.overlayZ50}>
          <AccountSettingsScreen
            onBack={screenActions.closeAccountSettings}
            onOpenSubscription={screenActions.openSubscriptionCenter}
            onOpenDeleteAccount={screenActions.openDeleteAccount}
          />
        </View>
      ) : null}
      <PersistentScreen
        active={showSecurity}
        prewarm={prewarmed.SECURITY}
        activeStyle={FULL_BLEED.overlayZ50}
        inactiveMode="materialized"
      >
        <SecurityScreen
          onBack={screenActions.closeSecurity}
          onOpenChangePassword={canChangePassword ? screenActions.openChangePassword : undefined}
        />
      </PersistentScreen>
      {/*
        ChangePassword (docs/23_navegacao_e_lifecycle.md §10): the visual
        shell is prewarmed + materialized like every other screen above, but
        the screen wipes its password fields when it deactivates through its
        `useScreenFocusEffect` cleanup. No password remains alive while the
        screen is materialized but inactive.
      */}
      <PersistentScreen
        active={showChangePassword && canChangePassword}
        prewarm={prewarmed.CHANGE_PASSWORD}
        activeStyle={FULL_BLEED.overlayZ60}
        inactiveMode="materialized"
      >
        <ChangePasswordScreen onBack={screenActions.closeChangePassword} />
      </PersistentScreen>
      {/* DeleteAccountScreen is a direct child of Security. Its shell is
          safe to prewarm because provider/password material exists only
          after interaction, and the flow resets on deactivation. */}
      <PersistentScreen
        active={showDeleteAccount}
        prewarm={prewarmed.DELETE_ACCOUNT}
        activeStyle={FULL_BLEED.overlayZ60}
        inactiveMode="materialized"
      >
        <DeleteAccountScreen onBack={screenActions.closeDeleteAccount} />
      </PersistentScreen>
      <PersistentScreen
        active={showEditProfile}
        prewarm={prewarmed.EDIT_PROFILE}
        activeStyle={FULL_BLEED.overlayZ50}
        inactiveMode="materialized"
      >
        <EditProfileScreen onBack={screenActions.closeEditProfile} />
      </PersistentScreen>
      {/*
        Meu Plano is a pure VIEW of `prescription`/`schedule` — the exact
        same values AppShell already resolved above for Home/Workout. It
        never mounts its own `useWorkoutPrescription`/`useWorkoutSchedule`,
        so opening it can never trigger a second reconciliation/generation
        attempt.
      */}
      {/*
        No `prewarm` — PREWARM_ROUTE_IDS (src/lib/prewarmRoutes.ts) is a
        curated, per-screen-audited list; this screen hasn't been through
        that audit. Lazy-mount + keep-alive only (same pattern as
        HelpArticleScreen/SupportFormScreen): first open pays a normal mount
        cost, every subsequent open is a pure activity toggle.
      */}
      <PersistentScreen
        active={showMyPlan}
        activeStyle={FULL_BLEED.overlayZ50}
        inactiveMode="materialized"
      >
        <MyPlanScreen
          prescription={prescription}
          loading={prescriptionLoading}
          schedule={schedule}
          onBack={screenActions.closeMyPlan}
          onRetry={() => { void reloadPrescription(); }}
        />
      </PersistentScreen>
      {/*
        Program swap (Editar agenda -> Nova divisão -> Confirmar). Not a
        `PersistentScreen`: this is a one-shot flow that must mount fresh —
        `AnalyzingScreen` starts its ramp and its task on mount, and a kept-alive
        instance would either replay a finished animation or hold a stale
        `previousPlan`. Unmounting on dismissal is the point.

        zIndex 70 sits above every settings/plan overlay above (40-60) and below
        the 80-band modals, so the swap takes the screen over without ever
        covering the app's own blocking surfaces.
      */}
      {workoutSwap ? (
        <View style={FULL_BLEED.overlayZ70}>
          {workoutSwap.phase === 'running' ? (
            <AnalyzingScreen
              variant="swap"
              run={() => runProgramSwap(workoutSwap.request, workoutSwap.previousPlan)}
              // Reached only once the ramp is full AND ADAPT reported success,
              // which is also the only way `newPlan` is populated. The `null`
              // branch is a defensive dismissal, never a preview without a plan.
              onDone={() => setWorkoutSwap((current) => (
                current?.phase === 'running' && current.newPlan
                  ? { phase: 'preview', previousPlan: current.previousPlan, newPlan: current.newPlan }
                  : null
              ))}
              onReviewAnswers={() => setWorkoutSwap(null)}
            />
          ) : (
            // The presentation reuses the onboarding plan moment wholesale,
            // and that moment's mascot is the stage's single `AjBot` instance,
            // positioned by the screen itself through `aj.direct()`. The stage
            // is self-contained (window box + safe area + Reduce Motion, no
            // funnel state), so mounting one here is what lets AJ appear
            // outside the funnel. Without it `useAjFunnelDirector` falls back
            // to `INERT_DIRECTOR` and the screen would render with no mascot.
            <AjFunnelStage>
              <WorkoutSwapPreviewScreen
                previousPlan={workoutSwap.previousPlan}
                newPlan={workoutSwap.newPlan}
                onDone={() => setWorkoutSwap(null)}
              />
            </AjFunnelStage>
          )}
        </View>
      ) : null}
      <PersistentScreen
        active={showSubscriptionCenter}
        prewarm={prewarmed.SUBSCRIPTION_CENTER}
        activeStyle={FULL_BLEED.overlayZ60}
        inactiveMode="materialized"
      >
        <SubscriptionCenterScreen
          onBack={screenActions.closeSubscriptionCenter}
          onRenew={screenActions.renewSubscription}
        />
      </PersistentScreen>
      {showPremium && (
        <View style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, zIndex: 50 }}>
          <PaywallScreen
            onClose={() => setShowPremium(false)}
            closeAccessibilityLabel="Fechar assinatura"
          />
        </View>
      )}
      {/*
        Support flow (docs/23_navegacao_e_lifecycle.md §14, "Suporte"):
        HelpCenter and Success take no data prop, so both are fully
        prewarm+materialized like every other screen above. HelpArticle and
        SupportForm need real data (`article`/`type`) that doesn't exist
        before the user's first real navigation there — prewarming them
        with placeholder data would be meaningless, so they're only
        lazy-mount + keep-alive (`active` alone, no `prewarm`): their FIRST
        opening still pays a real mount cost (same as any newly-visited
        persistent screen before this round's prewarm work), every
        subsequent switch between any of the 4 support screens is a pure
        activity toggle. `lastArticle`/`lastFormRoute` (declared above) keep
        the last real prop values alive so these two can stay materialized
        with valid props even while `supportRoute` has moved elsewhere.
      */}
      <PersistentScreen
        active={supportRoute?.name === 'help'}
        prewarm={prewarmed.SUPPORT}
        activeStyle={FULL_BLEED.overlayZ60}
        inactiveMode="materialized"
      >
        <HelpCenterScreen
          onBack={screenActions.closeSupport}
          onOpenArticle={screenActions.openArticle}
          onOpenReportProblem={screenActions.reportProblem}
          onOpenSuggestion={screenActions.sendSuggestion}
          onOpenTalkToSupport={screenActions.talkToSupport}
          onOpenMySupportCases={screenActions.openHelpCases}
        />
      </PersistentScreen>
      {lastArticle && (
        <PersistentScreen
          active={supportRoute?.name === 'article'}
          activeStyle={FULL_BLEED.overlayZ60}
          inactiveMode="materialized"
        >
          <HelpArticleScreen
            article={lastArticle}
            onBack={screenActions.openHelp}
            onOpenTicket={screenActions.openTicket}
          />
        </PersistentScreen>
      )}
      <PersistentScreen
        active={supportRoute?.name === 'form'}
        activeStyle={FULL_BLEED.overlayZ60}
        inactiveMode="materialized"
      >
        <SupportFormScreen
          type={lastFormRoute.type}
          initialSubject={lastFormRoute.subject}
          onBack={screenActions.closeSupport}
          onSuccess={screenActions.supportSuccess}
        />
      </PersistentScreen>
      <PersistentScreen
        active={supportRoute?.name === 'success'}
        prewarm={prewarmed.SUPPORT}
        activeStyle={FULL_BLEED.overlayZ60}
        inactiveMode="materialized"
      >
        <SupportSuccessScreen onBack={screenActions.closeSupport} />
      </PersistentScreen>
      {supportRoute?.name === 'cases' ? (
        <View style={FULL_BLEED.overlayZ60}>
          <SupportCasesScreen
            onBack={() => setSupportRoute(supportRoute.origin === 'help' ? { name: 'help' } : null)}
            onOpenCase={(caseId) => setSupportRoute({
              name: 'case',
              caseId,
              casesOrigin: supportRoute.origin,
            })}
          />
        </View>
      ) : null}
      {supportRoute?.name === 'case' ? (
        <View style={FULL_BLEED.overlayZ60}>
          <SupportCaseDetailScreen
            caseId={supportRoute.caseId}
            onBack={() => setSupportRoute({ name: 'cases', origin: supportRoute.casesOrigin })}
          />
        </View>
      ) : null}
      {!homeVisible ? (
        <View
          testID="home-initial-loading-overlay"
          pointerEvents="auto"
          accessibilityViewIsModal
          style={FULL_BLEED.overlayZ70}
        >
          <FullScreenLoading />
        </View>
      ) : null}
    </View>
  );
}

function AdvanceWorkoutConfirmation({
  visible,
  target,
  onCancel,
  onConfirm,
}: {
  visible: boolean;
  target: AdvancedWorkoutTarget | null;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const theme = darkTheme;
  const { t, i18n } = useTranslation('home');
  const locale = i18n.resolvedLanguage ?? i18n.language;
  const weekday = target
    ? new Intl.DateTimeFormat(locale, { weekday: 'long', timeZone: 'UTC' })
      .format(new Date(`${target.scheduledLocalDate}T12:00:00Z`))
    : '';

  return (
    <Modal
      visible={visible}
      transparent
      animationType="none"
      onRequestClose={onCancel}
      statusBarTranslucent
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t('schedule.advance.dismiss')}
        onPress={onCancel}
        style={{
          flex: 1,
          backgroundColor: theme.colors.overlayStrong,
          justifyContent: 'center',
          paddingHorizontal: 34,
        }}
      >
        <Pressable
          accessibilityRole="none"
          onPress={(event) => event.stopPropagation()}
          style={{
            width: '100%',
            maxWidth: 340,
            alignSelf: 'center',
            borderRadius: 16,
            borderBottomRightRadius: 0,
            overflow: 'hidden',
            borderWidth: 1,
            borderColor: theme.colors.primaryBorderQuiet,
            backgroundColor: theme.colors.background,
          }}
        >
          <LinearGradient
            colors={theme.gradients.poster}
            locations={[0, 0.45, 1]}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 1 }}
            style={{ padding: 18 }}
          >
            <HudCorners color={theme.colors.hudCorner} />
            <Slash accentColor={theme.colors.primaryEmphasis} textColor={theme.colors.textFaint}>
              {t('todayCard.kicker').toUpperCase()}
            </Slash>
            <Display size={26} color={theme.colors.textPrimary} style={{ marginTop: 9 }}>
              {t('schedule.advance.confirmTitle').toUpperCase()}
            </Display>
            <Text style={{
              color: theme.colors.textSecondaryStrong,
              fontFamily: theme.fonts.ui,
              fontSize: 13,
              lineHeight: 19,
              marginTop: 8,
            }}>
              {t('schedule.advance.confirmBody', { weekday })}
            </Text>

            <PremiumAction capability="START_WORKOUT" onAllowed={onConfirm}>
              {({ locked, onPress }) => (
                <Pressable
                  accessibilityRole="button"
                  onPress={() => {
                    onCancel();
                    onPress();
                  }}
                  style={{
                    height: 48,
                    marginTop: 18,
                    borderRadius: 10,
                    borderBottomRightRadius: 0,
                    backgroundColor: theme.colors.inverseSurface,
                    flexDirection: 'row',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 9,
                  }}
                >
                  <Icon name={locked ? 'lock' : 'arrow-right'} size={12} color={theme.colors.inverseForeground} />
                  <Text style={{
                    color: theme.colors.inverseForeground,
                    fontFamily: theme.fonts.display,
                    fontSize: 15,
                    letterSpacing: 1.4,
                    textTransform: 'uppercase',
                  }}>
                    {t('schedule.advance.confirm')}
                  </Text>
                </Pressable>
              )}
            </PremiumAction>
            <Pressable
              accessibilityRole="button"
              onPress={onCancel}
              style={{ alignSelf: 'center', paddingHorizontal: 18, paddingTop: 13, paddingBottom: 2 }}
            >
              <Text style={{ color: theme.colors.textMuted, fontFamily: theme.fonts.ui, fontSize: 13 }}>
                {t('schedule.advance.cancel')}
              </Text>
            </Pressable>
          </LinearGradient>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

function StartWorkoutConfirmation({
  visible,
  prescription,
  resolution,
  sessionIndex,
  loading,
  onCancel,
  onConfirm,
  generating,
  onGenerate,
}: {
  visible: boolean;
  prescription: PrescriptionResult;
  /** Same Schedule Engine resolution AppShell reads to gate `startWorkout`
   *  (docs §Bloqueio real) — used here only to decide which copy to show;
   *  the actual gate still lives in `startWorkout` itself. */
  resolution: ScheduleResolution;
  /** Same scheduled session displayed on the Home card. */
  sessionIndex: number;
  /** Same meaning as `useWorkoutPrescription`'s `loading` — see HomeScreen's doc comment. Keeps this modal from ever reading `prescription.status` as a real outcome before the first resolution lands. */
  loading: boolean;
  onCancel: () => void;
  /** FASE 5: this is the pure "start the session" action — it runs only
   *  when `<PremiumAction>` below has already allowed it. The caller no
   *  longer needs to know START_WORKOUT is a Premium capability at all. */
  onConfirm: () => void;
  generating: boolean;
  onGenerate: () => void;
}) {
  // Product invariant: this confirmation belongs to the same Dark artwork
  // as the Today Workout poster, even when the surrounding app uses Light.
  const theme = darkTheme;
  const { t } = useTranslation('home');
  const tLoose = t as unknown as LooseTranslate;
  const canStart = prescription.status === 'SUCCESS';

  // Not a training day / already trained today: same `schedule.*` copy as
  // `WorkoutTabBlockedState`, so the navbar's "Treino" tab never disagrees
  // with Home about whether today is resting/done (docs §Consistência com
  // Meu Plano). This takes precedence over the prescription outcome —
  // there's no reason to show a prescription error for a day that was never
  // going to start a session anyway.
  const blockedCopyKey =
    resolution.status === 'REST_DAY' ? 'restDay' :
    resolution.status === 'ACTIVE_RECOVERY_DAY' ? 'activeRecovery' :
    resolution.status === 'TODAY_COMPLETED' ? 'completedToday' :
    null;
  const nextUp = canStart
    && (resolution.status === 'REST_DAY' || resolution.status === 'ACTIVE_RECOVERY_DAY' || resolution.status === 'TODAY_COMPLETED')
    ? { session: prescription.plan.sessions[resolution.nextSessionIndex] ?? null, date: resolution.nextWorkoutDate }
    : null;

  const session = !blockedCopyKey && canStart
    ? prescription.plan.sessions[sessionIndex] ?? prescription.plan.sessions[0]
    : null;
  const showLoadingState = loading && !canStart;
  const outcomeKey = showLoadingState
    ? 'loadingState'
    : generating
      ? 'generatingState'
      : canStart
        ? 'unavailable' // unused when canStart — title/body below branch on `canStart` first
        : prescriptionOutcomeKey(prescription.status);
  return (
    <Modal
      visible={visible}
      transparent
      // Keep the confirmation interactive from its first rendered frame.
      // Native modal presentation animations can swallow a quick follow-up
      // tap while the new window is still transitioning onto the screen.
      animationType="none"
      onRequestClose={onCancel}
      statusBarTranslucent
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t('todayCard.confirm.accessibilityClose', {
          defaultValue: t('todayCard.confirm.dismiss'),
        })}
        onPress={onCancel}
        style={{
          flex: 1,
          backgroundColor: theme.colors.overlayStrong,
          justifyContent: 'center',
          paddingHorizontal: 34,
        }}
      >
        <Pressable
          accessibilityRole="none"
          onPress={(event) => event.stopPropagation()}
          style={{
            width: '100%',
            maxWidth: 340,
            alignSelf: 'center',
            borderRadius: 16,
            borderBottomRightRadius: 0,
            overflow: 'hidden',
            borderWidth: 1,
            borderColor: theme.colors.primaryBorderQuiet,
            backgroundColor: theme.colors.background,
            shadowColor: theme.colors.primary,
            shadowOpacity: 0.18,
            shadowRadius: 20,
            shadowOffset: { width: 0, height: 10 },
            elevation: 10,
          }}
        >
          <LinearGradient
            colors={theme.gradients.poster}
            locations={[0, 0.45, 1]}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 1 }}
            style={{ padding: 18 }}
          >
            <HudCorners color={theme.colors.hudCorner} />
            <OutlineNumber
              size={118}
              color={theme.colors.decorativeOutline}
              style={{
                position: 'absolute',
                top: -28,
                right: -8,
                opacity: 0.28,
              }}
            >
              04
            </OutlineNumber>

            <Slash
              accentColor={theme.colors.primaryEmphasis}
              textColor={theme.colors.textFaint}
            >
              {t('todayCard.kicker').toUpperCase()}
            </Slash>
            <Display size={26} color={theme.colors.textPrimary} style={{ marginTop: 9 }}>
              {t(
                blockedCopyKey
                  ? `schedule.${blockedCopyKey}.title`
                  : canStart
                    ? 'todayCard.confirm.title'
                    : `prescription.${outcomeKey}.title`,
              ).toUpperCase()}
            </Display>
            <Text
              style={{
                color: theme.colors.textSecondaryStrong,
                fontFamily: theme.fonts.ui,
                fontSize: 13,
                lineHeight: 19,
                marginTop: 8,
              }}
            >
              {blockedCopyKey
                ? t(`schedule.${blockedCopyKey}.body`)
                : canStart
                  ? t('todayCard.confirm.question')
                  : t(`prescription.${outcomeKey}.body`)}
            </Text>
            <Text
              style={{
                color: theme.colors.textPrimary,
                fontFamily: theme.fonts.uiBold,
                fontSize: 14,
                lineHeight: 20,
                marginTop: 1,
              }}
            >
              {session
                ? resolveSessionDisplayName(
                    tLoose,
                    session.name,
                    session.type,
                    session.displayName,
                  )
                : ''}
            </Text>

            {/* Not a training day / already trained today: point at the
                next scheduled session instead of offering to start one now
                (docs §Próximo treino != próximo dia) — same card shape as
                `WorkoutTabBlockedState`'s. */}
            {nextUp?.session && (
              <Card style={{ marginTop: 14, padding: 14 }}>
                <MonoLabel>{t('schedule.nextWorkout.label').toUpperCase()}</MonoLabel>
                <Text
                  style={{
                    fontFamily: theme.fonts.uiBold,
                    fontSize: 15,
                    color: theme.colors.textPrimary,
                    marginTop: 6,
                  }}
                >
                  {t('schedule.nextWorkout.value', {
                    weekday: tLoose(`quiz:trainingDays.options.${weekdayOfLocalDate(nextUp.date)}`),
                    session: resolveSessionDisplayName(tLoose, nextUp.session.name, nextUp.session.type),
                  })}
                </Text>
              </Card>
            )}

            {/* FASE 5: <PremiumAction> is the entry-point gate — locked stays
                tappable (never `disabled`), and closes this confirmation
                before either starting the session or opening
                PremiumRequiredSheet, exactly like the Fase 4 behavior this
                replaces. Never shown when today is blocked (rest/active
                recovery/already completed) — there's nothing to start. */}
            {canStart && !blockedCopyKey && <PremiumAction capability="START_WORKOUT" onAllowed={onConfirm}>
              {({ locked, onPress }) => (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={
                    locked
                      ? t('todayCard.confirm.accessibilityConfirmLocked')
                      : t('todayCard.confirm.accessibilityConfirm')
                  }
                  onPress={() => {
                    onCancel();
                    onPress();
                  }}
                  style={{
                    height: 48,
                    marginTop: 18,
                    borderRadius: 10,
                    borderBottomRightRadius: 0,
                    backgroundColor: theme.colors.inverseSurface,
                    flexDirection: 'row',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 9,
                  }}
                >
                  <Icon name={locked ? 'lock' : 'play'} size={12} color={theme.colors.inverseForeground} />
                  <Text
                    style={{
                      color: theme.colors.inverseForeground,
                      fontFamily: theme.fonts.display,
                      fontSize: 15,
                      letterSpacing: 1.4,
                      textTransform: 'uppercase',
                    }}
                  >
                    {t('todayCard.confirm.startNow')}
                  </Text>
                </Pressable>
              )}
            </PremiumAction>}
            {/*
              Fallback only — automatic reconciliation (`useWorkoutPrescription`)
              already retries on every app open. This button exists for a
              technical/persistence failure a manual retry might actually fix
              (`canRetryGeneration`); it never appears for
              `NEEDS_QUESTIONNAIRE_UPDATE` (retrying with the same answers
              fails identically — the user must update the questionnaire) or
              for `BLOCKED`/`REQUIRES_CLEARANCE` (fail-closed; a retry button
              here would look like a way around a safety stop).
            */}
            {!blockedCopyKey && !canStart && !generating && !showLoadingState && canRetryGeneration(prescription.status) && (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t('prescription.generate')}
                disabled={generating}
                onPress={onGenerate}
                style={{
                  height: 48,
                  marginTop: 18,
                  borderRadius: 10,
                  borderBottomRightRadius: 0,
                  backgroundColor: theme.colors.inverseSurface,
                  alignItems: 'center',
                  justifyContent: 'center',
                  opacity: generating ? 0.6 : 1,
                }}
              >
                <Text style={{
                  color: theme.colors.inverseForeground,
                  fontFamily: theme.fonts.display,
                  fontSize: 15,
                  letterSpacing: 1.4,
                  textTransform: 'uppercase',
                }}>
                  {t(generating ? 'prescription.generating' : 'prescription.generate')}
                </Text>
              </Pressable>
            )}
            <Pressable
              accessibilityRole="button"
              onPress={onCancel}
              style={{ alignSelf: 'center', paddingHorizontal: 18, paddingTop: 13, paddingBottom: 2 }}
            >
              <Text style={{ color: theme.colors.textMuted, fontFamily: theme.fonts.ui, fontSize: 13 }}>
                {t('todayCard.confirm.notNow')}
              </Text>
            </Pressable>
          </LinearGradient>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

/**
 * Renders in place of `WorkoutScreen` for every non-`SESSION_READY`
 * resolution (docs/workout-lifecycle/03_SCHEDULE_ENGINE.md §Bloqueio real) —
 * the same `home:schedule.*` copy Home uses, so the Treino tab and Home can
 * never disagree about whether today is done/resting (docs §Consistência
 * com Meu Plano). No "iniciar novamente" affordance exists here at all —
 * this screen has no start action, only a way back.
 */
function WorkoutTabBlockedState({
  resolution,
  plan,
  onDone,
  pilotEnrolled = false,
}: {
  resolution: Exclude<ScheduleResolution, { status: 'SESSION_READY' }>;
  plan: FinalWorkoutPlan;
  onDone: () => void;
  /** Selects the free-training copy for the daily-limit state. */
  pilotEnrolled?: boolean;
}) {
  const { theme } = useTheme();
  const { t } = useTranslation('home');
  const tLoose = t as unknown as LooseTranslate;
  // Plain `useSafeAreaInsets()` + explicit padding, deliberately not
  // `<SafeAreaView>` — the native host component remeasures insets on
  // every mount (`docs/audits/visual-integrity-global-adoption.md`, Etapa
  // 3.2).
  const insets = useSafeAreaInsets();

  // For an ENROLLED account only `TODAY_COMPLETED` is reachable — the daily
  // limit's friendly state — and it gets the forward-looking copy, because
  // tomorrow really is available. The calendar-shaped keys (`restDay`,
  // `activeRecovery`, `setupRequired`) and the punitive one
  // (`missedDecision`) stay selectable for every other account, whose
  // resolver still produces those statuses.
  const copyKey =
    resolution.status === 'TODAY_COMPLETED' ? (pilotEnrolled ? 'completedTodayFree' : 'completedToday') :
    resolution.status === 'REST_DAY' ? 'restDay' :
    resolution.status === 'ACTIVE_RECOVERY_DAY' ? 'activeRecovery' :
    resolution.status === 'SCHEDULE_SETUP_REQUIRED' ? 'setupRequired' :
    resolution.status === 'MISSED_SESSION_DECISION_REQUIRED' ? 'missedDecision' :
    null;

  const nextUp = resolution.status === 'TODAY_COMPLETED'
    ? { session: plan.sessions[resolution.nextSessionIndex] ?? null, date: resolution.nextWorkoutDate }
    : null;

  return (
    <ScreenBg>
      <View style={{ flex: 1, paddingTop: insets.top, paddingBottom: insets.bottom }}>
        <View style={{ flex: 1, paddingHorizontal: 26, paddingTop: 20, paddingBottom: 36 }}>
          <OutlineNumber
            size={280}
            color={theme.colors.decorativeOutline}
            style={{ position: 'absolute', top: -40, right: -60, opacity: 0.35 }}
          >
            {resolution.status === 'TODAY_COMPLETED' ? '✓' : '—'}
          </OutlineNumber>

          <Slash style={{ marginBottom: 14 }}>
            {(copyKey ? t(`schedule.${copyKey}.title`) : t('todayCard.kicker')).toUpperCase()}
          </Slash>
          <Display size={28} style={{ marginTop: 4, maxWidth: 300 }}>
            {(copyKey ? t(`schedule.${copyKey}.body`) : '').toUpperCase()}
          </Display>

          {nextUp?.session && (
            <Card style={{ marginTop: 30, padding: 18 }}>
              <MonoLabel>{t('schedule.nextWorkout.label').toUpperCase()}</MonoLabel>
              <Text
                style={{
                  fontFamily: theme.fonts.uiBold,
                  fontSize: 18,
                  color: theme.colors.textPrimary,
                  marginTop: 8,
                }}
              >
                {t('schedule.nextWorkout.value', {
                  weekday: tLoose(`quiz:trainingDays.options.${weekdayOfLocalDate(nextUp.date)}`),
                  session: resolveSessionDisplayName(tLoose, nextUp.session.name, nextUp.session.type),
                })}
              </Text>
            </Card>
          )}

          <View style={{ flex: 1 }} />
          <CtaButton onPress={onDone}>
            <Text
              style={{
                color: theme.colors.primaryForeground,
                fontFamily: theme.fonts.display,
                fontSize: 15,
                letterSpacing: 1.5,
                textTransform: 'uppercase',
              }}
            >
              {tLoose('common:actions.back')}
            </Text>
          </CtaButton>
        </View>
      </View>
    </ScreenBg>
  );
}

const TabBar = memo(function TabBar({ tab, setTab, nutritionVisible }: { tab: TabId; setTab: (t: TabId) => void; nutritionVisible: boolean }) {
  const { theme } = useTheme();
  const { t } = useTranslation('common');
  const { profile } = useAuth();
  useNavbarNavigationPerf(tab);
  // Plain `useSafeAreaInsets()` + explicit padding, deliberately not
  // `<SafeAreaView>` — the native host component remeasures insets on
  // every mount. The tab bar mounts once, at the very start of `AppShell`,
  // with no earlier invisible/prewarm phase — the highest-impact instance
  // of this bug class, since it's present on literally every screen, every
  // cold start (`docs/audits/visual-integrity-global-adoption.md`, Etapa
  // 3.2).
  const insets = useSafeAreaInsets();
  const profilePhotoURL = profile?.profile.photoURL;
  const items: { id: TabId; icon: IconName; labelKey: 'home' | 'workout' | 'progress' | 'profile' | 'nutrition' }[] = [
    { id: 'home', icon: 'home', labelKey: 'home' },
    { id: 'workout', icon: 'dumbbell', labelKey: 'workout' },
    ...(nutritionVisible ? [{ id: 'nutrition' as const, icon: 'utensils' as const, labelKey: 'nutrition' as const }] : []),
    { id: 'progress', icon: 'chart', labelKey: 'progress' },
    { id: 'profile', icon: 'user', labelKey: 'profile' },
  ];
  return (
    <View style={{ backgroundColor: 'transparent', paddingBottom: insets.bottom }}>
      <View style={{ paddingHorizontal: 14, paddingBottom: 6, paddingTop: 8 }}>
        <View
          style={{
            backgroundColor: theme.navigation.barBackground,
            borderWidth: 1,
            borderColor: theme.navigation.border,
            borderRadius: 18,
            padding: 7,
            flexDirection: 'row',
            ...theme.shadows.nav,
          }}
        >
          {items.map((it) => {
            const active = tab === it.id;
            return (
              <Pressable
                key={it.id}
                onTouchStart={NAV_PERF_BUILD ? (event) => navigationPerf.touch(it.id, event.nativeEvent.timestamp) : undefined}
                onPressIn={NAV_PERF_BUILD ? () => navigationPerf.press('press_in_js', it.id) : undefined}
                onPressOut={NAV_PERF_BUILD ? () => navigationPerf.press('press_out_js', it.id) : undefined}
                onPress={() => setTab(it.id)}
                accessibilityRole="tab"
                accessibilityLabel={t(`navigation.${it.labelKey}`)}
                accessibilityState={{ selected: active }}
                style={({ pressed }) => ({
                  flex: 1,
                  paddingTop: 9,
                  paddingBottom: 7,
                  borderRadius: 12,
                  alignItems: 'center',
                  gap: 4,
                  backgroundColor: active || pressed ? theme.navigation.activeBackground : 'transparent',
                })}
              >
                {active && (
                  <View
                    style={{
                      position: 'absolute',
                      top: 0,
                      left: '30%',
                      right: '30%',
                      height: 2,
                      backgroundColor: theme.navigation.active,
                      borderRadius: 2,
                    }}
                  />
                )}
                {it.id === 'profile' && profilePhotoURL ? (
                  <Image
                    source={versionedPhotoURL(
                      profilePhotoURL,
                      profile?.profile.photoVersion,
                    )}
                    cachePolicy="memory-disk"
                    contentFit="cover"
                    transition={120}
                    priority="high"
                    accessible={false}
                    style={{
                      width: 22,
                      height: 22,
                      borderRadius: 11,
                    }}
                  />
                ) : (
                  <Icon
                    name={it.icon}
                    size={20}
                    color={active ? theme.navigation.active : theme.navigation.inactiveIcon}
                    stroke={active ? 2.1 : 1.7}
                  />
                )}
                <Text
                  style={{
                    fontFamily: theme.fonts.mono,
                    fontSize: 8.5,
                    letterSpacing: 1.5,
                    color: active ? theme.navigation.active : theme.navigation.inactiveLabel,
                  }}
                >
                  {t(`navigation.${it.labelKey}`).toUpperCase()}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>
    </View>
  );
});
