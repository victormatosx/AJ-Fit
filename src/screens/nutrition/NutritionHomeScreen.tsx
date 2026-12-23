import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, Easing, Pressable, ScrollView, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { LinearGradient } from 'expo-linear-gradient';
import { Icon, type IconName } from '../../components/ui/Icon';
import { ProfileAvatar } from '../../components/ui/ProfileAvatar';
import { useAuth } from '../../state/AuthContext';
import { useIsScreenActive } from '../../state/ScreenActivity';
import { DailyNutritionSummary } from '../../components/nutrition/MacroProgress';
import { MealCard } from '../../components/nutrition/MealCard';
import { EmptyNutritionState, NutritionErrorState } from '../../components/nutrition/NutritionStates';
import { SkeletonBlock } from '../../components/nutrition/NutritionPrimitives';
import { WeeklySummaryCard } from '../../components/nutrition/WeeklySummaryCard';
import { NU, NuCap, NuRing } from '../../components/nutrition/NuKit';
import { deriveNutritionHomePresentation, type TodayDiarySource } from '../../nutrition/ui/homePresentation';
import { isFutureLocalDate, todayLocalDate } from '../../nutrition/ui/localDate';
import { isGenerationRequestErrorRetryable, type GenerationRequestErrorKey } from '../../nutrition/ui/generationStage';
import type { NutritionMealSlot, NutritionTotals } from '../../types/nutrition';
import type { NutritionPlanDoc } from '../../services/nutritionPlans';
import type { Timestamp } from 'firebase/firestore';
import { displayLineHeight } from '../../theme/tokens';
import type { NutritionWeeklySummary, NutritionWeeklyWeightSummary } from '../../nutrition/weekly';

export type NutritionHomeRequestErrorKey = GenerationRequestErrorKey;

export type NutritionHomeState =
  | { kind: 'disabled' }
  | { kind: 'loading' }
  | { kind: 'error'; onRetry: () => void }
  | { kind: 'requestError'; copyKey: NutritionHomeRequestErrorKey; onRetry: () => void; onBack: () => void }
  | { kind: 'noProfile'; onCreateProfile: () => void }
  | { kind: 'noPlan'; onCreatePlan: () => void; onEditProfile: () => void }
  | { kind: 'generating'; onOpenGenerating: () => void }
  | {
    kind: 'plan'; plan: NutritionPlanDoc;
    /**
     * Today's diary as a 3-state source — `'pending'` (not resolved yet;
     * this includes the one render right after an identity change),
     * `'error'` (no data ever resolved for this identity; the screen must
     * render a neutral, recoverable state via `onRetryTodayDiary` instead
     * of a fabricated zero/empty), `'resolved'` (real data — possibly
     * retained across a LATER revalidation error, which must never discard
     * it; see `docs/audits/visual-integrity-foundation-hardening.md` §2).
     * This is a SECONDARY source and must NOT block this whole screen — it
     * renders behind `NutritionShell`'s own full-screen loading/error gate,
     * which never waits on it.
     */
    todayDiary: TodayDiarySource<Timestamp>;
    onRetryTodayDiary: () => void;
    weeklySummary: NutritionWeeklySummary | null; weeklyWeight: NutritionWeeklyWeightSummary | null; weeklyLoading: boolean;
    onOpenMeal: (slot: NutritionMealSlot) => void; onOpenFullPlan: () => void; onOpenDiarySlot: (slot: NutritionMealSlot) => void;
    onOpenDiary: () => void; onOpenHistory: () => void; onOpenLibrary: () => void;
    onOpenWeekly: () => void;
    onRegisterMeal: () => void;
  };

/**
 * `08_frontend/screens.md` §1 — hierarchy is kcal/macros -> next meal ->
 * today's meals -> weekly summary. Every number
 * shown comes from the active plan's own persisted snapshot/totals — the
 * Diary doesn't exist yet, so this never fabricates real consumption.
 */
export function NutritionHomeScreen({
  state, onCreateCustomFood, onCreateRecipe,
}: {
  state: NutritionHomeState;
  onCreateCustomFood: () => void;
  onCreateRecipe: () => void;
}) {
  const { t, i18n } = useTranslation('nutrition');
  const { t: tHome } = useTranslation('home');
  // Same avatar as Home's header (`src/screens/HomeScreen.tsx`) — real
  // photo/initials, never a fixed placeholder.
  const { user, profile } = useAuth();
  const displayName = profile?.profile.name || user?.displayName || '';
  // Plain `useSafeAreaInsets()` + explicit padding, deliberately not
  // `<SafeAreaView>` — see `WorkoutSummaryScreen.tsx`'s own doc comment for
  // the full explanation: the native `<SafeAreaView>` host component
  // performs its own native-side inset measurement on every MOUNT,
  // independent of the already-warm root `SafeAreaProvider`. This screen
  // fully unmounts/remounts on every internal `NutritionShell` route
  // transition that returns to `'home'` (weekly summary, plan, profile,
  // generating screen — `routeContent` is a plain conditional JSX swap,
  // not a keep-alive) — each remount could paint one frame with stale/zero
  // insets before the real ones landed, visible as the header/ticker/
  // content settling into position a beat apart
  // (`docs/audits/visual-integrity-global-adoption.md`, Etapa 3.1).
  const insets = useSafeAreaInsets();

  if (state.kind === 'disabled') {
    return (
      <Centered>
        <EmptyNutritionState icon="apple" title={t('home.disabled.title')} body={t('home.disabled.body')} />
      </Centered>
    );
  }

  if (state.kind === 'loading') {
    return (
      <View style={{ flex: 1, backgroundColor: NU.bg, paddingTop: insets.top }}>
        <View style={{ padding: 22, gap: 12 }}>
          <SkeletonBlock height={28} style={{ width: '50%' }} />
          <SkeletonBlock height={120} />
          <SkeletonBlock height={90} />
          <SkeletonBlock height={70} />
        </View>
      </View>
    );
  }

  if (state.kind === 'error') {
    return (
      <Centered>
        <NutritionErrorState title={t('home.errorState.title')} retryLabel={t('home.errorState.cta')} onRetry={state.onRetry} />
      </Centered>
    );
  }

  if (state.kind === 'requestError') {
    const retryable = isGenerationRequestErrorRetryable(state.copyKey);
    return (
      <Centered>
        <NutritionErrorState
          title={t(`generating.${state.copyKey}.title`)}
          body={t(`generating.${state.copyKey}.body`)}
          retryLabel={retryable ? t('generating.failed.retry') : undefined}
          onRetry={retryable ? state.onRetry : undefined}
          backLabel={t('generating.failed.back')}
          onBack={state.onBack}
        />
      </Centered>
    );
  }

  if (state.kind === 'noProfile') {
    return (
      <Centered>
        <EmptyNutritionState
          icon="apple" title={t('home.noProfile.title')} body={t('home.noProfile.body')}
          ctaLabel={t('home.noProfile.cta')} onPress={state.onCreateProfile}
        />
      </Centered>
    );
  }

  if (state.kind === 'noPlan') {
    return (
      <Centered>
        <EmptyNutritionState
          icon="apple" title={t('home.noPlan.title')} body={t('home.noPlan.body')}
          ctaLabel={t('home.noPlan.cta')}
          onPress={state.onCreatePlan}
        />
        <Pressable onPress={state.onEditProfile} accessibilityRole="button" style={{ marginTop: 16 }}>
          <Text style={{ fontFamily: 'Archivo_600SemiBold', fontSize: 14, color: NU.secondary }}>{t('home.noPlan.editProfile')}</Text>
        </Pressable>
      </Centered>
    );
  }

  if (state.kind === 'generating') {
    return (
      <Centered>
        <EmptyNutritionState
          icon="sparkles" title={t('home.generating.title')} body={t('home.generating.body')}
          ctaLabel={t('home.generating.cta')} onPress={state.onOpenGenerating}
        />
      </Centered>
    );
  }

  const { plan } = state;
  const goals: NutritionTotals = {
    kcal: plan.engineSnapshot.output.energy.targetKcal,
    proteinG: plan.engineSnapshot.output.macros.proteinG,
    carbsG: plan.engineSnapshot.output.macros.carbsG,
    fatG: plan.engineSnapshot.output.macros.fatG,
    fiberG: plan.engineSnapshot.output.macros.fiberG,
  };
  // The summary bar is real consumption vs. goal (round brief §5/§22) — never
  // the plan's own totals, which are only a recommendation. Everything
  // below that depends on today's diary (consumed/next meal/per-row
  // status) is derived by `deriveNutritionHomePresentation` — see that
  // function's own tests (`src/nutrition/ui/__tests__/homePresentation.test.ts`)
  // for the pending/empty/data distinction this screen must never blur.
  // A plain call, not `useMemo` — this function is called after several
  // early `return`s above (other `state.kind` branches), so a hook here
  // would violate the rules of hooks (conditional hook call). The
  // derivation itself is cheap (a handful of array operations over a
  // single day's meals), so there is no memoization need to trade off.
  const { diaryStatus, diaryStale, consumed, next, followed, loggedMealCount, mealRows } = deriveNutritionHomePresentation(plan, state.todayDiary);
  const today = todayLocalDate();
  // Same "{weekday} · {day} {month}" template Home's own header uses
  // (`home:meta.todayLine`) — standardized across Home/Treino/Dieta instead
  // of each screen formatting the date with its own raw `Intl` call.
  const eyebrowLocale = i18n.resolvedLanguage ?? i18n.language;
  const eyebrowDate = new Date(`${today}T12:00:00Z`);
  const eyebrow = tHome('meta.todayLine', {
    weekday: new Intl.DateTimeFormat(eyebrowLocale, { weekday: 'short', timeZone: 'UTC' }).format(eyebrowDate),
    day: new Intl.DateTimeFormat(eyebrowLocale, { day: '2-digit', timeZone: 'UTC' }).format(eyebrowDate),
    month: new Intl.DateTimeFormat(eyebrowLocale, { month: 'short', timeZone: 'UTC' }).format(eyebrowDate),
  }).toUpperCase();

  return (
    <View style={{ flex: 1, backgroundColor: NU.bg }}>
      {/*
        `paddingTop: insets.top` only — this screen's content area is a flex
        SIBLING of AppShell's tab bar (same column, tab bar sized by its own
        content, this view sized by `flex:1` to exactly what's left above
        it), not rendered behind it. A bottom inset here would reserve
        the device's home-indicator inset a second time — it's already
        spent once inside the tab bar's own `SafeAreaView edges={['bottom']}`
        — which is what was pushing this screen's content away from the tab
        bar with dead empty space. Mirrors the already-correct
        `src/screens/HomeScreen.tsx` (the real Home tab), which only ever
        used `edges={['top']}` here.
      */}
      <View style={{ flex: 1, paddingTop: insets.top }}>
        <ScrollView
          style={{ flex: 1 }}
          // 96, not an arbitrary "clear the tab bar" guess — the ScrollView
          // is already correctly bounded by `flex: 1` above, so this is
          // purely clearance for the floating "+" button (56px tall, sits
          // 20px off the bottom, +20px breathing room) so it never overlaps
          // the last scrolled item.
          contentContainerStyle={{ paddingBottom: 96 }}
          showsVerticalScrollIndicator={false}
        >
          {/* §3.1 — header. Same geometry as Home's/Treino's (22px gutter,
              50px total top offset, 12px bottom gap) so every tab's
              header/ticker block lines up at an identical height. */}
          <View style={{ paddingHorizontal: 22, paddingTop: 50 - 10, paddingBottom: 12, flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between' }}>
            <View>
              <Text style={{ fontFamily: 'JetBrainsMono_400Regular', fontSize: 10, letterSpacing: 2, color: NU.legend, textTransform: 'uppercase' }}>
                {eyebrow}
              </Text>
              <Text style={{ fontFamily: 'Anton_400Regular', fontSize: 34, lineHeight: displayLineHeight(34), color: NU.white, marginTop: 8, textTransform: 'uppercase', transform: [{ skewX: '-8deg' }] }}>
                {t('home.title')}.
              </Text>
            </View>
            <ProfileAvatar
              displayName={displayName}
              photoURL={profile?.profile.photoURL}
              photoVersion={profile?.profile.photoVersion}
              size={46}
            />
          </View>

          {/* §3.2 — scrolling ticker. Same wrapper margins as Home's/Treino's. */}
          <View style={{ marginTop: 4, marginBottom: 18 }}>
            <NutritionTicker
              goalKcal={goals.kcal}
              consumed={consumed ? { kcal: consumed.kcal, protein: consumed.proteinG } : null}
              proteinGoal={goals.proteinG}
              loggedMeals={loggedMealCount}
              totalMeals={plan.meals.length}
              followed={followed}
              weeklySummary={state.weeklySummary}
            />
          </View>

          {/* §3.3/§3.4 — hero kcal ring + 4 macro rings. A skeleton here (not
              a 0%-filled ring) while the diary is pending — a real ring at
              0% would read as "nothing consumed yet today", which may be
              false. On an unrecoverable error (never resolved for this
              identity), a neutral recoverable state instead of an
              indefinitely-pulsing skeleton — see `onRetryTodayDiary`.
              Skeleton height (344) derived from `MacroProgress.tsx`'s own
              style values, not measured live (pending visual validation,
              `docs/audits/visual-integrity-foundation-hardening.md` §8):
              hero ring block = 212 (NuRing size) + 24 (paddingVertical 12
              top+bottom) = 236; macro row = marginTop 28 + (NuRing size 60 +
              gap 8 + ~12 label line) ≈ 108; total ≈ 344. */}
          <View style={{ paddingHorizontal: 22, paddingBottom: next ? 0 : 20 }}>
            {diaryStatus === 'error' ? (
              <NutritionErrorState
                title={t('home.todayDiaryError.title')}
                retryLabel={t('home.todayDiaryError.cta')}
                onRetry={state.onRetryTodayDiary}
              />
            ) : consumed ? (
              <>
                <DailyNutritionSummary totals={consumed} goals={goals} />
                {/* Retention after a LATER terminal error (`diaryStale`) must
                    still leave a reachable retry — before this, `diaryStatus`
                    was pinned to `'resolved'` forever once any data had ever
                    loaded, so `onRetryTodayDiary` above (gated on
                    `diaryStatus === 'error'`) became permanently unreachable
                    the moment the diary had loaded once for this identity
                    (`docs/audits/visual-integrity-foundation-hardening.md`
                    §27, Etapa 3 foundation-pendency check #2). The retained
                    totals stay visible — this is additive, not a replacement
                    state. */}
                {diaryStale ? (
                  <Pressable
                    onPress={state.onRetryTodayDiary} accessibilityRole="button"
                    style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 10 }}
                  >
                    <Text style={{ fontFamily: 'Archivo_400Regular', fontSize: 12, color: NU.faint }}>{t('home.todayDiaryStale.title')}</Text>
                    <Text style={{ fontFamily: 'Archivo_600SemiBold', fontSize: 12, color: NU.secondary }}>{t('home.todayDiaryStale.cta')}</Text>
                  </Pressable>
                ) : null}
              </>
            ) : (
              <SkeletonBlock height={344} />
            )}
          </View>

          {next ? <MealCard variant="next" meal={next} onPress={() => state.onOpenMeal(next.slot)} /> : null}

          {/* §3.6 — today's meals. */}
          <View style={{ marginTop: 40, paddingHorizontal: 22 }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 12, marginBottom: 2 }}>
              <NuCap>{t('home.mealsToday.title')}</NuCap>
              <Pressable onPress={state.onOpenDiary} accessibilityRole="button" accessibilityLabel={t('home.mealsToday.openDiaryCta')} style={{ minHeight: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 4 }}>
                <Text style={{ fontFamily: 'Archivo_600SemiBold', fontSize: 12, color: NU.secondary }}>{t('home.mealsToday.openDiaryCta')}</Text>
                <Icon name="chevron-right" size={12} color={NU.secondary} />
              </Pressable>
            </View>
            {mealRows.map(({ slot, status, summary, isNext }, index) => {
              const pending = status === 'pending';
              const secondaryLabel = pending
                ? ''
                : summary
                  ? t('home.mealsToday.itemCount', { count: summary.itemCount })
                  : isNext ? t('home.mealsToday.nextMeal') : t('home.mealsToday.empty');
              return (
                <Pressable
                  key={slot}
                  onPress={() => state.onOpenDiarySlot(slot)}
                  accessibilityRole="button"
                  accessibilityLabel={t(`mealSlots.${slot}`)}
                  style={{ flexDirection: 'row', alignItems: 'center', gap: 16, minHeight: 64, paddingVertical: 12, borderTopWidth: index ? 1 : 0, borderTopColor: NU.hairline }}
                >
                  <View
                    accessible={false}
                    importantForAccessibility="no-hide-descendants"
                    style={{
                      width: 22, height: 22, borderRadius: 11, flexShrink: 0,
                      alignItems: 'center', justifyContent: 'center',
                      backgroundColor: summary ? NU.blue : 'transparent',
                      borderWidth: summary || pending ? 0 : 1.5, borderColor: isNext ? NU.blueHi : NU.faint,
                      opacity: pending ? 0.4 : 1,
                    }}
                  >
                    {summary ? <Icon name="check" size={14} color={NU.white} stroke={2.2} /> : null}
                  </View>
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text style={{ fontFamily: 'Archivo_600SemiBold', fontSize: 14.5, lineHeight: 20, color: NU.white }}>
                      {t(`mealSlots.${slot}`)}
                    </Text>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 3 }}>
                      {isNext ? <View style={{ width: 5, height: 5, borderRadius: 2.5, backgroundColor: NU.blueHi, flexShrink: 0 }} /> : null}
                      <Text style={{ flexShrink: 1, fontFamily: 'Archivo_400Regular', fontSize: 12, lineHeight: 17, color: isNext ? NU.blueHi : NU.faint }}>
                        {secondaryLabel}
                      </Text>
                    </View>
                  </View>
                  <View style={{ minWidth: 40, alignItems: 'flex-end', flexShrink: 0 }}>
                    <Text style={{ fontFamily: 'Anton_400Regular', fontSize: 17, lineHeight: displayLineHeight(17), color: summary ? NU.white : NU.faint }}>
                      {pending ? '···' : summary ? Math.round(summary.kcal) : '—'}
                    </Text>
                    <Text style={{ fontFamily: 'Archivo_400Regular', fontSize: 11, lineHeight: 16, color: NU.faint }}>
                      {pending ? '' : t('units.kcal')}
                    </Text>
                  </View>
                  <Icon name="chevron-right" size={15} color={NU.faintest} />
                </Pressable>
              );
            })}
            <Pressable
              onPress={state.onOpenFullPlan}
              accessibilityRole="button"
              accessibilityLabel={t('home.mealsToday.openPlanCta')}
              style={{ flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 44, paddingVertical: 14, borderTopWidth: 1, borderTopColor: NU.hairline }}
            >
              <Text style={{ fontFamily: 'Archivo_600SemiBold', fontSize: 12.5, color: NU.secondary }}>{t('home.mealsToday.openPlanCta')}</Text>
              <Icon name="chevron-right" size={12} color={NU.secondary} />
            </Pressable>
          </View>

          {/* §3.7 — week ring row. */}
          <NutritionWeekRow summary={state.weeklySummary} loading={state.weeklyLoading} today={today} onOpenWeekly={state.onOpenWeekly} />

          <View style={{ marginHorizontal: 22, marginTop: 24 }}>
            <WeeklySummaryCard
              summary={state.weeklySummary}
              weight={state.weeklyWeight}
              loading={state.weeklyLoading}
              onPress={state.onOpenWeekly}
            />
          </View>

          {/* §3.8 — shortcuts. Etapa 9 (P2-13) — "Biblioteca"/"Histórico" são
              destinos de navegação (não ações diretas como as duas de cima),
              então ganham um tratamento visual mais leve em vez de competir
              em igualdade de peso com "Criar alimento"/"Criar receita" —
              mesma lista, sem remover nenhum atalho. */}
          <View style={{ marginTop: 24, paddingHorizontal: 22 }}>
            <NuCap style={{ marginBottom: 10 }}>{t('home.quickAccess.title')}</NuCap>
            <View style={{ gap: 8 }}>
              <QuickAccessRow icon="plus" label={t('home.quickAccess.customFood')} description={t('home.quickAccess.customFoodDescription')} onPress={onCreateCustomFood} />
              <QuickAccessRow icon="utensils" label={t('home.quickAccess.recipe')} description={t('home.quickAccess.recipeDescription')} onPress={onCreateRecipe} />
              <QuickAccessRow compact icon="book" label={t('home.quickAccess.library')} description={t('home.quickAccess.libraryDescription')} onPress={state.onOpenLibrary} />
              <QuickAccessRow compact icon="file-text" label={t('home.quickAccess.history')} description={t('home.quickAccess.historyDescription')} onPress={state.onOpenHistory} />
            </View>
          </View>
        </ScrollView>

        {/* §3.9 — floating "+" button. Fixed, not inside the ScrollView
            above, so it stays put while the page scrolls — a plain fixed
            offset (not `insets.bottom`-derived), since the tab bar below
            this screen already reserves its own bottom inset. */}
        <Pressable
          onPress={state.onRegisterMeal}
          accessibilityRole="button"
          accessibilityLabel={t('registerMeal.fab')}
          style={{ position: 'absolute', bottom: 20, right: 20 }}
        >
          <LinearGradient
            colors={[NU.blueHi, NU.blue]}
            style={{
              width: 56, height: 56, borderRadius: 18, alignItems: 'center', justifyContent: 'center',
              shadowColor: '#000', shadowOffset: { width: 0, height: 8 }, shadowOpacity: 0.45, shadowRadius: 22, elevation: 10,
            }}
          >
            <Icon name="plus" size={22} color="#fff" />
          </LinearGradient>
        </Pressable>
      </View>
    </View>
  );
}

// Exactly the shape of `src/components/evolution/EvolutionTicker.tsx` (used
// by Treino) — same border/gap/duration/colors, so every tab's scrolling
// info strip reads as one consistent surface. Not a shared import: that
// component takes an `EvolutionViewModel`, not Nutrition's data, and rule 9
// says build Nutrição's own version rather than reshape a shared one.
const TICKER_GUTTER = 22;
const TICKER_ITEM_GAP = 36;
const TICKER_LOOP_DURATION_MS = 18000;
const TICKER_BORDER = 'rgba(255,255,255,0.06)';
const TICKER_LABEL_COLOR = 'rgba(255,255,255,0.32)';

interface TickerItem { label: string; value: string }

/** §3.2 — infinite horizontal marquee. Two copies of the same content sit side by side inside one `Animated.View`; once it has slid left by exactly one copy's width (measured via `onLayout`, since RN has no CSS `%`-of-content translate), the loop resets to 0 — the second copy is already sitting where the first started, so the reset is invisible. Any item without real data is simply omitted (rule: never fabricate a number) — this now also covers `consumed`/`loggedMeals`/`followed` being `null` while today's diary is still pending, instead of showing a momentary `0`/`0 de N`. */
function NutritionTicker({
  goalKcal, consumed, proteinGoal, loggedMeals, totalMeals, followed, weeklySummary,
}: {
  goalKcal: number; consumed: { kcal: number; protein: number } | null; proteinGoal: number;
  loggedMeals: number | null; totalMeals: number; followed: { followed: number; logged: number } | null;
  weeklySummary: NutritionWeeklySummary | null;
}) {
  const { t } = useTranslation('nutrition');
  const items = useMemo<TickerItem[]>(() => {
    const parts: TickerItem[] = [
      { label: t('home.ticker.goal'), value: `${Math.round(goalKcal)} ${t('units.kcal')}` },
    ];
    if (consumed) {
      parts.push({ label: t('home.ticker.consumed'), value: `${Math.round(consumed.kcal)} ${t('units.kcal')}` });
      parts.push({ label: t('home.summary.protein'), value: `${Math.round(consumed.protein)}/${Math.round(proteinGoal)}${t('units.gramsShort')}` });
    }
    if (loggedMeals != null) parts.push({ label: t('home.ticker.meals'), value: `${loggedMeals}/${totalMeals}` });
    if (followed && followed.logged > 0) parts.push({ label: t('home.ticker.followedPlan'), value: `${followed.followed}/${followed.logged}` });
    if (weeklySummary) {
      parts.push({ label: t('home.week.title'), value: `${weeklySummary.recordedDays}/7 ${t('weekly.days')}` });
      if (weeklySummary.averageConsumed) {
        parts.push({ label: t('weekly.average'), value: `${Math.round(weeklySummary.averageConsumed.kcal)} ${t('units.kcal')}` });
      }
    }
    return parts;
  }, [goalKcal, consumed, proteinGoal, loggedMeals, totalMeals, followed, weeklySummary, t]);

  const translateX = useRef(new Animated.Value(0)).current;
  const [cycleWidth, setCycleWidth] = useState(0);
  // Nutrição stays mounted (not unmounted) while another tab is active, same
  // as Home — without this guard the native-driven loop below would keep
  // running forever on an invisible screen (see `EvolutionTicker.tsx`).
  const isActive = useIsScreenActive();
  // Etapa 9 (P2-17) — a permanent, infinite marquee is exactly the kind of
  // motion `prefers-reduced-motion` exists to suppress; the ticker's own
  // text is still fully readable (and already duplicated for the loop) with
  // the animation simply never started.
  const [reduceMotion, setReduceMotion] = useState(false);
  useEffect(() => {
    let mounted = true;
    AccessibilityInfo.isReduceMotionEnabled().then((value) => { if (mounted) setReduceMotion(value); });
    const subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduceMotion);
    return () => { mounted = false; subscription.remove(); };
  }, []);

  useEffect(() => {
    if (!cycleWidth || !isActive || reduceMotion) return;
    translateX.setValue(0);
    const loop = Animated.loop(
      Animated.timing(translateX, {
        toValue: -(cycleWidth + TICKER_ITEM_GAP),
        duration: TICKER_LOOP_DURATION_MS,
        easing: Easing.linear,
        useNativeDriver: true,
      }),
    );
    loop.start();
    return () => loop.stop();
  }, [cycleWidth, isActive, reduceMotion, translateX]);

  const renderItems = (keyPrefix: string, measure: boolean) => (
    <View
      style={{ flexDirection: 'row', gap: TICKER_ITEM_GAP, paddingRight: TICKER_ITEM_GAP }}
      onLayout={measure ? (e) => setCycleWidth(e.nativeEvent.layout.width) : undefined}
    >
      {items.map(({ label, value }, index) => (
        <Text key={`${keyPrefix}-${index}`} style={{ fontFamily: 'JetBrainsMono_400Regular', fontSize: 10, letterSpacing: 2, color: TICKER_LABEL_COLOR }}>
          {label.toUpperCase()}{' '}
          <Text style={{ color: NU.blueHi, fontFamily: 'JetBrainsMono_700Bold' }}>{value.toUpperCase()}</Text>
        </Text>
      ))}
    </View>
  );

  return (
    <View style={{ borderTopWidth: 1, borderBottomWidth: 1, borderColor: TICKER_BORDER, paddingVertical: 8, overflow: 'hidden' }}>
      <Animated.View style={{ flexDirection: 'row', paddingLeft: TICKER_GUTTER, transform: [{ translateX }] }}>
        {renderItems('a', true)}
        {renderItems('b', false)}
      </Animated.View>
    </View>
  );
}

/** §3.7 — 7 small rings, one per day of the active week. Reuses the same `NutritionWeeklyDay` shape and `hasLog`/future-date rules already established by `NutritionWeeklySummaryScreen`'s own day chart — no new data, just a different visual (rings instead of bars). */
function NutritionWeekRow({
  summary, loading, today, onOpenWeekly,
}: {
  summary: NutritionWeeklySummary | null;
  loading: boolean;
  today: string;
  onOpenWeekly: () => void;
}) {
  const { t } = useTranslation('nutrition');
  const weekdayLabels = t('weekly.weekdays', { returnObjects: true }) as unknown as string[];
  if (loading) {
    return (
      <View style={{ marginTop: 40, paddingHorizontal: 22 }}>
        <NuCap style={{ marginBottom: 10 }}>{t('home.week.title')}</NuCap>
        <SkeletonBlock height={64} />
      </View>
    );
  }
  if (!summary) return null;
  const goal = summary.averageTarget?.kcal ?? summary.days.find((day) => day.target)?.target?.kcal ?? 0;
  return (
    <View style={{ marginTop: 40, paddingHorizontal: 22 }}>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 16 }}>
        <NuCap>{t('home.week.title')}</NuCap>
        <Pressable onPress={onOpenWeekly} accessibilityRole="button" style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
          <Text style={{ fontFamily: 'Archivo_600SemiBold', fontSize: 12, color: NU.secondary }}>{t('home.week.summaryCta')}</Text>
          <Icon name="chevron-right" size={12} color={NU.secondary} />
        </Pressable>
      </View>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
        {summary.days.map((day, index) => {
          const isToday = day.localDate === today;
          const future = isFutureLocalDate(day.localDate);
          const pct = goal > 0 && day.totals ? (day.totals.kcal / goal) * 100 : 0;
          return (
            <View key={day.localDate} style={{ alignItems: 'center', gap: 8 }}>
              <NuRing size={36} stroke={3.5} pct={pct} color={isToday ? NU.blueHi : NU.strong} dashed={!day.hasLog && !future} faint={future}>
                <View />
              </NuRing>
              <Text style={{ fontFamily: 'JetBrainsMono_400Regular', fontSize: 8.5, letterSpacing: 0.8, color: isToday ? NU.white : NU.faint }}>
                {weekdayLabels?.[index] ?? ''}
              </Text>
            </View>
          );
        })}
      </View>
    </View>
  );
}

/** `compact` (etapa 9, P2-13) — same row, lighter weight: smaller icon/padding and a single-line description, for destinations ("Biblioteca"/"Histórico") rather than direct creation actions. */
function QuickAccessRow({ icon, label, description, onPress, compact }: { icon: IconName; label: string; description: string; onPress: () => void; compact?: boolean }) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={description}
      style={({ pressed }) => ({
        paddingHorizontal: 20, paddingVertical: compact ? 12 : 14, borderRadius: 16,
        backgroundColor: pressed ? NU.surfaceSubtleStrong : NU.surfaceSubtle,
        borderWidth: 1, borderColor: NU.hairline,
        flexDirection: 'row', alignItems: 'center', gap: 16,
      })}
    >
      <View accessible={false} importantForAccessibility="no-hide-descendants" style={{ width: 22, alignItems: 'center', flexShrink: 0 }}>
        <Icon name={icon} size={compact ? 18 : 22} color={NU.secondary} />
      </View>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={{ fontFamily: 'Archivo_600SemiBold', fontSize: compact ? 15 : 16, lineHeight: compact ? 20 : 22, color: NU.white }}>{label}</Text>
        <Text numberOfLines={compact ? 1 : undefined} style={{ fontFamily: 'Archivo_400Regular', fontSize: 13, lineHeight: 18, color: NU.secondary, marginTop: 3 }}>{description}</Text>
      </View>
      <Icon name="chevron-right" size={18} color={NU.secondary} />
    </Pressable>
  );
}

function Centered({ children }: { children: React.ReactNode }) {
  // Same `useSafeAreaInsets()`-not-`<SafeAreaView>` fix as the main
  // component above — this helper is its own mount boundary too.
  const insets = useSafeAreaInsets();
  return (
    <View style={{ flex: 1, backgroundColor: NU.bg }}>
      <View style={{ flex: 1, justifyContent: 'center', paddingTop: insets.top }}>
        {children}
      </View>
    </View>
  );
}
