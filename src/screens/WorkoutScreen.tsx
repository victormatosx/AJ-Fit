import { NAV_PERF_BUILD, navigationPerf } from '../lib/navigationPerf';
import { useScreenNavigationPerf } from '../components/navigation/useNavigationPerf';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '../state/AuthContext';
import { workoutJournal } from '../services/workoutJournal';
import type { SetDraft } from '../workoutExecution/localJournal';
import { recordPerfTrace, perfNowMsSinceAppEpoch } from '../lib/perf';
import { WorkoutSessionClock, WorkoutRestClock } from '../components/workout/WorkoutClocks';
import {
  AppState,
  View,
  Text,
  Pressable,
  ScrollView,
  Modal,
  TextInput,
  Animated,
  Easing,
  Keyboard,
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  useWindowDimensions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { LinearGradient } from 'expo-linear-gradient';
import { useTranslation } from 'react-i18next';
import { ScreenBg } from '../components/ui/ScreenBg';
import { Display, Slash, MonoLabel } from '../components/ui/Display';
import { HudCorners } from '../components/ui/Card';
import { CtaButton } from '../components/ui/CtaButton';
import { CardioSessionContent } from '../components/workout/CardioSessionContent';
import { SegBar } from '../components/ui/SegBar';
import { Icon } from '../components/ui/Icon';
import { OutlineNumber } from '../components/ui/OutlineNumber';
import { ExerciseGif } from '../components/fitness/ExerciseGif';
import { useExerciseExecutionMedia } from '../workoutExecution/useExerciseExecutionMedia';
import { displayLineHeight, radii, sizes, spacing } from '../theme/tokens';
import { darkTheme, useTheme } from '../theme';
import { logInfo, logWarn } from '../lib/logger';
import type { WorkoutFinalizationErrorCategory } from '../workoutLifecycle/finalizationErrorClassification';
import type { FinalCardioFinisher, FinalWorkoutPlan } from '../workoutPrescription/types';
import { useUnits } from '../state/UnitsContext';
import { usePremiumCapabilities } from '../hooks/usePremiumCapabilities';
import {
  adjustWorkoutLoadKg,
  formatWorkoutLoadFromKg,
  workoutLoadFromKg,
  workoutLoadToKg,
  workoutLoadUnit,
} from '../units/workoutLoadConversions';
import { resolveSessionDisplayName } from '../workoutPrescription/sessionPresentation';
import {
  canRevertToAnchor,
  exerciseDisplayName,
  exerciseDisplayTarget,
  resolveDisplayCandidates,
  type ManualSubstitutionUserContext,
} from '../services/exerciseSubstitutionCandidates';
import type { ExerciseSubstitutionScope } from '../services/exerciseSubstitution';
import { resolveCardioFinisherPresentation } from '../workoutPrescription/cardioPresentation';
import {
  canSkipExercise,
  workoutExercisesFromPlan,
  pluralCountForReps,
  resolveDisplayedReps,
  resolveManualSubstitutionPresentation,
  sanitizeActualReps,
  type Exercise,
  type ManualSubstitutionContextStatus,
  type SubOption,
} from './workoutScreenPlan';
import { createRest, type ActiveRest } from '../lib/restTimer';
import { randomUUID } from 'expo-crypto';
import { deriveWorkoutHydration } from '../workoutExecution/hydration';
import { projectSetCompleted } from '../workoutExecution/setRecording';
import type { PersistedWorkoutExecution } from '../services/workoutExecutions';
import type { SetExecution } from '../workoutExecution/types';
import type { CompletedSetEditPatch } from '../workoutExecution/setEdit';
import {
  adjustSetEditRepsText,
  adjustSetEditWeightText,
  parseSetEditDraft,
} from '../workoutExecution/setEdit';
import { computeWorkoutElapsedSeconds } from '../lib/workoutSessionTimer';
import { useRestSession } from '../state/RestSessionContext';
import { materializeRestNextAction } from '../workoutExecution/restActivityProjection';
import {
  cardioProgressRatio,
  computeCardioElapsedSeconds,
  createCardioSession,
  crossedCardioTarget,
  extendCardioTarget,
  finishCardio,
  formatCardioClock,
  pauseCardio,
  parsePrescribedCardioDurationSeconds,
  remainingCardioSeconds,
  resumeCardio,
  startCardio,
  type CardioSession,
} from '../lib/cardioTimer';
import {
  clearCardioSession,
  persistCardioSession,
  readCardioSession,
} from '../services/cardioSessionStorage';
import { restLiveActivity } from '../lib/restLiveActivity';
import { projectCardioActivityState } from '../workoutExecution/cardioActivityProjection';
import {
  beginSubstitutionFlight,
  commitConfirmedSubstitution,
} from '../workoutExecution/substitutionSingleFlight';
import { WorkoutShareComposer } from '../components/workoutShare/WorkoutShareComposer';
import { WorkoutSummaryScreen } from '../components/workoutSummary/WorkoutSummaryScreen';
import { buildWorkoutShareData } from '../workoutShare/data';
import { useWorkoutSummaryData } from '../workoutExecution/useWorkoutSummaryData';
import {
  derivePreviousExerciseLastLoad,
  derivePreviousExerciseRecords,
  derivePreviousExerciseSetLoads,
} from '../loadProgress/loadProgress';
import { useLoadProgressState } from '../loadProgress/LoadProgressContext';
import type { Sex } from '../state/AppState';
import {
  evaluateSetForPersonalRecord,
  loggedWeightsForExercise,
  replayQueuedPersonalRecordChecks,
} from '../workoutExecution/personalRecord';
import { normalizeDecimalInput, parseDecimalInput } from '../lib/decimalInput';
import type { WorkoutFinalizationProgressStage } from '../workoutLifecycle/finalizationProgress';

type Props = {
  navigationPerfActive?: boolean;
  recoveredDraft?: SetDraft | null;
  reconciliationRevision?: number;
  sex: Sex;
  plan: FinalWorkoutPlan;
  /** Leaves the completion screen only after the durable finish chain succeeds. */
  onDone: () => void;
  onRetryCompletion: () => void;
  /** Leaves an execution that was durably abandoned, without running the finish chain. */
  onDiscarded: () => Promise<void>;
  onMinimize?: () => void;
  /** Which session in `plan.sessions` to run — decided by the Schedule Engine (docs/workout-lifecycle/03_SCHEDULE_ENGINE.md). Defaults to 0 for callers that haven't wired schedule resolution yet. */
  sessionIndex?: number;
  /**
   * The Firestore-backed execution this screen is running against —
   * `useWorkoutExecution().execution`, docs/workout-lifecycle/
   * 09_WORKOUT_EXECUTION_AND_HISTORY.md. This is the single source of truth
   * for progress (Workout Recovery / Resume após process death): local
   * `order`/`progress`/`logged` are all reverse-derived from it once, on
   * mount, via `deriveWorkoutHydration` — a freshly-started execution (every
   * set PENDING) derives to the same empty defaults this screen already
   * used before `execution` existed, so this is safe to pass unconditionally
   * whether the session was just started or is being resumed after the app
   * was killed mid-`IN_PROGRESS`. `null` only during the brief window before
   * the first `start()`/`adoptExecution()` call has resolved.
   */
  execution?: PersistedWorkoutExecution | null;
  /**
   * Canonical start instant for THIS session's duration timer, epoch ms —
   * from `useWorkoutExecution().workoutStartedAtMs` (backed by the persisted
   * `PersistedWorkoutExecution.startedAt`, docs/workout-lifecycle/
   * 09_WORKOUT_EXECUTION_AND_HISTORY.md). The displayed elapsed time is
   * always `now - workoutStartedAtMs`, never a tick count, so it stays
   * correct across background/lock/cold start. `null` only while the very
   * first `start()` call hasn't produced even its local fallback yet —
   * falls back to "now" for that one render.
   */
  workoutStartedAtMs?: number | null;
  hasUnreconciledMutations?: boolean;
  syncingSets?: boolean;
  /**
   * Fires once, the moment the session is ready for the atomic server-side
   * `finalizeWorkoutSession` durable boundary —
   * distinct from `onDone` (which also fires on an early exit/X tap). This is
   * what the Schedule Engine listens to advance the rotation. `recovery: true`
   * means this fired from this screen's INITIAL mount state (a resumed
   * session that was already fully done — strength-only, or cardio already
   * durably COMPLETED — when the app died before finalization returned),
   * not from a fresh user action just now (docs — Cardio Finisher Completion
   * Recovery hardening; used only for observability, never changes behavior).
   */
  onSessionCompleted?: (context: { recovery: boolean; mode: 'NORMAL' | 'EARLY' }) => void;
  /**
   * True while `onSessionCompleted`'s durable finish chain is still in
   * flight — drives the "Finalizando treino..." state so the
   * success screen never lets the user believe the session is durably done,
   * or navigate away, before it actually is (docs — Cardio Finisher
   * Completion Recovery hardening).
   */
  finishing?: boolean;
  finalizationProgress: WorkoutFinalizationProgressStage;
  /** True only after Execution terminal + Schedule completion are both durable. */
  completionConfirmed?: boolean;
  /** Timestamp captured at the durable boundary, used only for DEV performance telemetry. */
  durableCompletionReachedAtMs?: number | null;
  /** Durable finish or schedule completion failed; keep this screen mounted and turn the CTA into an explicit retry. */
  completionFailed?: boolean;
  /** Classifies the most recent failure for user-facing copy only — never a raw Firebase code/message. */
  completionFailureCategory?: WorkoutFinalizationErrorCategory | null;
  /** Fires once a set's weight (and, optionally, actually-performed reps) is logged (docs/workout-lifecycle/09_WORKOUT_EXECUTION_AND_HISTORY.md) — `exerciseIndex` matches this exercise's position in `plan.sessions[sessionIndex].exercises`, the same identity the Execution record uses. `actualReps` is `null` when not informed or when the exercise isn't reps-doseKind — never the prescribed range. */
  /** Resolves after local durable acceptance; server synchronization stays behind the finish barrier. */
  onSetLogged?: (exerciseIndex: number, setIndex: number, weightKg: number, actualReps?: number | null) => void | Promise<void>;
  /** Edits only actual reps/load on a persisted COMPLETED set in the active execution. */
  onCompletedSetEdited?: (
    exerciseIndex: number,
    setIndex: number,
    patch: CompletedSetEditPatch,
  ) => Promise<{ ok: true; set: SetExecution } | { ok: false; error: unknown }>;
  /**
   * Fires when the user confirms "discard" from the exit sheet — distinct
   * from a normal finish; the Schedule Engine must never advance because of
   * this (docs §36). Returns a typed result so this screen can tell success
   * from failure: `onDiscarded` may only run after `{ ok: true }` (docs §8) —
   * abandon must be a durable, persisted fact before the UI treats the
   * session as gone, never a fire-and-forget best effort racing the
   * navigation, and a failed abandon must never be silently treated as one.
   */
  onAbandon?: () => Promise<{ ok: true } | { ok: false; error: unknown }>;
  /**
   * Runs the same authoritative finalizer with the frozen actual cardio
   * duration. The summary can open immediately, but local cardio recovery is
   * cleared only once this resolves `{ ok: true }`.
   * Returns a typed result, never throws: a network/transaction failure must
   * never be read as "cardio is confirmed done". The server response, not a
   * local FINISHED projection, is the completion authority.
   */
  onCardioCompleted: (actualDurationSeconds: number) => Promise<{ ok: true } | { ok: false; error: unknown }>;
  /** Uses the same official finalizer, explicitly marking the user's intent to stop before every prescribed item is complete. */
  onEarlyFinish: () => Promise<{ ok: true } | { ok: false; error: unknown }>;

  manualSubstitutionContext?: ManualSubstitutionUserContext | null;
  manualSubstitutionContextStatus?: ManualSubstitutionContextStatus;
  onRetryManualSubstitutionContext?: () => void;
  /**
   * The ONLY path a manual substitution is ever applied through — always
   * calls the `applyExerciseSubstitution` Cloud Function, which independently
   * re-validates against live Firestore data before writing anything. A
   * `requestedExerciseId` equal to the slot's prescribed exercise is a
   * "voltar ao original" request, handled the same way server-side.
   */
  onApplySubstitution?: (input: {
    exerciseIndex: number;
    requestedExerciseId: string;
    scope: ExerciseSubstitutionScope;
  }) => Promise<{ ok: true } | { ok: false; error: unknown }>;
};

/**
 * Muscle group label lookup — closed over the `t` returned by
 * useTranslation. `target` is always a canonical `MuscleId`
 * (`src/types/exercise.ts`) here: `workoutExercisesFromPlan` sets it
 * straight from the exercise catalog's `target.primaryMuscle`, the same
 * authoritative source (Firestore/local catalog, already localized) that
 * exercise NAMES come from — which is why exercise names need no lookup
 * helper at all anymore (see below). `muscleGroups.*` covers every
 * `MuscleId` value, so a miss here means a genuinely new muscle id was
 * added to the catalog without its i18n entry, not routine data — logged
 * once per unique id (module-level `Set`, not per render) so a real gap is
 * still visible in dev without spamming the console every second (this
 * hook re-renders on every session-timer tick).
 */
type LooseT = (key: string, opts?: Record<string, unknown>) => string;

const warnedMissingMuscleGroups = new Set<string>();
function translateMuscleGroup(tLoose: LooseT, target: string): string {
  const key = `muscleGroups.${target}`;
  const value = tLoose(key, { defaultValue: '' });
  if (value) return value;
  if (__DEV__ && !warnedMissingMuscleGroups.has(target)) {
    warnedMissingMuscleGroups.add(target);
    logWarn('workout', 'missing_muscle_group_translation', { target });
  }
  return target;
}

export function WorkoutScreen({
  navigationPerfActive = true, recoveredDraft, reconciliationRevision = 0, sex, plan, onDone, onRetryCompletion, onDiscarded, onMinimize, sessionIndex = 0, execution, workoutStartedAtMs, hasUnreconciledMutations, syncingSets, onSessionCompleted, finishing, finalizationProgress, completionConfirmed, durableCompletionReachedAtMs, completionFailed, completionFailureCategory, onSetLogged, onCompletedSetEdited, onAbandon, onCardioCompleted, onEarlyFinish, manualSubstitutionContext, manualSubstitutionContextStatus, onRetryManualSubstitutionContext, onApplySubstitution }: Props) {
  useEffect(() => {
    if (typeof __DEV__ === 'undefined' || !__DEV__) return undefined;
    logInfo('workout_performance', 'workout_screen_mount', {
      timestampMs: Date.now(),
      executionId: execution?.executionId ?? null,
      sessionIndex,
    });
    const frame = requestAnimationFrame(() => {
      logInfo('workout_performance', 'workout_screen_ready', {
        timestampMs: Date.now(),
        executionId: execution?.executionId ?? null,
        sessionIndex,
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [execution?.executionId, sessionIndex]);

  const { user } = useAuth();
  const draftRef = useRef<SetDraft | null>(recoveredDraft ?? null);
  const completeClaimRef = useRef<string | null>(null);
  const advancedClaimsRef = useRef(new Set<string>());
  const [localSaveError, setLocalSaveError] = useState(false);
  const [acceptingSet, setAcceptingSet] = useState(false);
  const acceptingRef = useRef(false);
  const transitionEpochRef = useRef(0);
  const progressionClosedRef = useRef(false);
  useEffect(() => {
    progressionClosedRef.current = false;
    return () => { progressionClosedRef.current = true; transitionEpochRef.current += 1; };
  }, []);
  const consumedRestIdRef = useRef<string | null>(null);
  const actionPerfRef = useRef<{ action: string; at: number } | null>(null);
  const markAction = (action: string) => {
    actionPerfRef.current = { action, at: perfNowMsSinceAppEpoch() };
    recordPerfTrace('workout_action_handler', { action });
    if (NAV_PERF_BUILD) navigationPerf.emit({ kind: 'handler', screen: 'execution' });
  };
  const { theme } = useTheme();
  const insets = useSafeAreaInsets();
  const exitDialogTheme = darkTheme;
  const substitutionDialogTheme = darkTheme;
  const { t, i18n } = useTranslation('workout');
  // Exit sheet ('choice' = Minimizar/Finalizar/Descartar, 'discard' = the
  // destructive confirmation) — X no longer abandons directly (docs §8 P0
  // follow-up: the X used to fire `abandon()` immediately, which could fail
  // silently and close the screen anyway; now every destructive path is
  // gated behind an explicit confirmation and a result the UI actually
  // reacts to).
  const [exitSheet, setExitSheet] = useState<'choice' | 'early' | 'earlyEmpty' | 'discard' | null>(null);
  const [discardError, setDiscardError] = useState(false);
  // Docs §8: guards against a second tap firing a second `abandon()` while
  // the first is still persisting — the discard button becomes
  // non-interactive (not hidden, so the UI doesn't jump) until the awaited
  // abandon settles. Also the single source of truth gating `onDone()` —
  // nothing may navigate away while this is true.
  const [abandoning, setAbandoning] = useState(false);
  const earlyFinishRequestedRef = useRef(false);
  const exercises = useMemo(
    () => workoutExercisesFromPlan(plan, i18n.language, sessionIndex),
    [i18n.language, plan, sessionIndex],
  );
  // Workout Recovery / Resume após process death: reverse-derived once from
  // the Firestore execution this screen is bound to — a freshly-started
  // execution (every set PENDING) derives to the same empty defaults this
  // screen always used, so this needs no "is this a resume?" branch. Keyed
  // on `executionId` only (not the whole object) so it's computed exactly
  // once per session — `execution` here is the snapshot loaded at
  // start/adopt time, not a live listener, and local optimistic state must
  // never be clobbered by re-deriving from it mid-session.
  const hydration = useMemo(
    () => (execution ? deriveWorkoutHydration(execution, exercises.map((e) => e.id)) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [execution?.executionId],
  );
  const initialSetCounts = useMemo(() => ({
    completed: execution?.exercises.reduce(
      (total, exercise) => total + exercise.sets.filter((set) => set.status === 'COMPLETED').length,
      0,
    ) ?? 0,
    settled: execution?.exercises.reduce((total, item) => {
      const firstPending = item.sets.findIndex(set => set.status === 'PENDING');
      return total + (firstPending < 0 ? item.sets.length : firstPending);
    }, 0) ?? 0,
  // Capture a baseline per session, rebuilding it only after a permanent rejection.
  // Ordinary optimistic updates must not double-count live progress.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [execution?.executionId, reconciliationRevision]);
  const headerButtonStyle = {
    width: 38,
    height: 38,
    borderRadius: 10,
    backgroundColor: theme.colors.controlBackground,
    borderWidth: 1,
    borderColor: theme.colors.controlBorder,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
  };
  const { resolvedUnits } = useUnits();
  const loadUnit = workoutLoadUnit(resolvedUnits);
  // Responsive font scale for the "next set" card — interpolated from the
  // actual window width (never a device-specific constant), clamped so a
  // tiny phone doesn't shrink below legibility and a large one doesn't blow
  // past the card's proportions. `adjustsFontSizeToFit` on the card's two
  // dynamic values stays as a small safety net on top of this, never the
  // primary sizing mechanism.
  const { width: windowWidth } = useWindowDimensions();
  const nextSetFontScale = Math.min(1.15, Math.max(0.92, windowWidth / 390));
  const nextSetFont = (basePx: number) => Math.round(basePx * nextSetFontScale * 2) / 2;
  const { exercises: loadHistory, completedSetHistory, loading: loadsLoading } = useLoadProgressState();
  // All-time best per exercise BEFORE this session, excluding it — feeds PR
  // detection only (`advanceAfterRest`/the replay effect below); it is not
  // rendered anywhere in this screen anymore.
  const previousRecords = useMemo(
    () => derivePreviousExerciseRecords(loadHistory, execution?.executionId ?? null),
    [execution?.executionId, loadHistory],
  );
  // Per-set reference from the last COMPLETED execution, index-aligned by
  // setIndex — never a single flattened "last weight used". This is the
  // "next set" card's primary source: the load used for THIS exact setIndex
  // last time.
  const previousSetLoads = useMemo(
    () => derivePreviousExerciseSetLoads(completedSetHistory, execution?.executionId ?? null),
    [execution?.executionId, completedSetHistory],
  );
  // Fallback when the specific setIndex has no valid load in the last
  // COMPLETED execution (e.g. that set was skipped last time): the most
  // recent valid load registered for the exercise at all, regardless of
  // setIndex. Never the record — a genuinely absent load stays absent.
  const previousExerciseLastLoad = useMemo(
    () => derivePreviousExerciseLastLoad(loadHistory, execution?.executionId ?? null),
    [execution?.executionId, loadHistory],
  );
  // Historical record load can still be in flight when the user confirms a
  // set (docs: `useLoadProgress` is deliberately non-blocking so the workout
  // never waits on it). A set confirmed while `loadsLoading` is true is
  // queued here instead of evaluated against a guessed/zero baseline — the
  // effect below replays the queue, in completion order, the moment the real
  // baseline resolves, so a PR is never silently missed to a timing race.
  const pendingPrChecksRef = useRef<
    { exId: string; exIdx: number; setIdx: number; weightKg: number }[]
  >([]);
  const tLoose = t as unknown as LooseT;
  const { canPerform } = usePremiumCapabilities();
  const currentSession = plan.sessions[sessionIndex] ?? plan.sessions[0];
  const cardioFinisher = currentSession?.cardioFinisher;
  const workoutDisplayName = currentSession
    ? resolveSessionDisplayName(tLoose, currentSession.name, currentSession.type, currentSession.displayName)
    : '';
  const {
    workoutSessionId,
    status: restStatus,
    rest,
    startRest,
    addSeconds: addRestSeconds,
    cancelRest,
    consumeExpiration,
    publishNextAction,
    syncWorkoutActivity,
  } = useRestSession();
  const restingExerciseIndex = rest
    ? exercises.findIndex((candidate) => candidate.id === rest.exerciseId)
    : -1;
  // FASE 3: defense-in-depth, not the primary gate — AppShell's
  // `startWorkout()` is the only place that sets `tab === 'workout'` today,
  // and it already checks START_WORKOUT before doing so. This bounces back
  // to Home if the screen is ever reached without that check having run
  // (e.g. a future entry point), so the whole session — every set/load
  // logged inside it (REGISTER_WORKOUT/REGISTER_LOAD) — never depends on
  // remembering to gate somewhere else too.
  useEffect(() => {
    if (!canPerform('START_WORKOUT')) onDone();
    // Intentionally mount-only: this is a one-time entry guard, not a
    // continuous subscription to `canPerform`/`onDone`.
  }, []);
  // Queue of exercise indices in current order (head = current). A resumed
  // session's queue comes from `hydration` (already excludes any exercise
  // with no PENDING sets left); the live-rest reordering below only applies
  // on top of that base, same as it always did for a same-mount remount.
  const [order, setOrder] = useState<number[]>(() => {
    const defaultOrder = hydration ? hydration.order : exercises.map((_, i) => i);
    if (restingExerciseIndex < 0) return defaultOrder;
    return [
      restingExerciseIndex,
      ...defaultOrder.filter((index) => index !== restingExerciseIndex),
    ];
  });
  // exIdx -> sets completed
  const [progress, setProgress] = useState<Record<number, number>>(() => {
    if (restingExerciseIndex >= 0 && rest) {
      return { ...(hydration?.progress ?? {}), [restingExerciseIndex]: rest.setIndex };
    }
    return hydration ? hydration.progress : {};
  });
  // exercise indices that were skipped and later requeued — a skip's exact
  // queue position/badge isn't persisted (docs: Workout Recovery §7), so a
  // resumed session never restores this; it only ever affects the "PULADO"
  // visual tag, never completion correctness.
  const [skipped, setSkipped] = useState<number[]>([]);
  // `${exId}-${setIdx}` -> logged weight for the session
  const [logged, setLogged] = useState<Record<string, number>>(() => hydration?.logged ?? {});
  // `${exId}-${setIdx}` -> actually performed reps for the session, reps-doseKind
  // exercises only. Optional and independent of `logged` — a set can have a
  // weight with no reps entry (never registered) or vice-versa.
  const [loggedReps, setLoggedReps] = useState<Record<string, number>>(() => hydration?.loggedReps ?? {});

  // Load/PR and workout progression stay in the Workout Engine. A live rest
  // only restores the materialized exercise/set coordinates needed to finish
  // that already-started transition after an in-process screen remount.
  const [pending, setPending] = useState<{
    exId: string;
    exIdx: number;
    setIdx: number;
  } | null>(() => recoveredDraft ? {
    exId: exercises[recoveredDraft.exerciseIndex].id,
    exIdx: recoveredDraft.exerciseIndex, setIdx: recoveredDraft.setIndex,
  } : rest && restingExerciseIndex >= 0
    ? { exId: rest.exerciseId, exIdx: restingExerciseIndex, setIdx: rest.setIndex }
    : null);
  const [regWeight, setRegWeight] = useState(() => {
    if (recoveredDraft) return recoveredDraft.weightKg;
    if (!rest || restingExerciseIndex < 0) return 0;
    return exercises[restingExerciseIndex]?.sets[rest.setIndex]?.w ?? 0;
  });
  // Actual reps performed. Prefilled from another already-logged set of the
  // same exercise (see `lastEnteredForExercise`) so the user only retypes it
  // when it changes between sets — never from the prescription itself.
  // `null` means "not informed", which is a valid, final answer, not a state
  // to resolve — the field is optional end to end.
  const [regReps, setRegReps] = useState<number | null>(recoveredDraft?.actualReps ?? null);

  const [queueOpen, setQueueOpen] = useState(false);
  const [videoOpen, setVideoOpen] = useState(false);
  const [subSheet, setSubSheet] = useState(false);
  const [pendingSub, setPendingSub] = useState<SubOption | null>(null);
  const [setEditor, setSetEditor] = useState<{
    exerciseIndex: number;
    setIndex: number;
    exerciseName: string;
    repsEnabled: boolean;
    set: SetExecution;
  } | null>(null);
  const pendingRegisteredPerfRef = useRef(new Map<string, {
    exerciseIndex: number;
    setIndex: number;
    startedAtMs: number;
  }>());

  // A resumed session whose exercises were all already done when the app
  // died (only `finish()` itself never ran) opens straight on the
  // finisher/completion screen instead of replaying finished exercises —
  // the `finished` effect below still fires `onSessionCompleted` exactly
  // once from this initial state, so `finalizeWorkoutSession` re-runs and
  // self-heals atomically and idempotently after process death.
  //
  // Cardio Finisher Completion Recovery hardening (2026-09): the same
  // self-heal must also cover "cardio was durably marked COMPLETED
  // (`hydration.cardioCompleted`) but the app died before finalization" —
  // never re-show a blank/ready cardio timer for an already-finished cardio
  // attempt. `!cardioFinisher` (no cardio on this plan at all) and
  // `cardioAlreadyCompleted` (cardio done, only `finish()` is pending) are
  // the two cases that go straight to `finished`; only "cardio exists on
  // this plan and genuinely hasn't been completed yet" goes to
  // `showCardioFinisher`.
  const cardioAlreadySettled = !!hydration?.cardioSettled;
  const [finished, updateFinished] = useState(() => !!hydration?.allDone && (!cardioFinisher || cardioAlreadySettled));
  const [frozenFinishMs, setFrozenFinishMs] = useState(Date.now);
  const setFinished = (value: boolean) => {
    progressionClosedRef.current = value;
    setFrozenFinishMs(Date.now());
    updateFinished(value);
  };
  // The post-workout summary is the terminal screen's first page; the share
  // composer (unchanged) only mounts once the user taps "Compartilhar
  // treino" on it — never shown first anymore.
  const [showShareComposer, setShowShareComposer] = useState(false);
  // A terminal execution can be adopted after the recovery modal finalized
  // it directly. Its authoritative completion has already happened, so the
  // normal summary may render but this mount must not signal a second finish
  // request. IN_PROGRESS recovery remains unchanged and self-heals through
  // the effect below when every persisted step was already settled.
  const completionSignaledRef = useRef(
    execution?.status === 'COMPLETED' || execution?.status === 'PARTIALLY_COMPLETED',
  );
  const completionModeRef = useRef<'NORMAL' | 'EARLY'>('NORMAL');
  // Captured once at mount — never re-evaluated as `finished ping-pongs`
  // later in the session, so observability can tell "this finish chain
  // started from a resumed-already-done session" apart from "the user just
  // finished it right now" (docs — Cardio Finisher Completion Recovery
  // hardening; `onSessionCompleted`'s `recovery` context).
  const finishedViaRecoveryRef = useRef(!!hydration?.allDone && (!cardioFinisher || cardioAlreadySettled));
  const [showCardioFinisher, setShowCardioFinisher] = useState(
    () => !!hydration?.allDone && !!cardioFinisher && !cardioAlreadySettled,
  );
  useScreenNavigationPerf('execution', 'ready', navigationPerfActive);
  const [sessionNow] = useState(Date.now);

  // exerciseIndex -> currently effective manual substitution. Hydrated ONCE
  // from the persisted `execution` snapshot (same "never re-derive mid-session"
  // rule `hydration` above already follows) — never AsyncStorage, and never
  // client-computed: this only ever reflects what `applyExerciseSubstitution`
  // has already confirmed server-side, either in a prior session (SESSION
  // scope on resume) or via a PERMANENT preference already materialized into
  // this execution when it was created.
  const [substitutions, setSubstitutions] = useState<Record<number, { exerciseId: string; scope: ExerciseSubstitutionScope }>>(() => {
    const map: Record<number, { exerciseId: string; scope: ExerciseSubstitutionScope }> = {};
    execution?.exercises.forEach((entry) => {
      if (entry.substitution) map[entry.exerciseIndex] = { exerciseId: entry.exerciseId, scope: entry.substitution.scope };
    });
    return map;
  });
  const [substitutionError, setSubstitutionError] = useState(false);
  const [substitutionPending, setSubstitutionPending] = useState(false);
  // Which of the two confirm buttons is in flight — drives button-local
  // loading (same pattern as the discard confirm button) instead of a
  // separate full-dialog loading view.
  const [substitutionPendingScope, setSubstitutionPendingScope] = useState<'once' | 'all' | null>(null);
  const substitutionFlightRef = useRef<Promise<
    { ok: true } | { ok: false; error: unknown }
  > | null>(null);
  const locale = i18n.language === 'pt-BR' ? 'ptBR' : i18n.language === 'es' ? 'es' : 'en';

  // Own-video priority (item #7): fetch the exercise that is ACTUALLY being
  // performed in every slot. A manual/permanent substitution keeps `id` as
  // the prescribed anchor and changes the visual/execution identity to
  // `substitutions[index].exerciseId`; querying only `exercise.id` made a
  // substituted exercise (for example machine-flat-bench-press) render its
  // automatic-library fallback even when that exact Firestore document had
  // both admin videos registered.
  const exerciseMediaIds = useMemo(
    () => exercises.map((exercise, index) => substitutions[index]?.exerciseId ?? exercise.id),
    [exercises, substitutions],
  );
  const { media: exerciseExecutionMedia, loading: exerciseMediaLoading } = useExerciseExecutionMedia(
    exerciseMediaIds,
  );

  const [pr, setPr] = useState<{ weight: number; exName: string; prev: number } | null>(null);
  // Fires exactly once per `loadsLoading` transition to `false` (typically
  // once, right after mount) — replays every set that was confirmed while
  // the real baseline was still unknown, in the order it was confirmed, so a
  // 55 -> 60 -> 65 chain recognizes every step exactly as it would have
  // live. Only the most recent newly-recognized PR gets the overlay — they
  // were effectively simultaneous discoveries once data arrived.
  useEffect(() => {
    if (loadsLoading) return;
    const pending = pendingPrChecksRef.current;
    if (pending.length === 0) return;
    pendingPrChecksRef.current = [];

    const { recognized } = replayQueuedPersonalRecordChecks(
      pending.map((item) => ({ exerciseId: item.exId, weightKg: item.weightKg })),
      previousRecords,
    );
    if (recognized) {
      setPr({
        weight: recognized.weightKg,
        exName: exercises.find((exercise) => exercise.id === recognized.exerciseId)?.name ?? recognized.exerciseId,
        prev: recognized.baselineKg,
      });
    }
  }, [loadsLoading, previousRecords, exercises]);
  const [exComplete, setExComplete] = useState<{
    name: string;
    nextName: string;
    continuesToCardio?: boolean;
  } | null>(null);

  // Presentation lifetimes never gate progression; newer celebrations cancel older dismissals.
  useEffect(() => {
    if (!pr) return;
    const timer = setTimeout(() => setPr(null), 2600);
    return () => clearTimeout(timer);
  }, [pr]);
  useEffect(() => {
    if (!exComplete) return;
    const timer = setTimeout(() => setExComplete(null), 2000);
    return () => clearTimeout(timer);
  }, [exComplete]);

  // Session duration is wall-clock endpoint minus `workoutStartedAtMs`, never
  // a tick count. While active the endpoint is `sessionNow`; a recovered
  // terminal execution uses its persisted `finishedAt`, so the summary does
  // not count the time between finalization and reopening. The start is the
  // persisted execution's `startedAt`, keeping background/lock/cold start
  // duration correct.
  // The interval below only forces a re-render once a second; it never owns
  // or increments the duration itself. It stops the instant the session
  // finishes (`finished` dependency): without this, the interval kept
  // running after the early return to the completion screen below, so the
  // "time" metric baked into the share poster kept counting up instead of
  // freezing at the real final duration.
  // Shared by strength exercises and the cardio finisher. The X never
  // completes a workout; it only opens the same minimize/discard decision.
  const confirmDiscard = () => {
    if (abandoning) return;
    setDiscardError(false);
    setAbandoning(true);
    void (async () => {
      const result = await onAbandon?.();
      if (!result || result.ok) {
        progressionClosedRef.current = true;
        transitionEpochRef.current += 1;
        setExitSheet(null);
        void clearCardioSession();
        await onDiscarded();
      } else {
        setDiscardError(true);
      }
      setAbandoning(false);
    })();
  };

  // The live clock owns its ticks. Summary duration is captured only on a transition.
  const sessionEndMs = finished && execution?.finishedAt
    ? execution.finishedAt.toMillis()
    : finished ? frozenFinishMs : sessionNow;
  const elapsed = computeWorkoutElapsedSeconds(workoutStartedAtMs ?? sessionEndMs, sessionEndMs);

  const ovr = (index: number): SubOption | null => {
    const applied = substitutions[index];
    if (!applied) return null;
    return {
      name: exerciseDisplayName(applied.exerciseId, locale),
      target: exerciseDisplayTarget(applied.exerciseId),
      db: applied.exerciseId,
    };
  };
  // `.id` is deliberately NEVER overwritten by a substitution — it stays the
  // anchor/prescribed exercise id for the lifetime of this screen, so the
  // manual resolver always re-resolves candidates against the same anchor
  // (Decision #5: no A->B->C chaining) no matter how many times this slot is
  // re-substituted.
  const resolve = (base: Exercise, index: number): Exercise => {
    const o = ovr(index);
    return o ? { ...base, name: o.name, target: o.target, db: o.db } : base;
  };

  const exIdx = order.length > 0 ? order[0] : 0;
  const baseEx = exercises[exIdx];
  const ex = resolve(baseEx, exIdx);
  const setIdx = progress[exIdx] || 0;
  const exDone = (i: number) => (progress[i] || 0) >= exercises[i].sets.length;
  const canSkipCurrentExercise = canSkipExercise(setIdx, order.length);
  // Manual Substitution is only ever offered before any set of the CURRENT
  // exercise has been logged — the same "0 completed sets" gate `canSkipExercise`
  // already uses for skip, applied here so retroactively re-typing an already
  // logged set's exercise identity is never possible from the UI.
  const canSubstituteCurrentExercise = setIdx === 0;

  const totalSets = exercises.reduce((a, e) => a + e.sets.length, 0);
  const doneSets = exercises.reduce(
    (a, e, i) => a + Math.min(progress[i] || 0, e.sets.length),
    0
  );
  const pct = doneSets / totalSets;
  const completedSetsForEarlyFinish = Math.min(
    totalSets,
    initialSetCounts.completed + Math.max(0, doneSets - initialSetCounts.settled),
  );
  const earlyCompletionPercentage = totalSets > 0
    ? Math.round((completedSetsForEarlyFinish / totalSets) * 100)
    : 0;
  const requestEarlyFinish = () => {
    if (completedSetsForEarlyFinish === 0) {
      setExitSheet('earlyEmpty');
      return;
    }
    setExitSheet('early');
  };
  const confirmEarlyFinish = () => {
    if (completedSetsForEarlyFinish === 0 || earlyFinishRequestedRef.current || finishing) return;
    earlyFinishRequestedRef.current = true;
    completionModeRef.current = 'EARLY';
    setExitSheet(null);
    // This callback already enters AppShell's single-flight
    // runWorkoutCompletion path. Mark the generic finished effect handled
    // before the render flips so it cannot issue a second NORMAL request.
    completionSignaledRef.current = true;
    void onEarlyFinish().catch((error) => {
      logWarn('workout', 'early_finish_callback_failed', { error });
    });
    setFinished(true);
  };
  const wasSkipped = skipped.includes(exIdx);
  const isSubbed = !!ovr(exIdx);
  const isLastOverall = order.length === 1 && setIdx === ex.sets.length - 1;
  const resting = restStatus === 'running' && rest !== null;
  const finalSetLoadEntry = isLastOverall && pending !== null && !resting;

  const nextExerciseAfterRest = resting && pending
    && pending.setIdx === exercises[pending.exIdx].sets.length - 1
    && order.length > 1;
  const nextExerciseName = nextExerciseAfterRest
    ? resolve(exercises[order[1]], order[1]).name
    : null;

  // Live Activity sync: `order`/`progress` are the sole authority for which
  // exercise is current, no matter why it changed (a completed set, a
  // skip/occupied requeue, or a resumed session). Projected in queue order
  // (head = current) so the same "first incomplete" logic the workout-start
  // projection already uses picks the right exercise even after a skip moves
  // the interrupted one to the tail. The context itself withholds this while
  // a rest countdown is running, so it never races the timer's own updates.
  const workoutActivityQueue = useMemo(
    () => order.map((i) => {
      const resolved = resolve(exercises[i], i);
      return {
        exerciseName: resolved.name,
        settledSets: Math.min(progress[i] || 0, resolved.sets.length),
        totalSets: resolved.sets.length,
      };
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [order, exercises, progress, substitutions],
  );
  const workoutActivitySyncedOnceRef = useRef(false);
  useEffect(() => {
    if (!workoutSessionId || workoutStartedAtMs == null) return;
    // The initial queue state was already published by beginWorkoutSession
    // at the workout-start boundary; skip the redundant first echo so this
    // effect only ever fires for a genuine post-start change.
    if (!workoutActivitySyncedOnceRef.current) {
      workoutActivitySyncedOnceRef.current = true;
      return;
    }
    syncWorkoutActivity({
      executionId: workoutSessionId,
      startedAt: workoutStartedAtMs,
      workoutName: workoutDisplayName,
      exercises: workoutActivityQueue,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workoutActivityQueue, workoutSessionId, workoutStartedAtMs]);

  // `execution` includes the hook's immediate local projection while the
  // matching Firestore mutation is still serialized in the queue.
  const executionSetAt = (exerciseIndex: number, setIndex: number) =>
    execution?.exercises
      .find((exercise) => exercise.exerciseIndex === exerciseIndex)
      ?.sets.find((set) => set.setIndex === setIndex);

  const lastWeight = (e: Exercise, i: number) => {
    const executionSet = executionSetAt(exIdx, i);
    if (executionSet?.status === 'COMPLETED') return executionSet.weightKg ?? 0;
    const key = `${e.id}-${i}`;
    if (key in logged) return logged[key];
    return lastEnteredForExercise(e, i).weight ?? e.sets[i].w;
  };

  // Once the user has entered reps/load for one set of an exercise, the
  // other not-yet-logged sets of that same exercise should default to the
  // same values instead of 0/blank — carries the nearest already-logged
  // set's data forward (or backward) so the user only has to adjust it when
  // it actually changes between sets.
  const lastEnteredForExercise = (e: Exercise, excludeSetIdx: number): {
    weight: number | null;
    reps: number | null;
  } => {
    let weight: number | null = null;
    let reps: number | null = null;
    let bestDistance = Infinity;
    for (let i = 0; i < e.sets.length; i += 1) {
      if (i === excludeSetIdx) continue;
      const key = `${e.id}-${i}`;
      if (!(key in logged) && !(key in loggedReps)) continue;
      const distance = Math.abs(i - excludeSetIdx);
      if (distance >= bestDistance) continue;
      bestDistance = distance;
      weight = key in logged ? logged[key] : null;
      reps = key in loggedReps ? loggedReps[key] : null;
    }
    return { weight, reps };
  };

  useEffect(() => {
    const draft = recoveredDraft;
    if (!draft?.rest || rest) return;
    const restoredRest = draft.rest;
    startRest({ restId: restoredRest.restId, durationSeconds: Math.max(1, Math.round((restoredRest.endsAt - restoredRest.startedAt) / 1000)),
      startedAt: restoredRest.startedAt, exerciseId: restoredRest.exerciseId,
      workoutName: workoutDisplayName, workoutStartedAt: workoutStartedAtMs ?? undefined,
      exerciseName: exercises[draft.exerciseIndex].name, setIndex: draft.setIndex,
      totalSets: exercises[draft.exerciseIndex].sets.length,
      ...materializeRestNextAction({ completedSetIndex: draft.setIndex,
        totalSets: exercises[draft.exerciseIndex].sets.length,
        nextExerciseName: exercises[draft.exerciseIndex + 1]?.name ?? null,
        nextExerciseTotalSets: exercises[draft.exerciseIndex + 1]?.sets.length ?? null }),
    });
    // Initial restoration only; never restart a consumed rest.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!reconciliationRevision || !execution) return;
    transitionEpochRef.current += 1;
    actionPerfRef.current = null;
    acceptingRef.current = false;
    setAcceptingSet(false);
    const reconciled = deriveWorkoutHydration(execution, exercises.map(item => item.id));
    if (rest) cancelRest(rest.restId);
    setProgress(reconciled.progress);
    setOrder(reconciled.order);
    setLogged(reconciled.logged);
    setLoggedReps(reconciled.loggedReps);
    setPr(null);
    setExComplete(null);
    pendingPrChecksRef.current = pendingPrChecksRef.current.filter(item =>
      executionSetAt(item.exIdx, item.setIdx)?.status === 'COMPLETED');
    setPending(null);
    setFinished(false);
    setShowCardioFinisher(false);
    completionSignaledRef.current = false;
    completeClaimRef.current = null;
    advancedClaimsRef.current.clear();
    draftRef.current = recoveredDraft ?? null;
    setLocalSaveError(true);
    // Reconcile only on an explicit permanent rejection, never on optimistic updates.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reconciliationRevision]);

  useEffect(() => {
    const mark = actionPerfRef.current;
    if (!mark) return;
    if (NAV_PERF_BUILD) navigationPerf.emit({ kind: 'screen_commit', screen: 'execution',
      ms: perfNowMsSinceAppEpoch() - mark.at, evidence: 'react_observed' });
    recordPerfTrace('workout_action_useful_commit', { action: mark.action,
      durationMs: perfNowMsSinceAppEpoch() - mark.at });
    actionPerfRef.current = null;
  }, [pending, progress]);

  useEffect(() => {
    if (!resting || !rest || !pending || !user || !execution || !draftRef.current) return;
    const draft = { ...draftRef.current, rest };
    draftRef.current = draft;
    void workoutJournal.saveDraft(user.uid, execution.executionId, draft).catch(() => setLocalSaveError(true));
    // Checkpoint absolute deadline changes, including +15s, without a ticker write.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rest?.endsAt, rest?.restId]);

  const openCompletedSetEditor = (exerciseIndex: number, setIndex: number, exerciseName: string, repsEnabled: boolean) => {
    const executionSet = executionSetAt(exerciseIndex, setIndex);
    if (execution?.status !== 'IN_PROGRESS' || executionSet?.status !== 'COMPLETED') return;
    setSetEditor({ exerciseIndex, setIndex, exerciseName, repsEnabled, set: executionSet });
  };

  // useEffect runs after the render carrying both the optimistic COMPLETED
  // projection and the advanced progress. This DEV mark is therefore the
  // closest JS-side measurement of tap/advance -> REGISTRADO committed UI.
  useEffect(() => {
    if (typeof __DEV__ === 'undefined' || !__DEV__) return;
    for (const [key, mark] of pendingRegisteredPerfRef.current) {
      const set = execution?.exercises
        .find((exercise) => exercise.exerciseIndex === mark.exerciseIndex)
        ?.sets.find((item) => item.setIndex === mark.setIndex);
      if (set?.status !== 'COMPLETED' || (progress[mark.exerciseIndex] ?? 0) <= mark.setIndex) continue;
      logInfo('workout_performance', 'set_registered_visible', {
        exerciseIndex: mark.exerciseIndex,
        setIndex: mark.setIndex,
        durationMs: Date.now() - mark.startedAtMs,
      });
      pendingRegisteredPerfRef.current.delete(key);
    }
  }, [execution?.exercises, progress]);

  useEffect(() => {
    if (!execution) return;
    const confirmed = deriveWorkoutHydration(execution, exercises.map(item => item.id));
    setLogged(current => Object.entries(confirmed.logged).every(([key, value]) => current[key] === value)
      ? current : { ...current, ...confirmed.logged });
    setLoggedReps(current => {
      const next = { ...current };
      for (const item of execution.exercises) for (const set of item.sets) {
        if (set.status !== 'COMPLETED') continue;
        const key = `${exercises[item.exerciseIndex].id}-${set.setIndex}`;
        if (set.actualReps === null) delete next[key]; else next[key] = set.actualReps;
      }
      return Object.keys(next).length === Object.keys(current).length
        && Object.keys(next).every(key => next[key] === current[key]) ? current : next;
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [execution?.exercises, exercises]);

  const commitCompletedSetEdit = async (patch: CompletedSetEditPatch) => {
    if (!setEditor || !onCompletedSetEdited) {
      return { ok: false as const, error: new Error('COMPLETED_SET_EDITOR_UNAVAILABLE') };
    }
    const result = await onCompletedSetEdited(setEditor.exerciseIndex, setEditor.setIndex, patch);
    if (!result.ok) return result;

    const key = `${exercises[setEditor.exerciseIndex]?.id}-${setEditor.setIndex}`;
    setLogged((current) => ({ ...current, [key]: result.set.weightKg ?? 0 }));
    setLoggedReps((current) => {
      const next = { ...current };
      if (result.set.actualReps === null) delete next[key];
      else next[key] = result.set.actualReps;
      return next;
    });
    setSetEditor(null);
    return result;
  };

  const advanceAfterRest = async (
    transitionPending = pending,
    transitionWeight = draftRef.current?.weightKg ?? regWeight,
    transitionReps = draftRef.current ? draftRef.current.actualReps : regReps,
  ) => {
    if (!transitionPending || progressionClosedRef.current) return false;
    const epoch = transitionEpochRef.current;
    const claim = `${transitionPending.exIdx}:${transitionPending.setIdx}`;
    if (advancedClaimsRef.current.has(claim)) return false;
    advancedClaimsRef.current.add(claim);
    if (!actionPerfRef.current) markAction('auto-next-set');
    pendingRegisteredPerfRef.current.set(`set:${transitionPending.exIdx}:${transitionPending.setIdx}`, {
      exerciseIndex: transitionPending.exIdx, setIndex: transitionPending.setIdx, startedAtMs: Date.now(),
    });
    acceptingRef.current = true;
    setAcceptingSet(true);
    setLocalSaveError(false);
    try {
      const finalReps = exercises[transitionPending.exIdx].doseKind === 'reps'
        ? sanitizeActualReps(transitionReps) : null;
      // Keep progress unchanged until the accepted values are recoverable on disk.
      await onSetLogged?.(transitionPending.exIdx, transitionPending.setIdx, transitionWeight, finalReps);
    } catch (error) {
      if (epoch !== transitionEpochRef.current || progressionClosedRef.current) return false;
      actionPerfRef.current = null;
      advancedClaimsRef.current.delete(claim);
      setLocalSaveError(true);
      acceptingRef.current = false;
      setAcceptingSet(false);
      logWarn('workout', 'set_local_accept_failed', { error });
      return false;
    }
    if (epoch !== transitionEpochRef.current || progressionClosedRef.current) return false;
    acceptingRef.current = false;
    setAcceptingSet(false);
    if (consumedRestIdRef.current) {
      publishNextAction(consumedRestIdRef.current);
      consumedRestIdRef.current = null;
    }
    draftRef.current = null;
    let nextLogged = logged;
    if (transitionPending) {
      const baseId = exercises[transitionPending.exIdx].id;
      if (transitionWeight > 0 && loadsLoading) {
        // The true historical record isn't known yet — evaluating now would
        // risk a false negative (comparing against an assumed-zero
        // baseline). Queue it; the catch-up effect below replays this the
        // moment `loadsLoading` resolves, so the PR is never silently lost.
        pendingPrChecksRef.current.push({
          exId: baseId,
          exIdx: transitionPending.exIdx,
          setIdx: transitionPending.setIdx,
          weightKg: transitionWeight,
        });
      } else if (transitionWeight > 0) {
        // Baseline = historical record + this session's own already-confirmed
        // sets for the same exercise — never the set being evaluated itself
        // (it isn't in `logged` yet). Recomputed fresh on every set, so a PR
        // racks up on the set immediately after it, not one set later.
        const evaluation = evaluateSetForPersonalRecord({
          historicalRecordKg: previousRecords[baseId] ?? 0,
          sessionLoggedWeightsKg: loggedWeightsForExercise(logged, baseId),
          candidateWeightKg: transitionWeight,
        });
        if (evaluation.isRecord) {
          setPr({
            weight: transitionWeight,
            exName: ex.name,
            prev: evaluation.baselineKg,
          });
            }
      }
      nextLogged = {
        ...logged,
        [`${transitionPending.exId}-${transitionPending.setIdx}`]: transitionWeight,
      };
      setLogged(nextLogged);
    }
    if (transitionPending) {

      // Reps are only ever meaningful for a reps-doseKind exercise — a
      // duration/distance/cycles set never gets an `actualReps` no matter
      // what's left in `regReps` from a prior reps-based exercise's entry.
      const finalReps = exercises[transitionPending.exIdx].doseKind === 'reps'
        ? sanitizeActualReps(transitionReps)
        : null;
      if (finalReps != null) {
        setLoggedReps((current) => ({
          ...current,
          [`${transitionPending.exId}-${transitionPending.setIdx}`]: finalReps,
        }));
      }
      // Local acceptance has completed. All progression setters below share this turn.
      // finish() still owns the authoritative remote flush barrier.
      // onSetLogged already confirmed local durability above; never submit it twice.
    }
    const finishedSet = transitionPending.setIdx + 1;
    const acceptedProjection = execution?.exercises ? deriveWorkoutHydration({ exercises: projectSetCompleted(
      execution.exercises, transitionPending.exIdx, transitionPending.setIdx,
      { weightKg: transitionWeight, actualReps: transitionReps, actualDurationSeconds: null }).exercises }, exercises.map(item => item.id)) : null;
    const settledSetCount = Math.max(finishedSet, acceptedProjection?.progress[transitionPending.exIdx] ?? 0);
    const nextProgress = { ...progress, [transitionPending.exIdx]: settledSetCount };
    setProgress(nextProgress);
    setPending(null);
    setRegWeight(0);
    setRegReps(null);

    if (settledSetCount >= ex.sets.length) {
      // Snapshot translated names AT TRANSITION TIME so the overlay always
      // renders in the language active when the exercise ended, even if the
      // user changes language during the 2s overlay window.
      const completedName = ex.name;
      const nextOrder = order.slice(1);
      setOrder(nextOrder);
      setSkipped((s) => s.filter((x) => x !== exIdx));
      if (nextOrder.length === 0) {
        if (cardioFinisher) {
          // The final strength exercise deserves the same completion beat as
          // every exercise before it. Cardio stays behind the standalone
          // full-screen banner (early render below) until its 2 s lifetime
          // ends; the state is set now so a resume never loses the hand-off.
          setExComplete({
            name: completedName,
            nextName: t('cardioFinisher.title'),
            continuesToCardio: true,
          });
          setShowCardioFinisher(true);
        } else {
          setFinished(true);
        }
        return true;
      }
      const nextEx = resolve(exercises[nextOrder[0]], nextOrder[0]);
      setExComplete({
        name: completedName,
        nextName: nextEx.name,
      });
    }
    return true;
  };

  useEffect(() => {
    if (restStatus !== 'expired' || !rest) return;
    // Deadline wake-up, foreground reconciliation and delayed renders can all
    // observe one expiry. Only the single successful consumer may advance the
    // workout engine.
    if (consumeExpiration(rest.restId)) {
      consumedRestIdRef.current = rest.restId;
      void advanceAfterRest();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [consumeExpiration, publishNextAction, rest?.restId, restStatus]);

  const completeSet = async (acceptedAt: number) => {
    const claim = `${exIdx}:${setIdx}`;
    if (completeClaimRef.current === claim || pending || progressionClosedRef.current) return;
    completeClaimRef.current = claim;
    markAction('complete-set');
    try {
      if (!user || !execution) throw new Error('NO_ACTIVE_EXECUTION');
      const saved = await workoutJournal.read(user.uid, execution.executionId);
      draftRef.current = saved.drafts.find(d => d.exerciseIndex === exIdx && d.setIndex === setIdx) ?? draftRef.current;
    } catch (error) {
      completeClaimRef.current = null;
      setLocalSaveError(true);
      actionPerfRef.current = null;
      logWarn('workout', 'set_draft_read_failed', { error });
      return;
    }
    if (progressionClosedRef.current) return;
    const completedSet = { exId: ex.id, exIdx, setIdx };
    const completedWeight = draftRef.current?.exerciseIndex === exIdx && draftRef.current.setIndex === setIdx
      ? draftRef.current.weightKg : lastWeight(ex, setIdx);
    const prefilledReps = draftRef.current && draftRef.current.exerciseIndex === exIdx && draftRef.current.setIndex === setIdx
      ? draftRef.current.actualReps
      : loggedReps[`${ex.id}-${setIdx}`]
      ?? lastEnteredForExercise(ex, setIdx).reps
      ?? null;
    const materializedRest = !isLastOverall && ex.rest > 0 && workoutSessionId
      ? createRest({ restId: randomUUID(), workoutSessionId, exerciseId: ex.id,
        setIndex: setIdx, totalSets: ex.sets.length, durationSeconds: ex.rest, startedAt: acceptedAt })
      : null;
    const draft: SetDraft = { exerciseIndex: exIdx, setIndex: setIdx,
      weightKg: completedWeight, actualReps: prefilledReps, rest: materializedRest };
    draftRef.current = draft;
    setLocalSaveError(false);
    // Zero-rest sets go directly through local acceptance, without mounting a rest form.
    if (!isLastOverall && ex.rest <= 0) {
      const advanced = await advanceAfterRest(completedSet, completedWeight, prefilledReps);
      if (!advanced) completeClaimRef.current = null;
      return;
    }
    try {
      if (!user || !execution) throw new Error('NO_ACTIVE_EXECUTION');
      await workoutJournal.saveDraft(user.uid, execution.executionId, draft);
      recordPerfTrace('workout_draft_local_confirmed', {
        durationMs: perfNowMsSinceAppEpoch() - (actionPerfRef.current?.at ?? perfNowMsSinceAppEpoch()),
      });
    } catch (error) {
      completeClaimRef.current = null;
      setLocalSaveError(true);
      actionPerfRef.current = null;
      logWarn('workout', 'set_draft_save_failed', { error });
      return;
    }
    if (progressionClosedRef.current) return;
    setPending(completedSet);
    setRegWeight(completedWeight);
    setRegReps(prefilledReps);

    // The last set has no recovery countdown, but it still needs the same
    // load-entry step as every other set. Keep progress pending until the
    // user confirms the load in RestOverlay, then advance straight to cardio
    // (or workout completion) through advanceAfterRest.
    if (isLastOverall) return;

    const nextAction = materializeRestNextAction({
      completedSetIndex: setIdx,
      totalSets: ex.sets.length,
      nextExerciseName:
        setIdx + 1 >= ex.sets.length && order.length > 1
          ? resolve(exercises[order[1]], order[1]).name
          : null,
      nextExerciseTotalSets:
        setIdx + 1 >= ex.sets.length && order.length > 1
          ? exercises[order[1]].sets.length
          : null,
    });
    const startedRest = startRest({
      restId: materializedRest?.restId,
      startedAt: acceptedAt,
      durationSeconds: ex.rest,
      exerciseId: ex.id,
      workoutName: workoutDisplayName,
      // Session elapsed time for the Live Activity header. Same source of
      // truth the in-app duration uses; no second clock is introduced.
      workoutStartedAt: workoutStartedAtMs ?? undefined,
      exerciseName: ex.name,
      // The load just registered for this set, already in the user's unit.
      // Omitted (never "0 kg") when nothing was registered.
      lastSetLoadLabel: completedWeight > 0
        ? `${formatWorkoutLoadFromKg(completedWeight, resolvedUnits)} ${loadUnit}`
        : undefined,
      setIndex: setIdx,
      totalSets: ex.sets.length,
      ...nextAction,
    });
    draftRef.current = { ...draft, rest: startedRest };
    void workoutJournal.saveDraft(user.uid, execution.executionId, draftRef.current).catch(() => setLocalSaveError(true));
  };

  const skipRest = () => {
    if (!rest || rest.workoutSessionId !== workoutSessionId) return;
    if (cancelRest(rest.restId)) {
      markAction('next-set');
      consumedRestIdRef.current = rest.restId;
      void advanceAfterRest();
    }
  };

  // The Lock Screen "+15s"/"Finalizar descanso" buttons run natively, in-
  // process, with the app not launched — they cannot call back into this
  // screen's engine. On return to foreground, replay the exact same
  // `addRestSeconds()`/`skipRest()` the in-app buttons already call, in that
  // order (a tap could extend a rest that was then also finished), if (and
  // only if) those buttons actually ran.
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (next) => {
      if (next !== 'active' || !workoutSessionId) return;
      if (!rest || rest.workoutSessionId !== workoutSessionId) return;
      void (async () => {
        const pendingSeconds = await restLiveActivity.consumePendingAddSeconds(workoutSessionId);
        if (pendingSeconds > 0) addRestSeconds(pendingSeconds);
        const shouldFinish = await restLiveActivity.consumeManualFinish(workoutSessionId);
        if (shouldFinish) skipRest();
      })();
    });
    return () => subscription.remove();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rest, workoutSessionId]);

  const skipExercise = () => {
    // Defense-in-depth: the action is hidden when false, but the transition
    // itself also enforces the rule so another caller cannot bypass it.
    if (!canSkipCurrentExercise) return;
    if (!skipped.includes(exIdx)) setSkipped((s) => [...s, exIdx]);
    setOrder((o) => [...o.slice(1), o[0]]);
  };

  const jumpTo = (i: number) => {
    // Selecting another item in the queue is another way of moving the
    // current exercise behind it, so it follows the same invariant.
    if (exDone(i) || (i !== exIdx && !canSkipCurrentExercise)) return;
    setOrder((o) => [i, ...o.filter((x) => x !== i)]);
    setQueueOpen(false);
  };

  const applySub = async (option: SubOption, scope: 'once' | 'all') => {
    setSubSheet(false);
    const exerciseIndex = exIdx;
    const prescribedExerciseId = baseEx.id;
    const requestedScope: ExerciseSubstitutionScope = scope === 'all' ? 'PERMANENT' : 'SESSION';
    const confirmedAtMs = Date.now();
    let requestStartedAtMs = confirmedAtMs;
    const flight = beginSubstitutionFlight(substitutionFlightRef, async () => {
      requestStartedAtMs = Date.now();
      logInfo('workout_substitution_performance', 'substitution_request_start', {
        timestampMs: requestStartedAtMs,
        durationFromConfirmedMs: requestStartedAtMs - confirmedAtMs,
        scope: requestedScope,
      });
      if (!onApplySubstitution) {
        return { ok: false as const, error: new Error('SUBSTITUTION_HANDLER_UNAVAILABLE') };
      }
      return onApplySubstitution({
        exerciseIndex,
        requestedExerciseId: option.db,
        scope: requestedScope,
      });
    });
    // A synchronous ref, rather than React state, is the concurrency gate.
    // `disabled` remains useful feedback, but is not relied upon for safety.
    if (flight.kind === 'reused') return;

    setSubstitutionError(false);
    setSubstitutionPending(true);
    setSubstitutionPendingScope(scope);
    logInfo('workout_substitution_performance', 'substitution_confirmed', {
      timestampMs: confirmedAtMs,
      scope: requestedScope,
    });
    let result: { ok: true } | { ok: false; error: unknown };
    try {
      result = await flight.promise;
    } catch (error) {
      result = { ok: false, error };
    }
    const requestEndedAtMs = Date.now();
    logInfo('workout_substitution_performance', 'substitution_request_end', {
      timestampMs: requestEndedAtMs,
      requestDurationMs: requestEndedAtMs - requestStartedAtMs,
      totalDurationMs: requestEndedAtMs - confirmedAtMs,
      outcome: result.ok ? 'success' : 'failure',
      scope: requestedScope,
    });
    setSubstitutionPending(false);
    setSubstitutionPendingScope(null);
    if (!result.ok) {
      setSubstitutionError(true);
      requestAnimationFrame(() => {
        const updatedAtMs = Date.now();
        logInfo('workout_substitution_performance', 'substitution_ui_updated', {
          timestampMs: updatedAtMs,
          totalDurationMs: updatedAtMs - confirmedAtMs,
          outcome: 'failure',
          scope: requestedScope,
        });
      });
      return;
    }
    setSubstitutions((current) => commitConfirmedSubstitution(current, {
      exerciseIndex,
      prescribedExerciseId,
      requestedExerciseId: option.db,
      scope: requestedScope,
    }));
    setPendingSub(null);
    requestAnimationFrame(() => {
      const updatedAtMs = Date.now();
      logInfo('workout_substitution_performance', 'substitution_ui_updated', {
        timestampMs: updatedAtMs,
        totalDurationMs: updatedAtMs - confirmedAtMs,
        outcome: 'success',
        scope: requestedScope,
      });
    });
  };

  // Every OTHER slot's currently effective exercise id — never this slot's
  // own (Decision #7/Caso 2-4 of the audit): a candidate already resolved
  // elsewhere in the session can never be offered here.
  const effectiveExerciseIdsInSession = useMemo(() => {
    const ids = new Set<string>();
    exercises.forEach((exercise, index) => {
      if (index === exIdx) return;
      ids.add(ovr(index)?.db ?? exercise.id);
    });
    return ids;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [exercises, exIdx, substitutions]);

  const effectiveSubstitutionContextStatus: ManualSubstitutionContextStatus =
    manualSubstitutionContextStatus ?? (manualSubstitutionContext ? 'ready' : 'loading');
  const canOfferSubstitution = canSubstituteCurrentExercise
    && effectiveSubstitutionContextStatus === 'ready'
    && !!manualSubstitutionContext;
  const rankedCandidates = useMemo(
    () => (canOfferSubstitution
      ? resolveDisplayCandidates({
        anchorExerciseId: baseEx.id,
        userContext: manualSubstitutionContext!,
        effectiveExerciseIdsInSession,
      })
      : []),
    [canOfferSubstitution, baseEx.id, manualSubstitutionContext, effectiveExerciseIdsInSession],
  );
  const canRevert = isSubbed && canOfferSubstitution && canRevertToAnchor({
    anchorExerciseId: baseEx.id,
    userContext: manualSubstitutionContext ?? { regions: [], equipmentContext: { environment: 'gym', availableEquipment: new Set() } },
    effectiveExerciseIdsInSession,
  });

  const subOptions: (SubOption & { _base?: boolean })[] = useMemo(
    () => (canRevert || rankedCandidates.length > 0
      ? [
        { name: baseEx.name, target: baseEx.target, db: baseEx.id, _base: true },
        ...rankedCandidates.map((candidate) => ({
          name: exerciseDisplayName(candidate.exerciseId, locale),
          target: exerciseDisplayTarget(candidate.exerciseId),
          db: candidate.exerciseId,
        })),
      ]
      : []),
    [canRevert, rankedCandidates, baseEx, locale]
  );
  const substitutionPresentation = resolveManualSubstitutionPresentation({
    completedSets: setIdx,
    contextStatus: effectiveSubstitutionContextStatus,
    candidateCount: rankedCandidates.length,
    canRevert,
  });

  // Mount-once-per-finish signal for the Schedule Engine — separate from
  // `onDone`, which is only the completed-workout CTA, and from the
  // early-exit `onDiscarded` teardown.
  useEffect(() => {
    if (finished && !completionSignaledRef.current) {
      completionSignaledRef.current = true;
      onSessionCompleted?.({
        recovery: finishedViaRecoveryRef.current,
        mode: completionModeRef.current,
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [finished]);

  const successVisibleRef = useRef(false);
  useEffect(() => {
    const visible = finished
      && !!completionConfirmed
      && !completionFailed;
    if (visible && !successVisibleRef.current) {
      const visibleAtMs = Date.now();
      logInfo('workout_performance', 'success_screen_visible', {
        timestampMs: visibleAtMs,
        durationFromDurableMs: durableCompletionReachedAtMs == null
          ? null
          : Math.max(0, visibleAtMs - durableCompletionReachedAtMs),
      });
    }
    successVisibleRef.current = visible;
  }, [completionConfirmed, completionFailed, durableCompletionReachedAtMs, finished]);

  // Hooks must run unconditionally every render, but the summary itself is
  // only ever shown once `finished` — gating `execution`/`durationSeconds`
  // to `null`/0 until then keeps this from recomputing every second off the
  // live `elapsed` ticker while the workout is still in progress.
  const {
    data: workoutSummaryData,
    loadProgressStatus: workoutSummaryLoadProgressStatus,
    retryLoadProgress: retryWorkoutSummaryLoadProgress,
  } = useWorkoutSummaryData({
    workoutName: workoutDisplayName,
    execution: finished ? execution : null,
    durationSeconds: finished ? elapsed : 0,
    completionConfirmed: finished && !!completionConfirmed,
  });

  if (finished) {
    const finishAndGoHome = () => {
      // Diagnostic instrumentation (Phase 2, Part F) — only the true
      // post-completion navigation (this branch only renders once
      // `finished` is true), never the early-exit/abandon path. This is the
      // same finish/cleanup callback WorkoutDone's "Back to home" CTA used
      // to invoke — whichever terminal screen is visible (summary or share
      // composer), both reach here.
      logInfo('workout', 'workout_done_cta_pressed', {
        templateId: plan.templateId,
        sessionIndex,
      });
      onDone();
    };

    // `CARDIO_COMPLETION_REQUIRED` means the server rejected the finalize
    // call specifically because this session's cardio finisher was never
    // completed — a plain retry would resend the exact same incomplete
    // payload and fail again. This sends the user back into the SAME cardio
    // screen/flow a normal finish already uses (`onFinalizationStarted`
    // below), so completing it re-triggers the one authoritative finalize
    // path with the now-present cardio duration — no second flow invented.
    const resumeCardioCompletion = cardioFinisher
      ? () => {
          logInfo('workout_retry', 'resume_cardio_completion_pressed', {
            executionId: execution?.executionId,
          });
          setFinished(false);
          setShowCardioFinisher(true);
        }
      : undefined;

    // The summary is the terminal screen's first page; tapping "Compartilhar
    // treino" on it swaps to the exact same share composer/flow that used
    // to be shown first, unchanged. Until the authoritative response and a
    // reliable summary both exist, this page stays locked in processing.
    if (!showShareComposer || !completionConfirmed || !workoutSummaryData) {
      return (
        <WorkoutSummaryScreen
          sex={sex}
          data={workoutSummaryData}
          workoutName={workoutDisplayName}
          finalizationStage={completionConfirmed ? 'COMMITTED' : finalizationProgress}
          completionConfirmed={!!completionConfirmed}
          completionFailed={!!completionFailed && !finishing}
          // A category still set while `finishing` is true can only be a
          // leftover from the attempt that just failed — the category is
          // never cleared when a new attempt starts, only once its outcome
          // is known (see AppShell). That's what distinguishes "retrying
          // after a failure" from the first, ordinary finalization.
          localPersistenceConflict={!!completionConfirmed && !!hasUnreconciledMutations}
          retrying={!!finishing && completionFailureCategory != null}
          failureCategory={!finishing ? (completionFailureCategory ?? null) : null}
          onResumeCardioCompletion={resumeCardioCompletion}
          loadProgressStatus={workoutSummaryLoadProgressStatus}
          onRetry={onRetryCompletion}
          onRetryLoadProgress={retryWorkoutSummaryLoadProgress}
          onClose={finishAndGoHome}
          onShare={() => { if (completionConfirmed) setShowShareComposer(true); }}
        />
      );
    }

    return (
      <WorkoutShareComposer
        sex={sex}
        data={buildWorkoutShareData({
          workoutName: workoutDisplayName,
          exerciseCount: currentSession?.exercises.length ?? 0,
          execution,
          durationSeconds: elapsed,
        })}
        summaryData={workoutSummaryData}
        onDone={finishAndGoHome}
      />
    );
  }

  // Completing the last strength exercise empties `order`. Render its
  // completion transition as a standalone full-screen state until cardio is
  // revealed, so the normal exercise body cannot index past the final set.
  if (exComplete?.continuesToCardio) {
    return (
      <ScreenBg>
        <View style={{ flex: 1, paddingTop: insets.top, paddingBottom: insets.bottom }}>
          <ExerciseDoneOverlay name={exComplete.name} nextName={exComplete.nextName} />
        </View>
      </ScreenBg>
    );
  }

  if (showCardioFinisher && cardioFinisher) {
    return (
      <CardioScreen
        cardioFinisher={cardioFinisher}
        ownerKey={String(workoutStartedAtMs ?? `${plan.templateId}-${sessionIndex}`)}
        workoutName={workoutDisplayName}
        onFinalizationStarted={(mode, actualDurationSeconds) => {
          // Cardio starts the authoritative request itself. Mark this before
          // revealing the summary so the generic `finished` effect cannot
          // issue a duplicate request on the next render.
          completionSignaledRef.current = true;
          completionModeRef.current = mode;
          if (mode === 'EARLY') {
            logInfo('workout', 'cardio_skipped_by_early_finish', {
              templateId: plan.templateId,
              sessionIndex,
            });
          } else {
            logInfo('workout', 'cardio_finished', {
              templateId: plan.templateId,
              sessionIndex,
              plannedDurationSeconds: parsePrescribedCardioDurationSeconds(cardioFinisher.duration),
              actualDurationSeconds,
            });
          }
          setFinished(true);
          return mode === 'EARLY'
            ? onEarlyFinish()
            : onCardioCompleted(actualDurationSeconds ?? 0);
        }}
      />
    );
  }

  // Only computed once `finished` is ruled out above — `order` (and thus
  // `exIdx`/`setIdx`) is only ever left pointing at an exercise with
  // remaining sets while `finished` is false (both `advanceAfterRest` and
  // `completeSet`'s last-set branch flip `finished` to true in the SAME
  // update as the progress/order change that would otherwise leave
  // `setIdx` pointing past the end of `ex.sets`). Reading these before the
  // early return above was the exact cause of the
  // "Cannot read property 'r' of undefined" crash on the final set/final
  // exercise transition: the render right after `finished` became true
  // still fell through to here with a stale/out-of-range `setIdx`.
  const curReps = ex.sets[setIdx].r;
  // "Next set" card reference: the load used for THIS exact upcoming
  // setIndex last time; if that specific set has no valid load (e.g. it was
  // skipped last time), fall back to the most recent valid load registered
  // for the exercise at all — never the record.
  const previousForUpcomingSet = previousSetLoads[ex.db]?.[setIdx];
  const curPreviousLoad = previousForUpcomingSet != null
    ? previousForUpcomingSet
    : (previousExerciseLastLoad[ex.db] ?? 0);

  return (
    <ScreenBg>
      <View style={{ flex: 1, paddingTop: insets.top, paddingBottom: insets.bottom }}>
        {/* header */}
        <View
          style={{
            paddingHorizontal: 20,
            paddingTop: 10,
            paddingBottom: 10,
            flexDirection: 'row',
            alignItems: 'center',
            gap: 12,
          }}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('header.accessibility.close')}
            accessibilityState={{ disabled: abandoning }}
            disabled={abandoning}
            onPress={() => {
              // Reaching this button at all means `finished` is false (the
              // component early-returns to the completion screen otherwise). The X no
              // longer abandons directly — it just opens the exit sheet;
              // every domain mutation (discard) happens only from an
              // explicit confirmation below.
              setDiscardError(false);
              setExitSheet('choice');
            }}
            style={[headerButtonStyle, abandoning ? { opacity: 0.5 } : null]}
          >
            <Icon name="x" size={15} color={theme.colors.iconEmphasis} />
          </Pressable>
          <View style={{ flex: 1, minWidth: 0 }}>
            <SegBar value={pct} segs={totalSets} />
            <MonoLabel
              style={{ marginTop: 7, textAlign: 'center' }}
            >
              {(currentSession
                ? resolveSessionDisplayName(
                    tLoose,
                    currentSession.name,
                    currentSession.type,
                    currentSession.displayName,
                  )
                : '').toUpperCase()}
            </MonoLabel>
            <View
              style={{
                flexDirection: 'row',
                justifyContent: 'space-between',
                alignItems: 'center',
                marginTop: 4,
              }}
            >
              <WorkoutSessionClock startedAt={workoutStartedAtMs} active={navigationPerfActive && !finished} />
              <MonoLabel style={{ marginLeft: 8, textAlign: 'right' }}>
                {t('sets.progress', {
                  done: doneSets,
                  total: totalSets,
                  count: totalSets,
                }).toUpperCase()}
              </MonoLabel>
            </View>
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('header.accessibility.openQueue')}
            onPress={() => setQueueOpen(true)}
            style={headerButtonStyle}
          >
            <Icon name="list" size={15} color={theme.colors.iconEmphasis} />
          </Pressable>
        </View>

        {/* GIF banner */}
        <View style={{ paddingHorizontal: 20, paddingTop: 6 }}>
          <View style={{ position: 'relative', borderRadius: 20, overflow: 'hidden' }}>
            <ExerciseGif
              id={ex.db}
              name={ex.name}
              height={224}
              radius={20}
              ownVideo={exerciseExecutionMedia[ex.db]?.videos}
              ownVideoLoading={exerciseMediaLoading}
            />
            {/* gradient overlay for legibility */}
            <LinearGradient
              colors={[
                'rgba(2,0,16,0.45)',
                'transparent',
                'transparent',
                'rgba(2,0,16,0.55)',
              ]}
              locations={[0, 0.28, 0.6, 1]}
              pointerEvents="none"
              style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 }}
            />
            <View
              style={{
                position: 'absolute',
                top: 14,
                left: 16,
                backgroundColor: 'rgba(2,0,16,0.7)',
                paddingHorizontal: 8,
                paddingVertical: 4,
                borderRadius: 6,
              }}
            >
              <MonoLabel color={theme.colors.textPrimary}>
                {t('header.exercisePrefix').toUpperCase()}{' '}
                {String(exIdx + 1).padStart(2, '0')}
                <Text style={{ opacity: 0.5 }}>
                  {' '}
                  / {String(exercises.length).padStart(2, '0')}
                </Text>
              </MonoLabel>
            </View>
            <Pressable
              onPress={() => setVideoOpen(true)}
              style={{
                position: 'absolute',
                bottom: 12,
                right: 12,
                flexDirection: 'row',
                alignItems: 'center',
                gap: 7,
                paddingVertical: 9,
                paddingHorizontal: 14,
                backgroundColor: theme.colors.primaryActionOverlay,
                borderRadius: 11,
                shadowColor: theme.colors.primary,
                shadowOpacity: 0.5,
                shadowRadius: 12,
                shadowOffset: { width: 0, height: 6 },
                elevation: 6,
              }}
            >
              <Icon name="play" size={11} color={theme.colors.primaryForeground} />
              <Text style={{ fontFamily: theme.fonts.uiSemi, fontSize: 12, color: theme.colors.primaryForeground }}>
                {t('actions.viewExecution')}
              </Text>
            </Pressable>
          </View>
        </View>

        {/* name + badges + swap */}
        <View
          style={{
            paddingHorizontal: 20,
            paddingTop: 16,
            flexDirection: 'row',
            alignItems: 'flex-start',
            gap: 12,
          }}
        >
          <View style={{ flex: 1 }}>
            <View
              style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}
            >
              <Slash>{translateMuscleGroup(tLoose, ex.target).toUpperCase()}</Slash>
              {wasSkipped && (
                <Badge
                  bg={theme.colors.selectionBackground}
                  border={theme.colors.primaryBorderInteractive}
                  color={theme.colors.primaryEmphasis}
                >
                  {t('badges.resumed').toUpperCase()}
                </Badge>
              )}
              {isSubbed && (
                <Badge
                  bg={theme.colors.surfacePressed}
                  border={theme.colors.badgeBorder}
                  color={theme.colors.choiceTextSecondary}
                >
                  {(substitutions[exIdx]?.scope === 'PERMANENT'
                    ? t('substitution.badges.permanent')
                    : t('substitution.badges.today')
                  ).toUpperCase()}
                </Badge>
              )}
            </View>
            <Display size={26} style={{ marginTop: 8 }}>
              {ex.name}
            </Display>
          </View>
          {substitutionPresentation.buttonVisible && <Pressable
            onPress={() => setSubSheet(true)}
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: 7,
              height: 38,
              paddingHorizontal: 12,
              borderRadius: 10,
              backgroundColor: theme.colors.controlBackground,
              borderWidth: 1,
              borderColor: theme.colors.controlBorder,
              marginTop: 2,
            }}
          >
            <Icon name="swap" size={15} color={theme.colors.primaryEmphasis} />
            <Text style={{ fontSize: 12, fontFamily: theme.fonts.uiSemi, color: theme.colors.choiceTextSecondary }}>
              {t('actions.swap')}
            </Text>
          </Pressable>}
        </View>

        {hasUnreconciledMutations ? (
          <View
            accessibilityRole="alert"
            style={{ marginHorizontal: 20, marginBottom: 4, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 10, backgroundColor: theme.colors.feedbackErrorBackgroundSubtle, borderWidth: 1, borderColor: theme.colors.feedbackErrorBorderSubtle }}
          >
            <Text style={{ color: theme.colors.feedbackErrorTextStrong, fontFamily: theme.fonts.ui, fontSize: 12, lineHeight: 17 }}>
              {t('persistence.pending')}
            </Text>
          </View>
        ) : null}

        {syncingSets && !hasUnreconciledMutations && (
          <Text accessibilityLiveRegion="polite" style={{ marginHorizontal: 20, color: theme.colors.textMuted, fontSize: 12 }}>
            {t('persistence.syncing')}
          </Text>
        )}

        {/* Next-set card — single row, three proportional (`flex`, never a
            fixed pixel cap) columns: counter, reps, record. Reps gets the
            biggest share (1.3 of 3) since it's the widest realistic content
            (e.g. "8-12/perna"). Every font size in the card is derived from
            `nextSetFont` (window-width-driven, clamped), so it scales with
            the actual device instead of a fixed constant; `minimumFontScale`
            stays high (0.85) so `adjustsFontSizeToFit` is only ever a small
            safety margin on top of that, never the mechanism that makes text
            tiny or forces a wrap/clip. */}
        <View style={{ paddingHorizontal: 20, paddingTop: 12 }}>
          <View
            style={{
              borderRadius: 16,
              paddingVertical: 12,
              paddingHorizontal: 14,
              backgroundColor: theme.colors.workoutActiveBackground,
              borderWidth: 1,
              borderColor: theme.colors.workoutActiveBorder,
              flexDirection: 'row',
              alignItems: 'center',
              gap: 10,
            }}
          >
            <View style={{ flex: 0.85, minWidth: 0 }}>
              {/* Raw Text, not `MonoLabel`: this caption sits in the
                  narrowest column and needs its own `adjustsFontSizeToFit`
                  safety net (MonoLabel doesn't expose that prop) so a bigger
                  base size on a wide screen never clips against the
                  column's `flex: 0.85` budget. */}
              <Text
                style={{
                  fontFamily: theme.fonts.mono,
                  fontSize: nextSetFont(9),
                  letterSpacing: 1,
                  color: theme.colors.primaryEmphasis,
                  textTransform: 'uppercase',
                }}
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.7}
              >
                {t('sets.next').toUpperCase()}
              </Text>
              <View style={{ flexDirection: 'row', alignItems: 'baseline', marginTop: 3 }}>
                <Display size={nextSetFont(22)} numberOfLines={1}>
                  {t('sets.number', { number: setIdx + 1 }).toUpperCase()}
                </Display>
                <Text
                  style={{
                    fontFamily: theme.fonts.display,
                    fontSize: nextSetFont(15),
                    color: theme.colors.textFaint,
                    marginLeft: 4,
                    transform: [{ skewX: '-8deg' }],
                  }}
                  numberOfLines={1}
                >
                  /{ex.sets.length}
                </Text>
              </View>
            </View>
            <View style={{ width: 1, alignSelf: 'stretch', backgroundColor: theme.colors.dividerStrong }} />
            <View style={{ flex: 1.3, minWidth: 0, alignItems: 'center' }}>
              <Text
                style={{
                  fontFamily: theme.fonts.display,
                  fontSize: nextSetFont(26),
                  color: theme.colors.textPrimary,
                  lineHeight: displayLineHeight(nextSetFont(26)),
                  textAlign: 'center',
                  transform: [{ skewX: '-8deg' }],
                }}
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.85}
              >
                {curReps}
              </Text>
              <MonoLabel
                size={nextSetFont(9)}
                style={{ marginTop: 2 }}
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.7}
              >
                {t(`prescription.${ex.doseKind}`).toUpperCase()}
              </MonoLabel>
              {ex.doseDetail ? (
                <MonoLabel
                  size={nextSetFont(9)}
                  style={{ marginTop: 2, textAlign: 'center' }}
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  minimumFontScale={0.7}
                >
                  {ex.doseDetail}
                </MonoLabel>
              ) : null}
            </View>
            <View style={{ width: 1, alignSelf: 'stretch', backgroundColor: theme.colors.dividerStrong }} />
            <View style={{ flex: 0.85, minWidth: 0, alignItems: 'flex-end' }}>
              <View style={{ flexDirection: 'row', alignItems: 'baseline', justifyContent: 'flex-end' }}>
                <Text
                  style={{
                    fontFamily: theme.fonts.display,
                    fontSize: nextSetFont(21),
                    color: theme.colors.textPrimary,
                    lineHeight: displayLineHeight(nextSetFont(21)),
                    transform: [{ skewX: '-8deg' }],
                  }}
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  minimumFontScale={0.85}
                >
                  {curPreviousLoad > 0 ? formatWorkoutLoadFromKg(curPreviousLoad, resolvedUnits) : '—'}
                </Text>
                {curPreviousLoad > 0 && (
                  <Text style={{ fontFamily: theme.fonts.mono, fontSize: nextSetFont(11), color: theme.colors.textFaint, marginLeft: 2 }} numberOfLines={1}>
                    {loadUnit}
                  </Text>
                )}
              </View>
              <MonoLabel
                size={nextSetFont(8.5)}
                style={{ marginTop: 3 }}
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.7}
              >
                {t('sets.previous').toUpperCase()}
              </MonoLabel>
            </View>
          </View>
        </View>

        {/* set list */}
        <ScrollView
          style={{ flex: 1 }}
          contentContainerStyle={{ paddingHorizontal: 20, paddingTop: 10 }}
          showsVerticalScrollIndicator={false}
        >
          {ex.sets.map((s0, i) => {
            const done = i < setIdx;
            const now = i === setIdx;
            const w = lastWeight(ex, i);
            const executionSet = executionSetAt(exIdx, i);
            const justLogged = executionSet?.status === 'COMPLETED' && done;
            const editable = justLogged && execution?.status === 'IN_PROGRESS' && !!onCompletedSetEdited;
            // Actually-performed reps override the prescribed range only for
            // a completed reps-doseKind set that actually recorded one —
            // never the prescription itself, and never for duration/
            // distance/cycles exercises.
            const displayReps = ex.doseKind === 'reps'
              ? resolveDisplayedReps(loggedReps[`${ex.id}-${i}`], s0.r)
              : s0.r;
            return (
              <Pressable
                key={i}
                accessibilityRole={editable ? 'button' : undefined}
                accessibilityLabel={editable ? t('editSet.accessibility.open', { number: i + 1 }) : undefined}
                disabled={!editable}
                onPress={() => openCompletedSetEditor(exIdx, i, ex.name, ex.doseKind === 'reps')}
                style={{
                  flexDirection: 'row',
                  flexWrap: 'nowrap',
                  alignItems: 'center',
                  gap: 8,
                  paddingVertical: 9,
                  paddingHorizontal: 12,
                  borderRadius: 10,
                  marginBottom: 6,
                  backgroundColor: now
                    ? theme.colors.workoutActiveBackground
                    : theme.colors.workoutRowBackground,
                  borderWidth: 1,
                  borderColor: now
                    ? theme.colors.workoutActiveBorder
                    : theme.colors.workoutRowBorder,
                  opacity: done ? 0.5 : 1,
                }}
              >
                <Text
                  style={{
                    fontFamily: theme.fonts.display,
                    fontSize: 14,
                    width: 20,
                    color: done
                      ? theme.colors.primaryEmphasis
                      : now
                        ? theme.colors.textPrimary
                        : theme.colors.textFaint,
                    textTransform: 'uppercase',
                  }}
                >
                  {done ? '✓' : String(i + 1).padStart(2, '0')}
                </Text>
                {/* No previous-load reference here anymore — that's the
                    "next set" card's job now (index-aligned by setIndex,
                    with a last-known-load fallback). A completed set shows
                    only what was actually registered THIS session
                    (`lastWeight`/`w`); a future/current set shows the plain
                    prescription, nothing inline about history. */}
                <Text
                  style={{ fontFamily: theme.fonts.mono, fontSize: 13, color: theme.colors.textPrimary, flex: 1, minWidth: 0 }}
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  minimumFontScale={0.85}
                >
                  {ex.doseKind !== 'reps'
                    ? <>{t(`prescription.${ex.doseKind}`)}: {s0.r}</>
                    : w > 0
                    ? t('sets.summaryWeighted', {
                        count: pluralCountForReps(displayReps),
                        reps: displayReps,
                        weight: formatWorkoutLoadFromKg(w, resolvedUnits),
                        unit: loadUnit,
                      })
                    : t('sets.summaryReps', { count: pluralCountForReps(displayReps), reps: displayReps })}
                </Text>
                {/* Fixed-width slot, always rendered (empty when neither
                    badge applies) — this is what keeps every row's
                    previous-load value aligned to the same right edge,
                    instead of drifting further right on rows with no
                    badge. Sized for the pt-BR `sets.registered` copy, the
                    longest of the two possible badge strings. */}
                <View style={{ width: 80, alignItems: 'flex-end' }}>
                  {justLogged && (
                    <MonoLabel size={9} color={theme.colors.primaryEmphasis} numberOfLines={1}>
                      {t('sets.registered').toUpperCase()}
                    </MonoLabel>
                  )}
                  {now && (
                    <MonoLabel size={9} color={theme.colors.primaryEmphasis} numberOfLines={1}>
                      {t('sets.current').toUpperCase()}
                    </MonoLabel>
                  )}
                </View>
              </Pressable>
            );
          })}
        </ScrollView>

        {/* CTAs */}
        <View style={{ paddingHorizontal: 20, paddingTop: 8, paddingBottom: 16 }}>
          {localSaveError && <Text accessibilityRole="alert" style={{ color: theme.colors.danger }}>{t('editSet.saveError')}</Text>}
          <CtaButton pressFeedback trackPending onPressIn={() => recordPerfTrace('workout_action_press_in', { action: 'complete-set' })} onPress={() => completeSet(Date.now())}>
            <Icon name="check" size={18} color={theme.colors.primaryForeground} />
            <Text
              style={{
                color: theme.colors.primaryForeground,
                fontFamily: theme.fonts.display,
                fontSize: 17,
                letterSpacing: 1.5,
                textTransform: 'uppercase',
              }}
            >
              {isLastOverall
                ? t('actions.finishWorkout')
                : t('actions.completeSet', { number: setIdx + 1 })}
            </Text>
          </CtaButton>
          {/* Keep this slot mounted after the first completed set. The skip
              action disappears, but the primary CTA must not shift vertically. */}
          <View style={{ height: 54 }}>
            {canSkipCurrentExercise && (
              <Pressable
                onPress={skipExercise}
                style={{
                  width: '100%',
                  height: 44,
                  marginTop: 10,
                  borderRadius: 14,
                  backgroundColor: theme.colors.inputBackgroundSubtle,
                  borderWidth: 1,
                  borderColor: theme.colors.dividerStrong,
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 9,
                }}
              >
                <Icon name="swap" size={15} color={theme.colors.primaryEmphasis} />
                <Text style={{ fontSize: 13.5, fontFamily: theme.fonts.uiSemi, color: theme.colors.textEmphasis }}>
                  {t('actions.skipBusy')}
                </Text>
              </Pressable>
            )}
          </View>
        </View>

        {setEditor && (
          <EditCompletedSetModal
            setNumber={setEditor.setIndex + 1}
            exerciseName={setEditor.exerciseName}
            initialSet={setEditor.set}
            repsEnabled={setEditor.repsEnabled}
            onCancel={() => setSetEditor(null)}
            onSave={commitCompletedSetEdit}
          />
        )}

        {/* REST OVERLAY */}
        {(resting || pending !== null) && (
          <RestOverlay
            key={`${pending?.exIdx}:${pending?.setIdx}`}
            rest={resting ? rest : null}
            clockActive={navigationPerfActive}
            accepting={acceptingSet}
            saveError={localSaveError}
            onDraftChanged={(weightKg, actualReps) => {
              if (acceptingRef.current || !pending || !user || !execution) return Promise.resolve();
              const draft: SetDraft = { exerciseIndex: pending.exIdx, setIndex: pending.setIdx,
                weightKg, actualReps, rest: resting ? rest : null };
              draftRef.current = draft;
              return workoutJournal.saveDraft(user.uid, execution.executionId, draft);
            }}
            regWeight={regWeight}
            regReps={regReps}
            doseKind={ex.doseKind}
            prescribedReps={ex.sets[pending ? pending.setIdx : setIdx].r}
            previousLoadKg={previousSetLoads[ex.db]?.[pending ? pending.setIdx : setIdx] ?? undefined}
            setNumber={(pending ? pending.setIdx : setIdx) + 1}
            finalSetLoadEntry={finalSetLoadEntry}
            continuesToCardio={!!cardioFinisher}
            nextExerciseAfterRest={!!nextExerciseAfterRest}
            nextExerciseName={nextExerciseName}
            onAdd15={() => addRestSeconds(15)}
            onSkip={resting ? skipRest : () => { markAction('next-set'); void advanceAfterRest(); }}
            onMinimize={onMinimize}
          />
        )}

        {/* PR celebration */}
        {pr && <PROverlay weight={pr.weight} exName={pr.exName} prev={pr.prev} />}

        {/* exercise complete transition */}
        {exComplete && <ExerciseDoneOverlay name={exComplete.name} nextName={exComplete.nextName} />}

        {/* VIDEO modal (fullscreen 9:16) */}
        <Modal
          visible={videoOpen}
          transparent
          animationType="fade"
          onRequestClose={() => setVideoOpen(false)}
        >
          <View
            style={{
              flex: 1,
              backgroundColor: theme.colors.background,
              alignItems: 'center',
              justifyContent: 'center',
              paddingTop: insets.top,
              paddingBottom: insets.bottom,
            }}
          >
            <View
              style={{
                width: '92%',
                maxWidth: 380,
                aspectRatio: 9 / 16,
                position: 'relative',
                borderRadius: 20,
                overflow: 'hidden',
              }}
            >
              <ExerciseGif
                id={ex.db}
                name={ex.name}
                aspectRatio={9 / 16}
                radius={20}
                ownVideo={exerciseExecutionMedia[ex.db]?.videos}
                ownVideoLoading={exerciseMediaLoading}
              />

              <View
                style={{
                  position: 'absolute',
                  top: 0,
                  left: 0,
                  right: 0,
                  padding: 20,
                  flexDirection: 'row',
                  alignItems: 'flex-start',
                  justifyContent: 'space-between',
                }}
              >
                <View style={{ flex: 1 }}>
                  <MonoLabel color={theme.colors.primaryEmphasis}>
                    {t('video.execution').toUpperCase()}
                  </MonoLabel>
                  <Text
                    style={{
                      fontSize: 17,
                      fontFamily: theme.fonts.uiBold,
                      color: theme.colors.textPrimary,
                      marginTop: 3,
                    }}
                  >
                    {ex.name}
                  </Text>
                </View>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t('video.accessibility.close')}
                  onPress={() => setVideoOpen(false)}
                  style={{
                    width: 42,
                    height: 42,
                    borderRadius: 21,
                    backgroundColor: 'rgba(2,0,16,0.55)',
                    borderWidth: 1,
                    borderColor: 'rgba(255,255,255,0.18)',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  <Icon name="x" size={20} color="#fff" />
                </Pressable>
              </View>

              <LinearGradient
                colors={['transparent', 'rgba(2,0,16,0.5)', 'rgba(2,0,16,0.9)']}
                locations={[0, 0.45, 1]}
                pointerEvents="none"
                style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: 260 }}
              />
              <View style={{ position: 'absolute', left: 0, right: 0, bottom: 0, padding: 22 }}>
                <MonoLabel color={theme.colors.primaryEmphasis} style={{ marginBottom: 10 }}>
                  {t('video.keyPoints').toUpperCase()}
                </MonoLabel>
                {(['keyPoint1', 'keyPoint2', 'keyPoint3'] as const).map((key, i) => (
                  <View
                    key={i}
                    style={{
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: 10,
                      paddingVertical: 6,
                    }}
                  >
                    <View
                      style={{
                        width: 6,
                        height: 6,
                        borderRadius: 3,
                        backgroundColor: theme.colors.primaryEmphasis,
                      }}
                    />
                    <Text style={{ fontSize: 13.5, color: 'rgba(255,255,255,0.88)' }}>
                      {t(`instructions.default.${key}`)}
                    </Text>
                  </View>
                ))}
                {ex.notes ? <Text style={{ color: theme.colors.textPrimary, marginTop: 8 }}>{ex.notes}</Text> : null}
                {ex.intensity ? <Text style={{ color: theme.colors.textPrimary, marginTop: 8 }}>{t('prescription.intensity')}: {ex.intensity}</Text> : null}
                {ex.doseDetail ? <Text style={{ color: theme.colors.textPrimary, marginTop: 8 }}>{t('prescription.duration')}: {ex.doseDetail}</Text> : null}
              </View>
            </View>
          </View>
        </Modal>

        {/* SUB SHEET */}
        <Modal
          visible={subSheet}
          transparent
          animationType="slide"
          onRequestClose={() => setSubSheet(false)}
        >
          <Pressable
            onPress={() => setSubSheet(false)}
            style={{ flex: 1, backgroundColor: theme.colors.workoutSheetBackdrop, justifyContent: 'flex-end' }}
          >
            <Pressable
              onPress={(e) => e.stopPropagation()}
              style={{
                maxHeight: '78%',
                backgroundColor: theme.colors.workoutSheetBackground,
                borderTopWidth: 1,
                borderTopColor: theme.colors.primaryBorderMuted,
                borderTopLeftRadius: 20,
                borderTopRightRadius: 20,
                padding: 18,
                paddingBottom: 30,
              }}
            >
              <View
                style={{
                  width: 36,
                  height: 4,
                  borderRadius: 2,
                  backgroundColor: theme.colors.equipmentCheckboxBorder,
                  alignSelf: 'center',
                  marginBottom: 16,
                }}
              />
              <Slash style={{ marginBottom: 6 }}>
                {t('substitution.sheetTitle').toUpperCase()}
              </Slash>
              <Text style={{ fontSize: 12.5, color: theme.colors.textMuted, marginBottom: 16 }}>
                {t('substitution.sheetSubtitle')}
              </Text>
              {substitutionPresentation.sheetState === 'loading' && (
                <View style={{ alignItems: 'center', paddingVertical: 28, gap: 12 }}>
                  <ActivityIndicator color={theme.colors.primary} />
                  <Text style={{ fontSize: 13, color: theme.colors.textMuted }}>
                    {t('substitution.loading')}
                  </Text>
                </View>
              )}
              {substitutionPresentation.sheetState === 'error' && (
                <View style={{ alignItems: 'center', paddingVertical: 22, gap: 14 }}>
                  <Text accessibilityRole="alert" style={{ fontSize: 13, lineHeight: 19, color: theme.colors.dangerText, textAlign: 'center' }}>
                    {t('substitution.loadError')}
                  </Text>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t('substitution.actions.retry')}
                    onPress={onRetryManualSubstitutionContext}
                    style={{ paddingVertical: 12, paddingHorizontal: 20, borderRadius: 12, backgroundColor: theme.colors.primary }}
                  >
                    <Text style={{ fontSize: 13, fontFamily: theme.fonts.uiBold, color: theme.colors.primaryForeground }}>
                      {t('substitution.actions.retry')}
                    </Text>
                  </Pressable>
                </View>
              )}
              {substitutionPresentation.sheetState === 'empty' && (
                <Text style={{ fontSize: 13, lineHeight: 19, color: theme.colors.textMuted, textAlign: 'center', paddingVertical: 28 }}>
                  {t('substitution.empty')}
                </Text>
              )}
              {substitutionPresentation.sheetState === 'options' && <ScrollView showsVerticalScrollIndicator={false}>
                {subOptions.map((o) => {
                  const active = o.db === ex.db;
                  return (
                    <Pressable
                      key={o.db}
                      onPress={() => {
                        // Never leave two native <Modal>s visible at once:
                        // stacking the sub-sheet and the confirm dialog is
                        // what left the screen touch-dead after closing.
                        setSubSheet(false);
                        if (!active) setPendingSub(o);
                      }}
                      style={{
                        flexDirection: 'row',
                        alignItems: 'center',
                        gap: 14,
                        padding: 10,
                        borderRadius: 14,
                        marginBottom: 8,
                        backgroundColor: active
                          ? theme.colors.primarySurface
                          : theme.colors.surface,
                        borderWidth: 1,
                        borderColor: active
                          ? theme.colors.primaryBorderFocus
                          : theme.colors.sheetDivider,
                      }}
                    >
                      <View style={{ width: 76 }}>
                        <ExerciseGif
                          id={o.db}
                          name={o.name}
                          height={58}
                          radius={10}
                          ownVideo={exerciseExecutionMedia[o.db]?.videos}
                          ownVideoLoading={exerciseMediaLoading}
                        />
                      </View>
                      <View style={{ flex: 1 }}>
                        <Text style={{ fontSize: 14.5, fontFamily: theme.fonts.uiBold, color: theme.colors.textPrimary }}>
                          {o.name}
                        </Text>
                        <Text
                          style={{
                            fontFamily: theme.fonts.mono,
                            fontSize: 9.5,
                            color: theme.colors.textFaint,
                            letterSpacing: 1,
                            marginTop: 3,
                          }}
                        >
                          {(o._base
                            ? t('substitution.labels.original')
                            : t('substitution.labels.replacement')
                          ).toUpperCase()}{' '}
                          · {translateMuscleGroup(tLoose, o.target).toUpperCase()}
                        </Text>
                      </View>
                      {active ? (
                        <MonoLabel color={theme.colors.primaryEmphasis}>
                          {t('substitution.labels.current').toUpperCase()}
                        </MonoLabel>
                      ) : (
                        <Icon name="chevron-right" size={16} color={theme.colors.iconMuted} />
                      )}
                    </Pressable>
                  );
                })}
              </ScrollView>}
            </Pressable>
          </Pressable>
        </Modal>

        {/* PENDING SUB CONFIRM */}
        <Modal
          visible={!!pendingSub}
          transparent
          animationType="none"
          statusBarTranslucent
          onRequestClose={() => {
            if (!substitutionPending) setPendingSub(null);
          }}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('substitution.actions.cancel')}
            onPress={() => {
              if (!substitutionPending) setPendingSub(null);
            }}
            style={{
              flex: 1,
              backgroundColor: substitutionDialogTheme.colors.overlayStrong,
              justifyContent: 'center',
              paddingHorizontal: spacing[6],
            }}
          >
            <Pressable
              accessibilityRole="none"
              onPress={(e) => e.stopPropagation()}
              style={{
                width: '100%',
                maxWidth: sizes.modalMaxWidth,
                alignSelf: 'center',
                borderRadius: radii.xl,
                borderBottomRightRadius: 0,
                overflow: 'hidden',
                borderWidth: 1,
                borderColor: substitutionDialogTheme.colors.primaryBorderQuiet,
                backgroundColor: substitutionDialogTheme.colors.background,
                shadowColor: substitutionDialogTheme.colors.primary,
                shadowOpacity: 0.18,
                shadowRadius: 20,
                shadowOffset: { width: 0, height: 10 },
                elevation: 10,
              }}
            >
              <LinearGradient
                colors={substitutionDialogTheme.gradients.poster}
                locations={[0, 0.45, 1]}
                start={{ x: 0, y: 0 }}
                end={{ x: 1, y: 1 }}
                style={{ padding: spacing[5] }}
              >
                <HudCorners color={substitutionDialogTheme.colors.hudCorner} />
                <OutlineNumber
                  size={118}
                  color={substitutionDialogTheme.colors.decorativeOutline}
                  style={{ position: 'absolute', top: -28, right: -8, opacity: 0.28 }}
                >
                  {String(exIdx + 1).padStart(2, '0')}
                </OutlineNumber>
                <>
                  <Slash
                    accentColor={substitutionDialogTheme.colors.primaryEmphasis}
                    textColor={substitutionDialogTheme.colors.textFaint}
                  >
                    {t('substitution.sheetTitle').toUpperCase()}
                  </Slash>
                  <Display
                    size={26}
                    color={substitutionDialogTheme.colors.textPrimary}
                    style={{ marginTop: 9 }}
                  >
                    {t('substitution.confirmTitle').toUpperCase()}
                  </Display>
                  <Text
                    style={{
                      marginTop: 8,
                      fontFamily: substitutionDialogTheme.fonts.ui,
                      fontSize: 13,
                      lineHeight: 19,
                      color: substitutionDialogTheme.colors.textSecondaryStrong,
                    }}
                  >
                    {t('substitution.replaceQuestion', {
                      replacement: pendingSub ? pendingSub.name : '',
                      original: baseEx.name,
                    })}
                  </Text>
                  {substitutionError && (
                    <Text
                      accessibilityRole="alert"
                      style={{
                        marginTop: 8,
                        fontFamily: substitutionDialogTheme.fonts.ui,
                        fontSize: 12,
                        lineHeight: 17,
                        color: substitutionDialogTheme.colors.warning,
                      }}
                    >
                      {t('substitution.error')}
                    </Text>
                  )}
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t('substitution.actions.permanent')}
                    accessibilityState={{ disabled: substitutionPending }}
                    disabled={substitutionPending}
                    onPress={() => pendingSub && applySub(pendingSub, 'all')}
                    style={{
                      height: 48,
                      marginTop: 18,
                      borderRadius: 10,
                      borderBottomRightRadius: 0,
                      backgroundColor: substitutionDialogTheme.colors.inverseSurface,
                      flexDirection: 'row',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: 9,
                      opacity: substitutionPending ? 0.6 : 1,
                    }}
                  >
                    {substitutionPendingScope === 'all' ? (
                      <ActivityIndicator color={substitutionDialogTheme.colors.inverseForeground} />
                    ) : (
                      <Icon name="swap" size={12} color={substitutionDialogTheme.colors.inverseForeground} />
                    )}
                    <Text style={{
                      color: substitutionDialogTheme.colors.inverseForeground,
                      fontFamily: substitutionDialogTheme.fonts.display,
                      fontSize: 15,
                      letterSpacing: 1.4,
                      textTransform: 'uppercase',
                    }}>
                      {substitutionPendingScope === 'all'
                        ? t('substitution.applying')
                        : t('substitution.actions.permanent')}
                    </Text>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t('substitution.actions.once')}
                    accessibilityState={{ disabled: substitutionPending }}
                    disabled={substitutionPending}
                    onPress={() => pendingSub && applySub(pendingSub, 'once')}
                    style={{
                      height: 48,
                      marginTop: 10,
                      paddingHorizontal: 14,
                      borderRadius: 10,
                      borderBottomRightRadius: 0,
                      borderWidth: 1,
                      borderColor: substitutionDialogTheme.colors.controlBorder,
                      flexDirection: 'row',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: 9,
                      opacity: substitutionPending ? 0.6 : 1,
                    }}
                  >
                    {substitutionPendingScope === 'once' && (
                      <ActivityIndicator color={substitutionDialogTheme.colors.textSecondaryStrong} />
                    )}
                    <Text style={{
                      color: substitutionDialogTheme.colors.textSecondaryStrong,
                      fontFamily: substitutionDialogTheme.fonts.ui,
                      fontSize: 13,
                    }}>
                      {substitutionPendingScope === 'once'
                        ? t('substitution.applying')
                        : t('substitution.actions.once')}
                    </Text>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t('substitution.actions.cancel')}
                    accessibilityState={{ disabled: substitutionPending }}
                    disabled={substitutionPending}
                    onPress={() => {
                      if (substitutionPending) return;
                      setPendingSub(null);
                    }}
                    style={{ alignSelf: 'center', paddingHorizontal: 18, paddingTop: 13, paddingBottom: 2 }}
                  >
                    <Text style={{
                      color: substitutionDialogTheme.colors.textMuted,
                      fontFamily: substitutionDialogTheme.fonts.ui,
                      fontSize: 13,
                    }}>
                      {t('substitution.actions.cancel')}
                    </Text>
                  </Pressable>
                </>

              </LinearGradient>
            </Pressable>
          </Pressable>
        </Modal>

        {/* QUEUE SHEET */}
        <Modal
          visible={queueOpen}
          transparent
          animationType="slide"
          onRequestClose={() => setQueueOpen(false)}
        >
          <Pressable
            onPress={() => setQueueOpen(false)}
            style={{ flex: 1, backgroundColor: theme.colors.workoutSheetBackdrop, justifyContent: 'flex-end' }}
          >
            <Pressable
              onPress={(e) => e.stopPropagation()}
              style={{
                maxHeight: '75%',
                backgroundColor: theme.colors.workoutSheetBackground,
                borderTopWidth: 1,
                borderTopColor: theme.colors.primaryBorderMuted,
                borderTopLeftRadius: 20,
                borderTopRightRadius: 20,
                padding: 18,
                paddingBottom: 30,
              }}
            >
              <View
                style={{
                  width: 36,
                  height: 4,
                  borderRadius: 2,
                  backgroundColor: theme.colors.equipmentCheckboxBorder,
                  alignSelf: 'center',
                  marginBottom: 16,
                }}
              />
              <Slash style={{ marginBottom: 14 }}>
                {t('queue.title', { count: exercises.length }).toUpperCase()}
              </Slash>
              <ScrollView showsVerticalScrollIndicator={false}>
                {order.map((i, pos) => {
                  const e = exercises[i];
                  const now = pos === 0;
                  const wasSkip = skipped.includes(i);
                  const navigationLocked = !now && !canSkipCurrentExercise;
                  return (
                    <Pressable
                      key={e.id}
                      onPress={() => jumpTo(i)}
                      disabled={navigationLocked}
                      accessibilityState={{ disabled: navigationLocked }}
                      style={{
                        flexDirection: 'row',
                        alignItems: 'center',
                        gap: 12,
                        paddingVertical: 12,
                        paddingHorizontal: 14,
                        borderRadius: 10,
                        marginBottom: 6,
                        opacity: navigationLocked ? 0.45 : 1,
                        backgroundColor: now ? theme.colors.primarySurface : theme.colors.surface,
                        borderWidth: 1,
                        borderColor: now
                          ? theme.colors.primaryBorderFocus
                          : theme.colors.workoutRowBorder,
                      }}
                    >
                      <Text
                        style={{
                          fontFamily: theme.fonts.display,
                          fontSize: 14,
                          width: 26,
                          color: theme.colors.textFaint,
                          textTransform: 'uppercase',
                        }}
                      >
                        {String(pos + 1).padStart(2, '0')}
                      </Text>
                      <View style={{ flex: 1 }}>
                        <Text style={{ fontFamily: theme.fonts.uiBold, fontSize: 14, color: theme.colors.textPrimary }}>
                          {resolve(e, i).name}
                        </Text>
                        <Text
                          style={{
                            fontFamily: theme.fonts.mono,
                            fontSize: 9.5,
                            color: theme.colors.textFaint,
                            letterSpacing: 1,
                            marginTop: 2,
                          }}
                        >
                          {t('queue.activeItem', {
                            target: translateMuscleGroup(tLoose, resolve(e, i).target),
                            done: Math.min(progress[i] || 0, e.sets.length),
                            total: e.sets.length,
                            count: e.sets.length,
                          }).toUpperCase()}
                        </Text>
                      </View>
                      {wasSkip && !now && (
                        <MonoLabel color={theme.colors.primaryEmphasis}>
                          {t('queue.states.skipped').toUpperCase()}
                        </MonoLabel>
                      )}
                      {now && (
                        <MonoLabel color={theme.colors.primaryEmphasis}>
                          {t('queue.states.now').toUpperCase()}
                        </MonoLabel>
                      )}
                    </Pressable>
                  );
                })}
                {exercises.map((e, i) =>
                  exDone(i) ? (
                    <View
                      key={'done-' + e.id}
                      style={{
                        flexDirection: 'row',
                        alignItems: 'center',
                        gap: 12,
                        paddingVertical: 12,
                        paddingHorizontal: 14,
                        borderRadius: 10,
                        marginBottom: 6,
                        opacity: 0.4,
                        backgroundColor: theme.colors.surfaceSubtle,
                        borderWidth: 1,
                        borderColor: theme.colors.workoutRowBorder,
                      }}
                    >
                      <Text
                        style={{
                          fontFamily: theme.fonts.display,
                          fontSize: 14,
                          width: 26,
                          color: theme.colors.primaryEmphasis,
                          textTransform: 'uppercase',
                        }}
                      >
                        ✓
                      </Text>
                      <View style={{ flex: 1 }}>
                        <Text style={{ fontFamily: theme.fonts.uiBold, fontSize: 14, color: theme.colors.textPrimary }}>
                          {resolve(e, i).name}
                        </Text>
                        <Text
                          style={{
                            fontFamily: theme.fonts.mono,
                            fontSize: 9.5,
                            color: theme.colors.textFaint,
                            letterSpacing: 1,
                            marginTop: 2,
                          }}
                        >
                          {t('queue.completedItem', {
                            done: e.sets.length,
                            total: e.sets.length,
                            count: e.sets.length,
                          }).toUpperCase()}
                        </Text>
                      </View>
                    </View>
                  ) : null
                )}
              </ScrollView>
            </Pressable>
          </Pressable>
        </Modal>

        {/* EXIT DIALOG — Minimizar / Finalizar / Descartar */}
        <Modal
          visible={exitSheet !== null}
          transparent
          animationType="fade"
          statusBarTranslucent
          onRequestClose={() => {
            if (abandoning || finishing || earlyFinishRequestedRef.current) return;
            setExitSheet(null);
          }}
        >
          <Pressable
            onPress={() => {
              if (abandoning || finishing || earlyFinishRequestedRef.current) return;
              setExitSheet(null);
            }}
            accessibilityRole="button"
            accessibilityLabel={t('exit.cancel')}
            style={{
              flex: 1,
              backgroundColor: exitDialogTheme.colors.overlayStrong,
              justifyContent: 'center',
              paddingHorizontal: spacing[6],
            }}
          >
            <Pressable
              accessibilityRole="none"
              onPress={(e) => e.stopPropagation()}
              style={{
                width: '100%',
                maxWidth: sizes.modalMaxWidth,
                alignSelf: 'center',
                borderRadius: radii.xl,
                borderBottomRightRadius: 0,
                overflow: 'hidden',
                borderWidth: 1,
                borderColor: exitDialogTheme.colors.primaryBorderQuiet,
                backgroundColor: exitDialogTheme.colors.background,
                shadowColor: exitDialogTheme.colors.primary,
                shadowOpacity: 0.18,
                shadowRadius: 20,
                shadowOffset: { width: 0, height: 10 },
                elevation: 10,
              }}
            >
              <LinearGradient
                colors={exitDialogTheme.gradients.poster}
                locations={[0, 0.45, 1]}
                start={{ x: 0, y: 0 }}
                end={{ x: 1, y: 1 }}
                style={{
                  padding: spacing[5],
                }}
              >
                <HudCorners color={exitDialogTheme.colors.hudCorner} />
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t('exit.cancel')}
                  accessibilityState={{ disabled: abandoning || !!finishing || earlyFinishRequestedRef.current }}
                  disabled={abandoning || !!finishing || earlyFinishRequestedRef.current}
                  onPress={() => {
                    if (abandoning || finishing || earlyFinishRequestedRef.current) return;
                    setExitSheet(null);
                  }}
                  hitSlop={8}
                  style={{
                    position: 'absolute',
                    top: 12,
                    right: 12,
                    zIndex: 2,
                    width: 34,
                    height: 34,
                    alignItems: 'center',
                    justifyContent: 'center',
                    opacity: abandoning || finishing || earlyFinishRequestedRef.current ? 0.45 : 1,
                  }}
                >
                  <Icon name="x" size={15} color={exitDialogTheme.colors.iconEmphasis} />
                </Pressable>
                {exitSheet === 'choice' && (
                  <>
                    <Slash
                      accentColor={exitDialogTheme.colors.primaryEmphasis}
                      textColor={exitDialogTheme.colors.textFaint}
                    >
                      {t('exit.kicker').toUpperCase()}
                    </Slash>
                    <Display size={26} color={exitDialogTheme.colors.textPrimary} style={{ marginTop: 9 }}>
                      {t('exit.title').toUpperCase()}
                    </Display>
                    <Text style={{ marginTop: 8, fontFamily: exitDialogTheme.fonts.ui, fontSize: 13, color: exitDialogTheme.colors.textSecondaryStrong, lineHeight: 19 }}>
                      {t('exit.body')}
                    </Text>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={t('exit.minimize')}
                      onPress={() => {
                        setExitSheet(null);
                        onMinimize?.();
                      }}
                      style={{
                        height: 48,
                        marginTop: 18,
                        borderRadius: 10,
                        borderBottomRightRadius: 0,
                        backgroundColor: exitDialogTheme.colors.inverseSurface,
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}
                    >
                      <Text
                        style={{
                          color: exitDialogTheme.colors.inverseForeground,
                          fontFamily: exitDialogTheme.fonts.display,
                          fontSize: 15,
                          letterSpacing: 1.4,
                          textTransform: 'uppercase',
                        }}
                      >
                        {t('exit.minimize')}
                      </Text>
                    </Pressable>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={t('exit.finishNow')}
                      onPress={requestEarlyFinish}
                      style={{
                        height: 48,
                        marginTop: 10,
                        paddingHorizontal: 14,
                        borderRadius: 10,
                        borderBottomRightRadius: 0,
                        backgroundColor: exitDialogTheme.colors.inverseSurface,
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}
                    >
                      <Text
                        style={{
                          color: exitDialogTheme.colors.inverseForeground,
                          fontFamily: exitDialogTheme.fonts.display,
                          fontSize: 15,
                          letterSpacing: 1.4,
                          textTransform: 'uppercase',
                        }}
                      >
                        {t('exit.finishNow')}
                      </Text>
                    </Pressable>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={t('exit.discard')}
                      onPress={() => {
                        setDiscardError(false);
                        setExitSheet('discard');
                      }}
                      style={{
                        alignSelf: 'center',
                        marginTop: 12,
                        paddingHorizontal: 18,
                        paddingVertical: 8,
                      }}
                    >
                      <Text style={{ color: exitDialogTheme.colors.dangerText, fontFamily: exitDialogTheme.fonts.uiSemi, fontSize: 13 }}>
                        {t('exit.discard')}
                      </Text>
                    </Pressable>
                  </>
                )}
                {exitSheet === 'early' && (
                  <>
                    <Slash accentColor={exitDialogTheme.colors.primaryEmphasis} textColor={exitDialogTheme.colors.textFaint}>
                      {t('exit.earlyKicker').toUpperCase()}
                    </Slash>
                    <Display size={26} color={exitDialogTheme.colors.textPrimary} style={{ marginTop: 9 }}>
                      {t('exit.earlyTitle').toUpperCase()}
                    </Display>
                    <Text style={{ marginTop: 8, fontFamily: exitDialogTheme.fonts.ui, fontSize: 13, color: exitDialogTheme.colors.textSecondaryStrong, lineHeight: 19 }}>
                      {t('exit.earlyProgress', {
                        completed: completedSetsForEarlyFinish,
                        planned: totalSets,
                        percentage: earlyCompletionPercentage,
                      })}
                    </Text>
                    <Text style={{ marginTop: 8, fontFamily: exitDialogTheme.fonts.ui, fontSize: 13, color: exitDialogTheme.colors.textMuted, lineHeight: 19 }}>
                      {t('exit.earlyBody')}
                    </Text>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={t('exit.earlyConfirm')}
                      accessibilityState={{ disabled: !!finishing || earlyFinishRequestedRef.current }}
                      disabled={!!finishing || earlyFinishRequestedRef.current}
                      onPress={confirmEarlyFinish}
                      style={{
                        height: 48,
                        marginTop: 18,
                        borderRadius: 10,
                        borderBottomRightRadius: 0,
                        backgroundColor: exitDialogTheme.colors.inverseSurface,
                        flexDirection: 'row',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: 9,
                        opacity: finishing || earlyFinishRequestedRef.current ? 0.6 : 1,
                      }}
                    >
                      {finishing || earlyFinishRequestedRef.current ? (
                        <ActivityIndicator color={exitDialogTheme.colors.inverseForeground} />
                      ) : null}
                      <Text style={{ color: exitDialogTheme.colors.inverseForeground, fontFamily: exitDialogTheme.fonts.display, fontSize: 14, letterSpacing: 1.2, textTransform: 'uppercase' }}>
                        {finishing || earlyFinishRequestedRef.current ? t('exit.finishing') : t('exit.earlyConfirm')}
                      </Text>
                    </Pressable>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={t('exit.continueWorkout')}
                      disabled={!!finishing || earlyFinishRequestedRef.current}
                      onPress={() => setExitSheet(null)}
                      style={{ alignSelf: 'center', marginTop: 10, paddingVertical: 10, paddingHorizontal: 18 }}
                    >
                      <Text style={{ color: exitDialogTheme.colors.textMuted, fontFamily: exitDialogTheme.fonts.ui, fontSize: 13 }}>
                        {t('exit.continueWorkout')}
                      </Text>
                    </Pressable>
                  </>
                )}
                {exitSheet === 'earlyEmpty' && (
                  <>
                    <Slash accentColor={exitDialogTheme.colors.primaryEmphasis} textColor={exitDialogTheme.colors.textFaint}>
                      {t('exit.earlyKicker').toUpperCase()}
                    </Slash>
                    <Display size={26} color={exitDialogTheme.colors.textPrimary} style={{ marginTop: 9 }}>
                      {t('exit.earlyEmptyTitle').toUpperCase()}
                    </Display>
                    <Text accessibilityRole="alert" style={{ marginTop: 8, fontFamily: exitDialogTheme.fonts.ui, fontSize: 13, color: exitDialogTheme.colors.textSecondaryStrong, lineHeight: 19 }}>
                      {t('exit.earlyEmptyBody')}
                    </Text>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={t('exit.continueWorkout')}
                      onPress={() => setExitSheet(null)}
                      style={{
                        height: 48,
                        marginTop: 18,
                        borderRadius: 10,
                        borderBottomRightRadius: 0,
                        backgroundColor: exitDialogTheme.colors.inverseSurface,
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}
                    >
                      <Text style={{ color: exitDialogTheme.colors.inverseForeground, fontFamily: exitDialogTheme.fonts.display, fontSize: 14, letterSpacing: 1.2, textTransform: 'uppercase' }}>
                        {t('exit.continueWorkout')}
                      </Text>
                    </Pressable>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={t('exit.discard')}
                      onPress={() => {
                        setDiscardError(false);
                        setExitSheet('discard');
                      }}
                      style={{ alignSelf: 'center', marginTop: 10, paddingVertical: 10, paddingHorizontal: 18 }}
                    >
                      <Text style={{ color: exitDialogTheme.colors.textMuted, fontFamily: exitDialogTheme.fonts.ui, fontSize: 13 }}>
                        {t('exit.discard')}
                      </Text>
                    </Pressable>
                  </>
                )}
                {exitSheet === 'discard' && (
                  <>
                    <Slash
                      accentColor={exitDialogTheme.colors.primaryEmphasis}
                      textColor={exitDialogTheme.colors.textFaint}
                    >
                      {t('exit.kicker').toUpperCase()}
                    </Slash>
                    <Display size={26} color={exitDialogTheme.colors.textPrimary} style={{ marginTop: 9 }}>
                      {t('exit.discardConfirmTitle').toUpperCase()}
                    </Display>
                    <Text style={{ marginTop: 8, fontFamily: exitDialogTheme.fonts.ui, fontSize: 13, color: exitDialogTheme.colors.textSecondaryStrong, lineHeight: 19 }}>
                      {t('exit.discardConfirmBody')}
                    </Text>
                    {discardError && (
                      <Text
                        accessibilityRole="alert"
                        style={{ color: exitDialogTheme.colors.warning, fontFamily: exitDialogTheme.fonts.ui, fontSize: 12, lineHeight: 17, marginTop: 8 }}
                      >
                        {t('exit.discardError')}
                      </Text>
                    )}
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={t('exit.discardConfirmYes')}
                      accessibilityState={{ disabled: abandoning }}
                      disabled={abandoning}
                      onPress={confirmDiscard}
                      style={{
                        height: 48,
                        marginTop: 18,
                        borderRadius: 10,
                        borderBottomRightRadius: 0,
                        backgroundColor: exitDialogTheme.colors.inverseSurface,
                        flexDirection: 'row',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: 9,
                        opacity: abandoning ? 0.6 : 1,
                      }}
                    >
                      {abandoning ? (
                        <ActivityIndicator color={exitDialogTheme.colors.inverseForeground} />
                      ) : (
                        <Icon name="x" size={12} color={exitDialogTheme.colors.inverseForeground} />
                      )}
                      <Text
                        style={{
                          color: exitDialogTheme.colors.inverseForeground,
                          fontFamily: exitDialogTheme.fonts.display,
                          fontSize: 14,
                          letterSpacing: 1.2,
                          textTransform: 'uppercase',
                        }}
                      >
                        {abandoning ? t('exit.discarding') : t('exit.discardConfirmYes')}
                      </Text>
                    </Pressable>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={t('exit.discardConfirmBack')}
                      accessibilityState={{ disabled: abandoning }}
                      disabled={abandoning}
                      onPress={() => {
                        if (abandoning) return;
                        setDiscardError(false);
                        setExitSheet('choice');
                      }}
                      style={{ alignSelf: 'center', marginTop: 10, paddingVertical: 10, paddingHorizontal: 18 }}
                    >
                      <Text style={{ color: exitDialogTheme.colors.textMuted, fontFamily: exitDialogTheme.fonts.ui, fontSize: 13 }}>
                        {t('exit.discardConfirmBack')}
                      </Text>
                    </Pressable>
                  </>
                )}
              </LinearGradient>
            </Pressable>
          </Pressable>
        </Modal>
      </View>
    </ScreenBg>
  );
}

function Badge({
  children,
  bg,
  border,
  color,
}: {
  children: React.ReactNode;
  bg: string;
  border: string;
  color: string;
}) {
  const { theme } = useTheme();
  return (
    <View
      style={{
        paddingHorizontal: 8,
        paddingVertical: 3,
        borderRadius: 6,
        backgroundColor: bg,
        borderWidth: 1,
        borderColor: border,
      }}
    >
      <Text
        style={{
          fontFamily: theme.fonts.monoBold,
          fontSize: 9,
          letterSpacing: 1,
          color,
        }}
      >
        {children}
      </Text>
    </View>
  );
}

/* ───────────────────────────── CARDIO FINISHER ───────────────────────────── */


function CardioScreen({
  cardioFinisher,
  ownerKey,
  workoutName,
  onFinalizationStarted,
}: {
  cardioFinisher: FinalCardioFinisher;
  /** Identifies this workout attempt — from `workoutStartedAtMs`, so a stale persisted session from a previous attempt is never mistakenly restored. */
  ownerKey: string;
  /** Already resolved via `resolveSessionDisplayName`. */
  workoutName: string;
  onFinalizationStarted: (
    mode: 'NORMAL' | 'EARLY',
    actualDurationSeconds?: number,
  ) => Promise<{ ok: true } | { ok: false; error: unknown }>;
}) {
  const { theme } = useTheme();
  const insets = useSafeAreaInsets();
  const { t } = useTranslation('workout');
  const tLoose = t as unknown as LooseT;
  const cardio = resolveCardioFinisherPresentation(tLoose, cardioFinisher);
  const { workoutSessionId, registerLiveActivity } = useRestSession();
  const plannedDurationSeconds = useMemo(
    () => parsePrescribedCardioDurationSeconds(cardioFinisher.duration),
    [cardioFinisher.duration],
  );
  const cardioSessionId = `cardio_${ownerKey}`;

  const [session, setSession] = useState<CardioSession>(() =>
    createCardioSession({ cardioSessionId, workoutSessionId: ownerKey, plannedDurationSeconds })
  );
  const sessionRef = useRef(session);
  sessionRef.current = session;

  const publish = (next: CardioSession) => {
    if (next === sessionRef.current) return;
    sessionRef.current = next;
    setSession(next);
    void persistCardioSession(next);
  };

  const publishLiveActivity = (
    next: CardioSession,
    operation: 'start' | 'update',
    nowMs: number,
  ) => {
    registerLiveActivity();
    const state = projectCardioActivityState({
      session: next,
      workoutSessionId: workoutSessionId ?? ownerKey,
      workoutName,
      cardioName: cardio.mode,
      nowMs,
    });
    void restLiveActivity[operation](state);
  };

  // Restores a same-process JS remount (see doc comment above) — a
  // different `ownerKey` (a genuinely different workout attempt) never
  // adopts another attempt's persisted clock.
  useEffect(() => {
    let mounted = true;
    void readCardioSession().then((persisted) => {
      if (!mounted) return;
      if (persisted && persisted.workoutSessionId === ownerKey && persisted.status !== 'FINISHED') {
        sessionRef.current = persisted;
        setSession(persisted);
        if (persisted.status === 'RUNNING' || persisted.status === 'PAUSED') {
          publishLiveActivity(persisted, 'start', Date.now());
        }
      } else if (persisted) {
        void clearCardioSession();
      }
    });
    return () => {
      mounted = false;
    };
    // Intentionally mount-only: this restores whatever was persisted for
    // this exact cardio attempt, once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (session.status !== 'RUNNING') return undefined;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [session.status]);
  useEffect(() => {
    if (session.status !== 'RUNNING') return undefined;
    const subscription = AppState.addEventListener('change', (next) => {
      if (next === 'active') setNow(Date.now());
    });
    return () => subscription.remove();
  }, [session.status]);

  const elapsed = computeCardioElapsedSeconds(session, now);
  const remaining = remainingCardioSeconds(elapsed, session.targetDurationSeconds);
  const progress = cardioProgressRatio(elapsed, session.targetDurationSeconds);
  const targetReached = elapsed >= session.targetDurationSeconds;

  // One-shot celebration (docs §16) — fires exactly on the tick that
  // crosses the live target, never again while still over it, and re-arms
  // the next time a *raised* target (via +5 min) is crossed.
  const previousElapsedRef = useRef(elapsed);
  const [justReachedTarget, setJustReachedTarget] = useState(false);
  const celebrationAnim = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const previousElapsed = previousElapsedRef.current;
    previousElapsedRef.current = elapsed;
    if (!crossedCardioTarget(previousElapsed, elapsed, session.targetDurationSeconds)) return;
    setJustReachedTarget(true);
    celebrationAnim.setValue(0);
    Animated.sequence([
      Animated.timing(celebrationAnim, { toValue: 1, duration: 260, easing: Easing.out(Easing.back(1.4)), useNativeDriver: true }),
      Animated.delay(1400),
      Animated.timing(celebrationAnim, { toValue: 0, duration: 240, useNativeDriver: true }),
    ]).start(() => setJustReachedTarget(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [elapsed]);

  const lastExtendAtRef = useRef(0);
  const handleExtend = () => {
    const tapAt = Date.now();
    if (tapAt - lastExtendAtRef.current < 500) return; // guards an accidental double-tap
    lastExtendAtRef.current = tapAt;
    const nowMs = Date.now();
    const next = extendCardioTarget(session, 300);
    publish(next);
    publishLiveActivity(next, 'update', nowMs);
  };

  const handleStart = () => {
    const nowMs = Date.now();
    const next = startCardio(session, nowMs);
    publish(next);
    publishLiveActivity(next, 'start', nowMs);
  };

  const handlePauseToggle = () => {
    const nowMs = Date.now();
    const next = session.status === 'PAUSED'
      ? resumeCardio(session, nowMs)
      : pauseCardio(session, nowMs);
    publish(next);
    publishLiveActivity(next, 'update', nowMs);
    setNow(nowMs);
  };

  // Cardio Finisher Completion Recovery hardening (2026-09): the local
  // `session` never flips to FINISHED (and AsyncStorage is never cleared)
  // until `onCardioCompleted` has durably persisted the completion on the
  // Firestore execution — a network/transaction failure must never be read
  // as "cardio is confirmed done" (docs — this is the exact bug class that
  // motivated this hardening: a fire-and-forget local "done" that outran the
  // durable write). The visual celebration begins with the user's explicit
  // confirmation and remains the only progress surface; the local session
  // cannot become FINISHED until that server-authoritative operation succeeds.
  const finishingRef = useRef(false);

  const finalizeNow = async () => {
    // Ref-based same-tick guard: an accidental double confirmation cannot
    // start two concurrent authoritative finalization calls.
    if (finishingRef.current) return;
    const finalizationMode = confirmSheet === 'early' ? 'EARLY' : 'NORMAL';
    finishingRef.current = true;
    logInfo('workout_performance', 'finish_ui_transition_started', { timestampMs: Date.now(), source: 'cardio' });
    logInfo('workout', 'cardio_finish_requested', {});
    // Frozen once at the confirmation tap. AppShell retains this exact value
    // for every same-process retry/background reconciliation; no retry
    // recomputes duration from a clock that continued running meanwhile.
    const finishedSession = finalizationMode === 'NORMAL'
      ? finishCardio(session, Date.now())
      : null;
    const actualDurationSeconds = finishedSession?.actualDurationSeconds ?? 0;

    const cardioPersistStartedAtMs = Date.now();
    logInfo('workout_performance', 'cardio_persist_start', { timestampMs: cardioPersistStartedAtMs });
    // This callback also reveals WorkoutSummaryScreen synchronously. The
    // promise continues owning cardio recovery cleanup after this component
    // unmounts; no React state is touched after the await.
    const result = await onFinalizationStarted(
      finalizationMode,
      finalizationMode === 'NORMAL' ? actualDurationSeconds : undefined,
    );
    logInfo('workout_performance', 'cardio_persist_end', {
      timestampMs: Date.now(),
      durationMs: Date.now() - cardioPersistStartedAtMs,
      success: result.ok,
    });
    finishingRef.current = false;
    if (!result.ok) {
      logWarn('workout', 'cardio_finish_ui_failed', {});
      return;
    }
    // The durable boundary succeeded. AppShell owns recovery-storage cleanup;
    // this component only publishes the terminal Live Activity projection and
    // never marks its local/persisted CardioSession FINISHED optimistically.
    if (finishedSession) {
      publishLiveActivity(
        finishedSession,
        session.status === 'READY' ? 'start' : 'update',
        finishedSession.cardioFinishedAt ?? Date.now(),
      );
    }
  };

  const [confirmSheet, setConfirmSheet] = useState<'finish' | 'early' | null>(null);
  const finishModalVisible = confirmSheet !== null;

  const handleHeaderClose = () => {
    setConfirmSheet('early');
  };

  const doneClock = formatCardioClock(elapsed);
  const targetClock = formatCardioClock(session.targetDurationSeconds);

  return (
    <ScreenBg>
      <View style={{ flex: 1, paddingTop: insets.top, paddingBottom: insets.bottom }}>
        <CardioSessionContent
          cardio={cardio}
          ready={session.status === 'READY'}
          paused={session.status === 'PAUSED'}
          targetReached={targetReached}
          targetClock={targetClock}
          remainingClock={formatCardioClock(remaining)}
          progress={progress}
          finishing={false}
          onClose={handleHeaderClose}
          onSkip={() => setConfirmSheet('early')}
          onStart={handleStart}
          onExtend={handleExtend}
          onPauseToggle={handlePauseToggle}
          onFinish={() => setConfirmSheet('finish')}
          celebration={justReachedTarget ? (
            <Animated.View
              pointerEvents="none"
              style={{
                position: 'absolute',
                top: 16,
                right: 16,
                opacity: celebrationAnim,
                transform: [{ scale: celebrationAnim.interpolate({ inputRange: [0, 1], outputRange: [0.7, 1] }) }],
                width: 32,
                height: 32,
                borderRadius: 16,
                backgroundColor: theme.colors.success,
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <Icon name="check" size={18} color={theme.colors.primaryForeground} />
            </Animated.View>
          ) : null}
        />
      </View>

      <Modal
        visible={finishModalVisible}
        transparent
        animationType="fade"
        statusBarTranslucent
        onRequestClose={() => {
          setConfirmSheet(null);
        }}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('cardioSession.continueCardio')}
          onPress={() => {
            setConfirmSheet(null);
          }}
          style={{
            flex: 1,
            backgroundColor: theme.colors.overlayStrong,
            justifyContent: 'center',
            paddingHorizontal: spacing[6],
          }}
        >
          <Pressable
            accessibilityRole="none"
            onPress={(event) => event.stopPropagation()}
            style={{
              width: '100%',
              maxWidth: sizes.modalMaxWidth,
              alignSelf: 'center',
              borderRadius: radii.xl,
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
              style={{ padding: spacing[5] }}
            >
              <HudCorners color={theme.colors.hudCorner} />
              <Slash accentColor={theme.colors.primaryEmphasis} textColor={theme.colors.textFaint}>
                {t('cardioFinisher.title').toUpperCase()}
              </Slash>

              <>
                  <Display size={26} color={theme.colors.textPrimary} style={{ marginTop: 9 }}>
                    {t(confirmSheet === 'early'
                      ? 'cardioSession.earlyConfirmTitle'
                      : 'cardioSession.finishConfirmTitle').toUpperCase()}
                  </Display>
                  <Text style={{ marginTop: 8, fontFamily: theme.fonts.ui, fontSize: 13, color: theme.colors.textSecondaryStrong, lineHeight: 19 }}>
                    {confirmSheet === 'early'
                      ? t('cardioSession.earlyConfirmBody')
                      : t(targetReached ? 'cardioSession.finishConfirmAfterGoal' : 'cardioSession.finishConfirmBeforeGoal', {
                          done: doneClock,
                          target: targetClock,
                        })}
                  </Text>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t(confirmSheet === 'early'
                      ? 'cardioSession.earlyConfirmAction'
                      : 'cardioSession.confirmFinish')}
                    onPress={() => void finalizeNow()}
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
                    <Icon name="check" size={12} color={theme.colors.inverseForeground} />
                    <Text style={{ color: theme.colors.inverseForeground, fontFamily: theme.fonts.display, fontSize: 15, letterSpacing: 1.4, textTransform: 'uppercase' }}>
                      {t(confirmSheet === 'early'
                        ? 'cardioSession.earlyConfirmAction'
                        : 'cardioSession.confirmFinish')}
                    </Text>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t('cardioSession.continueCardio')}
                    onPress={() => setConfirmSheet(null)}
                    style={{ alignSelf: 'center', marginTop: 10, paddingVertical: 10, paddingHorizontal: 18 }}
                  >
                    <Text style={{ color: theme.colors.textMuted, fontFamily: theme.fonts.ui, fontSize: 13 }}>
                      {t('cardioSession.continueCardio')}
                    </Text>
                  </Pressable>
              </>
            </LinearGradient>
          </Pressable>
        </Pressable>
      </Modal>
    </ScreenBg>
  );
}

/* ───────────────────────── COMPLETED SET EDITOR ───────────────────────── */

function EditCompletedSetModal({
  setNumber,
  exerciseName,
  initialSet,
  repsEnabled,
  onCancel,
  onSave,
}: {
  setNumber: number;
  exerciseName: string;
  initialSet: SetExecution;
  repsEnabled: boolean;
  onCancel: () => void;
  onSave: (patch: CompletedSetEditPatch) => Promise<
    { ok: true; set: SetExecution } | { ok: false; error: unknown }
  >;
}) {
  const theme = darkTheme;
  const { t } = useTranslation('workout');
  const insets = useSafeAreaInsets();
  const { resolvedUnits } = useUnits();
  const loadUnit = workoutLoadUnit(resolvedUnits);
  const initialRepsText = initialSet.actualReps === null ? '' : String(initialSet.actualReps);
  const initialWeightText = initialSet.weightKg === null
    ? ''
    : formatWorkoutLoadFromKg(initialSet.weightKg, resolvedUnits);
  const [repsText, setRepsText] = useState(initialRepsText);
  const [weightText, setWeightText] = useState(initialWeightText);
  const [saving, setSaving] = useState(false);
  const [invalidField, setInvalidField] = useState<'actualReps' | 'weightKg' | null>(null);
  const [saveFailed, setSaveFailed] = useState(false);
  const savingRef = useRef(false);

  const close = () => {
    if (savingRef.current) return;
    Keyboard.dismiss();
    onCancel();
  };

  const save = async () => {
    // Ref is the synchronous double-tap barrier; state drives presentation.
    if (savingRef.current) return;
    const parsed = parseSetEditDraft(repsEnabled ? repsText : '', weightText, resolvedUnits);
    if (!parsed.ok) {
      setInvalidField(parsed.field);
      return;
    }

    const patch: CompletedSetEditPatch = {};
    if (repsEnabled && repsText.trim() !== initialRepsText) patch.actualReps = parsed.actualReps;
    if (weightText.trim().replace(',', '.') !== initialWeightText) patch.weightKg = parsed.weightKg;
    if (Object.keys(patch).length === 0) {
      close();
      return;
    }

    savingRef.current = true;
    setSaving(true);
    setSaveFailed(false);
    Keyboard.dismiss();
    const result = await onSave(patch);
    savingRef.current = false;
    setSaving(false);
    if (!result.ok) setSaveFailed(true);
  };

  const controlButtonStyle = ({ pressed }: { pressed: boolean }) => ({
    width: 44,
    height: 44,
    borderRadius: 12,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    backgroundColor: pressed ? theme.colors.surfaceSelected : theme.colors.surfaceQuiet,
    borderWidth: 1,
    borderColor: theme.colors.controlBorder,
    opacity: saving ? 0.45 : 1,
  });
  const valueInputStyle = {
    minWidth: 96,
    textAlign: 'center' as const,
    paddingVertical: 0,
    color: theme.colors.inputText,
    fontFamily: theme.fonts.display,
    fontSize: 32,
    lineHeight: displayLineHeight(32),
    transform: [{ skewX: '-8deg' }],
  };

  return (
    <Modal
      visible
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={close}
    >
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        style={{ flex: 1 }}
      >
        <Pressable
          accessibilityRole="none"
          onPress={close}
          style={{
            flex: 1,
            justifyContent: 'flex-end',
            backgroundColor: theme.colors.modalBackdrop,
          }}
        >
          <Pressable
            accessibilityRole="none"
            onPress={(event) => event.stopPropagation()}
            style={{
              paddingHorizontal: 20,
              paddingTop: 16,
              paddingBottom: Math.max(insets.bottom, 10),
              borderTopLeftRadius: 24,
              borderTopRightRadius: 24,
              backgroundColor: theme.colors.background,
              borderWidth: 1,
              borderColor: theme.colors.borderStrong,
            }}
          >
            <View style={{ width: 36, height: 3, borderRadius: 2, backgroundColor: theme.colors.dividerStrong, alignSelf: 'center', marginBottom: 16 }} />
            <Slash>{t('editSet.kicker').toUpperCase()}</Slash>
            <Text
              style={{
                marginTop: 5,
                fontFamily: theme.fonts.display,
                fontSize: 27,
                lineHeight: displayLineHeight(27),
                color: theme.colors.textPrimary,
                textTransform: 'uppercase',
                transform: [{ skewX: '-8deg' }],
              }}
            >
              {t('sets.number', { number: setNumber })}
            </Text>
            <Text
              numberOfLines={1}
              style={{ marginTop: 1, marginBottom: 14, color: theme.colors.textMuted, fontFamily: theme.fonts.ui, fontSize: 13 }}
            >
              {exerciseName}
            </Text>

            <View
              style={{
                borderRadius: 16,
                paddingHorizontal: 16,
                backgroundColor: theme.colors.inputBackgroundQuiet,
                borderWidth: 1,
                borderColor: theme.colors.inputBorderSubtle,
              }}
            >
              {repsEnabled && (
                <View style={{ paddingVertical: 14 }}>
                  <MonoLabel color={invalidField === 'actualReps' ? theme.colors.danger : theme.colors.textMuted}>
                    {t('editSet.repetitions').toUpperCase()}
                  </MonoLabel>
                  <View style={{ marginTop: 8, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={t('editSet.accessibility.decreaseReps')}
                      disabled={saving}
                      onPress={() => {
                        setInvalidField(null);
                        setSaveFailed(false);
                        setRepsText((value) => adjustSetEditRepsText(value, -1));
                      }}
                      style={controlButtonStyle}
                    >
                      <Icon name="minus" size={15} color={theme.colors.primaryEmphasis} />
                    </Pressable>
                    <TextInput
                      accessibilityLabel={t('editSet.accessibility.repsInput')}
                      editable={!saving}
                      value={repsText}
                      placeholder="—"
                      placeholderTextColor={theme.colors.textFaint}
                      keyboardType="number-pad"
                      selectTextOnFocus
                      onChangeText={(value) => {
                        setInvalidField(null);
                        setSaveFailed(false);
                        setRepsText(value.replace(/[^0-9]/g, ''));
                      }}
                      style={valueInputStyle}
                    />
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={t('editSet.accessibility.increaseReps')}
                      disabled={saving}
                      onPress={() => {
                        setInvalidField(null);
                        setSaveFailed(false);
                        setRepsText((value) => adjustSetEditRepsText(value, 1));
                      }}
                      style={controlButtonStyle}
                    >
                      <Icon name="plus" size={15} color={theme.colors.primaryEmphasis} />
                    </Pressable>
                  </View>
                </View>
              )}

              <View style={{ paddingVertical: 14, borderTopWidth: repsEnabled ? 1 : 0, borderTopColor: theme.colors.divider }}>
                <MonoLabel color={invalidField === 'weightKg' ? theme.colors.danger : theme.colors.textMuted}>
                  {t('editSet.load').toUpperCase()}
                </MonoLabel>
                <View style={{ marginTop: 8, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t('editSet.accessibility.decreaseLoad', { unit: loadUnit })}
                    disabled={saving}
                    onPress={() => {
                      setInvalidField(null);
                      setSaveFailed(false);
                      setWeightText((value) => adjustSetEditWeightText(value, -1, resolvedUnits));
                    }}
                    style={controlButtonStyle}
                  >
                    <Icon name="minus" size={15} color={theme.colors.primaryEmphasis} />
                  </Pressable>
                  <View style={{ flexDirection: 'row', alignItems: 'baseline' }}>
                    <TextInput
                      accessibilityLabel={t('editSet.accessibility.loadInput', { unit: loadUnit })}
                      editable={!saving}
                      value={weightText}
                      placeholder="—"
                      placeholderTextColor={theme.colors.textFaint}
                      keyboardType="decimal-pad"
                      selectTextOnFocus
                      onChangeText={(value) => {
                        setInvalidField(null);
                        setSaveFailed(false);
                        setWeightText(value.replace(/[^0-9.,]/g, ''));
                      }}
                      style={valueInputStyle}
                    />
                    <Text style={{ marginLeft: 2, color: theme.colors.textMuted, fontFamily: theme.fonts.mono, fontSize: 11 }}>
                      {loadUnit}
                    </Text>
                  </View>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t('editSet.accessibility.increaseLoad', { unit: loadUnit })}
                    disabled={saving}
                    onPress={() => {
                      setInvalidField(null);
                      setSaveFailed(false);
                      setWeightText((value) => adjustSetEditWeightText(value, 1, resolvedUnits));
                    }}
                    style={controlButtonStyle}
                  >
                    <Icon name="plus" size={15} color={theme.colors.primaryEmphasis} />
                  </Pressable>
                </View>
              </View>
            </View>

            {(invalidField || saveFailed) && (
              <Text
                accessibilityRole="alert"
                style={{ marginTop: 9, textAlign: 'center', color: theme.colors.danger, fontFamily: theme.fonts.ui, fontSize: 12, lineHeight: 17 }}
              >
                {invalidField ? t('editSet.invalidValue') : t('editSet.saveError')}
              </Text>
            )}

            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t('editSet.accessibility.save')}
              accessibilityState={{ disabled: saving, busy: saving }}
              disabled={saving}
              onPress={() => { void save(); }}
              style={({ pressed }) => ({
                minHeight: 48,
                marginTop: invalidField || saveFailed ? 10 : 14,
                borderRadius: 12,
                alignItems: 'center',
                justifyContent: 'center',
                backgroundColor: theme.colors.primary,
                opacity: saving ? 0.7 : pressed ? 0.88 : 1,
              })}
            >
              {saving ? (
                <ActivityIndicator color={theme.colors.primaryForeground} />
              ) : (
                <Text style={{ color: theme.colors.primaryForeground, fontFamily: theme.fonts.display, fontSize: 15, letterSpacing: 1.1 }}>
                  {t('editSet.save').toUpperCase()}
                </Text>
              )}
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t('editSet.accessibility.cancel')}
              disabled={saving}
              onPress={close}
              style={{ minHeight: 42, alignItems: 'center', justifyContent: 'center', opacity: saving ? 0.45 : 1 }}
            >
              <Text style={{ color: theme.colors.textMuted, fontFamily: theme.fonts.uiSemi, fontSize: 13 }}>
                {t('editSet.cancel')}
              </Text>
            </Pressable>
          </Pressable>
        </Pressable>
      </KeyboardAvoidingView>
    </Modal>
  );
}

/* ────────────────────────────── REST OVERLAY ────────────────────────────── */

function RestOverlay({
  rest, clockActive, accepting, saveError, onDraftChanged,
  regWeight: initialWeight,
  regReps: initialReps,
  doseKind,
  prescribedReps,
  previousLoadKg,
  setNumber,
  finalSetLoadEntry,
  continuesToCardio,
  nextExerciseAfterRest,
  nextExerciseName,
  onAdd15,
  onSkip,
  onMinimize,
}: {
  rest: ActiveRest | null;
  clockActive: boolean;
  accepting: boolean;
  saveError: boolean;
  onDraftChanged: (weightKg: number, actualReps: number | null) => Promise<void>;
  regWeight: number;
  regReps: number | null;
  doseKind: Exercise['doseKind'];
  prescribedReps: string;
  /** The user's own last-registered load for this exact exercise/set — shown only as the weight field's placeholder, never pre-filled into `regWeight`. `undefined` when there's no such record, and the placeholder stays "—". */
  previousLoadKg?: number;
  setNumber: number;
  finalSetLoadEntry?: boolean;
  continuesToCardio?: boolean;
  nextExerciseAfterRest?: boolean;
  nextExerciseName?: string | null;
  onAdd15: () => void;
  onSkip: () => void;
  onMinimize?: () => void;
}) {
  const [draftSaveError, setDraftSaveError] = useState(false);
  const [registering, setRegistering] = useState(false);
  const [regWeight, updateWeight] = useState(initialWeight);
  const [regReps, updateReps] = useState<number | null>(initialReps);
  const valuesRef = useRef({ weight: initialWeight, reps: initialReps });
  const setRegWeight = (value: number | ((previous: number) => number)) => {
    const weight = typeof value === 'function' ? value(valuesRef.current.weight) : value;
    valuesRef.current.weight = weight;
    updateWeight(weight);
    void onDraftChanged(weight, valuesRef.current.reps).catch(() => setDraftSaveError(true));
  };
  const setRegReps = (value: number | null | ((previous: number | null) => number | null)) => {
    const reps = sanitizeActualReps(typeof value === 'function' ? value(valuesRef.current.reps) : value);
    valuesRef.current.reps = reps;
    updateReps(reps);
    void onDraftChanged(valuesRef.current.weight, reps).catch(() => setDraftSaveError(true));
  };
  const { theme } = useTheme();
  const { t } = useTranslation('workout');
  const { resolvedUnits } = useUnits();
  const loadUnit = workoutLoadUnit(resolvedUnits);
  const [hasUnregisteredInput, setHasUnregisteredInput] = useState(false);
  // Keep the editable representation separate from the canonical numeric
  // value. If the TextInput is driven directly by `regWeight`, typing `80,`
  // immediately parses to 80 and the controlled render erases the separator
  // before the fractional digit can be entered.
  const formatWeightDraft = useMemo(
    () => (weightKg: number) =>
      weightKg > 0 ? formatWorkoutLoadFromKg(weightKg, resolvedUnits) : '',
    [resolvedUnits],
  );
  const [weightText, setWeightText] = useState(() => formatWeightDraft(regWeight));
  const weightInputFocusedRef = useRef(false);
  const weightDraftContextRef = useRef(`${setNumber}:${resolvedUnits}`);
  useEffect(() => {
    const context = `${setNumber}:${resolvedUnits}`;
    const contextChanged = weightDraftContextRef.current !== context;
    if (contextChanged) {
      weightDraftContextRef.current = context;
      weightInputFocusedRef.current = false;
    }
    if (contextChanged || !weightInputFocusedRef.current) {
      setWeightText(formatWeightDraft(regWeight));
    }
  }, [formatWeightDraft, regWeight, resolvedUnits, setNumber]);
  useEffect(() => {
    setHasUnregisteredInput(false);
  }, [setNumber]);
  // Set register — ONE block, two columns (Repetições | Carga). Flat hairlines
  // instead of a card. Every color is a theme token (never a literal), so the
  // light theme keeps working.
  const registerHeaderStyle = {
    flexDirection: 'row' as const,
    justifyContent: 'space-between' as const,
    alignItems: 'baseline' as const,
    paddingBottom: 12,
  };
  const registerCaptionStyle = {
    fontFamily: theme.fonts.mono,
    fontSize: 11,
    letterSpacing: 1.6,
    color: theme.colors.textFaint,
  };
  const registerOptionalStyle = {
    fontFamily: theme.fonts.ui,
    fontSize: 11.5,
    color: theme.colors.textFaint,
  };
  const registerGridStyle = {
    flexDirection: 'row' as const,
    paddingVertical: 20,
    borderTopWidth: 1,
    borderBottomWidth: 1,
    borderColor: theme.colors.divider,
  };
  const registerDividerStyle = {
    width: 1,
    backgroundColor: theme.colors.divider,
  };
  const registerColumnStyle = {
    flex: 1,
    minWidth: 0,
    alignItems: 'center' as const,
  };
  const registerLabelStyle = {
    fontFamily: theme.fonts.ui,
    fontSize: 12,
    color: theme.colors.textInactive,
  };
  const registerValueRowStyle = {
    flexDirection: 'row' as const,
    alignItems: 'baseline' as const,
    justifyContent: 'center' as const,
    marginTop: 8,
    gap: 4,
  };
  // The value box stays 104 wide: wide enough for both a short weight value and
  // a "6-10"-shaped prescribed range at the same font size, so the two columns
  // keep identical value sizes.
  const registerNumberStyle = {
    width: 104,
    textAlign: 'center' as const,
    fontFamily: theme.fonts.uiSemi,
    fontSize: 34,
    letterSpacing: -0.8,
    lineHeight: 38,
    color: theme.colors.inputText,
    fontVariant: ['tabular-nums' as const],
    padding: 0,
    margin: 0,
  };
  const registerUnitStyle = {
    fontFamily: theme.fonts.ui,
    fontSize: 13,
    color: theme.colors.textInactive,
  };
  const registerStepsStyle = {
    flexDirection: 'row' as const,
    gap: 10,
    marginTop: 14,
  };
  const registerStepButtonStyle = {
    width: 34,
    height: 34,
    borderRadius: 17,
    borderWidth: 1,
    borderColor: theme.colors.borderStrong,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
  };
  const registerStepPressedStyle = {
    backgroundColor: theme.colors.surfacePressed,
  };
  // Keep the primary rest action from changing size when its content switches
  // from the one-line "next set" label to the two-line next-exercise preview.
  const restActionButtonHeight = 46;
  return (
    // Tapping anywhere in the overlay dismisses the keyboard — RN's touch
    // responder system only lets this `onPress` fire when the touch didn't
    // land on a nested Pressable/TextInput (they claim the responder first),
    // so the +/-, +15s, "next set" buttons and the weight `TextInput` all
    // keep working exactly as before; only empty space around them dismisses.
    <Pressable
      accessibilityRole="none"
      onPress={() => Keyboard.dismiss()}
      style={{
        position: 'absolute',
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        backgroundColor: theme.colors.workoutOverlayStrong,
        alignItems: 'center',
        justifyContent: 'center',
        paddingHorizontal: 28,
        zIndex: 20,
      }}
    >
      {onMinimize && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('rest.minimizeAccessibility')}
          onPress={onMinimize}
          style={{
            position: 'absolute',
            top: 54,
            right: 20,
            flexDirection: 'row',
            alignItems: 'center',
            gap: 7,
            paddingVertical: 9,
            paddingHorizontal: 14,
            borderRadius: 999,
            backgroundColor: theme.colors.surfacePressed,
            borderWidth: 1,
            borderColor: theme.colors.borderStrong,
          }}
        >
          <Icon name="minus" size={13} color={theme.colors.primaryEmphasis} />
          <Text style={{ fontFamily: theme.fonts.mono, fontSize: 10, letterSpacing: 1, color: theme.colors.textPrimary }}>
            {t('rest.minimize').toUpperCase()}
          </Text>
        </Pressable>
      )}
      <Slash style={{ marginBottom: 14 }}>{t('rest.title').toUpperCase()}</Slash>
      <WorkoutRestClock rest={rest} active={clockActive && rest !== null} />
      {(saveError || draftSaveError) && <Text accessibilityRole="alert" style={{ color: theme.colors.danger }}>{t('editSet.saveError')}</Text>}

      {/* Set register — ONE block, two columns (Repetições | Carga), headed by
          "SÉRIE N · opcional": a flat grid between two hairlines, not a card.
          Reps shows for reps-doseKind exercises only — duration/distance/cycles
          exercises have no "reps actually performed" to log. It shows the
          prescribed range as a faint placeholder until the user actually
          changes it — never pre-fills `regReps` from it. A single shared typing
          hint sits below both columns. */}
      <View pointerEvents={accepting || registering ? 'none' : 'auto'} style={{ width: '100%', maxWidth: 320, marginTop: 36 }}>
        <View style={registerHeaderStyle}>
          <Text style={registerCaptionStyle}>
            {t('sets.number', { number: setNumber }).toUpperCase()}
          </Text>
          <Text style={registerOptionalStyle}>
            {t('rest.optional')}
          </Text>
        </View>

        <View style={registerGridStyle}>
          {doseKind === 'reps' && (
            <>
              <View style={registerColumnStyle}>
                <Text style={registerLabelStyle}>{t('editSet.repetitions')}</Text>
                <View style={registerValueRowStyle}>
                  <TextInput
                    value={regReps != null ? String(regReps) : ''}
                    placeholder={prescribedReps}
                    placeholderTextColor={theme.colors.textFaint}
                    keyboardType="number-pad"
                    accessibilityLabel={t('rest.repsLabel', { setNumber })}
                    onChangeText={(txt) => {
                      setHasUnregisteredInput(true);
                      const digits = txt.replace(/[^0-9]/g, '');
                      setRegReps(digits === '' ? null : parseInt(digits, 10));
                    }}
                    style={registerNumberStyle}
                  />
                </View>
                <View style={registerStepsStyle}>
                  <Pressable
                    onPress={() => {
                      if (regReps != null) setHasUnregisteredInput(true);
                      setRegReps((reps: number | null) => {
                        const next = (reps ?? 0) - 1;
                        return next > 0 ? next : null;
                      });
                    }}
                    hitSlop={6}
                    accessibilityRole="button"
                    accessibilityLabel={t('editSet.accessibility.decreaseReps')}
                    style={({ pressed }) => [registerStepButtonStyle, pressed && registerStepPressedStyle]}
                  >
                    <Icon name="minus" size={13} color={theme.colors.textPrimary} />
                  </Pressable>
                  <Pressable
                    onPress={() => {
                      setHasUnregisteredInput(true);
                      setRegReps((reps: number | null) => (reps ?? 0) + 1);
                    }}
                    hitSlop={6}
                    accessibilityRole="button"
                    accessibilityLabel={t('editSet.accessibility.increaseReps')}
                    style={({ pressed }) => [registerStepButtonStyle, pressed && registerStepPressedStyle]}
                  >
                    <Icon name="plus" size={13} color={theme.colors.textPrimary} />
                  </Pressable>
                </View>
              </View>
              <View style={registerDividerStyle} />
            </>
          )}

          <View style={registerColumnStyle}>
            <Text style={registerLabelStyle}>{t('editSet.load')}</Text>
            <View style={registerValueRowStyle}>
              <TextInput
                value={weightText}
                placeholder={previousLoadKg != null ? formatWorkoutLoadFromKg(previousLoadKg, resolvedUnits) : '—'}
                placeholderTextColor={theme.colors.textFaint}
                keyboardType="decimal-pad"
                accessibilityLabel={t('rest.logLoad', { setNumber })}
                onFocus={() => {
                  weightInputFocusedRef.current = true;
                }}
                onBlur={() => {
                  weightInputFocusedRef.current = false;
                  setWeightText(formatWeightDraft(regWeight));
                }}
                onChangeText={(text) => {
                  setHasUnregisteredInput(true);
                  const normalized = normalizeDecimalInput(text, 2);
                  setWeightText(normalized);
                  const displayedWeight = parseDecimalInput(normalized);
                  setRegWeight(Number.isFinite(displayedWeight)
                    ? workoutLoadToKg(displayedWeight, resolvedUnits)
                    : 0);
                }}
                style={registerNumberStyle}
              />
              <Text style={registerUnitStyle}>
                {loadUnit}
              </Text>
            </View>
            <View style={registerStepsStyle}>
              <Pressable
                onPress={() => {
                  if (regWeight > 0) setHasUnregisteredInput(true);
                  const next = adjustWorkoutLoadKg(regWeight, -1, resolvedUnits);
                  setRegWeight(next);
                  setWeightText(formatWeightDraft(next));
                }}
                hitSlop={6}
                accessibilityRole="button"
                accessibilityLabel={t('editSet.accessibility.decreaseLoad', { unit: loadUnit })}
                style={({ pressed }) => [registerStepButtonStyle, pressed && registerStepPressedStyle]}
              >
                <Icon name="minus" size={13} color={theme.colors.textPrimary} />
              </Pressable>
              <Pressable
                onPress={() => {
                  setHasUnregisteredInput(true);
                  const next = adjustWorkoutLoadKg(regWeight, 1, resolvedUnits);
                  setRegWeight(next);
                  setWeightText(formatWeightDraft(next));
                }}
                hitSlop={6}
                accessibilityRole="button"
                accessibilityLabel={t('editSet.accessibility.increaseLoad', { unit: loadUnit })}
                style={({ pressed }) => [registerStepButtonStyle, pressed && registerStepPressedStyle]}
              >
                <Icon name="plus" size={13} color={theme.colors.textPrimary} />
              </Pressable>
            </View>
          </View>
        </View>

        {/* One shared typing hint for both columns — never duplicated per field. */}
        <Text
          style={{
            textAlign: 'center',
            marginTop: 14,
            fontSize: 10.5,
            color: theme.colors.textFaint,
            fontFamily: theme.fonts.mono,
          }}
        >
          {t('rest.inputHint')}
        </Text>
      </View>

      <View style={{ width: '100%', maxWidth: 320, flexDirection: 'row', alignItems: 'stretch', justifyContent: 'center', gap: 10, marginTop: 28 }}>
        {hasUnregisteredInput ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('rest.registerAccessibility')}
            disabled={registering || accepting}
            accessibilityState={{ busy: registering, disabled: registering || accepting }}
            onPress={() => {
              if (registering) return;
              setRegistering(true);
              void onDraftChanged(valuesRef.current.weight, valuesRef.current.reps).then(() => {
                Keyboard.dismiss();
                setDraftSaveError(false);
                setHasUnregisteredInput(false);
              }).catch(() => setDraftSaveError(true)).finally(() => setRegistering(false));
            }}
            style={{
              minWidth: 220,
              paddingVertical: 14,
              paddingHorizontal: 28,
              borderRadius: 12,
              backgroundColor: theme.colors.primary,
              shadowColor: theme.colors.primary,
              shadowOpacity: 0.5,
              shadowRadius: 24,
              shadowOffset: { width: 0, height: 8 },
              elevation: 8,
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <Text style={{ fontFamily: theme.fonts.display, fontSize: 14, letterSpacing: 1.5, color: theme.colors.primaryForeground, textTransform: 'uppercase' }}>
              {t('rest.register')}
            </Text>
          </Pressable>
        ) : (
          <>
            {!finalSetLoadEntry && rest !== null && (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t('rest.addSecondsAccessibility', { seconds: 15 })}
                onPress={onAdd15}
                style={{
                  height: restActionButtonHeight,
                  paddingHorizontal: nextExerciseAfterRest ? 12 : 22,
                  borderRadius: 12,
                  backgroundColor: theme.colors.surfacePressed,
                  borderWidth: 1,
                  borderColor: theme.colors.borderStrong,
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                {/* "+15s" is a universal compact glyph — kept verbatim across
                    locales; the semantic label lives in `accessibilityLabel`
                    (rest.addSecondsAccessibility) so screen readers announce
                    "Add 15 seconds" in the active language. */}
                <Text style={{ fontFamily: theme.fonts.mono, fontSize: 12, letterSpacing: 1, color: theme.colors.textPrimary }}>
                  +15s
                </Text>
              </Pressable>
            )}
            <Pressable
              onPressIn={() => recordPerfTrace('workout_action_press_in', { action: 'next-set' })}
              accessibilityRole="button"
              disabled={accepting}
              accessibilityState={{ disabled: accepting, busy: accepting }}
              onPress={onSkip}
              style={({ pressed }) => ({
                opacity: pressed || accepting ? 0.7 : 1,
                flex: 1,
                height: restActionButtonHeight,
                paddingHorizontal: nextExerciseAfterRest ? 10 : 28,
                minWidth: finalSetLoadEntry ? 220 : undefined,
                borderRadius: 12,
                backgroundColor: theme.colors.primary,
                shadowColor: theme.colors.primary,
                shadowOpacity: 0.5,
                shadowRadius: 24,
                shadowOffset: { width: 0, height: 8 },
                elevation: 8,
                alignItems: 'center',
                justifyContent: 'center',
              })}
            >
              {nextExerciseAfterRest && nextExerciseName ? (
                <View style={{ width: '100%', alignItems: 'center', justifyContent: 'center' }}>
                  <Text
                    numberOfLines={1}
                    style={{
                      fontFamily: theme.fonts.display,
                      fontSize: 14,
                      lineHeight: displayLineHeight(14),
                      letterSpacing: 1.5,
                      color: theme.colors.primaryForeground,
                      textTransform: 'uppercase',
                    }}
                  >
                    {t('rest.nextExercise')}
                  </Text>
                  <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 4, maxWidth: '100%' }}>
                    <Text
                      numberOfLines={1}
                      adjustsFontSizeToFit
                      minimumFontScale={0.8}
                      style={{
                        flexShrink: 1,
                        fontFamily: theme.fonts.uiBold,
                        fontSize: 10,
                        lineHeight: 12,
                        color: theme.colors.primaryForeground,
                        opacity: 0.85,
                      }}
                    >
                      {nextExerciseName}
                    </Text>
                    <Icon name="arrow-right" size={10} color={theme.colors.primaryForeground} />
                  </View>
                </View>
              ) : (
                <Text
                  style={{
                    textAlign: 'center',
                    fontFamily: theme.fonts.display,
                    fontSize: 14,
                    letterSpacing: 1.5,
                    color: theme.colors.primaryForeground,
                    textTransform: 'uppercase',
                  }}
                >
                  {finalSetLoadEntry
                    ? continuesToCardio
                      ? t('rest.continueToCardio')
                      : t('rest.finishWorkout')
                    : t('rest.nextSet')}
                </Text>
              )}
            </Pressable>
          </>
        )}
      </View>
    </Pressable>
  );
}

/* ─────────────────────────── PR CELEBRATION ─────────────────────────── */

function PROverlay({
  weight,
  exName,
  prev,
}: {
  weight: number;
  exName: string;
  prev: number;
}) {
  const { theme } = useTheme();
  const { t } = useTranslation('workout');
  const { resolvedUnits } = useUnits();
  const loadUnit = workoutLoadUnit(resolvedUnits);
  const displayedWeight = formatWorkoutLoadFromKg(weight, resolvedUnits);
  const displayedPrevious = formatWorkoutLoadFromKg(prev, resolvedUnits);
  const displayedDelta = Math.round(workoutLoadFromKg(weight - prev, resolvedUnits) * 10) / 10;
  return (
    <View
      style={{
        position: 'absolute',
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        backgroundColor: theme.colors.workoutOverlay,
        alignItems: 'center',
        justifyContent: 'center',
        paddingHorizontal: 28,
        overflow: 'hidden',
        zIndex: 28,
      }}
    >
      <Confetti />
      <View
        style={{
          width: 120,
          height: 120,
          marginBottom: 30,
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <PulseRings />
        <PopBadge>
          <Icon name="trophy" size={46} color={theme.colors.primaryForeground} stroke={2.2} />
        </PopBadge>
      </View>
      <Slash style={{ marginBottom: 12 }}>{t('record.new').toUpperCase()}</Slash>
      <View style={{ flexDirection: 'row', alignItems: 'baseline' }}>
        <Display size={46}>{displayedWeight}</Display>
        <Text
          style={{
            fontFamily: theme.fonts.display,
            fontSize: 22,
            color: theme.colors.primaryEmphasis,
            marginLeft: 6,
            transform: [{ skewX: '-8deg' }],
          }}
        >
          {loadUnit.toUpperCase()}
        </Text>
      </View>
      <Text
        style={{
          marginTop: 14,
          fontSize: 14,
          color: theme.colors.textMuted,
          textAlign: 'center',
          fontFamily: theme.fonts.ui,
        }}
      >
        {t('record.previousContext', { exName, previous: displayedPrevious, unit: loadUnit })}{' '}
        <Text style={{ color: theme.colors.primaryEmphasis, fontFamily: theme.fonts.uiBold }}>
          {t('record.gain', { delta: displayedDelta, unit: loadUnit })}
        </Text>
      </Text>
    </View>
  );
}

// Celebration artwork keeps its fixed AJ Fit brand palette independent from
// the surrounding interface theme.
const CONFETTI_COLORS = ['#0b70f9', '#4da3ff', '#ffffff', '#1f82ff'];

function Confetti() {
  const anims = useRef(
    Array.from({ length: 20 }, () => new Animated.Value(0))
  ).current;

  useEffect(() => {
    const animations = anims.map((a, i) =>
      Animated.timing(a, {
        toValue: 1,
        duration: 1500,
        delay: (i % 5) * 40,
        easing: Easing.out(Easing.quad),
        useNativeDriver: true,
      })
    );
    Animated.parallel(animations).start();
  }, [anims]);

  return (
    <View
      pointerEvents="none"
      style={{ position: 'absolute', top: '42%', left: '50%', width: 0, height: 0 }}
    >
      {anims.map((a, i) => {
        const ang = (i / 20) * Math.PI * 2;
        const dist = 130 + (i % 4) * 38;
        const tx = Math.cos(ang) * dist;
        const ty = Math.sin(ang) * dist;
        const rot = (i * 57) % 360;
        return (
          <Animated.View
            key={i}
            style={{
              position: 'absolute',
              width: i % 2 ? 7 : 9,
              height: i % 2 ? 7 : 9,
              borderRadius: i % 3 ? 1 : 5,
              backgroundColor: CONFETTI_COLORS[i % CONFETTI_COLORS.length],
              opacity: a.interpolate({ inputRange: [0, 1], outputRange: [1, 0] }),
              transform: [
                { translateX: a.interpolate({ inputRange: [0, 1], outputRange: [0, tx] }) },
                { translateY: a.interpolate({ inputRange: [0, 1], outputRange: [0, ty] }) },
                {
                  rotate: a.interpolate({
                    inputRange: [0, 1],
                    outputRange: ['0deg', `${rot}deg`],
                  }),
                },
              ],
            }}
          />
        );
      })}
    </View>
  );
}

function PulseRings() {
  const { theme } = useTheme();
  const rings = useRef([new Animated.Value(0), new Animated.Value(0), new Animated.Value(0)]).current;
  useEffect(() => {
    const loops = rings.map((r, i) =>
      Animated.loop(
        Animated.sequence([
          Animated.delay(i * 400),
          Animated.timing(r, {
            toValue: 1,
            duration: 1800,
            easing: Easing.out(Easing.quad),
            useNativeDriver: true,
          }),
          Animated.timing(r, {
            toValue: 0,
            duration: 0,
            useNativeDriver: true,
          }),
        ])
      )
    );
    loops.forEach((l) => l.start());
    return () => loops.forEach((l) => l.stop());
  }, [rings]);

  return (
    <>
      {rings.map((r, i) => (
        <Animated.View
          key={i}
          style={{
            position: 'absolute',
            width: 96,
            height: 96,
            borderRadius: 48,
            borderWidth: 2,
            borderColor: theme.colors.primaryGlow,
            opacity: r.interpolate({ inputRange: [0, 1], outputRange: [0.8, 0] }),
            transform: [
              {
                scale: r.interpolate({ inputRange: [0, 1], outputRange: [0.7, 1.5] }),
              },
            ],
          }}
        />
      ))}
    </>
  );
}

function PopBadge({ children }: { children: React.ReactNode }) {
  const { theme } = useTheme();
  const s = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    Animated.sequence([
      Animated.timing(s, {
        toValue: 1.12,
        duration: 330,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }),
      Animated.timing(s, {
        toValue: 1,
        duration: 220,
        easing: Easing.inOut(Easing.ease),
        useNativeDriver: true,
      }),
    ]).start();
  }, [s]);
  return (
    <Animated.View style={{ transform: [{ scale: s }] }}>
      <LinearGradient
        colors={theme.gradients.brand}
        start={{ x: 0, y: 0 }}
        end={{ x: 0, y: 1 }}
        style={{
          width: 96,
          height: 96,
          borderRadius: 48,
          alignItems: 'center',
          justifyContent: 'center',
          shadowColor: theme.colors.primary,
          shadowOpacity: 0.7,
          shadowRadius: 30,
          shadowOffset: { width: 0, height: 0 },
          elevation: 10,
        }}
      >
        {children}
      </LinearGradient>
    </Animated.View>
  );
}

/* ─────────────────────── EXERCISE DONE TRANSITION ─────────────────────── */

function ExerciseDoneOverlay({
  name,
  nextName,
  completedLabel,
}: {
  name: string;
  nextName: string;
  completedLabel?: string;
}) {
  const { theme } = useTheme();
  const { t } = useTranslation('workout');
  return (
    <View
      style={{
        position: 'absolute',
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        backgroundColor: theme.colors.workoutOverlayStrong,
        alignItems: 'center',
        justifyContent: 'center',
        paddingHorizontal: 28,
        zIndex: 26,
      }}
    >
      <View
        style={{
          width: 120,
          height: 120,
          marginBottom: 32,
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <PulseRings />
        <PopBadge>
          <Icon name="check" size={48} color={theme.colors.primaryForeground} stroke={3} />
        </PopBadge>
      </View>
      <Slash style={{ marginBottom: 12 }}>
        {(completedLabel ?? t('exerciseDone.completed')).toUpperCase()}
      </Slash>
      <Display size={30} style={{ textAlign: 'center' }}>
        {name}
      </Display>
      <View
        style={{
          marginTop: 26,
          flexDirection: 'row',
          alignItems: 'center',
          gap: 10,
          paddingVertical: 12,
          paddingHorizontal: 18,
          borderRadius: 14,
          backgroundColor: theme.colors.controlBackground,
          borderWidth: 1,
          borderColor: theme.colors.primaryBorderSubtle,
        }}
      >
        <MonoLabel color={theme.colors.primaryEmphasis}>
          {t('exerciseDone.nextLabel').toUpperCase()}
        </MonoLabel>
        <Icon name="arrow-right" size={15} color={theme.colors.primaryEmphasis} />
        <Text style={{ fontSize: 15, fontFamily: theme.fonts.uiBold, color: theme.colors.textPrimary }}>{nextName}</Text>
      </View>
    </View>
  );
}
