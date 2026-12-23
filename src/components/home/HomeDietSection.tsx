import React from 'react';
import { useTranslation } from 'react-i18next';
import { HomeDietCard } from './HomeDietCard';
import { foodNames, recommendedOption } from '../../nutrition/ui/planView';
import { homeDietPlanData, type HomeDietState } from '../../nutrition/ui/homeDiet';
import { logWarn } from '../../lib/logger';

/**
 * Turns the Home's diet state into the card: the numbers of the plan, or one
 * of the status messages — in every case the same copy the Dieta tab's home
 * already uses. Presentation only.
 *
 * Two actions only: "Ver dieta" and the statuses' call to action open the Dieta
 * tab (where creating the profile, creating the plan and following the
 * generation already live); "+" opens its register-meal flow. The error state
 * retries instead.
 */
export function HomeDietSection({
  state, onOpenDiet, onLogMeal, onRetry,
}: {
  state: HomeDietState;
  onOpenDiet: () => void;
  onLogMeal: () => void;
  onRetry: () => void;
}) {
  const { t } = useTranslation('nutrition');

  if (state.kind === 'hidden') return null;
  if (state.kind === 'loading') return <HomeDietCard mode="status" message={t('home.loading')} busy />;
  if (state.kind === 'error') {
    return <HomeDietCard mode="status" message={t('home.errorState.title')} actionLabel={t('home.errorState.cta')} onAction={onRetry} />;
  }
  if (state.kind === 'noProfile') {
    return <HomeDietCard mode="status" message={t('home.noProfile.title')} actionLabel={t('home.noProfile.cta')} onAction={onOpenDiet} />;
  }
  if (state.kind === 'noPlan') {
    return <HomeDietCard mode="status" message={t('home.noPlan.title')} actionLabel={t('home.noPlan.cta')} onAction={onOpenDiet} />;
  }
  if (state.kind === 'generating') {
    return <HomeDietCard mode="status" message={t('home.generating.title')} actionLabel={t('home.generating.cta')} onAction={onOpenDiet} />;
  }

  const data = homeDietPlanData(state.plan, state.todayDiary);
  let nextMeal: { slotLabel: string; name: string; kcal: number } | null = null;
  if (data.next) {
    try {
      nextMeal = {
        slotLabel: t(`mealSlots.${data.next.slot}`),
        name: foodNames(data.next),
        kcal: recommendedOption(data.next).totals.kcal,
      };
    } catch (error) {
      // A plan whose recommended option is missing is an integrity problem of
      // that plan. The Home must never go down with it: show the error state.
      logWarn('nutrition', 'home_diet_next_meal_unavailable', { error });
      return <HomeDietCard mode="status" message={t('home.errorState.title')} actionLabel={t('home.errorState.cta')} onAction={onRetry} />;
    }
  }
  return (
    <HomeDietCard
      mode="plan"
      consumedKcal={data.consumedKcal}
      targetKcal={data.targetKcal}
      consumed={data.consumed}
      target={data.target}
      nextMeal={nextMeal}
      onOpenDiet={onOpenDiet}
      onLogMeal={onLogMeal}
    />
  );
}
