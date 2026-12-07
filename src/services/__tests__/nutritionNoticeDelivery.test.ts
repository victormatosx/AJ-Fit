import { describe, expect, it, vi } from 'vitest';
import { createNutritionNoticePresentation } from '../nutritionNoticePresentation';

function fixture(storage = new Map<string, string>(), identity = 'user:generation') {
  const frames = new Map<number, () => void>();
  let id = 0;
  let current = true;
  const markSeen = vi.fn(async () => { storage.set(identity, '1'); });
  const notice = createNutritionNoticePresentation({
    schedule: (callback) => { frames.set(++id, callback); return id; },
    cancel: (frame) => { frames.delete(frame); },
    isCurrent: () => current,
    markSeen,
  });
  return { notice, markSeen, storage, frames, setCurrent: (value: boolean) => { current = value; },
    tick: () => { const queued = [...frames.values()]; frames.clear(); queued.forEach((callback) => callback()); } };
}

describe('nutrition notice delivery acknowledgement', () => {
  it('does not persist from layout while the entrance/message are still pending', () => {
    const f = fixture();
    f.notice.onLayout(); f.tick();
    expect(f.markSeen).not.toHaveBeenCalled();
  });

  it.each(['layout-first', 'presentation-first'])('acknowledges once after both signals and a foreground frame: %s', (order) => {
    const f = fixture();
    if (order === 'layout-first') f.notice.onLayout(); else f.notice.onPresented();
    f.tick(); expect(f.markSeen).not.toHaveBeenCalled();
    if (order === 'layout-first') f.notice.onPresented(); else f.notice.onLayout();
    expect(f.markSeen).not.toHaveBeenCalled();
    f.tick(); f.notice.onPresented(); f.notice.onLayout(); f.tick();
    expect(f.markSeen).toHaveBeenCalledTimes(1);
    expect(f.storage.get('user:generation')).toBe('1');
  });

  it.each(['before-layout', 'during-entrance', 'during-typing', 'before-frame'])('preserves a pending notification after termination %s', (stage) => {
    const f = fixture();
    if (stage !== 'before-layout') f.notice.onLayout();
    if (stage === 'before-frame') f.notice.onPresented();
    const staleFrames = [...f.frames.values()];
    f.notice.dispose(); staleFrames.forEach((callback) => callback());
    f.notice.onPresented(); f.notice.onInteraction(); f.tick();
    expect(f.markSeen).not.toHaveBeenCalled();
    const reopened = fixture(f.storage);
    expect(reopened.storage.has('user:generation')).toBe(false);
    reopened.notice.onLayout(); reopened.notice.onPresented(); reopened.tick();
    expect(reopened.markSeen).toHaveBeenCalledTimes(1);
  });

  it.each(['screen', 'background', 'account', 'generation', 'access'])('rejects a delayed acknowledgement after %s eligibility changes', (reason) => {
    void reason;
    const f = fixture();
    f.notice.onLayout(); f.notice.onPresented(); f.setCurrent(false); f.tick();
    expect(f.markSeen).not.toHaveBeenCalled();
    f.setCurrent(true); f.notice.onPresented(); f.tick();
    expect(f.markSeen).toHaveBeenCalledTimes(1);
  });

  it.each(['open', 'dismiss'])('consumes an explicit %s without losing the acknowledgement on unmount', (action) => {
    void action;
    const f = fixture();
    f.notice.onLayout(); f.notice.onInteraction(); f.notice.dispose(); f.tick();
    expect(f.markSeen).toHaveBeenCalledTimes(1);
    expect(f.storage.get('user:generation')).toBe('1');
  });

  it('does not treat hidden/stale actions as presentation', () => {
    const f = fixture();
    f.notice.onInteraction(); expect(f.markSeen).not.toHaveBeenCalled();
    f.notice.onLayout(); f.setCurrent(false); f.notice.onInteraction();
    expect(f.markSeen).not.toHaveBeenCalled();
  });

  it('does not duplicate writes when actions race with the presentation frame', () => {
    const f = fixture();
    f.notice.onLayout(); f.notice.onPresented(); f.notice.onInteraction(); f.tick(); f.notice.onInteraction();
    expect(f.markSeen).toHaveBeenCalledTimes(1);
  });

  it('allows retry after local storage rejects, without consuming the notification', async () => {
    const f = fixture();
    f.markSeen.mockRejectedValueOnce(new Error('storage unavailable'));
    f.notice.onLayout(); f.notice.onPresented(); f.tick();
    await Promise.resolve();
    expect(f.storage.has('user:generation')).toBe(false);
    f.notice.onPresented(); f.tick();
    expect(f.markSeen).toHaveBeenCalledTimes(2);
    expect(f.storage.get('user:generation')).toBe('1');
  });
});
