/**
 * The one in-app notification contract (docs/19_design_system.md §8
 * "Notificação interna"). Every ephemeral message the app shows over its own
 * UI goes through this shape — there is no second toast, banner or
 * `Alert.alert` path for plain feedback.
 *
 * Deliberately NOT part of this contract:
 *  - Destructive confirmations, which must block and collect a decision
 *    (`Alert.alert` with buttons, or a themed confirmation modal).
 *  - Persistent banners that survive navigation (`NutritionReadyBanner`).
 *  - OS push notifications (`src/services/pushNotifications.ts`).
 */

/**
 * The three tones, resolved to theme colors at render time.
 *
 * There is deliberately no green "success": the app's confirmation color is
 * electric blue — green appears nowhere else in the interface, and a green
 * dot was rejected in design review for reading as imported from another
 * product. A completed action is `'info'`.
 */
export type NotificationTone = 'info' | 'warning' | 'error';

export type NotificationAction = {
  /** Short, uppercase-free label. Rendered as plain text, never a button. */
  label: string;
  onPress: () => void;
};

export type NotificationInput = {
  /** One line, truncated with an ellipsis. Required. */
  title: string;
  /** Supporting line under the title. One line, truncated. */
  body?: string;
  /** Named tone; resolves to a theme color. Defaults to `'info'`. */
  tone?: NotificationTone;
  /**
   * Explicit dot color, overriding `tone`. Only for a caller with a real
   * reason to step outside the four tones — the tone set is what keeps the
   * app's notifications reading as one system.
   */
  color?: string;
  action?: NotificationAction;
  /**
   * Renders the AJ mascot at 22px in place of the 6px dot. Only for messages
   * that genuinely come from the assistant, never as decoration.
   */
  mascot?: boolean;
  /**
   * Collapses repeats: queueing a notification whose `dedupeKey` matches one
   * already on screen restarts that one's timer instead of stacking a second
   * copy. Without it, a double-tapped save shows the same message twice.
   */
  dedupeKey?: string;
};

/** An input plus the identity the host assigns when it enqueues it. */
export type QueuedNotification = NotificationInput & { id: number };
