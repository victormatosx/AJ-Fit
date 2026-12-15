import {
  NOTIFICATION_MAX_VISIBLE,
} from '../components/notifications/notificationMotion';
import type { NotificationInput, QueuedNotification } from './types';

/**
 * The single queue behind every in-app notification.
 *
 * It lives in a module, not in React context, for two reasons:
 *
 *  1. Callers are as often `.catch()` handlers and service functions as they
 *     are components — `notify(...)` is called from inside
 *     `removeDiaryEntry(...).catch(...)`, which has no access to context.
 *  2. The queue has to be shared by MORE THAN ONE host. React Native's
 *     `Modal` renders into its own native hierarchy, so a host mounted at
 *     the app root is invisible behind any open `Modal` screen — and a
 *     transparent `Modal` host is not an option either, because RN overrides
 *     no `hitTest` on iOS, so it would swallow every touch on the screen for
 *     the notification's whole lifetime. The answer is to let a modal screen
 *     mount its own `<NotificationHost />`: because they all read THIS
 *     store, they show the same queue and a dismissal in one is a dismissal
 *     everywhere.
 *
 * Emitting with no host mounted is a no-op, never an error: a notification
 * is feedback, and crashing a `.catch()` handler because the UI is mid
 * teardown would turn a recoverable failure into a real one.
 */

/** An item plus the queue bookkeeping the hosts need to render it. */
export type StoredNotification = QueuedNotification & {
  /**
   * True once the cap has evicted this item: it stays in the queue so its
   * host can play the exit animation, and leaves for real on `dismiss`.
   */
  leaving: boolean;
};

type Listener = () => void;

const listeners = new Set<Listener>();
let items: readonly StoredNotification[] = [];
let nextId = 1;

function emit(next: readonly StoredNotification[]): void {
  items = next;
  for (const listener of [...listeners]) listener();
}

/**
 * Shows an in-app notification. Safe to call from anywhere, at any time,
 * including with no host mounted.
 */
export function notify(input: NotificationInput): void {
  const entry: StoredNotification = { ...input, id: nextId++, leaving: false };

  // A repeat of something already on screen replaces it rather than stacking
  // a second copy — the replacement remounts, so the entrance replays and
  // the 5s timer restarts, which is what "it happened again" should look
  // like. Without this, a double-tapped save shows the message twice.
  const deduped = entry.dedupeKey
    ? items.filter((item) => item.dedupeKey !== entry.dedupeKey)
    : items;

  // Newest first — index 0 renders at the top of the stack.
  const next = [entry, ...deduped];

  // Over the cap, the OLDEST still-visible card is told to leave. It is not
  // spliced out here: dropping it from the array would make it disappear in
  // one frame instead of animating out.
  const visible = next.filter((item) => !item.leaving);
  const overflow = visible.slice(NOTIFICATION_MAX_VISIBLE);
  emit(
    overflow.length === 0
      ? next
      : next.map((item) => (overflow.includes(item) ? { ...item, leaving: true } : item)),
  );
}

/** Removes an item for good. Called by a host once its exit finishes. */
export function dismissNotification(id: number): void {
  if (!items.some((item) => item.id === id)) return;
  emit(items.filter((item) => item.id !== id));
}

/** Clears the queue with no exit animation. For logout/account switches. */
export function clearNotifications(): void {
  if (items.length === 0) return;
  emit([]);
}

export function subscribeToNotifications(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Stable snapshot for `useSyncExternalStore` — identity only changes on a real change. */
export function getNotificationsSnapshot(): readonly StoredNotification[] {
  return items;
}

/** Test seam only — never called by app code. */
export function resetNotificationStoreForTests(): void {
  listeners.clear();
  items = [];
  nextId = 1;
}
