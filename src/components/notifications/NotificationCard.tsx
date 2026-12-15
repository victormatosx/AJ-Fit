import { useEffect, useMemo, useRef } from 'react';
import { Animated, Easing, PanResponder, Pressable, Text, View } from 'react-native';

import { useTheme } from '../../theme';
import {
  NOTIFICATION_ENTER_BEZIER,
  NOTIFICATION_ENTER_MS,
  NOTIFICATION_EXIT_MS,
  NOTIFICATION_LIFETIME_MS,
  NOTIFICATION_SLIDE_PX,
  NOTIFICATION_SWIPE_THRESHOLD,
} from './notificationMotion';
import type { NotificationTone, QueuedNotification } from '../../notifications/types';

/**
 * One in-app notification (docs/19_design_system.md §8 "Notificação
 * interna"). Purely presentational: it owns its own entrance, dismissal and
 * drag gesture, and reports a single `onDismissed` once it has finished
 * leaving. It knows nothing about the queue, the cap, or what produced it.
 *
 * Why `Animated` + `PanResponder` (React Native core) rather than Reanimated
 * + Gesture Handler, which the app uses elsewhere: this card renders inside
 * the host's `Modal`, and `react-native-gesture-handler` requires its own
 * `GestureHandlerRootView` inside every modal hierarchy to receive touches.
 * Core `PanResponder` has no such requirement, and the motion here is two
 * interpolations — nothing that needs the UI-thread machinery.
 */
export function NotificationCard({
  notification,
  leaving = false,
  onDismissed,
}: {
  notification: QueuedNotification;
  /**
   * Set by the host when the stack cap evicts this card early. It plays the
   * ordinary exit instead of vanishing in one frame.
   */
  leaving?: boolean;
  /** Fired after the exit animation completes — never before. */
  onDismissed: (id: number) => void;
}) {
  const { theme } = useTheme();
  const { title, body, action, mascot } = notification;

  const progress = useRef(new Animated.Value(0)).current;
  const drag = useRef(new Animated.Value(0)).current;
  /** Guards against a double dismissal (timer firing as the user swipes). */
  const exiting = useRef(false);

  // Read through refs inside the gesture/timer closures, which are created
  // once and would otherwise capture the first render's props.
  const onDismissedRef = useRef(onDismissed);
  onDismissedRef.current = onDismissed;
  const idRef = useRef(notification.id);
  idRef.current = notification.id;

  const dismiss = useMemo(
    () => () => {
      if (exiting.current) return;
      exiting.current = true;
      Animated.timing(progress, {
        toValue: 2,
        duration: NOTIFICATION_EXIT_MS,
        easing: Easing.in(Easing.ease),
        useNativeDriver: true,
      }).start(() => onDismissedRef.current(idRef.current));
    },
    [progress],
  );

  useEffect(() => {
    Animated.timing(progress, {
      toValue: 1,
      duration: NOTIFICATION_ENTER_MS,
      easing: Easing.bezier(...NOTIFICATION_ENTER_BEZIER),
      useNativeDriver: true,
    }).start();
    const timer = setTimeout(dismiss, NOTIFICATION_LIFETIME_MS);
    return () => clearTimeout(timer);
  }, [progress, dismiss]);

  // Evicted by the cap: leave now rather than waiting out the timer.
  useEffect(() => {
    if (leaving) dismiss();
  }, [leaving, dismiss]);

  const panResponder = useMemo(
    () =>
      PanResponder.create({
        // Claims the gesture only once it reads as a deliberate vertical
        // drag, so a tap on the action still reaches the Pressable.
        onMoveShouldSetPanResponder: (_event, gesture) =>
          gesture.dy < -2 && Math.abs(gesture.dy) > Math.abs(gesture.dx),
        onPanResponderMove: (_event, gesture) => {
          // Upward only: dragging down must not peel the card off the top.
          drag.setValue(Math.min(0, gesture.dy));
        },
        onPanResponderRelease: (_event, gesture) => {
          if (gesture.dy < -NOTIFICATION_SWIPE_THRESHOLD) {
            dismiss();
            return;
          }
          Animated.timing(drag, {
            toValue: 0,
            duration: NOTIFICATION_EXIT_MS,
            easing: Easing.bezier(...NOTIFICATION_ENTER_BEZIER),
            useNativeDriver: true,
          }).start();
        },
        onPanResponderTerminate: () => {
          drag.setValue(0);
        },
      }),
    [drag, dismiss],
  );

  // 0 = pre-entrance (down 10px, invisible), 1 = resting, 2 = gone (up 10px).
  const slide = progress.interpolate({
    inputRange: [0, 1, 2],
    outputRange: [-NOTIFICATION_SLIDE_PX, 0, -NOTIFICATION_SLIDE_PX],
  });
  const opacity = progress.interpolate({
    inputRange: [0, 1, 2],
    outputRange: [0, 1, 0],
  });

  const dotColor = notification.color ?? toneColor(notification.tone ?? 'info', theme);

  return (
    <Animated.View
      {...panResponder.panHandlers}
      accessibilityRole="alert"
      accessibilityLiveRegion="polite"
      style={{
        backgroundColor: theme.colors.notificationSurface,
        borderWidth: 1,
        borderColor: theme.colors.notificationBorder,
        borderRadius: theme.radii.xl,
        paddingVertical: 13,
        paddingHorizontal: 16,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
        opacity,
        transform: [{ translateY: Animated.add(slide, drag) }],
        ...theme.shadows.notification,
      }}
    >
      {mascot ? (
        <NotificationMascot />
      ) : (
        <View
          style={{
            width: 6,
            height: 6,
            borderRadius: 3,
            backgroundColor: dotColor,
          }}
        />
      )}

      {/* `minWidth: 0` is what actually lets the title truncate: without it
          the text block refuses to shrink below its content width and pushes
          the action off the card instead of ellipsizing. */}
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text
          numberOfLines={1}
          style={{
            fontFamily: theme.fonts.uiSemi,
            fontSize: 14,
            color: theme.colors.textPrimary,
          }}
        >
          {title}
        </Text>
        {body ? (
          <Text
            numberOfLines={1}
            style={{
              fontFamily: theme.fonts.ui,
              fontSize: 12.5,
              color: theme.colors.notificationBody,
              marginTop: 2,
            }}
          >
            {body}
          </Text>
        ) : null}
      </View>

      {action ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={action.label}
          hitSlop={10}
          onPress={() => {
            action.onPress();
            dismiss();
          }}
        >
          {({ pressed }) => (
            <Text
              style={{
                fontFamily: theme.fonts.uiSemi,
                fontSize: 13,
                color: theme.colors.notificationAction,
                opacity: pressed ? 0.6 : 1,
              }}
            >
              {action.label}
            </Text>
          )}
        </Pressable>
      ) : null}
    </Animated.View>
  );
}

/**
 * The assistant variant's 22px mascot.
 *
 * Resolved with `require` at render time instead of a static import: `AjBot`
 * pulls in Reanimated and react-native-svg, and the 6px dot — not the
 * mascot — is what virtually every notification uses. A static import would
 * drag that whole subtree into the import graph of every screen that can
 * show a notification, including modal screens whose tests mock React Native
 * down to a handful of primitives.
 *
 * `reduceMotion` holds the resting pose: no float, no blink. A 22px mascot
 * looping animations behind a 5-second message is movement with nothing to
 * communicate.
 */
function NotificationMascot() {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { AjBot } = require('../aj/AjBot') as typeof import('../aj/AjBot');
  return <AjBot size={22} reduceMotion />;
}

function toneColor(tone: NotificationTone, theme: ReturnType<typeof useTheme>['theme']): string {
  if (tone === 'warning') return theme.colors.toastWarning;
  if (tone === 'error') return theme.colors.danger;
  // 'info' — also what a completed action uses; see NotificationTone.
  return theme.colors.primaryEmphasis;
}
