import type { OnboardingNotificationChoice } from './draftStorage';
import type { PushPermissionStatus } from '../services/pushNotifications';

/** Explicit actions only: constructing/restoring a screen never prompts. */
export function createNotificationPermissionActions(dependencies: {
  getStatus: () => Promise<PushPermissionStatus>;
  requestPermission: () => Promise<PushPermissionStatus>;
  onChoose: (choice: OnboardingNotificationChoice) => void;
  onNext: () => void;
  onBusy: (busy: boolean) => void;
  isActive: () => boolean;
}) {
  let committed = false;
  const begin = (choice: OnboardingNotificationChoice): boolean => {
    if (committed || !dependencies.isActive()) return false;
    committed = true; // synchronous: two taps in one render cannot both win
    dependencies.onChoose(choice);
    return true;
  };
  return {
    async enable() {
      if (!begin('enable')) return;
      dependencies.onBusy(true);
      try {
        const status = await dependencies.getStatus();
        if (dependencies.isActive() && status === 'not-determined') {
          await dependencies.requestPermission();
        }
      } catch {
        // Permission is optional, including when the native API is unavailable.
      } finally {
        if (dependencies.isActive()) {
          dependencies.onBusy(false);
          dependencies.onNext();
        }
      }
    },
    skip() {
      if (begin('skip')) dependencies.onNext();
    },
  };
}
