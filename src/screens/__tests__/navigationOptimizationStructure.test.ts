import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const shell = readFileSync('src/screens/AppShell.tsx', 'utf8');
const navbar = shell.slice(shell.indexOf('const TabBar = memo('));
const nutrition = readFileSync('src/screens/nutrition/NutritionShell.tsx', 'utf8');

describe('main navigation presentation and gesture contracts', () => {
  it('uses Pressable feedback independently from confirmed selection', () => {
    expect(navbar).toContain('style={({ pressed }) => ({');
    expect(navbar).toContain("backgroundColor: active || pressed ? theme.navigation.activeBackground : 'transparent'");
    expect(navbar).toContain('accessibilityState={{ selected: active }}');
    expect(navbar).toContain('onPress={() => setTab(it.id)}');
    const observers = navbar.slice(navbar.indexOf('onPressIn='), navbar.indexOf('onPress={()'));
    expect(observers).not.toContain('setTab('); // cancel/release cannot accidentally navigate
    expect(shell).not.toContain('startTransition('); // confirmed tab selection stays urgent
  });
  it('keeps stable callbacks pointed at their original destinations and authority boundaries', () => {
    for (const action of [
      "openProfile: () => setTab('profile')", "openProgress: () => setTab('progress')",
      'openAssessment: () => setShowAssessment(true)', 'openSecurity: () => setShowSecurity(true)',
      'closeSecurity: () => setShowSecurity(false)', 'openDeleteAccount: () => setShowDeleteAccount(true)',
      'openConnectedApps: () => setShowConnectedApps(true)', 'closeConnectedApps: () => setShowConnectedApps(false)',
      'openSubscriptionCenter: () => setShowSubscriptionCenter(true)',
      "openHomeCases: () => setSupportRoute({ name: 'cases', origin: 'home' })",
      "openHelpCases: () => setSupportRoute({ name: 'cases', origin: 'help' })",
      'renewSubscription: () => { setShowSubscriptionCenter(false); setShowPremium(true); }',
    ]) expect(shell).toContain(action);
    expect(shell).toContain('onStart={requestStartWorkout}');
    expect(shell).toContain('showChangePassword && canChangePassword');
  });
  it('does not replace valid plan content with the prescription revalidation loader', () => {
    expect(shell).toContain("loading={prescriptionLoading && prescription.status !== 'SUCCESS'}");
    expect(shell).toContain('scheduleResolution={schedule.resolution}');
    expect(shell).toContain('todayStatus={homeInitialReadiness.today}');
  });
  it('covers TreinoScreen with the loading overlay until schedule has settled too, not just prescription', () => {
    // Regression for the confirmed manual-validation defect (`docs/audits/
    // visual-integrity-foundation-hardening.md`): `schedule.resolution`
    // starts at a placeholder (`PROGRAM_NOT_AVAILABLE`) and only resolves
    // after a real async read — TreinoScreen used to activate as soon as
    // `prescription` alone succeeded, rendering from that placeholder first
    // (no session, no muscle map) and visibly swapping to the real
    // session/muscle representation a moment later. `isWorkoutScheduleLoading`
    // is the SAME expression Home's own `homeInitialReadiness` gate already
    // used for this — Treino simply never had it.
    expect(shell).toContain("(prescription.status !== 'SUCCESS' || isWorkoutScheduleLoading(schedule))");
    expect(shell).toContain('scheduleLoading: isWorkoutScheduleLoading(schedule)');
  });
  it('retains nutrition presentation only within its owner identity and leaves snapshots authoritative', () => {
    // Retention now goes through the shared `usePresentationGate` contract
    // (`docs/23_navegacao_e_lifecycle.md` §16) instead of a hand-rolled
    // owner/ready pair local to this file — this only checks that
    // NutritionShell actually calls it with the right identity and gating
    // boolean; the hook's own behavior is covered by
    // `src/hooks/__tests__/usePresentationGate.test.tsx`.
    expect(nutrition).toContain("usePresentationGate({ uid }, canRetainPresentation)");
    expect(nutrition).toContain('const canRetainPresentation = initialSourcesReady && !baseError && (!profile || planLoaded)');
    expect(nutrition).toContain('if (!uid || (!hasUsablePresentation && !initialSourcesReady))');
    expect(nutrition).toContain('if (baseError && !hasUsablePresentation)');
    expect(nutrition).toContain('setPlan(next); setPlanLoaded(true)');
    expect(nutrition).toContain('generationEnabled === true'); // unresolved gates fail closed
  });
  it('gates today\'s diary as a secondary source with its own pending/error/resolved distinction', () => {
    // `todayDiary` must stay OUT of the full-screen `canRetainPresentation`
    // gate above — it is a secondary source (docs/audits/
    // visual-integrity-and-navigation-audit.md §5) and must not block the
    // whole tab. Its identity tag (`todayDiaryOwnerKey`) is set ONLY inside
    // the async subscription callbacks, never during render — a structural
    // guarantee, not a transient "just changed" detector (an earlier
    // revision used `useIdentityJustChanged` for this and was removed after
    // being confirmed unsound — `docs/audits/
    // visual-integrity-foundation-hardening.md` §2, Etapa 2.2).
    expect(nutrition).toContain('const [todayDiaryOwnerKey, setTodayDiaryOwnerKey] = useState<string | null>(null)');
    expect(nutrition).toContain('const todayDiaryIsCurrent = todayDiaryOwnerKey === todayDiaryCurrentKey');
    expect(nutrition).not.toContain("import { useIdentityJustChanged");
    expect(nutrition).toContain('resolveTodayDiarySource({');
    expect(nutrition).not.toMatch(/canRetainPresentation\s*=\s*initialSourcesReady\s*&&\s*!baseError\s*&&\s*\(!profile \|\| planLoaded\)\s*&&.*todayDiary/);
    expect(nutrition).toContain('kind: \'plan\', plan, todayDiary: todayDiarySource');
    // Errors from `subscribeToDiaryDay` never fabricate a resolved value —
    // `todayDiaryError` is a separate flag, and the retry path creates a
    // genuinely NEW subscription (Firestore's `onSnapshot` error callback
    // is terminal, so nothing else could ever recover it).
    expect(nutrition).toContain('setTodayDiaryError(true)');
    expect(nutrition).toContain('setTodayDiaryRetryKey((key) => key + 1)');
  });
  it('resyncs the diary\'s "today" both on foreground return and on a scheduled local-midnight timer, never by polling', () => {
    expect(nutrition).toContain("AppState.addEventListener('change'");
    expect(nutrition).toContain('scheduleLocalMidnightResync(');
    expect(nutrition).toContain('resyncedTodayLocalDate(previous)');
    // Guards against reintroducing a `setInterval`-based poll for this.
    expect(nutrition).not.toContain('setInterval');
  });
  it('an account switch fully remounts NutritionShell instead of relying on an in-place "just changed" detector', () => {
    // Etapa 2.2: `useIdentityJustChanged` was removed from this gate after
    // being confirmed unsound (React's render-phase-update re-invocation
    // silently undoes a same-render "just changed" signal — see the hook's
    // own doc comment and `docs/audits/visual-integrity-foundation-hardening.md`
    // §2). The structural fix is a remount, enforced in `AppShell.tsx`.
    expect(shell).toContain('<NutritionShell\n            key={user?.uid ?? \'signed-out\'}');
    expect(nutrition).toContain('const initialSourcesReady = Boolean(uid && baseLoaded && profileLoaded && enrollmentLoaded && activeJobLoaded && generationEnabled != null)');
  });
  it('classifies a definitive Firestore error (access revoked) separately from a transient one, and invalidates retained presentation only for the former', () => {
    expect(nutrition).toContain("import { isDefinitiveFirestoreError } from '../../lib/firestoreErrorSeverity'");
    expect(nutrition).toContain('const [baseErrorDefinitive, setBaseErrorDefinitive] = useState(false)');
    expect(nutrition).toContain('const hasUsablePresentation = retainedPresentation && !baseErrorDefinitive');
    expect(nutrition).toContain('if (isDefinitiveFirestoreError(error)) { setBaseErrorDefinitive(true); setProfile(null); }');
    expect(nutrition).toContain('if (isDefinitiveFirestoreError(error)) { setBaseErrorDefinitive(true); setPlan(null); }');
  });
  it('decides the generating screen from evidence, not from plan absence, and extends the same definitive-error classification to the diary', () => {
    // Regression for the confirmed manual-validation defect (`docs/audits/
    // visual-integrity-foundation-hardening.md`): an existing, already-
    // generated plan used to flash the "Sua dieta está sendo preparada"
    // screen because a stale `onboardingNutritionState.latestGenerationId`
    // (which persists forever, see `generationStage.ts`) was read as
    // "generation pending" with no regard for an already-resolved plan
    // contradicting it. `shouldShowNutritionGeneratingScreen` is the single
    // decision point now — this only checks the wiring; the decision
    // function's own behavior is covered by
    // `src/nutrition/ui/__tests__/generationStage.test.ts`.
    expect(nutrition).toContain(
      "shouldShowNutritionGeneratingScreen({ routeIsGenerating: route.name === 'generating', generationId, activeJob, plan })",
    );
    // Etapa 2.3 — the SAME definitive-vs-transient classification already
    // used for the base profile/plan gate now also governs `todayDiary` and
    // the diary modal's `diaryDay`, so a revoked-access error invalidates
    // retained diary content instead of leaving it displayed forever.
    expect(nutrition).toContain('if (isDefinitiveFirestoreError(error)) { setTodayDiary(undefined); setTodayDiaryLoaded(false); }');
    expect(nutrition).toContain('if (isDefinitiveFirestoreError(error)) { setDiaryDay(null); setDiaryLoaded(false); }');
    expect(nutrition).toContain('dayError={todayDiarySource.status === \'error\'}');
    expect(nutrition).toContain('dayError={diaryDayErrorForConsumers}');
  });
  it('guards todayDiary/diaryDay/weeklyLogs subscriptions against a late callback from a superseded same-key effect invocation (A -> B -> A race)', () => {
    // Etapa 3 foundation-pendency check #3 (generalized to weeklyLogs in
    // Etapa 3.1): Firestore's listener (un)registration is dispatched
    // through one serialized internal async queue, so `unsubscribe()` only
    // ENQUEUES removal — it does not synchronously guarantee no further
    // callback fires. A same-uid date/week sequence A -> B -> A (e.g. the
    // diary modal's prev/next buttons, or week navigation) can produce two
    // subscriptions for "A" with the IDENTICAL derived string key — the
    // owner-key comparison alone cannot tell them apart. Extracted into
    // `cancellableSubscribe` (`src/lib/cancellableSubscribe.ts`) — a
    // per-invocation `cancelled` closure flag that can never collide across
    // two distinct invocations, unlike the string key — instead of three
    // hand-rolled copies; behavioral coverage (controlled callbacks, no
    // Firestore/React needed) lives in
    // `src/lib/__tests__/cancellableSubscribe.test.ts`, including the exact
    // A -> B -> A scenario. This only checks the wiring.
    expect(nutrition).toContain("import { cancellableSubscribe } from '../../lib/cancellableSubscribe';");
    const occurrences = nutrition.match(/return cancellableSubscribe</g) ?? [];
    expect(occurrences.length).toBe(3); // todayDiary, diaryDay, weeklyLogs
  });
  it('fixes NutritionWeeklySummaryScreen\'s data composition: owner-key tag against stale-week flash, and definitive-vs-transient error classification', () => {
    // Etapa 3: switching weeks set `weeklyLoaded=false` only inside the
    // effect (post-commit) — the render immediately following a week
    // change still had the PREVIOUS week's `weeklyLogs` paired with a
    // stale `weeklyLoaded=true`, read by `buildNutritionWeeklySummary` as a
    // fully "empty week" for one render. A later TRANSIENT error also
    // unconditionally set `weeklyError=true`, discarding an already
    // resolved, valid summary instead of retaining it.
    expect(nutrition).toContain('const [weeklyLogsOwnerKey, setWeeklyLogsOwnerKey] = useState<string | null>(null);');
    expect(nutrition).toContain('const weeklyLogsIsCurrent = weeklyLogsOwnerKey === weeklyLogsCurrentKey;');
    expect(nutrition).toContain('const weeklyLogsForConsumers = weeklyLogsIsCurrent ? weeklyLogs : EMPTY_WEEKLY_LOGS;');
    expect(nutrition).toContain('const weeklyLoadedForConsumers = weeklyLoaded && weeklyLogsIsCurrent;');
    expect(nutrition).toContain('const weeklyErrorForConsumers = weeklyError && weeklyLogsIsCurrent && !weeklyLoadedForConsumers;');
    expect(nutrition).toContain('if (isDefinitiveFirestoreError(error)) { setWeeklyLogs([]); setWeeklyLoaded(false); }');
    // The screen and the weekly `NutritionHomeState` both consume the
    // collapsed, safe values — never the raw `weeklyLogs`/`weeklyLoaded`.
    expect(nutrition).toContain('loading={!weeklyLoadedForConsumers || plansLoading}');
    expect(nutrition).toContain('error={weeklyErrorForConsumers}');
    expect(nutrition).toContain('weeklyLoading: !weeklyLoadedForConsumers || plansLoading || assessmentsLoading');
  });
});
