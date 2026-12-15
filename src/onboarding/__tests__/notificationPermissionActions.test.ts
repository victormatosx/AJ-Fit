import { describe, expect, it, vi } from 'vitest';
import { createNotificationPermissionActions } from '../notificationPermissionActions';
import type { PushPermissionStatus } from '../../services/pushNotifications';

function fixture(status: PushPermissionStatus = 'not-determined') {
  let active = true;
  const dependencies = {
    getStatus: vi.fn(async (): Promise<PushPermissionStatus> => status),
    requestPermission: vi.fn(async (): Promise<PushPermissionStatus> => 'granted'),
    onChoose: vi.fn(), onNext: vi.fn(), onBusy: vi.fn(), isActive: () => active,
  };
  return { dependencies, actions: createNotificationPermissionActions(dependencies), unmount: () => { active = false; } };
}

describe('optional notification onboarding actions', () => {
  it('is passive on construction/restoration', () => {
    const { dependencies } = fixture();
    expect(dependencies.getStatus).not.toHaveBeenCalled();
    expect(dependencies.requestPermission).not.toHaveBeenCalled();
  });
  it.each(['granted', 'denied'] as const)('advances after native %s', async (result) => {
    const { actions, dependencies } = fixture();
    dependencies.requestPermission.mockResolvedValue(result);
    await actions.enable();
    expect(dependencies.requestPermission).toHaveBeenCalledOnce();
    expect(dependencies.onChoose).toHaveBeenCalledWith('enable');
    expect(dependencies.onNext).toHaveBeenCalledOnce();
    expect(dependencies.onChoose.mock.invocationCallOrder[0]).toBeLessThan(dependencies.getStatus.mock.invocationCallOrder[0]!);
  });
  it.each(['granted', 'denied', 'unsupported', 'error'] as const)('does not prompt for existing status %s', async (status) => {
    const { actions, dependencies } = fixture(status);
    await actions.enable();
    expect(dependencies.requestPermission).not.toHaveBeenCalled();
    expect(dependencies.onNext).toHaveBeenCalledOnce();
  });
  it('skips immediately without any permission API or native denial', () => {
    const { actions, dependencies } = fixture();
    actions.skip();
    expect(dependencies.onChoose).toHaveBeenCalledWith('skip');
    expect(dependencies.onNext).toHaveBeenCalledOnce();
    expect(dependencies.getStatus).not.toHaveBeenCalled();
    expect(dependencies.requestPermission).not.toHaveBeenCalled();
  });
  it('ignores repeated taps and competing skip while the prompt is pending', async () => {
    const { actions, dependencies } = fixture();
    let resolve!: (status: PushPermissionStatus) => void;
    dependencies.requestPermission.mockImplementation(() => new Promise((done) => { resolve = done; }));
    const first = actions.enable();
    await Promise.resolve();
    await actions.enable();
    actions.skip();
    expect(dependencies.onNext).not.toHaveBeenCalled();
    resolve('denied'); await first;
    actions.skip(); await actions.enable();
    expect(dependencies.requestPermission).toHaveBeenCalledOnce();
    expect(dependencies.onNext).toHaveBeenCalledOnce();
  });
  it.each(['getStatus', 'requestPermission'] as const)('continues on %s failure, including offline errors', async (method) => {
    const { actions, dependencies } = fixture();
    dependencies[method].mockRejectedValue(new Error('offline/unavailable'));
    await actions.enable();
    expect(dependencies.onNext).toHaveBeenCalledOnce();
    expect(dependencies.onBusy).toHaveBeenLastCalledWith(false);
  });
  it('does not navigate a disposed screen and re-entry checks the OS again', async () => {
    const first = fixture();
    let resolve!: (status: PushPermissionStatus) => void;
    first.dependencies.requestPermission.mockImplementation(() => new Promise((done) => { resolve = done; }));
    const pending = first.actions.enable(); await Promise.resolve();
    first.unmount(); resolve('granted'); await pending;
    expect(first.dependencies.onNext).not.toHaveBeenCalled();
    const restored = fixture('granted');
    expect(restored.dependencies.getStatus).not.toHaveBeenCalled();
    await restored.actions.enable();
    expect(restored.dependencies.requestPermission).not.toHaveBeenCalled();
    expect(restored.dependencies.onNext).toHaveBeenCalledOnce();
  });
});
