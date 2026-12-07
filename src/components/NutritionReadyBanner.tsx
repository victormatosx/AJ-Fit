import { createNutritionNoticePresentation } from '../services/nutritionNoticePresentation';
import { isValidNutritionRolloutConfig, nutritionFlagEnabled } from '../nutrition/rollout';
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { doc, onSnapshot } from 'firebase/firestore';
import { auth, db } from '../lib/firebase';
import { useAuth } from '../state/AuthContext';
import { resolveNotificationPreference } from '../types/notificationPreferences';
import { getLastNotificationOpenEvent } from '../services/pushNotifications';
import { NutritionReadyNotification } from './nutrition/NutritionReadyNotification';

/** Job-driven fallback works even without notification permission or a device token. */
export function NutritionReadyBanner({ enabled, onOpen }: { enabled: boolean; onOpen: () => void }) {
  const { user, profile } = useAuth();
  const [ready, setReady] = useState<{ uid: string; generationId: string } | null>(null);

  const [rolloutAllowed, setRolloutAllowed] = useState(false);
  const allowed = resolveNotificationPreference(profile?.preferences.notificationPreferences, 'nutrition');
  const latestCompleted = useRef<{ uid: string; generationId: string } | null>(null);
  const acknowledged = useRef(new Set<string>());
  const eligibility = useRef({ ready, enabled, allowed, rolloutAllowed, uid: user?.uid });
  eligibility.current = { ready, enabled, allowed, rolloutAllowed, uid: user?.uid };
  useEffect(() => {
    setRolloutAllowed(false);
    if (!user) return;
    return onSnapshot(doc(db, 'nutritionRolloutConfig', 'active'), (snapshot) => {
      const config = snapshot.data();
      setRolloutAllowed(isValidNutritionRolloutConfig(config) && nutritionFlagEnabled(user.uid, 'nutritionEnabled', config));
    }, () => setRolloutAllowed(false));
  }, [user]);
  useEffect(() => {
    setReady(null);
    latestCompleted.current = null;
    if (!user || !enabled || !allowed || !rolloutAllowed) return;
    const uid = user.uid;
    let cancelled = false;
    let generationId: string | null = null;
    let completed = false;
    let showing = false;
    let unsubscribeJob: (() => void) | undefined;
    const show = async () => {
      if (!completed || !generationId || showing || cancelled || AppState.currentState !== 'active') return;
      showing = true;
      const id = generationId;
      const key = `ajfit.nutrition-ready-seen.v1:${uid}:${id}`;
      try {
        if (acknowledged.current.has(key)) return;
        const seen = await AsyncStorage.getItem(key);
        if (cancelled || auth.currentUser?.uid !== uid || generationId !== id || !completed) return;
        if (seen || acknowledged.current.has(key)) return;
        if (AppState.currentState !== 'active') return;
        const opened = getLastNotificationOpenEvent()?.payload;

        // A push tap already navigates through DeepLinkContext; no redundant banner.
        if (opened?.generationId !== id || (opened.recipientUid && opened.recipientUid !== uid)) {
          setReady((current) => current?.uid === uid && current.generationId === id ? current : { uid, generationId: id });
        }
      } finally {
        showing = false;
        // A replacement job may complete while the old key is being read.
        if (!cancelled && completed && generationId !== id) void show().catch(() => {});
      }
    };
    const unsubscribe = onSnapshot(doc(db, 'users', uid, 'onboardingNutritionState', 'current'), (snapshot) => {
      if (cancelled || auth.currentUser?.uid !== uid) return;
      const id = snapshot.data()?.latestGenerationId ?? snapshot.data()?.autoGenerationId;
      if (typeof id !== 'string' || id === generationId) return;
      generationId = id;
      completed = false;
      latestCompleted.current = null;
      setReady(null);
      unsubscribeJob?.();
      unsubscribeJob = onSnapshot(doc(db, 'users', uid, 'nutritionGenerationJobs', id), (job) => {
        if (cancelled || generationId !== id || auth.currentUser?.uid !== uid) return;
        completed = job.data()?.status === 'completed';
        latestCompleted.current = completed ? { uid, generationId: id } : null;
        if (completed) void show().catch(() => {});
        else setReady(null);
      });
    });
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') void show().catch(() => {});
      else setReady(null);
    });
    return () => { cancelled = true; latestCompleted.current = null; unsubscribe(); unsubscribeJob?.(); subscription.remove(); };
  }, [user, enabled, allowed, rolloutAllowed]);
  const presentation = useRef<ReturnType<typeof createNutritionNoticePresentation> | null>(null);
  // The native card may stay mounted across a short interruption or a new job;
  // unchanged geometry does not emit another onLayout for the new delivery.
  const hasLayout = useRef(false);
  useLayoutEffect(() => {
    const notice = createNutritionNoticePresentation({
      schedule: requestAnimationFrame,
      cancel: cancelAnimationFrame,
      isCurrent: () => {
        const current = eligibility.current;
        return Boolean(ready && current.ready === ready && current.uid === ready.uid && auth.currentUser?.uid === ready.uid
          && current.enabled && current.allowed && current.rolloutAllowed && hasLayout.current && AppState.currentState === 'active'
          && latestCompleted.current?.uid === ready.uid && latestCompleted.current.generationId === ready.generationId);
      },
      markSeen: async () => {
        if (!ready) return;
        const key = `ajfit.nutrition-ready-seen.v1:${ready.uid}:${ready.generationId}`;
        if (acknowledged.current.has(key)) return;
        acknowledged.current.add(key);
        try { await AsyncStorage.setItem(key, '1'); }
        catch (error) { acknowledged.current.delete(key); throw error; }
      },
    });
    presentation.current = notice;
    if (hasLayout.current) notice.onLayout();
    return () => { notice.dispose(); presentation.current = null; };
  }, [ready, enabled, allowed, rolloutAllowed]);
  const visible = Boolean(ready && ready.uid === user?.uid && enabled && allowed && rolloutAllowed);
  return (
    <NutritionReadyNotification
      visible={visible}
      presentationKey={ready ? `${ready.uid}:${ready.generationId}` : undefined}
      onLayout={(event) => {
        const { width, height } = event.nativeEvent.layout;
        hasLayout.current = width > 0 && height > 0;
        if (hasLayout.current) presentation.current?.onLayout();
      }}
      onPresented={(reason) => {
        if (reason === 'interaction') presentation.current?.onInteraction();
        else presentation.current?.onPresented();
      }}
      onPress={() => { setReady(null); onOpen(); }}
      onDismiss={() => setReady(null)}
    />
  );
}
