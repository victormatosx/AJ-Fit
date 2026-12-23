import { useCallback, useEffect, useMemo, useState } from 'react';
import { AppState } from 'react-native';
import { subscribeToActiveNutritionPlan, type NutritionPlanDoc } from '../services/nutritionPlans';
import { subscribeToDiaryDay, type NutritionDailyLogDoc } from '../services/nutritionDiary';
import { subscribeToActiveNutritionGenerationJob } from '../services/nutritionGeneration';
import { loadNutritionProfile } from '../services/nutritionProfile';
import { todayLocalDate } from '../nutrition/ui/localDate';
import { deriveHomeDietState, type HomeDietState } from '../nutrition/ui/homeDiet';

/**
 * What the Home's "DIETA · HOJE" block shows.
 *
 * No diet logic of its own: it listens to the same sources the Dieta tab's
 * shell does (`NutritionShell`) — the active plan, today's diary, the active
 * generation job and the nutrition profile — through the same services, and
 * `deriveHomeDietState` turns them into the same outcomes. The Dieta tab is
 * only mounted the first time it is opened, so the Home cannot read its state;
 * it reads the same documents instead.
 *
 * Nothing is read while nutrition is off for the account (`enabled !== true`).
 * The diary is only listened to once there is a plan, and the generation job
 * and the profile only while there is none.
 */
export function useHomeDiet(uid: string | null, enabled: boolean | null): { state: HomeDietState; retry: () => void } {
  const [reloadKey, setReloadKey] = useState(0);
  const [plan, setPlan] = useState<NutritionPlanDoc | null>(null);
  const [planLoaded, setPlanLoaded] = useState(false);
  const [planFailed, setPlanFailed] = useState(false);
  const [todayDiary, setTodayDiary] = useState<NutritionDailyLogDoc | null>(null);
  const [jobLoaded, setJobLoaded] = useState(false);
  const [jobActive, setJobActive] = useState(false);
  const [profileChecked, setProfileChecked] = useState(false);
  const [hasProfile, setHasProfile] = useState(false);
  const [today, setToday] = useState(() => todayLocalDate());
  const hasPlan = plan !== null;

  // The diary listener is keyed by the local day; coming back to the app
  // after midnight must not keep showing yesterday.
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') setToday(todayLocalDate());
    });
    return () => subscription.remove();
  }, []);

  useEffect(() => {
    setPlan(null);
    setPlanLoaded(false);
    setPlanFailed(false);
    if (!uid || enabled !== true) return;
    return subscribeToActiveNutritionPlan(
      uid,
      (next) => { setPlan(next); setPlanFailed(false); setPlanLoaded(true); },
      () => { setPlanFailed(true); setPlanLoaded(true); },
    );
  }, [uid, enabled, reloadKey]);

  useEffect(() => {
    setTodayDiary(null);
    if (!uid || enabled !== true || !hasPlan) return;
    return subscribeToDiaryDay(uid, today, setTodayDiary);
  }, [uid, enabled, hasPlan, today]);

  useEffect(() => {
    setJobLoaded(false);
    setJobActive(false);
    if (!uid || enabled !== true || !planLoaded || hasPlan) return;
    return subscribeToActiveNutritionGenerationJob(
      uid,
      (job) => { setJobActive(job !== null); setJobLoaded(true); },
      () => { setJobActive(false); setJobLoaded(true); },
    );
  }, [uid, enabled, planLoaded, hasPlan, reloadKey]);

  useEffect(() => {
    setProfileChecked(false);
    setHasProfile(false);
    if (!uid || enabled !== true || !planLoaded || hasPlan) return;
    let cancelled = false;
    loadNutritionProfile(uid)
      .then((profile) => { if (!cancelled) { setHasProfile(profile !== null); setProfileChecked(true); } })
      .catch(() => { if (!cancelled) { setPlanFailed(true); setProfileChecked(true); } });
    return () => { cancelled = true; };
  }, [uid, enabled, planLoaded, hasPlan, reloadKey]);

  const retry = useCallback(() => setReloadKey((key) => key + 1), []);

  const state = useMemo(
    () => deriveHomeDietState({
      enabled, signedIn: Boolean(uid), planLoaded, planFailed, plan,
      jobLoaded, jobActive, profileChecked, hasProfile, todayDiary,
    }),
    [enabled, uid, planLoaded, planFailed, plan, jobLoaded, jobActive, profileChecked, hasProfile, todayDiary],
  );

  return { state, retry };
}
