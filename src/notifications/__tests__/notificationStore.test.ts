import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  clearNotifications,
  dismissNotification,
  getNotificationsSnapshot,
  notify,
  resetNotificationStoreForTests,
  subscribeToNotifications,
} from '../notificationStore';

const titles = () => getNotificationsSnapshot().map((item) => item.title);
const visible = () => getNotificationsSnapshot().filter((item) => !item.leaving);

describe('notification store — queue', () => {
  beforeEach(() => resetNotificationStoreForTests());

  it('puts the newest notification on top of the stack', () => {
    notify({ title: 'primeira' });
    notify({ title: 'segunda' });

    expect(titles()).toEqual(['segunda', 'primeira']);
  });

  it('never shows more than two at once — the oldest is told to leave', () => {
    notify({ title: 'primeira' });
    notify({ title: 'segunda' });
    notify({ title: 'terceira' });

    expect(visible().map((item) => item.title)).toEqual(['terceira', 'segunda']);
    // Still queued, so its host can animate it out instead of dropping a frame.
    const oldest = getNotificationsSnapshot().find((item) => item.title === 'primeira');
    expect(oldest?.leaving).toBe(true);
  });

  it('keeps the evicted card out of the visible count while it animates away', () => {
    notify({ title: 'a' });
    notify({ title: 'b' });
    notify({ title: 'c' });
    // A fourth arriving before the evicted one finished leaving must not be
    // held back by it — only non-leaving cards count against the cap.
    notify({ title: 'd' });

    expect(visible().map((item) => item.title)).toEqual(['d', 'c']);
  });

  it('assigns every notification a distinct id', () => {
    notify({ title: 'a' });
    notify({ title: 'a' });

    const [first, second] = getNotificationsSnapshot();
    expect(first.id).not.toBe(second.id);
  });
});

describe('notification store — dedupe', () => {
  beforeEach(() => resetNotificationStoreForTests());

  it('replaces a notification sharing a dedupeKey instead of stacking a copy', () => {
    notify({ title: 'Não foi possível salvar', dedupeKey: 'nutrition.saveFailed' });
    notify({ title: 'Não foi possível salvar', dedupeKey: 'nutrition.saveFailed' });

    expect(getNotificationsSnapshot()).toHaveLength(1);
  });

  it('remounts the replacement — a new id is what replays the entrance and restarts the 5s timer', () => {
    notify({ title: 'repetida', dedupeKey: 'k' });
    const firstId = getNotificationsSnapshot()[0].id;
    notify({ title: 'repetida', dedupeKey: 'k' });

    expect(getNotificationsSnapshot()[0].id).not.toBe(firstId);
  });

  it('leaves notifications without a dedupeKey alone', () => {
    notify({ title: 'igual' });
    notify({ title: 'igual' });

    expect(getNotificationsSnapshot()).toHaveLength(2);
  });
});

describe('notification store — subscription', () => {
  beforeEach(() => resetNotificationStoreForTests());

  it('notifies subscribers on every change and stops after unsubscribe', () => {
    const listener = vi.fn();
    const unsubscribe = subscribeToNotifications(listener);

    notify({ title: 'a' });
    expect(listener).toHaveBeenCalledTimes(1);

    unsubscribe();
    notify({ title: 'b' });
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('keeps the snapshot reference stable when nothing changed', () => {
    notify({ title: 'a' });
    const snapshot = getNotificationsSnapshot();

    // Dismissing an id that is not queued must not emit a new array, or
    // `useSyncExternalStore` would re-render the host on every call.
    dismissNotification(9999);
    expect(getNotificationsSnapshot()).toBe(snapshot);
  });

  it('emitting with no subscriber mounted is a no-op, never a throw', () => {
    expect(() => notify({ title: 'sem host' })).not.toThrow();
  });
});

describe('notification store — removal', () => {
  beforeEach(() => resetNotificationStoreForTests());

  it('dismiss removes only the requested id', () => {
    notify({ title: 'a' });
    notify({ title: 'b' });
    const target = getNotificationsSnapshot().find((item) => item.title === 'a');

    dismissNotification(target!.id);

    expect(titles()).toEqual(['b']);
  });

  it('clear empties the queue', () => {
    notify({ title: 'a' });
    notify({ title: 'b' });

    clearNotifications();

    expect(getNotificationsSnapshot()).toEqual([]);
  });
});
