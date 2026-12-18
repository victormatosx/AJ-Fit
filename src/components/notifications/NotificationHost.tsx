import { useSyncExternalStore } from 'react';
import { View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { NotificationCard } from './NotificationCard';
import {
  NOTIFICATION_SIDE_MARGIN,
  NOTIFICATION_STACK_GAP,
  NOTIFICATION_TOP_GAP,
} from './notificationMotion';
import {
  dismissNotification,
  getNotificationsSnapshot,
  subscribeToNotifications,
} from '../../notifications/notificationStore';

/**
 * Renders the in-app notification stack (docs/19_design_system.md §8
 * "Notificação interna") over whatever is on screen.
 *
 * Mount it once at the app root. Mount it a SECOND time inside any screen
 * presented through React Native's `Modal`, which renders into its own
 * native hierarchy and would otherwise cover the root host: every instance
 * reads the same store, so they show the same queue and dismissing in one
 * dismisses everywhere. See `notificationStore.ts` for why a transparent
 * `Modal` host is not an option (it would swallow every touch on screen).
 *
 * `pointerEvents="box-none"` is load-bearing: the layer spans the top of the
 * screen, and without it the empty space beside a card would eat taps meant
 * for the UI underneath.
 */
export function NotificationHost() {
  const insets = useSafeAreaInsets();
  const items = useSyncExternalStore(
    subscribeToNotifications,
    getNotificationsSnapshot,
    getNotificationsSnapshot,
  );

  if (items.length === 0) return null;

  return (
    <View
      pointerEvents="box-none"
      style={{
        position: 'absolute',
        // Not the specified flat 54px: on a Dynamic Island device the safe
        // inset alone is 59, so a fixed 54 would tuck the first card under
        // the island. `inset + 8` is the same intent ("just below the status
        // bar") and lands on ~55 for a notched iPhone, ~67 on Pro models.
        top: insets.top + NOTIFICATION_TOP_GAP,
        left: NOTIFICATION_SIDE_MARGIN,
        right: NOTIFICATION_SIDE_MARGIN,
        gap: NOTIFICATION_STACK_GAP,
      }}
    >
      {items.map((item) => (
        <NotificationCard
          key={item.id}
          notification={item}
          leaving={item.leaving}
          onDismissed={dismissNotification}
        />
      ))}
    </View>
  );
}
