import { describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({
  Linking: { openSettings: vi.fn(async () => undefined) },
  Platform: { OS: 'android' },
}));
vi.mock('expo', () => ({ isRunningInExpoGo: () => false }));
vi.mock('expo-constants', () => ({
  default: {
    easConfig: { projectId: 'project-id' },
    expoConfig: { extra: { eas: { projectId: 'project-id' } } },
    // A dev-launcher manifest may populate this. It must not be interpreted
    // as proof that the custom development build is Expo Go.
    expoGoConfig: { developer: { tool: 'expo-cli' } },
  },
}));
vi.mock('expo-notifications', () => ({
  AndroidImportance: { DEFAULT: 3 },
  AndroidNotificationVisibility: { PRIVATE: 0 },
  IosAuthorizationStatus: {
    NOT_DETERMINED: 0,
    DENIED: 1,
    AUTHORIZED: 2,
    PROVISIONAL: 3,
    EPHEMERAL: 4,
  },
  getPermissionsAsync: vi.fn(),
  requestPermissionsAsync: vi.fn(),
  getDevicePushTokenAsync: vi.fn(),
  getExpoPushTokenAsync: vi.fn(),
  addNotificationReceivedListener: vi.fn(),
  addNotificationResponseReceivedListener: vi.fn(),
  addPushTokenListener: vi.fn(),
  setNotificationHandler: vi.fn(),
}));
vi.mock('../../../modules/ajfit-rest-activity', () => ({
  getAJFitRestActivityNativeModule: () => null,
}));

import {
  createPushNotificationsService,
  isPushSupported as isDefaultPushSupported,
  parsePushPayload,
  type PushNotificationsDependencies,
} from '../pushNotifications';

function fixture(overrides: Partial<PushNotificationsDependencies> = {}) {
  let tokenListener: ((token: { type: 'ios' | 'android'; data: string }) => void) | null = null;
  const remove = vi.fn();
  const notifications = {
    AndroidImportance: { DEFAULT: 3 },
    AndroidNotificationVisibility: { PRIVATE: 0, PUBLIC: 1 },
    IosAuthorizationStatus: {
      NOT_DETERMINED: 0,
      DENIED: 1,
      AUTHORIZED: 2,
      PROVISIONAL: 3,
      EPHEMERAL: 4,
    },
    getPermissionsAsync: vi.fn(async () => ({ granted: false, status: 'undetermined' })),
    requestPermissionsAsync: vi.fn(async () => ({ granted: true, status: 'granted' })),
    setNotificationChannelAsync: vi.fn(async () => null),
    getDevicePushTokenAsync: vi.fn(async () => ({ type: 'android', data: 'native-token' })),
    getExpoPushTokenAsync: vi.fn(async () => ({ type: 'expo', data: 'ExponentPushToken[token]' })),
    addNotificationReceivedListener: vi.fn(() => ({ remove })),
    addNotificationResponseReceivedListener: vi.fn(() => ({ remove })),
    addPushTokenListener: vi.fn((listener) => {
      tokenListener = listener;
      return { remove };
    }),
    getLastNotificationResponse: vi.fn(() => null),
    clearLastNotificationResponse: vi.fn(),
    setNotificationHandler: vi.fn(),
  };
  const dependencies: PushNotificationsDependencies = {
    notifications: notifications as never,
    platform: 'android',
    isExpoGo: false,
    nativeApiAvailable: true,
    projectId: 'project-id',
    now: () => 100,
    development: true,
    recordAndroidPermissionRequest: vi.fn(),
    info: vi.fn(),
    error: vi.fn(),
    ...overrides,
  };
  return {
    service: createPushNotificationsService(dependencies),
    notifications,
    dependencies,
    emitToken: (token: { type: 'ios' | 'android'; data: string }) => tokenListener?.(token),
  };
}

describe('push notification runtime', () => {
  it('accepts only campaign payloads with known destinations', () => {
    const payload = { type: 'CAMPAIGN', notificationId: 'CAMPAIGN:run', campaignId: 'campaign', campaignRunId: 'run', destination: 'progress' };
    expect(parsePushPayload(payload)).toEqual(payload);
    expect(parsePushPayload({ ...payload, destination: '/admin' })).toBeNull();
    expect(parsePushPayload({ ...payload, campaignRunId: '' })).toBeNull();
    expect(parsePushPayload({ ...payload, recipientUid: 'bad/uid' })).toBeNull();
    expect(parsePushPayload({ ...payload, recipientUid: 'recipient-1' })).toEqual({ ...payload, recipientUid: 'recipient-1' });
  });
  it('does not misclassify a development-client manifest as Expo Go', () => {
    expect(isDefaultPushSupported()).toBe(true);
  });

  it('is passive: initialization never prompts or requests a token', () => {
    const { service, notifications } = fixture();
    const dispose = service.initializeRuntime();

    expect(notifications.requestPermissionsAsync).not.toHaveBeenCalled();
    expect(notifications.getDevicePushTokenAsync).not.toHaveBeenCalled();
    expect(notifications.getExpoPushTokenAsync).not.toHaveBeenCalled();
    dispose();
  });

  it('creates the general Android channel before the explicit permission prompt', async () => {
    const { service, notifications } = fixture();
    await expect(service.requestNotificationPermission()).resolves.toBe('granted');
    expect(notifications.setNotificationChannelAsync.mock.invocationCallOrder[0])
      .toBeLessThan(notifications.requestPermissionsAsync.mock.invocationCallOrder[0]!);
  });

  it('still prompts when the optional Rest Timer compatibility hook fails', async () => {
    const { service, notifications } = fixture({
      recordAndroidPermissionRequest: vi.fn(async () => {
        throw new Error('old native binary');
      }),
    });

    await expect(service.requestNotificationPermission()).resolves.toBe('granted');
    expect(notifications.requestPermissionsAsync).toHaveBeenCalledTimes(1);
  });

  it('does not request a token while permission is denied', async () => {
    const { service, notifications } = fixture();
    notifications.getPermissionsAsync.mockResolvedValue({
      granted: false,
      status: 'denied',
    } as never);

    await expect(service.getPushToken()).resolves.toBeNull();
    expect(notifications.getDevicePushTokenAsync).not.toHaveBeenCalled();
  });

  it('obtains native and Expo tokens only after permission is granted', async () => {
    const { service, notifications } = fixture();
    notifications.getPermissionsAsync.mockResolvedValue({
      granted: true,
      status: 'granted',
    } as never);

    await expect(service.getPushToken()).resolves.toMatchObject({
      expoPushToken: 'ExponentPushToken[token]',
      nativeToken: { type: 'android', data: 'native-token' },
    });
    expect(notifications.getExpoPushTokenAsync).toHaveBeenCalledWith({
      projectId: 'project-id',
      devicePushToken: { type: 'android', data: 'native-token' },
    });
  });

  it('supports physical iOS and Android when the native API is available', () => {
    expect(fixture({ platform: 'ios' }).service.getPushSupportStatus()).toEqual({
      supported: true,
      reasonCode: 'SUPPORTED',
    });
    expect(fixture({ platform: 'android' }).service.isPushSupported()).toBe(true);
  });

  it('reports precise reasons for genuinely unsupported environments', async () => {
    const expoGo = fixture({ isExpoGo: true });
    const web = fixture({ platform: 'web' }).service;
    const missingNativeApi = fixture({ nativeApiAvailable: false }).service;

    expect(expoGo.service.getPushSupportStatus().reasonCode).toBe('EXPO_GO');
    expect(web.getPushSupportStatus().reasonCode).toBe('UNSUPPORTED_PLATFORM');
    expect(missingNativeApi.getPushSupportStatus().reasonCode).toBe('NATIVE_API_MISSING');
    await expect(expoGo.service.getNotificationPermissionStatus()).resolves.toBe('unsupported');
    await expect(missingNativeApi.getNotificationPermissionStatus()).resolves.toBe('unsupported');
    expect(expoGo.notifications.getPermissionsAsync).not.toHaveBeenCalled();
    expect(expoGo.dependencies.info).toHaveBeenCalledWith('push_unsupported', {
      platform: 'android',
      reasonCode: 'EXPO_GO',
    });
  });

  it.each([
    ['not-determined', 0],
    ['denied', 1],
  ] as const)('does not turn iOS permission %s into unsupported', async (expected, iosStatus) => {
    const { service, notifications } = fixture({ platform: 'ios' });
    notifications.getPermissionsAsync.mockResolvedValue({
      granted: false,
      status: expected === 'denied' ? 'denied' : 'undetermined',
      ios: { status: iosStatus },
    } as never);

    expect(service.isPushSupported()).toBe(true);
    await expect(service.getNotificationPermissionStatus()).resolves.toBe(expected);
  });

  it('refreshes an Expo token from the native token listener', async () => {
    const { service, notifications, emitToken } = fixture();
    notifications.getPermissionsAsync.mockResolvedValue({
      granted: true,
      status: 'granted',
    } as never);
    const listener = vi.fn();
    service.subscribeToPushTokenChanges(listener);
    service.initializeRuntime();

    emitToken({ type: 'android', data: 'new-native-token' });
    await vi.waitFor(() => expect(listener).toHaveBeenCalledTimes(1));
  });

  it('clears only in-memory token state on logout', async () => {
    const { service, notifications } = fixture();
    notifications.getPermissionsAsync.mockResolvedValue({
      granted: true,
      status: 'granted',
    } as never);
    await service.getPushToken();
    service.clearPushTokenMemory();
    expect(service.getCurrentPushToken()).toBeNull();
    expect('unregisterForNotificationsAsync' in notifications).toBe(false);
  });

  it('suppresses the foreground OS presentation only for the exact support case already open', async () => {
    const { service, notifications } = fixture();
    service.initializeRuntime();
    service.setForegroundSupportCaseId('case-open');
    const handler = notifications.setNotificationHandler.mock.calls[0]?.[0] as {
      handleNotification(notification: unknown): Promise<{ shouldShowBanner: boolean; shouldShowList: boolean }>;
    };
    const notification = (caseId: string) => ({
      request: {
        identifier: `notification-${caseId}`,
        content: {
          data: {
            type: 'SUPPORT_CHAT_MESSAGE',
            notificationId: `notification-${caseId}`,
            caseId,
            messageId: `message-${caseId}`,
          },
        },
      },
    });

    await expect(handler.handleNotification(notification('case-open'))).resolves.toMatchObject({
      shouldShowBanner: false,
      shouldShowList: false,
    });
    await expect(handler.handleNotification(notification('case-other'))).resolves.toMatchObject({
      shouldShowBanner: true,
      shouldShowList: true,
    });
  });

  it('keeps non-support foreground notifications visible while a support case is open', async () => {
    const { service, notifications } = fixture();
    service.initializeRuntime();
    service.setForegroundSupportCaseId('case-open');
    const handler = notifications.setNotificationHandler.mock.calls[0]?.[0] as {
      handleNotification(notification: unknown): Promise<{ shouldShowBanner: boolean }>;
    };

    await expect(handler.handleNotification({
      request: {
        identifier: 'qa',
        content: { data: { type: 'QA_TEST', notificationId: 'qa' } },
      },
    })).resolves.toMatchObject({ shouldShowBanner: true });
  });
});

describe('push payload parsing', () => {
  it.each([
    'QA_TEST',
    'EVOLUTION_UNLOCKED',
    'EVOLUTION_APPROACHING',
    'PROGRAM_UPDATED',
    'BILLING_ISSUE',
    'PREMIUM_ENDED',
    'WORKOUT_DAY',
    'RECOVERY_DAY',
    'MISSED_WORKOUT',
    'RE_ENGAGEMENT_EARLY',
    'RE_ENGAGEMENT_LATE',
    'PHOTO_REMINDER',
    'ASSESSMENT_REMINDER',
    'COMPARE_PROGRESS',
    'WEEK_COMPLETED',
    'WEEK_STREAK',
    'NUTRITION_DAILY_LOG_REMINDER',
    'NUTRITION_PLAN_READY',
    'NUTRITION_WEEKLY_SUMMARY',
  ] as const)(
    'parses the structured payload for current notification type %s',
    (type) => {
      expect(parsePushPayload({ type, notificationId: 'id' })).toEqual({ type, notificationId: 'id' });
    },
  );

  it('rejects malformed and nested-only payloads', () => {
    expect(parsePushPayload(null)).toBeNull();
    expect(parsePushPayload({ type: 'QA_TEST' })).toBeNull();
    expect(parsePushPayload({ type: 'GOAL_PROXIMITY', notificationId: 'id' })).toBeNull();
    expect(parsePushPayload({ data: { type: 'QA_TEST', notificationId: 'qa' } })).toBeNull();
  });

  it.each(['SUPPORT_SINGLE_REPLY', 'SUPPORT_CHAT_MESSAGE'] as const)(
    'requires and preserves secure support routing fields for %s',
    (type) => {
      expect(parsePushPayload({ type, notificationId: 'notification-1' })).toBeNull();
      expect(parsePushPayload({ type, notificationId: 'notification-1', caseId: 'case-1', messageId: 'message-1' })).toEqual({
        type, notificationId: 'notification-1', caseId: 'case-1', messageId: 'message-1',
      });
    },
  );
});


describe('initial diet foreground payload', () => {
  it('preserves opaque identity for deduplication without nutrition answers', () => {
    expect(parsePushPayload({ type: 'NUTRITION_PLAN_READY', notificationId: 'id', generationId: 'generation', recipientUid: 'user', initialOnboarding: 'true' }))
      .toEqual({ type: 'NUTRITION_PLAN_READY', notificationId: 'id', generationId: 'generation', recipientUid: 'user', initialOnboarding: true });
  });
  it('suppresses the native foreground alert for an initial diet handled by the in-app banner', async () => {
    const { service, notifications } = fixture();
    const dispose = service.initializeRuntime();
    const handler = notifications.setNotificationHandler.mock.calls[0]?.[0] as { handleNotification(value: unknown): Promise<unknown> };
    expect(await handler.handleNotification({ request: { identifier: 'ready', content: { data: {
      type: 'NUTRITION_PLAN_READY', notificationId: 'ready', generationId: 'g', initialOnboarding: 'true',
    } } } })).toMatchObject({ shouldShowBanner: false, shouldShowList: false });
    dispose();
  });

});

describe('shared permission request lock', () => {
  it.each(['ios', 'android'] as const)('coalesces preflight and native requests on %s without fetching tokens', async (platform) => {
    const { service, notifications, dependencies } = fixture({ platform });
    const results = await Promise.all(Array.from({ length: 8 }, () => service.requestNotificationPermission()));
    expect(results).toEqual(Array(8).fill('granted'));
    expect(notifications.getPermissionsAsync).toHaveBeenCalledOnce();
    expect(notifications.requestPermissionsAsync).toHaveBeenCalledOnce();
    expect(notifications.getDevicePushTokenAsync).not.toHaveBeenCalled();
    expect(notifications.getExpoPushTokenAsync).not.toHaveBeenCalled();
    if (platform === 'android') {
      expect(dependencies.recordAndroidPermissionRequest).toHaveBeenCalledOnce();
      expect(vi.mocked(dependencies.recordAndroidPermissionRequest).mock.invocationCallOrder[0])
        .toBeLessThan(notifications.requestPermissionsAsync.mock.invocationCallOrder[0]!);
    } else expect(dependencies.recordAndroidPermissionRequest).not.toHaveBeenCalled();
  });
  it('releases the lock after native failure so a later explicit action can retry', async () => {
    const { service, notifications } = fixture();
    notifications.requestPermissionsAsync.mockRejectedValueOnce(new Error('native unavailable'));
    expect(await service.requestNotificationPermission()).toBe('error');
    expect(await service.requestNotificationPermission()).toBe('granted');
    expect(notifications.requestPermissionsAsync).toHaveBeenCalledTimes(2);
  });
  it.each(['granted', 'denied'] as const)('does not repeat a previously %s prompt', async (status) => {
    const { service, notifications } = fixture();
    notifications.getPermissionsAsync.mockResolvedValue({ granted: status === 'granted', status });
    expect(await service.requestNotificationPermission()).toBe(status);
    expect(notifications.requestPermissionsAsync).not.toHaveBeenCalled();
  });
});
