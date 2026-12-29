import { auth } from '../lib/firebase';
import { readOnboardingDraft, bindOnboardingHealthSnapshot } from '../onboarding/draftStorage';
import { captureOnboardingNutrition, bindNutritionSnapshot, recoverOnboardingNutritionProvisioning } from '../services/onboardingNutritionHandoff';
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from 'react';
import { AppState } from 'react-native';
import type { User } from 'firebase/auth';
import {
  signUpWithEmail,
  signInWithEmail,
  resetPassword,
  signOutUser,
  subscribeToAuthState,
  logAuthError,
  toAuthError,
} from '../services/auth';
import {
  provisionNewUser,
  ensureUserProvisioned,
  getUserProfile,
  getLatestQuestionnaire,
  type QuestionnaireAnswers,
  type QuestionnaireDoc,
  type UserProfile,
} from '../services/userProfile';
import {
  signInWithProvider as socialSignIn,
  completeLinkingWithPassword as socialLinkPassword,
  completeLinkingWithProvider as socialLinkProvider,
  getLinkedProviders,
  AuthAttemptSupersededError,
  type SocialProvider,
} from '../services/socialAuth';
import { cleanupRestSessionArtifacts } from '../services/restSessionCleanup';
import { logInfo, logWarn } from '../lib/logger';
import {
  createInitialProfileLoadState,
  reduceProfileLoad,
  withFirestoreRetry,
  type QuestionnaireResolution,
} from '../lib/profileLoadState';
import { createSingleFlight } from '../lib/singleFlight';
import { createIdentityOperationCoordinator } from '../lib/identityOperationCoordinator';
import { bumpAuthEpoch, isCurrentAuthEpoch } from '../lib/authAttemptEpoch';
import {
  readProfilePresentationCache,
  writeProfilePresentationCache,
  removeProfilePresentationCache,
  type ProfilePresentationCache,
} from '../lib/profilePresentationCache';
import { removeEvolutionSummaryPresentationCache } from '../lib/evolutionSummaryPresentationCache';
import { removeHomePresentationSnapshot } from '../lib/homePresentationSnapshot';
import { clearWidgetSnapshot } from '../widgets/widgetSnapshotSync';
import { clearNutritionOwnItemsCache } from '../services/nutritionOwnItemsCache';
import { clearNutritionFavoritesCache } from '../services/nutritionFavorites';
import { clearFoodUsageIndexMemory } from '../nutrition/foodLog/foodUsageIndex';
import { recordPerfMark } from '../lib/perf';
import { normalizeWeekdays, trainingDaysValid } from '../lib/questionnaireSchema';
import {
  persistPreparedWorkoutProgram,
  type PrepareWorkoutProgramResult,
} from '../services/workoutPrograms';
import { ensureScheduleConfigFromQuestionnaire } from '../services/workoutSchedule';
import {
  assertNewAccountEligibility,
  RegistrationEligibilityError,
  resolveSocialAccountAdmission,
} from '../lib/registrationEligibility';

function deviceTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

type AuthCtx = {
  /** Current authenticated user (Firebase Auth), or null when signed out. */
  user: User | null;
  /** Main Firestore user document, or null. */
  profile: UserProfile | null;
  /** Most recent questionnaire for the current user, or null. */
  questionnaire: QuestionnaireDoc | null;
  /** Presentation only. Never route or mutate using this stale projection. */
  cachedPresentation: ProfilePresentationCache | null;
  /**
   * Explicit resolution of "does this account have a completed
   * questionnaire" — see `src/lib/profileLoadState.ts`. This, NOT
   * `Boolean(questionnaire)`, is the source of truth the navigation gate
   * (`resolvePremiumGate`) must use: `questionnaire` alone cannot
   * distinguish "not loaded yet" / "confirmed absent" / "read failed".
   */
  questionnaireResolution: QuestionnaireResolution;
  /** Linked sign-in providerIds, e.g. ['password','google.com','apple.com']. */
  linkedProviders: string[];
  /** True while the initial auth state is being resolved on startup. */
  initializing: boolean;
  /** True while `profile`/`questionnaire` are catching up to a just-set `user`. */
  profileLoading: boolean;
  signUp: (
    email: string,
    password: string,
    name: string,
    answers: QuestionnaireAnswers,
    legalAccepted: boolean,
    /**
     * Phase 3 — the Analysis screen's pre-auth `prepareWorkoutProgram`
     * result (the onboarding funnel's own `preparedWorkoutProgram` state),
     * if it produced one. Optional and never trusted blindly —
     * `persistPreparedWorkoutProgram` re-validates it against the
     * questionnaire this call persists before using it for anything.
     */
    prepared?: PrepareWorkoutProgramResult | null,
  ) => Promise<void>;
  signIn: (email: string, password: string) => Promise<void>;
  /**
   * Sign in with a social provider (may throw AccountLinkingRequiredError).
   * `name` is only ever used the ONE time this actually provisions a brand
   * new user document (`ensureUserProvisioned` never overwrites an existing
   * one) — same onboarding name `signUp` already threads through for the
   * email/password path. `prepared` mirrors `signUp`'s own parameter for the
   * exact same reason: the Analysis screen's pre-auth `preparedWorkoutProgram`
   * is reused (never trusted blindly — `persistPreparedWorkoutProgram`
   * re-validates it) instead of discarding it and always regenerating.
   */
  signInWithProvider: (
    provider: SocialProvider,
    answers?: QuestionnaireAnswers | null,
    name?: string | null,
    legalAccepted?: boolean,
    prepared?: PrepareWorkoutProgramResult | null,
  ) => Promise<void>;
  /** Complete a pending link using the existing email/password account. */
  completeLinkingWithPassword: (
    email: string,
    password: string,
    answers?: QuestionnaireAnswers | null,
    name?: string | null,
    legalAccepted?: boolean,
  ) => Promise<void>;
  /** Complete a pending link using another social provider. */
  completeLinkingWithProvider: (
    provider: SocialProvider,
    answers?: QuestionnaireAnswers | null,
    name?: string | null,
    legalAccepted?: boolean,
  ) => Promise<void>;
  reset: (email: string) => Promise<void>;
  logout: () => Promise<void>;
  /** Re-reads the user document and latest questionnaire into global state. */
  refreshProfile: () => Promise<void>;
};

const AuthContext = createContext<AuthCtx | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [initializing, setInitializing] = useState(true);
  const [cachedPresentation, setCachedPresentation] = useState<ProfilePresentationCache | null>(null);

  // Identity-scoped profile+questionnaire resolution — see
  // `src/lib/profileLoadState.ts` for the full state machine and why
  // `questionnaire: null` alone can never be trusted as "confirmed absent".
  const [loadState, dispatchLoad] = useReducer(
    reduceProfileLoad<UserProfile, QuestionnaireDoc>,
    undefined,
    createInitialProfileLoadState<UserProfile, QuestionnaireDoc>,
  );
  // Monotonic generation, read/incremented synchronously (independent of
  // React's render/commit timing) so a slower/older load can never
  // overwrite a newer one (e.g. the listener's pre-write read racing
  // signUp's post-write read) — the reducer double-checks the same
  // (uid, generation) pair again on commit, matching
  // `SubscriptionContext`'s `identityGeneration` pattern.
  const generationRef = useRef(0);
  // Separately scopes listener failures: an old rejected profile request must
  // not affect error handling for a newer Firebase identity callback.
  const authStateSeq = useRef(0);
  // Identity-ESTABLISHING operations (signUp/signIn/signInWithProvider/both
  // linking operations) are coordinated so that two DIFFERENT kinds never
  // silently share a result — only two calls of the exact same kind do
  // (see `identityOperationCoordinator.ts`'s doc comment for the P1-1 root
  // cause this replaces: a single shared flight used to let a pending
  // `signInWithProvider` call inherit a concurrent `logout`'s own resolved
  // promise instead of actually running). `logout` deliberately has its OWN
  // flight below, never this coordinator — it must keep working even while
  // an identity-establishing operation is in flight. `reset` remains
  // independent of both because it never mutates the current identity.
  const logoutFlightRef = useRef<ReturnType<typeof createSingleFlight<void>> | null>(null);
  const resetOperationFlightRef = useRef<ReturnType<
    typeof createSingleFlight<void>
  > | null>(null);
  const identityCoordinatorRef = useRef<ReturnType<
    typeof createIdentityOperationCoordinator
  > | null>(null);
  if (!logoutFlightRef.current) {
    logoutFlightRef.current = createSingleFlight<void>();
  }
  if (!resetOperationFlightRef.current) {
    resetOperationFlightRef.current = createSingleFlight<void>();
  }
  if (!identityCoordinatorRef.current) {
    identityCoordinatorRef.current = createIdentityOperationCoordinator(() =>
      logoutFlightRef.current!.current(),
    );
  }
  const logoutFlight = logoutFlightRef.current;
  const resetOperationFlight = resetOperationFlightRef.current;
  const identityCoordinator = identityCoordinatorRef.current;

  /**
   * Loads the user document (+ one-time schema migration) and questionnaire,
   * with a small bounded retry for transient Firestore read failures
   * (`unavailable`/`deadline-exceeded` — see `withFirestoreRetry`).
   *
   * Root-cause fix (cold-start `hasQuestionnaire` intermittency): a read
   * failure now commits `questionnaireResolution: 'error'` — never
   * silently collapsed into "no questionnaire". `profile`/`questionnaire`
   * are left untouched on failure (never nulled out), so a transient error
   * on a background refresh can never erase already-known-good data. Only a
   * genuinely resolved empty query (`getLatestQuestionnaire` returning
   * `null` without throwing) can ever produce `'not_found'`.
   *
   * Still rethrows on failure — existing callers (`signUp`/`signIn`/etc.)
   * keep surfacing their own error UX unchanged; the difference is that
   * `questionnaireResolution` is ALSO updated first, which is what the
   * central navigation gate now reads instead of `Boolean(questionnaire)`.
   */
  const loadUserState = useCallback(async (uid: string) => {
    const generation = ++generationRef.current;
    const startedAt = Date.now();
    dispatchLoad({ type: 'load-started', uid, generation });
    let remoteDone = false;
    // Local DEV-only A/B switch. It disables only presentation hydration;
    // Firestore requests and cache writes are identical in both variants.
    const readLocalPresentation = !(__DEV__ && process.env.EXPO_PUBLIC_PROFILE_PRESENTATION_CACHE_ENABLED === '0');
    if (readLocalPresentation) void readProfilePresentationCache(uid).then((cached) => {
      if (generation !== generationRef.current) return;
      const outcome = cached === 'miss' ? 'miss' : cached === 'invalid' ? 'invalid' : 'hit';
      recordPerfMark(`profile_cache_${typeof cached !== 'string' && !cached.profile ? 'miss' : outcome}`);
      recordPerfMark(`questionnaire_cache_${typeof cached !== 'string' && !cached.questionnaire ? 'miss' : outcome}`);
      if (cached === 'miss' || cached === 'invalid' || remoteDone) return;
      setCachedPresentation(cached);
      if (cached.profile) {
        recordPerfMark('profile_cache_hydration');
        recordPerfMark('profile_cached_ready');
      }
      if (cached.questionnaire) recordPerfMark('questionnaire_cache_hydration');
    });

    const outcome = await withFirestoreRetry(
      async (attempt) => {
        const loaded = await Promise.all([getUserProfile(uid), getLatestQuestionnaire(uid, attempt)]);
        if (loaded[0] === null && auth.currentUser?.uid === uid) {
          await recoverOnboardingNutritionProvisioning(auth.currentUser);
          return Promise.all([getUserProfile(uid), getLatestQuestionnaire(uid, attempt)]);
        }
        return loaded;
      },
      {
        onAttempt: ({ attempt, error, retryable }) => {
          if (!error) return;
          logWarn('auth', 'profile_state_load_failed', {
            uid,
            source: 'loadUserState',
            attempt,
            retryable: retryable ?? false,
            final: false,
            durationMs: Date.now() - startedAt,
            error,
          });
        },
      },
    );

    const superseded = generation !== generationRef.current;
    remoteDone = true;

    if (outcome.ok) {
      const [nextProfile, nextQuestionnaire] = outcome.value;
      if (superseded) {
        logInfo('auth', 'profile_state_load_superseded', {
          uid,
          source: 'loadUserState',
          outcome: 'success',
          durationMs: Date.now() - startedAt,
        });
        return;
      }
      dispatchLoad({
        type: 'load-succeeded',
        uid,
        generation,
        profile: nextProfile,
        questionnaire: nextQuestionnaire,
      });
      // Camada B (2026-09-24 orphaned-Google-account audit) — bootstrap/auth
      // reconciliation's recognition point: an authenticated identity
      // (`auth.currentUser` already resolved, or this load would not be
      // running) with a CONFIRMED-absent `users/{uid}` document is, by this
      // app's own invariants, an incompletely provisioned registration —
      // `provisionNewUser`/`ensureUserProvisioned` always write `users/{uid}`
      // and (when real answers exist) its first questionnaire in the SAME
      // atomic batch, so no legitimate account can ever reach this state.
      // Never auto-repaired here: fabricating a profile without the
      // legal-acceptance/questionnaire evidence that only the user can
      // supply again would violate `assertNewAccountEligibility`'s guarantee
      // (see `rollbackUnprovisionedIdentity` — it deliberately never
      // deletes a recoverable identity either). Recovery instead reuses the
      // EXISTING architecture unchanged: `questionnaireResolution:
      // 'not_found'` already routes `resolvePremiumGate` to
      // `'onboardingFunnel'`, and a subsequent `signInWithProvider` for the
      // SAME linked identity re-authenticates to this SAME uid
      // (`resolveSocialAccountAdmission` already treats `hasProfile: false`
      // as `'requires-provisioning'` regardless of `isNewUser`) and completes
      // provisioning exactly once — this log line exists purely so an
      // orphaned identity like this is OBSERVABLE instead of silent.
      if (nextProfile === null) {
        logWarn('auth', 'incomplete_identity_detected', {
          uid,
          hasQuestionnaire: nextQuestionnaire !== null,
        });
      }
      setCachedPresentation({
        schemaVersion: 1,
        uid,
        cachedAt: Date.now(),
        profile: nextProfile ? { name: nextProfile.profile.name } : null,
        questionnaire: nextQuestionnaire ? {
          goal: nextQuestionnaire.answers.goal,
          days: nextQuestionnaire.answers.days,
        } : null,
      });
      void writeProfilePresentationCache(uid, nextProfile, nextQuestionnaire).catch(() => undefined);
      recordPerfMark('profile_network_revalidation');
      recordPerfMark('questionnaire_network_revalidation');
      recordPerfMark('profile_remote_ready');
      recordPerfMark('profile_ready');
      logInfo('auth', 'profile_state_committed', {
        uid,
        questionnaireResolution: nextQuestionnaire ? 'found' : 'not_found',
        profileLoading: false,
        attempts: outcome.attempts,
        durationMs: Date.now() - startedAt,
      });
      return;
    }

    if (superseded) {
      logInfo('auth', 'profile_state_load_superseded', {
        uid,
        source: 'loadUserState',
        outcome: 'error',
        durationMs: Date.now() - startedAt,
      });
    } else {
      dispatchLoad({ type: 'load-failed', uid, generation, error: outcome.error });
      logWarn('auth', 'profile_state_load_failed', {
        uid,
        source: 'loadUserState',
        final: true,
        attempts: outcome.attempts,
        retryable: outcome.retryable,
        durationMs: Date.now() - startedAt,
        error: outcome.error,
      });
    }
    throw outcome.error;
  }, []);

  const clearUserState = useCallback(() => {
    generationRef.current += 1; // cancel any in-flight load
    setCachedPresentation(null);
    dispatchLoad({ type: 'identity-cleared' });
  }, []);

  // Returning from device network settings retries a failed bootstrap. The
  // gate remains closed until the remote read succeeds; a cached projection
  // never resolves `questionnaireResolution`.
  useEffect(() => {
    if (!user || loadState.questionnaireResolution !== 'error') return;
    const uid = user.uid;
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') void loadUserState(uid).catch(() => undefined);
    });
    return () => subscription.remove();
  }, [user, loadState.questionnaireResolution, loadUserState]);

  /**
   * Local-only rollback for an identity Firebase authenticated but AJ Fit
   * never finished provisioning — a failed eligibility check, OR (P1-2,
   * docs/audits/google-auth-registration-connectivity-audit.md) a critical
   * provisioning step (profile existence check, Firestore write) that threw
   * BEFORE the account was actually created. Never hard-deletes the
   * Firebase Auth identity: an incomplete registration has no AJ Fit
   * profile yet and can safely resume provisioning on a later sign-in
   * attempt for the SAME identity (Camada B — `ensureUserProvisioned`/
   * `provisionNewUser` are idempotent against an absent profile). Actual
   * account deletion is owned exclusively by `requestAccountDeletion` +
   * reconciliation — never reintroduced here (a prior version of this
   * rollback did call `deleteUser`; it was deliberately removed — see
   * commit history on this function).
   */
  const rollbackUnprovisionedIdentity = useCallback(async (scope: string) => {
    try {
      await signOutUser();
    } catch (rollbackError) {
      logAuthError(`${scope}:rollback`, rollbackError);
    } finally {
      setUser(null);
      clearUserState();
    }
  }, [clearUserState]);

  // The auth listener never creates documents. The repository may atomically
  // migrate an existing legacy document; account creation stays in the
  // explicit email/social operations below.
  useEffect(() => {
    const unsubscribe = subscribeToAuthState(async (nextUser) => {
      const authSeq = ++authStateSeq.current;
      logInfo('auth', 'auth_state_resolved', {
        uid: nextUser?.uid,
        authenticated: Boolean(nextUser),
      });

      if (!nextUser) {
        setUser(null);
        clearUserState();
        setInitializing(false);
        recordPerfMark('auth_ready');
        return;
      }

      // Every identity-mutating operation (`signUp`/`signIn`/social sign-in/
      // linking) runs inside `identityCoordinator` AND already calls its
      // OWN authoritative `loadUserState` once it has finished whatever this
      // identity needed first (`signUp` specifically: `provisionNewUser`
      // writing the user doc + questionnaire). Firebase fires this listener
      // the instant Auth creates/signs in the user — independently, and
      // typically BEFORE that provisioning finishes. A read at that exact
      // moment is not wrong, it is just PREMATURE: it genuinely finds no
      // questionnaire yet and — correctly, by `profileLoadState.ts`'s own
      // rules — commits `questionnaireResolution: 'not_found'`, which
      // `resolvePremiumGate` (accurately, given what it was told) routes to
      // `'onboardingFunnel'`. That committed-then-corrected state is exactly
      // what produced a real ~2-3s flash of the questionnaire right after
      // signup, before the explicit flow's own load corrected it to
      // `'found'`. Skipping this listener's redundant read while an
      // identity operation owns this uid removes the premature read
      // entirely — `questionnaireResolution` simply stays at whatever it
      // already was (`'unknown'` on a fresh signup, never `'not_found'`)
      // until the owning operation's own load commits the real answer.
      // `resolvePremiumGate` treats anything but `'found'`/`'not_found'` as
      // neutral (renders the loading state, not onboarding), so this is not
      // a timeout/sleep/hidden-loading-spinner workaround — it is simply
      // never performing the read that was wrong to begin with. A cold
      // start with an already-persisted session (the common case this
      // listener exists for) has no identity operation in flight at all —
      // `isRunning()` is `false` — and behaves exactly as before.
      if (identityCoordinator.isRunning()) {
        setInitializing(false);
        return;
      }

      setUser(nextUser);
      recordPerfMark('auth_ready');

      // `loadUserState` marks profileLoading synchronously. Releasing
      // `initializing` immediately after starting it lets SubscriptionContext
      // synchronize the same UID with RevenueCat in parallel with the two
      // Firestore reads. The central gate still waits for both independent
      // states, so unknown subscription/profile data never becomes access.
      const userStatePromise = loadUserState(nextUser.uid);
      setInitializing(false);
      try {
        await userStatePromise;
      } catch (err) {
        if (authSeq !== authStateSeq.current) return;
        // `loadUserState` already committed `questionnaireResolution:
        // 'error'` (or left prior state untouched if superseded) before
        // rethrowing — deliberately NOT calling `clearUserState()` here
        // anymore. That call used to be the exact place a transient read
        // failure got reinterpreted as "no questionnaire": it reset
        // `questionnaire` to `null`, indistinguishable from a confirmed
        // absence. See `src/lib/profileLoadState.ts`'s module doc comment.
        logAuthError('listener:load-profile', err);
      }
    });
    return unsubscribe;
  }, [loadUserState, clearUserState, identityCoordinator]);

  const value = useMemo<AuthCtx>(
    () => ({
      user,
      profile: user && loadState.uid === user.uid ? loadState.profile : null,
      questionnaire: user && loadState.uid === user.uid ? loadState.questionnaire : null,
      cachedPresentation: user && cachedPresentation?.uid === user.uid ? cachedPresentation : null,
      questionnaireResolution: user && loadState.uid === user.uid
        ? loadState.questionnaireResolution : 'unknown',
      linkedProviders: user ? getLinkedProviders(user) : [],
      initializing,
      profileLoading: (user !== null && loadState.uid !== user.uid) || loadState.loading,
      signUp: (email, password, name, answers, legalAccepted, prepared) =>
        identityCoordinator.run('signUp', async () => {
          const myEpoch = bumpAuthEpoch();
          // Timing instrumentation (audit: onboarding→Home lifecycle report,
          // item 9) — never logs questionnaire content, only durations/ids/
          // status, matching the pattern `onboarding_workout_generation_*`
          // already established in AnalyzingScreen.
          const signUpStartedAt = Date.now();
          logInfo('auth', 'auth_attempt_started', { kind: 'signUp' });
          assertNewAccountEligibility({ answers, legalAccepted });
          // Single, authoritative creation flow — runs exactly once per account.
          const nutritionSnapshot = await captureOnboardingNutrition(legalAccepted);
          const healthSnapshot = nutritionSnapshot ?? await readOnboardingDraft(true);
          const newUser = await signUpWithEmail(email, password, name, myEpoch);
          // Tracks whether `provisionNewUser`'s atomic batch actually
          // committed — see `rollbackUnprovisionedIdentity`'s doc comment
          // (P1-2): a failure AFTER this point must never undo a real
          // account; a failure BEFORE it is safe to roll back locally.
          let provisioningConfirmed = false;
          try {
            await bindNutritionSnapshot(newUser.uid, nutritionSnapshot);
            await bindOnboardingHealthSnapshot(newUser.uid, healthSnapshot).catch((error) => logAuthError('onboarding:health-bind', error));
            const provisionStartedAt = Date.now();
            const questionnaireId = await provisionNewUser(newUser, { name, answers, legalAccepted, nutritionSessionId: nutritionSnapshot?.sessionId ?? undefined });
            provisioningConfirmed = true;
            logInfo('auth', 'signup_provision_completed', {
              durationMs: Date.now() - provisionStartedAt,
              found: Boolean(questionnaireId),
            });
            // Phase 3: the Analysis screen already computed (or attempted to
            // compute) the plan pre-auth — `persistPreparedWorkoutProgram`
            // validates it against the questionnaire just written above
            // (fingerprint + engine/template versions) and, when it checks
            // out, persists it directly instead of recomputing; on any
            // mismatch/missing `prepared` it transparently falls back to the
            // full authoritative Firestore-backed computation
            // (`generateAndPersistWorkoutProgram`), same as before Phase 3.
            // `scheduleConfig` is bridged from the same questionnaire's
            // `trainingDays` right after, reusing Phase 1's
            // `ensureScheduleConfigFromQuestionnaire` unchanged — by the time
            // this try block finishes, an established account normally has
            // both `workoutPrograms` AND `scheduleConfig` ready before ever
            // reaching Paywall/Home. A failure in EITHER step is deliberately
            // NON-FATAL to signup — `automatic_reconciliation` (Phase 1)
            // remains the fallback that fills either gap the next time the
            // app opens, exactly like a transient failure always could.
            if (questionnaireId && answers) {
              const persistStartedAt = Date.now();
              let generatedPlanTrainingDays: NonNullable<QuestionnaireAnswers['trainingDays']> = [];
              try {
                const generation = await persistPreparedWorkoutProgram({
                  uid: newUser.uid,
                  questionnaireId,
                  questionnaireVersion: 1,
                  answers,
                  prepared: prepared ?? null,
                  source: 'onboarding',
                });
                logInfo('workout_program', 'onboarding_workout_program_persist_completed', {
                  outcome: generation.status,
                  usedPrepared: Boolean(prepared && prepared.status === 'SUCCESS'),
                  durationMs: Date.now() - persistStartedAt,
                });
                if (generation.status === 'SUCCESS') {
                  generatedPlanTrainingDays = generation.plan.weeklySchedule
                    ?.filter((day) => day.state === 'TRAINING')
                    .map((day) => day.weekday) ?? [];
                }
              } catch (error) {
                logWarn('workout_program', 'onboarding_workout_program_persist_failed', {
                  error,
                  durationMs: Date.now() - persistStartedAt,
                });
              }
              const generatedScheduleMode = answers.scheduleMode ?? 'fixed';
              if (generatedScheduleMode === 'flexible' || generatedPlanTrainingDays.length > 0 || trainingDaysValid(answers)) {
                const scheduleStartedAt = Date.now();
                try {
                  await ensureScheduleConfigFromQuestionnaire(
                    newUser.uid,
                    generatedPlanTrainingDays.length > 0
                      ? generatedPlanTrainingDays
                      : normalizeWeekdays(answers.trainingDays ?? []),
                    deviceTimezone(),
                    generatedScheduleMode,
                  );
                  logInfo('workout_schedule', 'onboarding_schedule_config_completed', {
                    durationMs: Date.now() - scheduleStartedAt,
                  });
                } catch (error) {
                  logWarn('workout_schedule', 'onboarding_schedule_config_failed', {
                    error,
                    durationMs: Date.now() - scheduleStartedAt,
                  });
                }
              }
            }
            if (!isCurrentAuthEpoch(myEpoch)) {
              // A logout or a newer attempt invalidated this one while the
              // account was being provisioned — the account itself is real
              // and stays (provisioningConfirmed), but this operation must
              // not resurrect a session the app already moved past.
              logWarn('auth', 'signup_superseded_after_provisioning', {});
              await signOutUser().catch(() => undefined);
              throw new AuthAttemptSupersededError();
            }
            setUser(newUser);
            await loadUserState(newUser.uid); // authoritative post-write load
          } catch (err) {
            if (err instanceof AuthAttemptSupersededError) throw err;
            if (!provisioningConfirmed) {
              // The account was never actually completed (e.g. a transient
              // Firestore write failure) — safe to roll back locally so a
              // retry with the same email can resume cleanly. Once
              // provisioning is confirmed, a LATER hiccup (e.g. the
              // post-write `loadUserState` above) must never undo a real
              // account — `user` stays set exactly as before this fix.
              await rollbackUnprovisionedIdentity('signup');
            }
            logAuthError('signup:firestore-profile', err);
            throw toAuthError(err);
          }
          logInfo('auth', 'signup_completed', { durationMs: Date.now() - signUpStartedAt });
        }),
      signIn: (email, password) => identityCoordinator.run('signIn', async () => {
        const myEpoch = bumpAuthEpoch();
        logInfo('auth', 'auth_attempt_started', { kind: 'signIn' });
        const healthSnapshot = await readOnboardingDraft();
        const authedUser = await signInWithEmail(email, password, myEpoch);
        await bindOnboardingHealthSnapshot(authedUser.uid, healthSnapshot).catch((error) => logAuthError('onboarding:health-bind', error));
        try {
          setUser(authedUser);
          await loadUserState(authedUser.uid);
        } catch (err) {
          logAuthError('signin:load-profile', err);
          throw toAuthError(err);
        }
      }),
      signInWithProvider: (provider, answers, name, legalAccepted, prepared) =>
        identityCoordinator.run('signInWithProvider', async () => {
          const myEpoch = bumpAuthEpoch();
          logInfo('auth', 'auth_attempt_started', { kind: 'signInWithProvider', provider });
          // The credential sign-in triggers the auth-state listener; provisioning
          // stays here (explicit flow). Firebase's UserCredential tells us
          // whether this provider sign-in created the Auth identity — except
          // for `socialSignIn`'s own network-failure reconciliation path
          // (`socialAuth.ts`'s Camada A), which deliberately reports
          // `isNewUser: false` when it cannot know for certain, so this exact
          // `getUserProfile` check below always runs instead of being skipped.
          const healthSnapshot = await readOnboardingDraft();
          const nutritionSnapshot = answers ? await captureOnboardingNutrition(legalAccepted) : null;
          const socialResult = await socialSignIn(provider, myEpoch, (lateUser) => {
            // The network-failure reconciliation confirmed a session AFTER
            // this call already rejected with a recoverable error (the user
            // may already be looking at an error message, or have retried).
            // Root-cause fix for P1-2: keep AuthContext consistent with the
            // real Firebase session instead of leaving it dangling. Mirrors
            // the auth-state listener's OWN contract (never provisions —
            // Camada B's existing "not_found → onboardingFunnel, completed
            // by the next explicit sign-in" recovery takes it from here).
            if (!isCurrentAuthEpoch(myEpoch)) return;
            logInfo('auth', 'auth_attempt_late_confirmation_applied', { kind: 'signInWithProvider', provider });
            setUser(lateUser);
            loadUserState(lateUser.uid).catch((err) =>
              logAuthError(`${provider}:late-confirmation-load`, err),
            );
          });
          const authedUser = socialResult.user;
          await bindOnboardingHealthSnapshot(authedUser.uid, nutritionSnapshot ?? healthSnapshot).catch((error) => logAuthError('onboarding:health-bind', error));
          // Tracks whether provisioning actually committed — see
          // `rollbackUnprovisionedIdentity`'s doc comment (P1-2).
          let provisioningConfirmed = false;
          try {
            if (!answers) await recoverOnboardingNutritionProvisioning(authedUser);
            const existingProfile = socialResult.isNewUser
              ? null
              : await getUserProfile(authedUser.uid);
            const admission = resolveSocialAccountAdmission({
              isNewUser: socialResult.isNewUser,
              hasProfile: existingProfile !== null,
              answers,
              legalAccepted,
            });
            // An 'existing' admission has nothing left to provision — already
            // as complete as this account will ever be, so a LATER hiccup
            // (e.g. `loadUserState` below) must never roll it back.
            if (admission === 'existing') provisioningConfirmed = true;
            if (admission === 'requires-provisioning') {
              await bindNutritionSnapshot(authedUser.uid, nutritionSnapshot);
              const questionnaireId = await provisionNewUser(authedUser, {
                answers,
                name: name ?? undefined,
                legalAccepted,
                nutritionSessionId: nutritionSnapshot?.sessionId ?? undefined,
              });
              provisioningConfirmed = true;
              // Mirrors `signUp`'s exact Phase 3 bridge above — reuses the
              // Analysis screen's pre-auth `prepared` result instead of
              // always regenerating post-signup. Never fatal to sign-in: a
              // failure here (or a missing/stale `prepared`) falls through
              // to `persistPreparedWorkoutProgram`'s own authoritative
              // fallback, exactly like `signUp`; `automatic_reconciliation`
              // remains the final safety net either way.
              if (questionnaireId && answers) {
                let generatedPlanTrainingDays: NonNullable<QuestionnaireAnswers['trainingDays']> = [];
                try {
                  const generation = await persistPreparedWorkoutProgram({
                    uid: authedUser.uid,
                    questionnaireId,
                    questionnaireVersion: 1,
                    answers,
                    prepared: prepared ?? null,
                    source: 'onboarding',
                  });
                  logInfo('workout_program', 'onboarding_workout_program_persist_completed', {
                    outcome: generation.status,
                    usedPrepared: Boolean(prepared && prepared.status === 'SUCCESS'),
                  });
                  if (generation.status === 'SUCCESS') {
                    generatedPlanTrainingDays = generation.plan.weeklySchedule
                      ?.filter((day) => day.state === 'TRAINING')
                      .map((day) => day.weekday) ?? [];
                  }
                } catch (error) {
                  logWarn('workout_program', 'onboarding_workout_program_persist_failed', { error });
                }
                const generatedScheduleMode = answers.scheduleMode ?? 'fixed';
                if (generatedScheduleMode === 'flexible' || generatedPlanTrainingDays.length > 0 || trainingDaysValid(answers)) {
                  try {
                    await ensureScheduleConfigFromQuestionnaire(
                      authedUser.uid,
                      generatedPlanTrainingDays.length > 0
                        ? generatedPlanTrainingDays
                        : normalizeWeekdays(answers.trainingDays ?? []),
                      deviceTimezone(),
                      generatedScheduleMode,
                    );
                  } catch (error) {
                    logWarn('workout_schedule', 'onboarding_schedule_config_failed', { error });
                  }
                }
              }
            }
            if (!isCurrentAuthEpoch(myEpoch)) {
              logWarn('auth', 'sign_in_superseded_after_provisioning', { provider });
              await signOutUser().catch(() => undefined);
              throw new AuthAttemptSupersededError();
            }
            setUser(authedUser);
            await loadUserState(authedUser.uid);
          } catch (err) {
            if (err instanceof AuthAttemptSupersededError) throw err;
            if (err instanceof RegistrationEligibilityError || !provisioningConfirmed) {
              // Either a failed eligibility check, or a critical
              // provisioning step that never committed — both leave no real
              // account behind, so the local-only rollback is always safe
              // here. Once provisioning is confirmed, a later hiccup must
              // never undo a real account.
              await rollbackUnprovisionedIdentity(`${provider}:registration`);
            }
            logAuthError(`${provider}:firestore-profile`, err);
            throw err instanceof RegistrationEligibilityError ? err : toAuthError(err);
          }
        }),
      completeLinkingWithPassword: (email, password, answers, name, legalAccepted) =>
        identityCoordinator.run('linkWithPassword', async () => {
          const myEpoch = bumpAuthEpoch();
          logInfo('auth', 'auth_attempt_started', { kind: 'linkWithPassword' });
          const linkedUser = await socialLinkPassword(email, password, myEpoch);
          try {
            await ensureUserProvisioned(
              linkedUser,
              { answers, name: name ?? undefined, legalAccepted },
              'existing',
            );
            setUser(linkedUser);
            await loadUserState(linkedUser.uid);
          } catch (err) {
            logAuthError('link:password:firestore-profile', err);
            throw toAuthError(err);
          }
        }),
      completeLinkingWithProvider: (provider, answers, name, legalAccepted) =>
        identityCoordinator.run('linkWithProvider', async () => {
          const myEpoch = bumpAuthEpoch();
          logInfo('auth', 'auth_attempt_started', { kind: 'linkWithProvider', provider });
          const linkedUser = await socialLinkProvider(provider, myEpoch);
          try {
            await ensureUserProvisioned(
              linkedUser,
              { answers, name: name ?? undefined, legalAccepted },
              'existing',
            );
            setUser(linkedUser);
            await loadUserState(linkedUser.uid);
          } catch (err) {
            logAuthError(`link:${provider}:firestore-profile`, err);
            throw toAuthError(err);
          }
        }),
      reset: (email) => resetOperationFlight.run(() => resetPassword(email)),
      // Deliberately NOT `identityCoordinator` — logout must keep working
      // even while an identity-establishing operation is in flight (P1-1).
      // Bumping the epoch here, before `clearUserState()` and any `await`,
      // invalidates any reconciliation or late confirmation that earlier
      // operation might still be waiting on, so it can never resurrect a
      // session after this logout (P1-2).
      logout: () => logoutFlight.run(async () => {
        bumpAuthEpoch();
        const outgoingUid = user?.uid;
        clearUserState();
        await cleanupRestSessionArtifacts();
        await signOutUser();
        // Etapa 10 (auditoria final, B3.3) — the in-memory nutrition caches
        // (`nutritionOwnItemsCache.ts`, favorites in `nutritionFavorites.ts`)
        // are already keyed per-uid, so they never leak one account's data
        // into another's lookup — but on a SHARED device, a signed-out
        // user's lists would otherwise sit in memory until their TTL
        // expires. Wipe both entirely on every logout, regardless of uid.
        clearNutritionOwnItemsCache();
        clearNutritionFavoritesCache();
        // Food-usage index (`foodUsageIndex.ts`, personalization foundation,
        // Etapa 3): a plain logout clears the IN-MEMORY mirror only — unlike
        // the presentation caches above, the persisted, uid-namespaced index
        // itself is deliberately KEPT on disk so the learned frecency survives
        // a logout/login of the SAME account (complementary audit §9 explicitly
        // recommended wiping it on logout; this diverges from that by design —
        // see the implementation report). Never leaks to a different uid: the
        // storage key and the in-memory cache are both keyed by uid, so the
        // next account's reads/writes simply never touch this one's slot.
        if (outgoingUid) clearFoodUsageIndexMemory(outgoingUid);
        // `clearWidgetSnapshot` has no `uid` parameter — unlike the
        // uid-keyed presentation caches above, the Home Screen Widgets
        // snapshot is a single shared native slot, not one cache per uid
        // (see `widgetSnapshotSync.ts`'s module doc). It must run here
        // regardless of `outgoingUid` so a logout from an inconsistent
        // state (e.g. `user` already cleared) still wipes any stale widget
        // data — the critical "never show the previous account's data"
        // requirement.
        await clearWidgetSnapshot().catch(() => undefined);
        if (outgoingUid) {
          await Promise.all([
            removeProfilePresentationCache(outgoingUid),
            removeEvolutionSummaryPresentationCache(outgoingUid),
            removeHomePresentationSnapshot(outgoingUid),
          ]).catch(() => undefined);
        }
      }),
      refreshProfile: async () => {
        if (user) await loadUserState(user.uid);
      },
    }),
    [
      user,
      loadState,
      initializing,
      loadUserState,
      identityCoordinator,
      logoutFlight,
      resetOperationFlight,
      rollbackUnprovisionedIdentity,
      cachedPresentation,
      clearUserState,
    ],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth outside AuthProvider');
  return ctx;
}
