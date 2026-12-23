import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { computeOnboardingProgress, getStepSequence } from '../../onboarding/steps';

const screen = readFileSync('src/screens/onboarding/NotificationPermissionOnboardingScreen.tsx', 'utf8');
const funnel = readFileSync('src/screens/OnboardingFunnelScreen.tsx', 'utf8');
const hook = readFileSync('src/onboarding/useOnboardingFunnel.ts', 'utf8');

describe('notification onboarding composition', () => {
  it('uses the existing permission service, shared CTA, progress and safe areas without authentication or network registration', () => {
    for (const expected of ['getNotificationPermissionStatus', 'requestNotificationPermission', '<CtaButton', '<SegBar', 'paddingTop: insets.top, paddingBottom: insets.bottom', 'accessibilityRole="header"', 'accessibilityState={{ busy }}']) {
      expect(screen).toContain(expected);
    }
    expect(screen).not.toMatch(/useAuth|pushDeviceRegistration|getPushToken|httpsCallable|requestPermissionsAsync/);
    // The sole effect guards lifecycle; it never asks or acquires permission.
    expect(screen.slice(screen.indexOf('useEffect(() =>'), screen.indexOf('const actions ='))).not.toMatch(/getNotificationPermissionStatus\(|requestNotificationPermission\(|\.enable\(/);
  });
  it('wires choices and next/back to the existing funnel owner and draft hydration/flush', () => {
    expect(funnel).toContain("case 'notificationPermission':");
    expect(funnel).toContain('onChoose={funnel.setNotificationChoice}');
    expect(hook).toContain('setNotificationChoice(draft.notificationChoice ?? null)');
    expect(hook).toContain('buildDraft({ currentStepId, name, healthIntegrationChoice, notificationChoice, quiz, nutrition })');
  });
  it('counts one step between health and safety and never inserts it into forced questionnaire', () => {
    const health = computeOnboardingProgress('healthIntegration', 'anonymous', { specialConditions: ['none'] });
    const notification = computeOnboardingProgress('notificationPermission', 'anonymous', { specialConditions: ['none'] });
    const safety = computeOnboardingProgress('specialConditions', 'anonymous', { specialConditions: ['none'] });
    expect(notification.current).toBe(health.current + 1);
    expect(safety.current).toBe(notification.current + 1);
    expect(notification.total).toBe(health.total);
    expect(getStepSequence('forcedQuestionnaire')).not.toContain('notificationPermission');
  });
  it('removing only the new step preserves the previous order and conditional health/nutrition branches', () => {
    const base = getStepSequence('anonymous', { goal: 'strength', specialConditions: ['pregnancy', 'post_surgical'] });
    expect(base.slice(base.indexOf('muscleFocus'), base.indexOf('specialConditions') + 1))
      .toEqual(['muscleFocus', 'healthIntegration', 'notificationPermission', 'specialConditions']);
    for (const id of ['pregnancyCare', 'postSurgicalStatus', 'nutrition_nutritionGoalCategory', 'auth', 'paywall']) expect(base).toContain(id);
  });
});
