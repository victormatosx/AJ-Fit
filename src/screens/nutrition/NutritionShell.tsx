import { useScreenNavigationPerf } from '../../components/navigation/useNavigationPerf';
import { NU_GENERATION_READY_HOLD_MS } from '../../components/nutrition/nuGenerationMotion';
import { planSnapshotClientEnabled, registerPlanSnapshotOption, type PlanSnapshotOrigin } from '../../services/nutritionDiaryProtocol';
import { randomUUID } from 'expo-crypto';
import { isCatalogLinkedOption } from '../../nutrition/catalog/binding';
import { logCatalogMealOption } from '../../services/nutritionCatalogMeal';
import { NutritionErrorState } from '../../components/nutrition/NutritionStates';
import { readInitialNutritionRequest, subscribeInitialNutritionRequest, runInitialNutritionRequest, resolveInitialNutritionRequestPresentation, type InitialNutritionRequestState } from '../../services/initialNutritionRequest';
import { requestInitialNutritionPlanGeneration } from '../../services/nutritionGeneration';
import { doc, onSnapshot as navSdkOnSnapshot } from 'firebase/firestore';
import { instrumentFirestoreSnapshot } from '../../lib/navigationPerfFirestore';
import { db } from '../../lib/firebase';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, AppState, Keyboard, Modal } from 'react-native';
import { useTranslation } from 'react-i18next';
import type { Timestamp } from 'firebase/firestore';
import { useAuth } from '../../state/AuthContext';
import { subscribeToNutritionRolloutConfig, nutritionFlagEnabled } from '../../nutrition/rollout';
import { resolveNutritionPhysicalContext } from '../../services/nutritionContext';
import { createNutritionProfile, updateNutritionProfile, type NutritionProfileAnswers } from '../../services/nutritionProfile';
import {
  requestNutritionPlanGeneration, subscribeToActiveNutritionGenerationJob, monitorNutritionGenerationJob, generationPlanIsReady,
  type NutritionGenerationJobDoc,
} from '../../services/nutritionGeneration';
import {
  restoreNutritionPlan, subscribeToActiveNutritionPlan, subscribeToNutritionPlans, type NutritionPlanDoc,
} from '../../services/nutritionPlans';
import {
  addDiaryFood, moveDiaryEntry, removeDiaryEntry, subscribeToDiaryDay, subscribeToDiaryWeek, updateDiaryItemQuantity,
  type NutritionDailyLogDoc,
} from '../../services/nutritionDiary';
import {
  addFavoriteMealOption, loadNutritionPreferences, removeFavoriteMealOption,
  toggleFavoriteFoodId, toggleFavoriteRecipeId, type NutritionPreferencesDoc,
} from '../../services/nutritionFavorites';
import { requestNutritionMealAlternative } from '../../services/nutritionMealAlternative';
import { loadNutritionRecipe } from '../../services/nutritionRecipes';
import type {
  NutritionGoal, NutritionLoggedFoodItem, NutritionLoggedFoodSource, NutritionMealOption, NutritionMealSlot,
  NutritionPlanFoodItem, NutritionProfile as NutritionProfileType, NutritionRecipe,
} from '../../types/nutrition';
import { type ProfileDraft } from '../../nutrition/ui/profileSteps';
import { foodPickOriginToDiarySource } from '../../nutrition/ui/diaryModel';
import { mapGenerationRequestError, shouldShowNutritionGeneratingScreen, type GenerationRequestErrorKey } from '../../nutrition/ui/generationStage';
import {
  endOfLocalWeek, todayLocalDate, scheduleLocalMidnightResync, resyncedTodayLocalDate, shiftLocalDate, isFutureLocalDate, startOfLocalWeek,
} from '../../nutrition/ui/localDate';
import {
  buildNutritionWeeklySummary, buildNutritionWeeklyWeightSummary, nextNutritionWeek, previousNutritionWeek,
} from '../../nutrition/weekly';
import { useAssessments } from '../../hooks/useAssessments';
import { usePresentationGate } from '../../hooks/usePresentationGate';
import { resolveTodayDiarySource } from '../../nutrition/ui/homePresentation';
import { isDefinitiveFirestoreError } from '../../lib/firestoreErrorSeverity';
import { cancellableSubscribe } from '../../lib/cancellableSubscribe';
import { NutritionHomeScreen, type NutritionHomeState } from './NutritionHomeScreen';
import { NutritionProfileScreen } from './NutritionProfileScreen';
import { NutritionGeneratingScreen } from './NutritionGeneratingScreen';
import { NutritionPlanScreen } from './NutritionPlanScreen';
import { MealDetailsScreen } from './MealDetailsScreen';
import { MealFeedbackSheet, type MealSwapFeedback } from './MealFeedbackSheet';
import { MealAlternativeResultScreen, type MealAlternativeViewState } from './MealAlternativeResultScreen';
import { NutritionDiaryScreen } from './NutritionDiaryScreen';
import { RegisterMealScreen } from './RegisterMealScreen';
import { NutritionPlanHistoryScreen } from './NutritionPlanHistoryScreen';
import { NutritionLibraryScreen } from './NutritionLibraryScreen';
import { CreateCustomFoodScreen } from './CreateCustomFoodScreen';
import { CreateRecipeScreen } from './CreateRecipeScreen';
import { FoodSearchScreen, type NutritionFoodPick } from './FoodSearchScreen';
import { RecipeQuantityModal } from './RecipeQuantityModal';
import { FoodQuantityModal } from './FoodQuantityModal';
import { NutritionWeeklySummaryScreen } from './NutritionWeeklySummaryScreen';
import { useScreenFocusEffect } from '../../state/ScreenActivity';
import { countBucket, trackNutritionEvent } from '../../nutrition/analytics';
import { buildFoodLogSuggestions, recentFoodLogIds } from '../../nutrition/foodLog/recent';

const onSnapshot = instrumentFirestoreSnapshot('nutrition-shell', 'nutrition', navSdkOnSnapshot);
// Stable reference (not a fresh `[]` literal on every render) so
// `weeklyLogsForConsumers` doesn't spuriously change identity — and
// therefore doesn't spuriously invalidate `useMemo`s keyed on it — every
// single render while a stale/pending week is being collapsed to "no logs".
const EMPTY_WEEKLY_LOGS: NutritionDailyLogDoc[] = [];


type Route =
  | { name: 'home' } | { name: 'profile'; mode: 'create' | 'edit' } | { name: 'generating' } | { name: 'plan' }
  | { name: 'historicalPlan'; plan: NutritionPlanDoc } | { name: 'weekly'; weekStartLocalDate: string };

/**
 * Owns Nutrition's internal routing — mirrors AppShell's `SupportRoute`
 * pattern (a local discriminated-union route plus `PersistentScreen`
 * siblings) instead of a second navigator, per `08_frontend/navigation.md`.
 * Mounted once by AppShell inside `<PersistentScreen active={tab ===
 * 'nutrition'}>`; everything below is local state, not a new router.
 */
export function NutritionShell({ navigationRequest, onOpenProgress }: {
  navigationRequest?: { destination: 'plan' | 'diary' | 'weekly' | 'register'; nonce: number } | null;
  onOpenProgress?: () => void;
} = {}) {
  const { user } = useAuth();
  const uid = user?.uid ?? null;
  const { t } = useTranslation('nutrition');

  const [generationEnabled, setGenerationEnabled] = useState<boolean | null>(null);
  const [profile, setProfile] = useState<NutritionProfileType<Timestamp> | null>(null);
  const [currentWeightKg, setCurrentWeightKg] = useState<number | null>(null);
  const [goal, setGoal] = useState<NutritionGoal | null>(null);
  const [profileLoaded, setProfileLoaded] = useState(false);
  const [baseLoaded, setBaseLoaded] = useState(false);
  const [baseError, setBaseError] = useState(false);
  // Set only when `isDefinitiveFirestoreError` classifies the error as a
  // real access revocation (`permission-denied`/`unauthenticated`), never
  // for a transient failure — see `src/lib/firestoreErrorSeverity.ts` and
  // `docs/audits/visual-integrity-foundation-hardening.md` §1.
  const [baseErrorDefinitive, setBaseErrorDefinitive] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  const [plan, setPlan] = useState<NutritionPlanDoc | null>(null);
  const [planLoaded, setPlanLoaded] = useState(false);

  const [activeJob, setActiveJob] = useState<NutritionGenerationJobDoc | null>(null);
  const [activeJobLoaded, setActiveJobLoaded] = useState(false);
  const [generationId, setGenerationId] = useState<string | null>(null);
  const [job, setJob] = useState<NutritionGenerationJobDoc | null>(null);
  const [generationObservationFailed, setGenerationObservationFailed] = useState(false);
  const generationRequestInFlight = useRef(false);
  // A delayed enrollment snapshot must not show the pre-request copy after
  // this session has already observed generation activity.
  const sawGenerationActivityRef = useRef(false);
  if (activeJob || job || generationId) sawGenerationActivityRef.current = true;

  const [enrollmentLoaded, setEnrollmentLoaded] = useState(false);
  const [initialPending, setInitialPending] = useState(false);
  const [initialRequest, setInitialRequest] = useState<InitialNutritionRequestState | null>(null);
  const [route, setRoute] = useState<Route>({ name: 'home' });
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [requesting, setRequesting] = useState(false);
  const [requestError, setRequestError] = useState<GenerationRequestErrorKey | null>(null);
  const [mealDetailsSlot, setMealDetailsSlot] = useState<NutritionMealSlot | null>(null);
  const [creatingCustomFood, setCreatingCustomFood] = useState(false);
  const [creatingRecipe, setCreatingRecipe] = useState(false);
  /** Set only when "Criar receita"/"Editar" was tapped FROM inside Minha Biblioteca (etapas 5-6) — on close/created, reopens Library instead of just dismissing, same close-then-reopen precedent as `openRegisterMealForOption`. Never set for Home's own "Criar receita" quick access. */
  const recipeCreationReturnsToLibrary = useRef(false);
  /** Etapa 6 — non-null while `CreateRecipeScreen` is editing an EXISTING recipe (opened from Minha Biblioteca's item menu or its delete-blocked list); `null` means a blank "create" form, same shared screen either way. */
  const [editingRecipeForCreateScreen, setEditingRecipeForCreateScreen] = useState<NutritionRecipe<Timestamp> | null>(null);

  // Diary.
  const [diaryVisible, setDiaryVisible] = useState(false);
  const [diaryDate, setDiaryDate] = useState(() => todayLocalDate());
  // `undefined` = not yet resolved for the current (uid, day) identity —
  // distinct from `null` (resolved, no entries logged today). Consumers
  // must never treat `undefined` as "zero consumed" or "no next meal"; see
  // `NutritionHomeScreen`'s `kind: 'plan'` branch.
  const [todayDiary, setTodayDiary] = useState<NutritionDailyLogDoc | null | undefined>(undefined);
  const [todayDiaryLoaded, setTodayDiaryLoaded] = useState(false);
  // Firestore's `onSnapshot` error callback is TERMINAL for that listener
  // (SDK contract: "No further callbacks will occur" — confirmed against
  // this project's installed `firebase/firestore` typings) — so an error
  // can never self-heal; it only ever clears when a brand-new subscription
  // starts (identity change or `todayDiaryRetryKey` bump below).
  const [todayDiaryError, setTodayDiaryError] = useState(false);
  const [todayDiaryRetryKey, setTodayDiaryRetryKey] = useState(0);
  const [diaryDay, setDiaryDay] = useState<NutritionDailyLogDoc | null>(null);
  const [diaryLoaded, setDiaryLoaded] = useState(false);
  const [diaryFoodTarget, setDiaryFoodTarget] = useState<NutritionMealSlot | null>(null);
  const [registeringMealVisible, setRegisteringMealVisible] = useState(false);
  const [registeringMealSlot, setRegisteringMealSlot] = useState<NutritionMealSlot | null>(null);
  const [registeringMealReference, setRegisteringMealReference] = useState<readonly NutritionPlanFoodItem[] | null>(null);
  const [recipeQuantityPick, setRecipeQuantityPick] = useState<NutritionFoodPick | null>(null);
  const [recipeQuantityRecipe, setRecipeQuantityRecipe] = useState<NutritionRecipe<Timestamp> | null>(null);
  /** Fase C8 — mirrors `recipeQuantityPick`'s role, but for a catalog/custom food: resolves grams/serving-unit BEFORE the `addDiaryFood` call, instead of writing immediately on selection. */
  const diaryAddInFlight = useRef(false);
  const [addingDiaryFood, setAddingDiaryFood] = useState(false);
  const [foodQuantityPick, setFoodQuantityPick] = useState<NutritionFoodPick | null>(null);

  // Weekly summary: one bounded Monday-Sunday diary listener and the existing plan/assessment sources.
  const [weeklyLogs, setWeeklyLogs] = useState<NutritionDailyLogDoc[]>([]);
  const [weeklyLoaded, setWeeklyLoaded] = useState(false);
  const [weeklyError, setWeeklyError] = useState(false);
  const [weeklyRetryKey, setWeeklyRetryKey] = useState(0);

  // Register/favorite feedback from MealDetails/alternative.
  const [registeringOptionId, setRegisteringOptionId] = useState<string | null>(null);
  const [favoritingOptionId, setFavoritingOptionId] = useState<string | null>(null);
  const [favoritedOptionIds, setFavoritedOptionIds] = useState<string[]>([]);
  const [registerError, setRegisterError] = useState<string | null>(null);
  const [favoriteError, setFavoriteError] = useState<string | null>(null);

  // Swap/feedback/alternative.
  const [feedbackVisible, setFeedbackVisible] = useState(false);
  const [alternativeVisible, setAlternativeVisible] = useState(false);
  const [alternativeState, setAlternativeState] = useState<MealAlternativeViewState | null>(null);
  const [lastFeedback, setLastFeedback] = useState<MealSwapFeedback | null>(null);

  // History.
  const [historyVisible, setHistoryVisible] = useState(false);
  const [plans, setPlans] = useState<NutritionPlanDoc[]>([]);
  const [plansLoading, setPlansLoading] = useState(false);
  const [restoringPlanId, setRestoringPlanId] = useState<string | null>(null);

  // Three intentionally separate persistence concepts (food ids, recipe
  // ids, snapshot-backed meal-option favorites) presented together under
  // ONE entry point (Minha Biblioteca, etapa 5) — unifying presentation
  // only, never the underlying storage.
  const [libraryVisible, setLibraryVisible] = useState(false);
  const [preferences, setPreferences] = useState<NutritionPreferencesDoc | null>(null);
  const [preferencesLoading, setPreferencesLoading] = useState(false);
  const [favoriteFoodIds, setFavoriteFoodIds] = useState<string[]>([]);
  const [favoriteRecipeIds, setFavoriteRecipeIds] = useState<string[]>([]);
  const favoriteFoodIdsRef = useRef<string[]>([]);
  const favoriteRecipeIdsRef = useRef<string[]>([]);
  const favoriteFoodMutationVersions = useRef<Record<string, number>>({});
  const favoriteRecipeMutationVersions = useRef<Record<string, number>>({});
  const favoriteMutationRevision = useRef(0);
  const favoriteOwnerUidRef = useRef<string | null>(uid);
  favoriteOwnerUidRef.current = uid;
  const [removingFavoriteId, setRemovingFavoriteId] = useState<string | null>(null);
  const [usingFavoriteId, setUsingFavoriteId] = useState<string | null>(null);

  const {
    assessments, loading: assessmentsLoading, error: assessmentsError, refresh: refreshAssessments,
  } = useAssessments(uid);
  const latestAssessmentWeightKg = assessments[0]?.weight ?? null;
  const currentWeekStart = startOfLocalWeek();
  const selectedWeekStart = route.name === 'weekly' ? route.weekStartLocalDate : currentWeekStart;
  const selectedWeekEnd = endOfLocalWeek(selectedWeekStart);

  useEffect(() => {
    if (!uid) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = () => { void readInitialNutritionRequest(uid).then((state) => {
      if (cancelled) return;
      setInitialRequest(state);
      if (timer) clearTimeout(timer);
      if (state.status === 'requesting' && state.nextAt > Date.now()) timer = setTimeout(read, state.nextAt - Date.now() + 1);
    }).catch(() => { if (!cancelled) setInitialRequest({ status: 'failed', attempts: 3, nextAt: 0 }); }); };
    read();
    const stop = subscribeInitialNutritionRequest(read);
    const appState = AppState.addEventListener('change', (state) => { if (state === 'active') read(); });
    return () => { cancelled = true; stop(); if (timer) clearTimeout(timer); appState.remove(); };
  }, [uid]);

  useEffect(() => {
    if (!uid) return;
    setProfileLoaded(false);
    return onSnapshot(doc(db, 'users', uid, 'nutritionProfile', 'current'), (snapshot) => {
      setProfile(snapshot.exists() ? snapshot.data() as NutritionProfileType<Timestamp> : null);
      setProfileLoaded(true);
    }, (error) => {
      setBaseError(true);
      setProfileLoaded(true);
      // Access to the profile was just revoked (not a network blip) —
      // invalidate the retained profile immediately rather than keep
      // showing it under a now-denied identity.
      if (isDefinitiveFirestoreError(error)) { setBaseErrorDefinitive(true); setProfile(null); }
    });
  }, [uid, reloadKey]);

  useEffect(() => {
    if (!uid) return;
    setEnrollmentLoaded(false);
    return onSnapshot(doc(db, 'users', uid, 'onboardingNutritionState', 'current'), (snapshot) => {
      setEnrollmentLoaded(true);
      const value = snapshot.data();
      setInitialPending(Boolean(value && !value.autoGenerationId && !value.autoSkipped));
      const id = value?.latestGenerationId ?? value?.autoGenerationId;
      if (typeof id === 'string') {
        setGenerationId(id);
      }
    }, (error) => {
      setBaseError(true);
      setEnrollmentLoaded(true);
      if (isDefinitiveFirestoreError(error)) setBaseErrorDefinitive(true);
    });
  }, [uid, reloadKey]);

  useEffect(() => {
    if (!navigationRequest) return;
    if (navigationRequest.destination === 'plan') {
      setRoute({ name: 'plan' });
      return;
    }
    if (navigationRequest.destination === 'weekly') {
      setRoute({ name: 'weekly', weekStartLocalDate: startOfLocalWeek() });
      return;
    }
    if (navigationRequest.destination === 'register') {
      // From the Home's "DIETA · HOJE" "+": the same flow as this tab's floating "+".
      setRoute({ name: 'home' });
      setRegisteringMealVisible(true);
      return;
    }
    setDiaryDate(todayLocalDate());
    setDiaryVisible(true);
    setRoute({ name: 'home' });
  }, [navigationRequest]);

  useScreenFocusEffect(useCallback(() => {
    trackNutritionEvent({ name: 'nutrition_opened', properties: { source: 'tab' } });
  }, []));

  useEffect(() => {
    if (!uid) return;
    setGenerationEnabled(null);
    return subscribeToNutritionRolloutConfig((config) => {
      setGenerationEnabled(nutritionFlagEnabled(uid, 'nutritionPlanGenerationEnabled', config));
    });
  }, [uid, reloadKey]);

  useEffect(() => {
    if (!uid) return;
    let cancelled = false;
    // The single reset point for the shared `baseError`/`baseErrorDefinitive`
    // flags (all four error-producing effects below feed them) — a retry
    // (`reloadKey` bump) always runs this effect too, so this is where a
    // previous definitive error actually gets cleared on retry/reload.
    setBaseError(false);
    setBaseErrorDefinitive(false);
    resolveNutritionPhysicalContext(uid)
      .then((physical) => {
        if (cancelled) return;
        setGoal(physical?.goal ?? null);
        setCurrentWeightKg(physical?.weightKg ?? null);
        setBaseLoaded(true);
      })
      .catch((error) => {
        if (cancelled) return;
        setBaseError(true);
        setBaseLoaded(true);
        if (isDefinitiveFirestoreError(error)) setBaseErrorDefinitive(true);
      });
    return () => { cancelled = true; };
  }, [uid, reloadKey, latestAssessmentWeightKg]);

  useEffect(() => {
    if (!uid) {
      setPreferences(null);
      favoriteFoodIdsRef.current = [];
      favoriteRecipeIdsRef.current = [];
      setFavoriteFoodIds([]);
      setFavoriteRecipeIds([]);
      return;
    }
    let cancelled = false;
    const revisionAtStart = favoriteMutationRevision.current;
    setPreferencesLoading(true);
    loadNutritionPreferences(uid)
      .then((loaded) => {
        if (cancelled) return;
        setPreferences(loaded);
        if (favoriteMutationRevision.current !== revisionAtStart) return;
        const foods = loaded?.favoriteFoodIds ?? [];
        const recipes = loaded?.favoriteRecipeIds ?? [];
        favoriteFoodIdsRef.current = foods;
        favoriteRecipeIdsRef.current = recipes;
        setFavoriteFoodIds(foods);
        setFavoriteRecipeIds(recipes);
      })
      .catch(() => { /* Keep the last optimistic/local state; a later open retries. */ })
      .finally(() => { if (!cancelled) setPreferencesLoading(false); });
    return () => { cancelled = true; };
  }, [uid]);

  useEffect(() => {
    if (!uid) return;
    setPlansLoading(true);
    return subscribeToNutritionPlans(
      uid,
      (next) => { setPlans(next); setPlansLoading(false); },
      () => setPlansLoading(false),
    );
  }, [uid, reloadKey]);

  useEffect(() => {
    if (!uid) return;
    setPlanLoaded(false);
    return subscribeToActiveNutritionPlan(uid, (next) => { setPlan(next); setPlanLoaded(true); }, (error) => {
      setBaseError(true);
      setPlanLoaded(true);
      // Access to the plan was just revoked (not a network blip) —
      // invalidate the retained plan immediately rather than keep it
      // displayed under a now-denied identity.
      if (isDefinitiveFirestoreError(error)) { setBaseErrorDefinitive(true); setPlan(null); }
    });
  }, [uid, reloadKey]);

  // Resumes tracking an in-flight generation across navigation/app restarts
  // — backend single-flight guarantees at most one active job per user.
  useEffect(() => {
    if (!uid) return;
    return subscribeToActiveNutritionGenerationJob(uid, (next) => {
      setActiveJob(next);
      setActiveJobLoaded(true);
      if (next) {
        setGenerationId(next.generationId);
        setRoute((current) => (current.name === 'generating' ? current : { name: 'generating' }));
      }
    }, (error) => {
      setBaseError(true);
      setActiveJobLoaded(true);
      if (isDefinitiveFirestoreError(error)) { setBaseErrorDefinitive(true); setActiveJob(null); }
    });
  }, [uid, reloadKey]);

  useEffect(() => {
    if (!uid || !generationId) { setJob(null); return; }
    setJob(null);
    return monitorNutritionGenerationJob(uid, generationId, (next) => {
      setJob(next);
      if (next?.status === 'failed') setRoute({ name: 'generating' });
    }, setGenerationObservationFailed);
  }, [uid, generationId, reloadKey]);

  useEffect(() => {
    if (job?.generationId !== generationId || !generationPlanIsReady(job, plan)) return;
    // Holds the generating screen for one short beat so its completion
    // mascot celebration (`NuGenerationRing`'s `settled` state) has time to play
    // before the route swaps to the ready plan. Keep the hold in sync
    // with the presentation rather than cutting the second jump short.
    const id = setTimeout(() => {
      setGenerationId(null);
      setRoute((current) => current.name === 'generating' ? { name: 'home' } : current);
    }, NU_GENERATION_READY_HOLD_MS);
    return () => clearTimeout(id);
  }, [job, plan, generationId]);

  // Today's diary — drives NutritionHome's real consumption summary.
  // `todayKey` is NOT derived fresh on every render (that would resubscribe
  // every render); it is re-synced two ways, event-driven rather than by
  // polling Firebase or the clock:
  //  1. On an 'active' AppState transition (catches "app was backgrounded
  //     across midnight, or across a timezone change" — `todayLocalDate()`
  //     re-reads the runtime's CURRENT timezone offset, so a travel-induced
  //     timezone change needs no separate detection).
  //  2. A one-shot timer scheduled for the next local midnight, rescheduling
  //     itself after each fire — catches "app stays open continuously
  //     through midnight", which (1) alone cannot, since no AppState event
  //     fires in that case. Neither mechanism is a polling loop: each is a
  //     single pending timer/listener at a time, re-armed only after firing.
  const [todayKey, setTodayKey] = useState(() => todayLocalDate());
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') setTodayKey((previous) => resyncedTodayLocalDate(previous));
    });
    return () => sub.remove();
  }, []);
  useEffect(() => scheduleLocalMidnightResync(() => setTodayKey((previous) => resyncedTodayLocalDate(previous))), []);
  // `todayDiaryOwnerKey` tags which (uid, day) the CURRENT `todayDiary`/
  // `todayDiaryLoaded`/`todayDiaryError` values actually belong to — set
  // ONLY inside the async subscription callbacks below, NEVER during
  // render and never inside the synchronous part of an effect. This is a
  // structural guarantee, not a transient "just changed" detector: an
  // earlier revision used `useIdentityJustChanged` for this, which turned
  // out to be unsound (`docs/audits/visual-integrity-foundation-hardening.md`
  // §2 — Etapa 2.2) — React's render-phase-update mechanism immediately
  // re-invokes a component that calls `setState` during its own render,
  // and by the second (winning) invocation the hook's own internal "seen"
  // state had already caught up, silently undoing the very protection it
  // was meant to provide. `todayDiaryOwnerKey`, by contrast, is compared
  // directly: it is NOT mutated by anything that runs during render, so it
  // reliably still holds the PREVIOUS key on every invocation of the render
  // that follows an identity change — first pass or any React-internal
  // repeat — until the new subscription's callback genuinely fires.
  const [todayDiaryOwnerKey, setTodayDiaryOwnerKey] = useState<string | null>(null);
  const todayDiaryCurrentKey = uid ? `${uid}:${todayKey}` : null;
  const todayDiaryIsCurrent = todayDiaryOwnerKey === todayDiaryCurrentKey;
  useEffect(() => {
    if (!uid) { setTodayDiary(undefined); setTodayDiaryLoaded(false); setTodayDiaryError(false); return; }
    setTodayDiary(undefined);
    setTodayDiaryLoaded(false);
    setTodayDiaryError(false);
    const subscriptionKey = `${uid}:${todayKey}`;
    // `cancellableSubscribe` closes a race the owner-key tag alone cannot
    // — see its own doc comment for the full A -> B -> A explanation
    // (`docs/audits/visual-integrity-foundation-hardening.md` §27, Etapa 3
    // foundation-pendency check #3).
    return cancellableSubscribe<NutritionDailyLogDoc | null>(
      (onDay, onError) => subscribeToDiaryDay(uid, todayKey, onDay, onError),
      (day) => { setTodayDiary(day); setTodayDiaryLoaded(true); setTodayDiaryOwnerKey(subscriptionKey); },
      // No fallback value is written here for a TRANSIENT error —
      // `todayDiaryLoaded` simply never becomes `true` if nothing had
      // resolved before the error, which `resolveTodayDiarySource` below
      // reads as `'error'` (a neutral, recoverable state), never as
      // `'resolved', value: null` (a fabricated "confirmed empty"). If
      // something HAD already resolved, `todayDiaryLoaded` is already
      // `true` and stays `true` — the retained value keeps being shown,
      // exactly as before. A DEFINITIVE error (access revoked) is
      // different: it invalidates whatever was retained immediately,
      // rather than letting a revoked identity's last-known consumption
      // keep being displayed (Etapa 2.3 — same classification already
      // applied to the main profile/plan/enrollment/activeJob gate, now
      // extended to the diary). The owner tag is recorded either way so a
      // definitively-stuck subscription never masquerades as belonging to
      // a later identity.
      (error) => {
        if (isDefinitiveFirestoreError(error)) { setTodayDiary(undefined); setTodayDiaryLoaded(false); }
        setTodayDiaryError(true);
        setTodayDiaryOwnerKey(subscriptionKey);
      },
    );
  }, [uid, todayKey, todayDiaryRetryKey]);
  const todayDiarySource = resolveTodayDiarySource({
    loaded: todayDiaryLoaded, error: todayDiaryError, value: todayDiary, identityJustChanged: !todayDiaryIsCurrent,
  });
  // Safe, collapsed value for consumers with a narrower (non-tri-state)
  // contract — currently only `RegisterMealScreen`'s `day` prop.
  const todayDiaryForConsumers: NutritionDailyLogDoc | null = todayDiarySource.status === 'resolved' ? (todayDiarySource.value as NutritionDailyLogDoc | null) : null;

  // The diary modal's own (possibly past) date. Same structural guarantee
  // as `todayDiaryOwnerKey` above: `diaryDayOwnerKey` is set ONLY inside the
  // subscription callback, never during render, so it reliably still
  // reflects the PREVIOUS (uid, date) on every render that follows a
  // change — including a date change from the modal's own prev/next-day
  // buttons, or the modal being closed and reopened on a different date —
  // until the new subscription genuinely resolves. Without this, reopening
  // the modal on a different date (or paging prev/next) could show the
  // PREVIOUS date's `diaryDay` content labeled under the new date for one
  // render (`docs/audits/visual-integrity-foundation-hardening.md` §2,
  // Etapa 2.2 — same class of gap as `todayDiary`, now closed here too).
  const [diaryDayOwnerKey, setDiaryDayOwnerKey] = useState<string | null>(null);
  // Same tri-state gap `todayDiary` had before Etapa 2.3: without this, a
  // terminal `subscribeToDiaryDay` error left `diaryLoaded` permanently
  // `false` with no distinct signal, so `NutritionDiaryScreen` showed an
  // indefinitely-pulsing skeleton with no recoverable action.
  const [diaryDayError, setDiaryDayError] = useState(false);
  const [diaryDayRetryKey, setDiaryDayRetryKey] = useState(0);
  const diaryDayCurrentKey = uid && diaryVisible ? `${uid}:${diaryDate}` : null;
  const diaryDayIsCurrent = diaryDayOwnerKey === diaryDayCurrentKey;
  useEffect(() => {
    if (!uid || !diaryVisible) return;
    setDiaryLoaded(false);
    setDiaryDayError(false);
    const key = `${uid}:${diaryDate}`;
    // Same `cancellableSubscribe` guard as `todayDiary`'s effect above — the
    // modal's own prev/next-day navigation is the most direct way to
    // produce a same-string-key A -> B -> A sequence fast enough to race
    // Firestore's internal async (un)listen queue.
    return cancellableSubscribe<NutritionDailyLogDoc | null>(
      (onDay, onError) => subscribeToDiaryDay(uid, diaryDate, onDay, onError),
      (day) => { setDiaryDay(day); setDiaryLoaded(true); setDiaryDayError(false); setDiaryDayOwnerKey(key); },
      (error) => {
        if (isDefinitiveFirestoreError(error)) { setDiaryDay(null); setDiaryLoaded(false); }
        setDiaryDayError(true);
        setDiaryDayOwnerKey(key);
      },
    );
  }, [uid, diaryVisible, diaryDate, diaryDayRetryKey]);
  // `NutritionDiaryScreen` already treats `dayLoaded=false` as "show a
  // skeleton, never a fabricated empty/zero day" — gating `dayLoaded` on
  // `diaryDayIsCurrent` reuses that exact same existing behavior for the
  // "stale date" case, with no change to that screen's own rendering logic.
  const diaryDayForConsumers = diaryDayIsCurrent ? diaryDay : null;
  const diaryDayErrorForConsumers = diaryDayIsCurrent && diaryDayError && !diaryLoaded;
  const diaryLoadedForConsumers = diaryLoaded && diaryDayIsCurrent;

  // Etapa 3 — `weeklyLogs`/`weeklyLoaded` had neither an owner-key tag nor a
  // definitive-error classification, unlike `todayDiary`/`diaryDay` above:
  // switching weeks (`onPreviousWeek`/`onNextWeek`) set `weeklyLoaded=false`
  // only inside the EFFECT (post-commit), so the render that immediately
  // follows a week change still had the PREVIOUS week's `weeklyLogs` paired
  // with a stale `weeklyLoaded=true` — fed into `buildNutritionWeeklySummary`
  // with the NEW week's dates, which reads as a fully "empty week" (every
  // day `hasLog:false`) for one render, not "loading." A later TRANSIENT
  // error also unconditionally set `weeklyError=true`, which alone gated
  // `NutritionWeeklySummaryScreen`'s error branch — discarding an already
  // resolved, valid summary instead of retaining it (`docs/audits/
  // visual-integrity-foundation-hardening.md` §27, Etapa 3). Same owner-key
  // + `cancelled` guard + `isDefinitiveFirestoreError` treatment as
  // `todayDiary`/`diaryDay`, applied here for the first time.
  const [weeklyLogsOwnerKey, setWeeklyLogsOwnerKey] = useState<string | null>(null);
  const weeklyLogsCurrentKey = uid ? `${uid}:${selectedWeekStart}` : null;
  const weeklyLogsIsCurrent = weeklyLogsOwnerKey === weeklyLogsCurrentKey;
  useEffect(() => {
    if (!uid) return;
    setWeeklyLoaded(false);
    setWeeklyError(false);
    const key = `${uid}:${selectedWeekStart}`;
    return cancellableSubscribe<NutritionDailyLogDoc[]>(
      (onDays, onError) => subscribeToDiaryWeek(uid, selectedWeekStart, selectedWeekEnd, onDays, onError),
      (days) => { setWeeklyLogs(days); setWeeklyLoaded(true); setWeeklyLogsOwnerKey(key); },
      (error) => {
        if (isDefinitiveFirestoreError(error)) { setWeeklyLogs([]); setWeeklyLoaded(false); }
        setWeeklyError(true);
        setWeeklyLogsOwnerKey(key);
      },
    );
  }, [uid, selectedWeekStart, selectedWeekEnd, weeklyRetryKey]);
  // Collapsed, safe values for every consumer below — pending/stale-week
  // reads as "no logs yet for this week" (the loading skeleton/retained
  // summary covers it), never the previous week's logs mislabeled as the
  // current one's.
  const weeklyLogsForConsumers = weeklyLogsIsCurrent ? weeklyLogs : EMPTY_WEEKLY_LOGS;
  const weeklyLoadedForConsumers = weeklyLoaded && weeklyLogsIsCurrent;
  // A transient error never overrides an already-retained, valid summary —
  // only shown when there is nothing resolved to fall back to (mirrors
  // `resolveTodayDiarySource`'s "loaded wins over error" priority).
  const weeklyErrorForConsumers = weeklyError && weeklyLogsIsCurrent && !weeklyLoadedForConsumers;
  // Etapa 3.1 — closing the SAME gap `todayDiary` had before its own
  // `stale` fix: once `weeklyLoadedForConsumers` is `true`, a LATER
  // transient error can never flip `weeklyErrorForConsumers` back to
  // `true` (by design — that flag exists specifically so a transient error
  // never discards retained content). Without a separate `stale` signal,
  // the retry affordance (`onRetry`, wired to `weeklyRetryKey`) became
  // permanently unreachable the moment the week had loaded once, and the
  // retained week's totals kept being shown as if the listener were still
  // live — with no indication to the user that it had actually died
  // (`docs/audits/visual-integrity-global-adoption.md`, Etapa 3.1).
  const weeklyStaleForConsumers = weeklyError && weeklyLoadedForConsumers;

  const weeklySummary = useMemo(() => buildNutritionWeeklySummary({
    weekStartLocalDate: selectedWeekStart,
    logs: weeklyLogsForConsumers,
    plans: plans.length > 0 ? plans : plan ? [plan] : [],
  }), [plan, plans, selectedWeekStart, weeklyLogsForConsumers]);
  // Reuse the already-subscribed bounded week: personalization adds no
  // diary reads to the per-keystroke catalog hot path.
  const recentFoodIds = useMemo(() => recentFoodLogIds(weeklyLogsForConsumers, 20), [weeklyLogsForConsumers]);
  // Etapa 8 — "priorizar alimentos recentes e frequentemente consumidos
  // quando a busca estiver vazia": same already-subscribed week, zero
  // extra reads (see `buildFoodLogSuggestions`'s doc comment). Etapa 5
  // raised the cap from 12 to 60 — `FoodSearchScreen` now uses this list
  // primarily as a name/nutrition METADATA lookup for the Etapa 3 frecency
  // ranking (which can rank more than 12 distinct foods), not just as the
  // final display list itself (that cap is `INITIAL_SUGGESTIONS_LIMIT`,
  // applied downstream) — still the exact same already-subscribed data,
  // zero additional reads, just a larger slice of it.
  const foodLogSuggestions = useMemo(() => buildFoodLogSuggestions(weeklyLogsForConsumers, 60), [weeklyLogsForConsumers]);

  const weeklyWeight = useMemo(() => buildNutritionWeeklyWeightSummary({
    weekEndLocalDate: selectedWeekEnd,
    assessments,
    targetWeightKg: profile?.targetWeightKg,
  }), [assessments, profile?.targetWeightKg, selectedWeekEnd]);

  useEffect(() => {
    if (route.name === 'profile') {
      trackNutritionEvent({ name: 'nutrition_profile_started', properties: { mode: route.mode } });
    } else if (route.name === 'plan' || route.name === 'historicalPlan') {
      trackNutritionEvent({ name: 'nutrition_plan_viewed', properties: {
        source: route.name === 'plan' ? 'home' : 'history',
      } });
    } else if (route.name === 'weekly') {
      trackNutritionEvent({ name: 'nutrition_weekly_summary_viewed', properties: {
        source: 'home', loggedDaysBucket: countBucket(weeklySummary.recordedDays),
        hasWeightTrend: weeklyWeight.trendDirection !== 'insufficient',
      } });
    }
  }, [route.name]);

  const handleRequestGeneration = useCallback(async (): Promise<boolean> => {
    if (generationRequestInFlight.current) return false;
    generationRequestInFlight.current = true;
    setRequesting(true);
    setRequestError(null);
    try {
      trackNutritionEvent({ name: 'nutrition_generation_requested', properties: { source: 'home' } });
      const { generationId: id } = await requestNutritionPlanGeneration();
      setGenerationId(id);
      setRoute({ name: 'generating' });
      return true;
    } catch (error) {
      setRequestError(mapGenerationRequestError(error));
      setRoute({ name: 'home' });
      return false;
    } finally {
      generationRequestInFlight.current = false;
      setRequesting(false);
    }
  }, []);

  const handleSubmitProfile = useCallback(async (draft: ProfileDraft) => {
    if (!uid) return;
    setSaving(true);
    setSaveError(null);
    const isFirstCreation = !profile;
    try {
      const answers = draft as NutritionProfileAnswers;
      if (profile) await updateNutritionProfile(uid, answers);
      else await createNutritionProfile(uid, answers);
      trackNutritionEvent({ name: 'nutrition_profile_completed', properties: {
        mode: profile ? 'edit' : 'create', mealSlotCountBucket: countBucket(draft.mealSlots?.length ?? 0),
      } });
      setReloadKey((key) => key + 1);
      if (isFirstCreation) {
        // `handleRequestGeneration` never throws — it catches its own
        // errors into `requestError` state and returns false. Without
        // checking that return value, a failed request left `route`
        // stuck at 'profile' (the only successful path's `setRoute` is
        // inside `handleRequestGeneration` itself), so `requestError` —
        // only rendered in the 'home' branch below — never became
        // visible: the button just went back to normal with no feedback.
        const started = await handleRequestGeneration();
        if (!started) setRoute({ name: 'home' });
      } else setRoute({ name: 'home' });
    } catch {
      setSaveError('saveFailed');
    } finally {
      setSaving(false);
    }
  }, [uid, profile, handleRequestGeneration]);

  // --- Diary actions -------------------------------------------------------
  // Home meal rows only open the Diary. The per-meal "Adicionar alimento"
  // action opens search inside that same native Modal, retaining the selected date.
  const openDiary = (_slot?: NutritionMealSlot) => {
    setDiaryDate(todayLocalDate());
    setDiaryVisible(true);
    trackNutritionEvent({ name: 'nutrition_diary_day_viewed', properties: { source: 'home' } });
  };

  // The Diary owns the native Modal; search and quantity render as plain panels inside it.
  const openDiaryFoodSearch = (slot: NutritionMealSlot) => {
    setDiaryFoodTarget(slot);
  };
  const closeDiaryFoodSearch = () => {
    Keyboard.dismiss();
    setDiaryFoodTarget(null);
    setRecipeQuantityPick(null);
    setRecipeQuantityRecipe(null);
    setFoodQuantityPick(null);
  };

  // --- Register Meal (single-screen manual logging, always "today") -------
  // Every call below is the SAME `addDiaryFood`/`updateDiaryEntryGrams`/
  // `removeDiaryEntry` the per-slot Diary "+" already uses — no second
  // diary-write path. `addDiaryFood` -> `replaceMealItemsOnMeal` always
  // defaults `followedRecommendedOptionId` to `null` for a manual add, so
  // `recommendedPlan != actualIntake` holds with no extra logic here.
  // `RegisterMealScreen` holds no client-side copy of the meal's items —
  // it reads straight from `todayDiary` (already a live subscription), so
  // every write below reflects back into the open screen automatically.
  const handleRegisterMealAdd = useCallback(async (
    slot: NutritionMealSlot, source: NutritionLoggedFoodSource, foodId: string, grams: number, loggedUnit?: string | null,
  ) => {
    if (!uid) return;
    await addDiaryFood(uid, todayLocalDate(), slot, source, foodId, grams, loggedUnit);
    trackNutritionEvent({ name: 'nutrition_diary_item_added', properties: { mealSlot: slot, operation: source } });
  }, [uid]);
  const handleRegisterMealEditGrams = useCallback(async (slot: NutritionMealSlot, item: NutritionLoggedFoodItem, grams: number) => {
    if (!uid) return;
    await updateDiaryItemQuantity(uid, todayLocalDate(), slot, item, grams);
  }, [uid]);
  const handleRegisterMealRemove = useCallback(async (slot: NutritionMealSlot, itemId: string) => {
    if (!uid) return;
    await removeDiaryEntry(uid, todayLocalDate(), slot, itemId);
  }, [uid]);

  /**
   * Diet-quality-v3: a recommended option is never persisted as-is into the
   * diary (it has no catalog identity). "Registrar esta opção" instead opens
   * `RegisterMealScreen` with the slot pre-selected and the option's items
   * shown read-only for reference — the user searches/adds the real foods
   * they ate from the catalog.
   *
   * Regression: this is reachable while `MealDetailsScreen` (own `pageSheet`
   * Modal) is still open — the "Registrar esta opção" button lives inside
   * it, and so does the "Registrar" CTA on its `MealAlternativeResultScreen`
   * overlay. Without closing it first, `RegisterMealScreen`'s own Modal
   * opened STACKED on top of MealDetailsScreen's — two independent native
   * `<Modal>`s visible at once, the same class of bug already fixed for
   * `MealDetailsScreen` + `MealFeedbackSheet`: dismissing the inner one
   * (RegisterMealScreen's back/X) corrupted the outer one's native
   * presentation/touch chain ("Registrado..." shows, then back-arrow
   * freezes the screen, then switching tabs pops RegisterMealScreen back
   * open on its own). Closing the meal-details state here first — mirroring
   * what `NutritionFavoritesScreen`'s `onUse` already did — guarantees at
   * most one of those two Modals is ever visible.
   */
  const catalogRegistrationIds = useRef(new Map<string, string>());
  const openRegisterMealForOption = useCallback((slot: NutritionMealSlot, option: NutritionMealOption, origin?: PlanSnapshotOrigin) => {
    if (planSnapshotClientEnabled(uid)) {
      if (!uid || !origin) { setRegisterError(t('mealDetails.registerError')); return; }
      setRegisteringOptionId(option.id); setRegisterError(null);
      void registerPlanSnapshotOption(uid, origin, option.id, slot)
        .then(result => { Alert.alert(t(result.replayed ? 'diary.optionAlreadyRecorded' : 'mealDetails.registered')); })
        .catch(() => { setRegisterError(t('diary.operationFailed')); Alert.alert(t('diary.operationFailed')); })
        .finally(() => setRegisteringOptionId(null));
      return;
    }
    if (option.foods.some(food => food.catalogBinding)) {
      if (!origin || !isCatalogLinkedOption(option.foods)) { setRegisterError(t('mealDetails.registerError')); return; }
      const key = `${uid ?? ''}:${todayLocalDate()}:${origin.origin}:${origin.documentId}:${option.id}:${slot}`;
      const requestId = catalogRegistrationIds.current.get(key) ?? randomUUID();
      catalogRegistrationIds.current.set(key, requestId);
      setRegisteringOptionId(option.id); setRegisterError(null);
      void logCatalogMealOption(origin, option.id, slot, requestId)
        .then(() => {
          if (catalogRegistrationIds.current.get(key) === requestId) catalogRegistrationIds.current.delete(key);
          Alert.alert(t('mealDetails.registered'));
        })
        .catch((error: unknown) => {
          const reason = error instanceof Error ? error.message : '';
          const message = t(reason.includes('DIARY_CATALOG_CHANGED') ? 'mealDetails.catalogChanged' : 'mealDetails.registerError');
          setRegisterError(message); Alert.alert(message);
        })
        .finally(() => setRegisteringOptionId(null));
      return;
    }
    setMealDetailsSlot(null);
    setFeedbackVisible(false);
    setAlternativeVisible(false);
    setAlternativeState(null);
    setRegisteringMealSlot(slot);
    setRegisteringMealReference(option.foods);
    setRegisteringMealVisible(true);
  }, [uid, t]);

  const handleRegisterOption = useCallback((option: NutritionMealOption) => {
    if (!plan) return;
    const slot = plan.meals.find((meal) => meal.options.some((item) => item.id === option.id))?.slot;
    if (!slot) return;
    openRegisterMealForOption(slot, option, { origin: 'plan', documentId: plan.planId });
  }, [plan, openRegisterMealForOption]);

  const handleFavoriteOption = useCallback((option: NutritionMealOption, slot: NutritionMealSlot, source: 'plan' | 'alternative', refId: string) => {
    if (!uid) return;
    setFavoritingOptionId(option.id);
    setFavoriteError(null);
    addFavoriteMealOption(uid, {
      source, ...(source === 'plan' ? { planId: refId } : { alternativeId: refId }),
      slot, foods: option.foods, totals: option.totals,
    }, option.id)
      .then(() => {
        setFavoritedOptionIds((prev) => [...prev, option.id]);
        trackNutritionEvent({ name: 'nutrition_favorite_added', properties: { mealSlot: slot, source } });
      })
      .catch(() => setFavoriteError(t('mealDetails.favoriteError')))
      .finally(() => setFavoritingOptionId(null));
  }, [uid, t]);

  // --- Swap / feedback / alternative ---------------------------------------
  const alternativeIdRef = useRef<string | null>(null);
  const handleRequestAlternative = useCallback((feedback?: MealSwapFeedback) => {
    if (!uid || !plan || !mealDetailsSlot) return;
    setLastFeedback(feedback ?? null);
    setAlternativeVisible(true);
    setAlternativeState({ kind: 'loading' });
    trackNutritionEvent({ name: 'nutrition_meal_alternative_requested', properties: {
      mealSlot: mealDetailsSlot, reasonCategory: feedback?.reason ?? 'none',
    } });
    requestNutritionMealAlternative({ planId: plan.planId, slot: mealDetailsSlot, feedback })
      .then((result) => {
        alternativeIdRef.current = result.alternativeId;
        setAlternativeState({ kind: 'result', options: result.options as NutritionMealOption[],
          recommendedOptionId: result.recommendedOptionId });
      })
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : '';
        setAlternativeState({ kind: 'error', retryable: message !== 'MEAL_ALTERNATIVE_COOLDOWN', copyKey: message === 'MEAL_ALTERNATIVE_COOLDOWN' ? 'cooldown' : 'error' });
      });
  }, [uid, plan, mealDetailsSlot]);

  // --- Favorites / history loaders -----------------------------------------
  const handleToggleFavoriteFood = useCallback((foodId: string) => {
    if (!uid) return;
    const previous = favoriteFoodIdsRef.current;
    const wasFavorite = previous.includes(foodId);
    const next = wasFavorite ? previous.filter((id) => id !== foodId) : [...previous, foodId];
    const version = (favoriteFoodMutationVersions.current[foodId] ?? 0) + 1;
    favoriteFoodMutationVersions.current[foodId] = version;
    favoriteMutationRevision.current += 1;
    favoriteFoodIdsRef.current = next;
    setFavoriteFoodIds(next);
    void toggleFavoriteFoodId(uid, foodId).catch(() => {
      if (favoriteOwnerUidRef.current !== uid || favoriteFoodMutationVersions.current[foodId] !== version) return;
      const current = favoriteFoodIdsRef.current;
      const rolledBack = wasFavorite
        ? (current.includes(foodId) ? current : [...current, foodId])
        : current.filter((id) => id !== foodId);
      favoriteFoodIdsRef.current = rolledBack;
      setFavoriteFoodIds(rolledBack);
      Alert.alert(t('favoriteItems.updateErrorTitle'), t('favoriteItems.updateErrorBody'));
    });
  }, [uid, t]);

  const handleToggleFavoriteRecipe = useCallback((recipeId: string) => {
    if (!uid) return;
    const previous = favoriteRecipeIdsRef.current;
    const wasFavorite = previous.includes(recipeId);
    const next = wasFavorite ? previous.filter((id) => id !== recipeId) : [...previous, recipeId];
    const version = (favoriteRecipeMutationVersions.current[recipeId] ?? 0) + 1;
    favoriteRecipeMutationVersions.current[recipeId] = version;
    favoriteMutationRevision.current += 1;
    favoriteRecipeIdsRef.current = next;
    setFavoriteRecipeIds(next);
    void toggleFavoriteRecipeId(uid, recipeId).catch(() => {
      if (favoriteOwnerUidRef.current !== uid || favoriteRecipeMutationVersions.current[recipeId] !== version) return;
      const current = favoriteRecipeIdsRef.current;
      const rolledBack = wasFavorite
        ? (current.includes(recipeId) ? current : [...current, recipeId])
        : current.filter((id) => id !== recipeId);
      favoriteRecipeIdsRef.current = rolledBack;
      setFavoriteRecipeIds(rolledBack);
      Alert.alert(t('favoriteItems.updateErrorTitle'), t('favoriteItems.updateErrorBody'));
    });
  }, [uid, t]);

  /**
   * Etapa 6 — a food/recipe deletion from Minha Biblioteca already
   * atomically removed the id from `favoriteFoodIds`/`favoriteRecipeIds`
   * server-side (`deleteCustomFood`/`deleteNutritionRecipe`'s own
   * transactions). These only mirror that into THIS component's local
   * optimistic state (same arrays `handleToggleFavoriteFood`/
   * `handleToggleFavoriteRecipe` already own) — no Firestore write here,
   * purely local bookkeeping so the id never lingers as a ghost favorite
   * until the next full reload.
   */
  const handleFavoriteFoodIdRemoved = useCallback((foodId: string) => {
    const next = favoriteFoodIdsRef.current.filter((id) => id !== foodId);
    favoriteFoodIdsRef.current = next;
    setFavoriteFoodIds(next);
  }, []);
  const handleFavoriteRecipeIdRemoved = useCallback((recipeId: string) => {
    const next = favoriteRecipeIdsRef.current.filter((id) => id !== recipeId);
    favoriteRecipeIdsRef.current = next;
    setFavoriteRecipeIds(next);
  }, []);

  /**
   * Opens Minha Biblioteca (etapa 5) — replaces the old separate
   * "Meus favoritos"/"Refeições salvas" entry points with one. Still
   * refreshes `preferences` on every open, same freshness guarantee the
   * old `openMealFavorites` gave the Refeições tab's meal-option
   * favorites; the Alimentos/Receitas tabs resolve `favoriteFoodIds`/
   * `favoriteRecipeIds` reactively inside the screen itself, same as the
   * old `NutritionFoodFavoritesScreen` already did.
   */
  const openLibrary = () => {
    setLibraryVisible(true);
    if (!uid) return;
    setPreferencesLoading(true);
    loadNutritionPreferences(uid)
      .then(setPreferences)
      .catch(() => setPreferences(null))
      .finally(() => setPreferencesLoading(false));
  };
  const openHistory = () => {
    setHistoryVisible(true);
  };

  // Etapa 2.2: the "previous identity's data visible for one render under
  // the new uid" window (`docs/audits/visual-integrity-foundation-hardening.md`
  // §2/§6) is now closed structurally — `AppShell.tsx` keys `NutritionShell`
  // on `uid` (`key={uid ?? 'signed-out'}`), so an account switch fully
  // unmounts/remounts this component; every `xLoaded` flag and data value
  // starts at its true initial value for the new identity, with no stale
  // value left over to leak. An earlier revision tried to solve this
  // in-place with a `useIdentityJustChanged` hook — removed after
  // confirming it was unsound: React immediately re-invokes a component
  // that calls `setState` during its own render, and by that second
  // (winning) invocation the hook's own "seen" state had already caught up,
  // silently cancelling the very protection it was meant to provide. A full
  // remount has no such subtlety to reason about — React's mount/unmount
  // contract is unconditional.
  const initialSourcesReady = Boolean(uid && baseLoaded && profileLoaded && enrollmentLoaded && activeJobLoaded && generationEnabled != null);
  // Keep this screen's existing data/empty state during background revalidation.
  // The latch is identity-scoped, not a new cache; source snapshots still win.
  // `todayDiary` is intentionally NOT one of these sources — it is a
  // secondary source for THIS gate (whether the whole Nutrition tab can
  // leave its full-screen loading/error state), and must not block the
  // entire tab the way a required source does; its own pending/resolved
  // distinction is handled locally by `NutritionHomeScreen` instead (see
  // `homeState` below and `docs/23_navegacao_e_lifecycle.md` §18).
  const canRetainPresentation = initialSourcesReady && !baseError && (!profile || planLoaded);
  const { hasUsablePresentation: retainedPresentation } = usePresentationGate({ uid }, canRetainPresentation);
  // A DEFINITIVE error (access revoked — classified by Firestore's own
  // `.code`, never by "any error at all", see `isDefinitiveFirestoreError`)
  // bypasses retention entirely, even if the presentation had already
  // latched usable — closes the gap confirmed in Etapa 2.1 (`docs/audits/
  // visual-integrity-foundation-hardening.md` §3): a permission revocation
  // for the SAME still-signed-in uid now invalidates immediately instead of
  // being silently retained-over like a transient revalidation blip. A
  // transient error (network blip, momentary unavailability) does NOT
  // bypass retention — the screen keeps showing the last-good
  // `profile`/`plan` while it resolves, exactly as before.
  const hasUsablePresentation = retainedPresentation && !baseErrorDefinitive;
  useScreenNavigationPerf('nutrition', hasUsablePresentation ? 'ready' : baseError ? 'error' : 'loading');

  if (!uid || (!hasUsablePresentation && !initialSourcesReady)) {
    return <NutritionHomeScreen state={{ kind: 'loading' }} onCreateCustomFood={() => {}} onCreateRecipe={() => {}} />;
  }

  if (baseError && !hasUsablePresentation) {
    return (
      <NutritionHomeScreen
        state={{ kind: 'error', onRetry: () => { setBaseLoaded(false); setReloadKey((key) => key + 1); } }}
        onCreateCustomFood={() => {}} onCreateRecipe={() => {}}
      />
    );
  }


  // Every route branch below renders only the route-specific screen as
  // `routeContent` — it never `return`s directly. All overlay modals
  // (meal details/feedback/alternative, register meal, diary, food
  // search, recipe quantity, create food/recipe, history, favorites) are
  // assembled once, further down, and rendered as siblings of
  // `routeContent` on every route. Routing used to `return` a
  // route-specific tree straight away, which unmounted whichever modals
  // live outside that branch's JSX without ever calling their `onClose`
  // — the modal's own `visible` flag in this component's state stayed
  // `true`, so the moment the user navigated back to a branch that does
  // render that modal, React Native's `Modal` mounted already-open,
  // popping up a screen the user never tapped to open (reported as the
  // feedback sheet or "Registrar alimento" appearing unprompted after the
  // app felt "stuck").
  let routeContent: React.ReactNode;

  if (route.name === 'profile') {
    routeContent = (
      <NutritionProfileScreen
        profile={profile}
        currentWeightKg={currentWeightKg}
        inheritedGoal={goal ?? 'health'}
        mode={route.mode}
        onCancel={() => setRoute({ name: 'home' })}
        saving={saving}
        saveError={saveError}
        onSubmit={handleSubmitProfile}
        favoriteFoodIds={favoriteFoodIds}
        onToggleFavoriteFood={handleToggleFavoriteFood}
      />
    );
  } else if (initialPending && !plan && !generationId && !activeJob && !sawGenerationActivityRef.current) {
    const pending = resolveInitialNutritionRequestPresentation(initialRequest, generationEnabled === true, Boolean(profile));
    const disabled = pending.kind === 'disabled';
    const failed = pending.kind === 'failed';
    routeContent = <NutritionErrorState
      title={t(disabled ? 'onboarding.automaticDisabledTitle' : failed ? 'onboarding.requestFailedTitle' : 'onboarding.waitingTitle')}
      body={t(disabled ? 'onboarding.automaticDisabledBody' : failed ? 'onboarding.requestFailedBody' : 'onboarding.waitingBody')}
      retryLabel={pending.canRetry ? t('onboarding.retry') : undefined}
      onRetry={pending.canRetry ? () => {
        if (disabled) void handleRequestGeneration();
        else void runInitialNutritionRequest(uid, requestInitialNutritionPlanGeneration, true);
      } : undefined}
    />;
  } else if (shouldShowNutritionGeneratingScreen({ routeIsGenerating: route.name === 'generating', generationId, activeJob, plan })) {
    routeContent = (
      <NutritionGeneratingScreen
        job={job ?? activeJob}
        observationFailed={generationObservationFailed}
        retrying={requesting}
        onRetry={() => {
          if (generationObservationFailed) setReloadKey((key) => key + 1);
          else void handleRequestGeneration();
        }}
        onBack={() => setRoute({ name: 'home' })}
      />
    );
  } else if (route.name === 'historicalPlan') {
    routeContent = (
      <NutritionPlanScreen
        plan={route.plan} historical onOpenMeal={() => {}}
        onBack={() => { setRoute({ name: 'home' }); setHistoryVisible(true); }}
      />
    );
  } else if (route.name === 'weekly') {
    routeContent = (
      <NutritionWeeklySummaryScreen
        summary={weeklySummary}
        weight={weeklyWeight}
        loading={!weeklyLoadedForConsumers || plansLoading}
        weightLoading={assessmentsLoading}
        error={weeklyErrorForConsumers}
        stale={weeklyStaleForConsumers}
        canGoNext={nextNutritionWeek(selectedWeekStart) <= currentWeekStart}
        onBack={() => setRoute({ name: 'home' })}
        onPreviousWeek={() => setRoute({ name: 'weekly', weekStartLocalDate: previousNutritionWeek(selectedWeekStart) })}
        onNextWeek={() => setRoute({ name: 'weekly', weekStartLocalDate: nextNutritionWeek(selectedWeekStart) })}
        onRetry={() => {
          setWeeklyRetryKey((key) => key + 1);
          if (assessmentsError) void refreshAssessments();
        }}
        onOpenProgress={() => {
          setRoute({ name: 'home' });
          onOpenProgress?.();
        }}
      />
    );
  }

  const currentMeal = plan?.meals.find((meal) => meal.slot === mealDetailsSlot) ?? null;

  // Both overlays below render as plain absolutely-positioned views (no
  // `<Modal>` of their own) inside MealDetailsScreen's single `overlay`
  // slot — see the comment on that prop for why stacking independent
  // native Modals here caused the "frozen screen, sheet reopens on tab
  // switch" bug.
  const mealDetailsAndModals = plan ? (
    <MealDetailsScreen
      meal={currentMeal}
      registeringOptionId={registeringOptionId}
      favoritingOptionId={favoritingOptionId}
      favoritedOptionIds={favoritedOptionIds}
      registerError={registerError}
      favoriteError={favoriteError}
      onClose={() => setMealDetailsSlot(null)}
      onRegister={handleRegisterOption}
      onFavorite={(option) => { if (mealDetailsSlot) handleFavoriteOption(option, mealDetailsSlot, 'plan', plan.planId); }}
      onSwap={() => setFeedbackVisible(true)}
      overlay={(
        <>
          <MealFeedbackSheet
            visible={feedbackVisible}
            currentOption={currentMeal ? currentMeal.options.find((option) => option.id === currentMeal.recommendedOptionId) ?? null : null}
            onClose={() => setFeedbackVisible(false)}
            onSubmit={(feedback) => { setFeedbackVisible(false); handleRequestAlternative(feedback); }}
          />
          <MealAlternativeResultScreen
            visible={alternativeVisible}
            state={alternativeState}
            registeringOptionId={registeringOptionId}
            favoritingOptionId={favoritingOptionId}
            favoritedOptionIds={favoritedOptionIds}
            onClose={() => { setAlternativeVisible(false); setAlternativeState(null); }}
            onRetry={() => handleRequestAlternative(lastFeedback ?? undefined)}
            onRegister={(option) => {
              if (!mealDetailsSlot) return;
              if (alternativeIdRef.current) openRegisterMealForOption(mealDetailsSlot, option, { origin: 'alternative', documentId: alternativeIdRef.current });
            }}
            onFavorite={(option) => {
              if (!mealDetailsSlot) return;
              handleFavoriteOption(option, mealDetailsSlot, 'alternative', alternativeIdRef.current ?? '');
            }}
          />
        </>
      )}
    />
  ) : null;

  if (route.name === 'plan' && plan) {
    routeContent = (
      <NutritionPlanScreen plan={plan} onOpenMeal={setMealDetailsSlot} onBack={() => setRoute({ name: 'home' })} />
    );
  }

  const homeState: NutritionHomeState = requestError
    ? { kind: 'requestError', copyKey: requestError, onRetry: () => { void handleRequestGeneration(); }, onBack: () => setRequestError(null) }
    : !profile
      ? { kind: 'noProfile', onCreateProfile: () => setRoute({ name: 'profile', mode: 'create' }) }
      : !plan
        ? (!planLoaded && !hasUsablePresentation
          ? { kind: 'loading' }
          : {
            kind: 'noPlan',
            onCreatePlan: generationEnabled ? () => { void handleRequestGeneration(); } : () => {},
            onEditProfile: () => setRoute({ name: 'profile', mode: 'edit' }),
          })
        : {
          kind: 'plan', plan, todayDiary: todayDiarySource,
          onRetryTodayDiary: () => setTodayDiaryRetryKey((key) => key + 1),
          weeklySummary, weeklyWeight, weeklyLoading: !weeklyLoadedForConsumers || plansLoading || assessmentsLoading,
          onOpenMeal: setMealDetailsSlot, onOpenFullPlan: () => setRoute({ name: 'plan' }),
          onOpenDiarySlot: (slot) => openDiary(slot), onOpenDiary: () => openDiary(), onOpenHistory: openHistory,
          onOpenLibrary: openLibrary,
          onOpenWeekly: () => setRoute({ name: 'weekly', weekStartLocalDate: currentWeekStart }),
          onRegisterMeal: () => setRegisteringMealVisible(true),
        };

  // Falls through here for `route.name === 'home'` and for `'plan'`
  // without a loaded `plan` yet (same as the pre-refactor behavior,
  // which rendered the home screen in both cases).
  if (routeContent === undefined) {
    routeContent = (
      <NutritionHomeScreen
        state={homeState}
        onCreateCustomFood={() => setCreatingCustomFood(true)}
        onCreateRecipe={() => setCreatingRecipe(true)}
      />
    );
  }

  return (
    <>
      {routeContent}
      {mealDetailsAndModals}
      <Modal
        visible={creatingCustomFood}
        animationType="slide"
        onRequestClose={() => setCreatingCustomFood(false)}
        presentationStyle="pageSheet"
      >
        <CreateCustomFoodScreen
          // `visible` stays hardcoded so the form's content doesn't blank
          // out mid slide-close-animation (this component's own `<Modal>`
          // above handles that transition); `open` carries the REAL
          // open/closed state so the back-button/swipe dismissal path
          // (`onRequestClose` above) resets the form, not only the X
          // button inside — see `open`'s own doc comment.
          visible open={creatingCustomFood}
          onClose={() => setCreatingCustomFood(false)} onCreated={() => setCreatingCustomFood(false)}
        />
      </Modal>
      <CreateRecipeScreen
        visible={creatingRecipe}
        editingRecipe={editingRecipeForCreateScreen}
        onClose={() => {
          setCreatingRecipe(false);
          setEditingRecipeForCreateScreen(null);
          if (recipeCreationReturnsToLibrary.current) { recipeCreationReturnsToLibrary.current = false; setLibraryVisible(true); }
        }}
        onCreated={() => {
          setCreatingRecipe(false);
          setEditingRecipeForCreateScreen(null);
          if (recipeCreationReturnsToLibrary.current) { recipeCreationReturnsToLibrary.current = false; setLibraryVisible(true); }
        }}
        favoriteFoodIds={favoriteFoodIds}
        recentFoodIds={recentFoodIds}
        onToggleFavoriteFood={handleToggleFavoriteFood}
      />

      <NutritionDiaryScreen
        visible={diaryVisible}
        localDate={diaryDate}
        day={diaryDayForConsumers}
        dayLoaded={diaryLoadedForConsumers}
        dayError={diaryDayErrorForConsumers}
        onRetryDay={() => setDiaryDayRetryKey((key) => key + 1)}
        goals={plan ? {
          kcal: plan.engineSnapshot.output.energy.targetKcal, proteinG: plan.engineSnapshot.output.macros.proteinG,
          carbsG: plan.engineSnapshot.output.macros.carbsG, fatG: plan.engineSnapshot.output.macros.fatG,
          fiberG: plan.engineSnapshot.output.macros.fiberG,
        } : null}
        mealSlots={profile?.mealSlots ?? []}
        onClose={() => setDiaryVisible(false)}
        onPrevDay={() => setDiaryDate((date) => shiftLocalDate(date, -1))}
        onNextDay={() => setDiaryDate((date) => (isFutureLocalDate(shiftLocalDate(date, 1)) ? date : shiftLocalDate(date, 1)))}
        onAddFood={(slot) => openDiaryFoodSearch(slot)}
        onEditGrams={async (slot, item, quantity) => {
          if (!uid) throw new Error('DIARY_ACCOUNT_CHANGED');
          await updateDiaryItemQuantity(uid, diaryDate, slot, item, quantity);
        }}
        onRemove={async (slot, itemId) => {
          if (!uid) return;
          // Etapa 10 — awaited (not fire-and-forget) so `NutritionDiaryScreen`
          // can track a per-item loading state and clear it once this
          // settles either way; the failure Alert stays here (same
          // existing pattern as every other diary mutation), so the screen
          // never needs its own duplicate error UI.
          try { await removeDiaryEntry(uid, diaryDate, slot, itemId); } catch { Alert.alert(t('diary.operationFailed')); }
        }}
        onMove={(slot, itemId, toSlot) => { if (uid) void moveDiaryEntry(uid, diaryDate, slot, toSlot, itemId).catch(() => Alert.alert(t('diary.operationFailed'))); }}
        onDismissOverlay={diaryFoodTarget != null ? () => {
          if (addingDiaryFood) return;
          if (foodQuantityPick) setFoodQuantityPick(null);
          else if (recipeQuantityPick) { setRecipeQuantityPick(null); setRecipeQuantityRecipe(null); }
          else closeDiaryFoodSearch();
        } : undefined}
        overlay={(
          <FoodSearchScreen
            visible={diaryFoodTarget != null}
            variant="nutrition"
            presentation="sheet"
            includeRecipes
            catalog="logging"
            favoriteFoodIds={favoriteFoodIds}
            recentFoodIds={recentFoodIds}
            foodLogSuggestions={foodLogSuggestions}
            favoriteRecipeIds={favoriteRecipeIds}
            onToggleFavoriteFood={handleToggleFavoriteFood}
            onToggleFavoriteRecipe={handleToggleFavoriteRecipe}
            onClose={addingDiaryFood ? () => {} : closeDiaryFoodSearch}
            onSelect={(food) => {
              if (food.origin === 'recipe') {
                // Round brief §9 — a recipe can be logged by grams OR, when it
                // has `servings`, by portion; `RecipeQuantityModal` resolves
                // the actual gram amount before the normal addDiaryFood below
                // ever runs. `diaryFoodTarget` stays set (not cleared here) so
                // the slot survives until the quantity is confirmed.
                setRecipeQuantityPick(food);
                if (uid) void loadNutritionRecipe(uid, food.foodId).then(setRecipeQuantityRecipe);
                return;
              }
              // Fase C8 — same deferred-write pattern as the recipe branch
              // above: `FoodQuantityModal` resolves the food's natural unit
              // (ovo -> "1 unidade (50 g)") or a plain editable grams amount
              // BEFORE `addDiaryFood` runs, instead of writing 100 g
              // immediately on selection. `diaryFoodTarget` stays set until
              // the quantity is confirmed, same as the recipe branch.
              setFoodQuantityPick(food);
            }}
            overlay={(
              <>
                <RecipeQuantityModal
                  // Etapa 3.1 — remounts per picked item (not just per
                  // `visible` toggle): without this, the reset effect
                  // inside the modal (keyed on `[visible, pick]`, runs only
                  // AFTER commit) left the PREVIOUS item's grams/quantity
                  // text visible for one render alongside the NEW item's
                  // name/macro preview — same gap already closed for
                  // `NutritionShell` itself (`key={user?.uid}`) and the
                  // onboarding funnel (`key={currentStepId}`)
                  // (`docs/audits/visual-integrity-global-adoption.md`,
                  // Etapa 3.1).
                  key={recipeQuantityPick?.foodId ?? 'none'}
                  visible={recipeQuantityPick != null}
                  recipeName={recipeQuantityPick?.name ?? ''}
                  recipe={recipeQuantityRecipe}
                  nutritionPer100g={recipeQuantityPick?.nutritionPer100g}
                  saving={addingDiaryFood}
                  onClose={() => { if (addingDiaryFood) return; setRecipeQuantityPick(null); setRecipeQuantityRecipe(null); }}
                  onConfirm={(grams) => {
                    if (uid && diaryFoodTarget && recipeQuantityPick && !diaryAddInFlight.current) {
                      diaryAddInFlight.current = true;
                      setAddingDiaryFood(true);
                      void addDiaryFood(uid, diaryDate, diaryFoodTarget, 'recipe', recipeQuantityPick.foodId, grams)
                        .then(() => {
                          trackNutritionEvent({ name: 'nutrition_diary_item_added', properties: {
                            mealSlot: diaryFoodTarget, operation: 'recipe',
                          } });
                          closeDiaryFoodSearch();
                        })
                        .catch(() => Alert.alert(t('diary.addError')))
                        .finally(() => { diaryAddInFlight.current = false; setAddingDiaryFood(false); });
                    }
                  }}
                />
                <FoodQuantityModal
                  // Same remount-per-item fix as `RecipeQuantityModal`
                  // above — see its comment.
                  key={foodQuantityPick?.foodId ?? 'none'}
                  visible={foodQuantityPick != null}
                  pick={foodQuantityPick}
                  saving={addingDiaryFood}
                  onClose={() => { if (!addingDiaryFood) setFoodQuantityPick(null); }}
                  onConfirm={(grams, loggedUnit) => {
                    if (uid && diaryFoodTarget && foodQuantityPick && !diaryAddInFlight.current) {
                      diaryAddInFlight.current = true;
                      setAddingDiaryFood(true);
                      const source = foodPickOriginToDiarySource(foodQuantityPick.origin as 'catalog' | 'custom' | 'food_log');
                      void addDiaryFood(uid, diaryDate, diaryFoodTarget, source, foodQuantityPick.foodId, grams, loggedUnit)
                        .then(() => {
                          trackNutritionEvent({ name: 'nutrition_diary_item_added', properties: {
                            mealSlot: diaryFoodTarget, operation: source,
                          } });
                          closeDiaryFoodSearch();
                        })
                        .catch(() => Alert.alert(t('diary.addError')))
                        .finally(() => { diaryAddInFlight.current = false; setAddingDiaryFood(false); });
                    }
                  }}
                />
              </>
            )}
          />
        )}
      />

      <RegisterMealScreen
        visible={registeringMealVisible}
        day={todayDiaryForConsumers}
        dayPending={todayDiarySource.status === 'pending'}
        dayError={todayDiarySource.status === 'error'}
        onRetryDay={() => setTodayDiaryRetryKey((key) => key + 1)}
        initialSlot={registeringMealSlot}
        referenceItems={registeringMealReference}
        mealSlots={profile?.mealSlots ?? []}
        onClose={() => { setRegisteringMealVisible(false); setRegisteringMealSlot(null); setRegisteringMealReference(null); }}
        onAddFood={handleRegisterMealAdd}
        onEditGrams={handleRegisterMealEditGrams}
        onRemove={handleRegisterMealRemove}
        favoriteFoodIds={favoriteFoodIds}
        recentFoodIds={recentFoodIds}
        foodLogSuggestions={foodLogSuggestions}
        favoriteRecipeIds={favoriteRecipeIds}
        onToggleFavoriteFood={handleToggleFavoriteFood}
        onToggleFavoriteRecipe={handleToggleFavoriteRecipe}
      />

      <NutritionPlanHistoryScreen
        visible={historyVisible}
        plans={plans}
        loading={plansLoading}
        restoringId={restoringPlanId}
        onClose={() => setHistoryVisible(false)}
        onOpen={(selected) => { setHistoryVisible(false); setRoute({ name: 'historicalPlan', plan: selected }); }}
        onRestore={(planId) => {
          setRestoringPlanId(planId);
          restoreNutritionPlan(planId)
            .then(() => {
              setReloadKey((key) => key + 1);
              setHistoryVisible(false);
              trackNutritionEvent({ name: 'nutrition_plan_restored', properties: { source: 'history' } });
            })
            .finally(() => setRestoringPlanId(null));
        }}
      />
      <NutritionLibraryScreen
        visible={libraryVisible}
        onClose={() => setLibraryVisible(false)}
        favoriteFoodIds={favoriteFoodIds}
        favoriteRecipeIds={favoriteRecipeIds}
        onToggleFavoriteFood={handleToggleFavoriteFood}
        onToggleFavoriteRecipe={handleToggleFavoriteRecipe}
        onCreateRecipe={() => { recipeCreationReturnsToLibrary.current = true; setCreatingRecipe(true); }}
        onEditRecipe={(recipe) => { recipeCreationReturnsToLibrary.current = true; setEditingRecipeForCreateScreen(recipe); setCreatingRecipe(true); }}
        onFavoriteFoodIdRemoved={handleFavoriteFoodIdRemoved}
        onFavoriteRecipeIdRemoved={handleFavoriteRecipeIdRemoved}
        favoriteMealOptions={preferences?.favoriteMealOptions ?? []}
        mealFavoritesLoading={preferencesLoading}
        removingMealFavoriteId={removingFavoriteId}
        usingMealFavoriteId={usingFavoriteId}
        onRemoveMealFavorite={(favoriteId) => {
          if (!uid) return;
          setRemovingFavoriteId(favoriteId);
          removeFavoriteMealOption(uid, favoriteId)
            .then(() => setPreferences((prev) => (prev ? { ...prev, favoriteMealOptions: (prev.favoriteMealOptions ?? []).filter((item) => item.id !== favoriteId) } : prev)))
            .finally(() => setRemovingFavoriteId(null));
        }}
        onUseMealFavorite={(favorite) => {
          openRegisterMealForOption(favorite.slot, { id: favorite.id, foods: favorite.foods, totals: favorite.totals }, { origin: 'favorite', documentId: favorite.id });
        }}
      />
    </>
  );
}
