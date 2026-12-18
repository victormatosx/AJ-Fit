import { afterEach, describe, expect, it, vi } from 'vitest';

// Hook lifecycle harness only; this does not render RN or measure a native frame.
const harness = vi.hoisted(() => ({
  refs: [] as { current: unknown }[], index: 0, active: true,
  layouts: [] as (() => void)[], mounts: [] as (() => void | (() => void))[],
}));
vi.mock('react', () => ({
  useRef: (value: unknown) => { const index = harness.index++; return harness.refs[index] ??= { current: value }; },
  useLayoutEffect: (callback: () => void) => { harness.layouts.push(callback); },
  useEffect: (callback: () => void | (() => void)) => { harness.mounts.push(callback); },
}));
vi.mock('react-native', () => ({ AppState: { currentState: 'active' } }));
vi.mock('../../../state/ScreenActivity', () => ({ useIsScreenActive: () => harness.active }));
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.resetModules(); });

async function setup(enabled = true) {
  vi.resetModules(); vi.stubEnv('EXPO_PUBLIC_NAV_PERF', enabled ? '1' : '0');
  harness.refs = []; harness.index = 0; harness.active = true; harness.layouts = []; harness.mounts = [];
  let id = 0; const pending = new Map<number, FrameRequestCallback>();
  const raf = vi.fn((callback: FrameRequestCallback) => { pending.set(++id, callback); return id; });
  vi.stubGlobal('requestAnimationFrame', raf);
  vi.stubGlobal('cancelAnimationFrame', (handle: number) => pending.delete(handle));
  const { navigationPerf } = await import('../../../lib/navigationPerf');
  const { useScreenNavigationPerf } = await import('../useNavigationPerf');
  navigationPerf.start({ scenario: 'warm', platform: 'ios', build: 'release' });
  const RenderHookHarness = (ready: boolean) => {
    harness.index = 0; harness.layouts = [];
    useScreenNavigationPerf('progress', ready ? 'ready' : 'loading');
    harness.layouts.forEach(effect => effect());
  };
  const flush = () => { const batch = [...pending.values()]; pending.clear(); batch.forEach(callback => callback(0)); };
  return { navigationPerf, render: RenderHookHarness, flush, raf, pending };
}

describe('screen telemetry lifecycle', () => {
  it('installs no refs, effects or RAF when the build gate is off', async () => {
    const { render, raf } = await setup(false); render(true);
    expect(harness.refs).toHaveLength(0); expect(harness.mounts).toHaveLength(0); expect(raf).not.toHaveBeenCalled();
  });
  it('records commit while loading and separately observes data availability', async () => {
    const { render, navigationPerf, flush } = await setup();
    navigationPerf.handler('progress'); navigationPerf.selection('progress');
    render(false); flush(); flush();
    expect(navigationPerf.snapshot().events.map(e => e.kind)).toContain('screen_commit');
    expect(navigationPerf.snapshot().events.map(e => e.kind)).not.toContain('data_available');
    render(true); flush(); flush();
    const events = navigationPerf.snapshot().events;
    expect(events.filter(e => e.kind === 'data_available')).toHaveLength(1);
    expect(events.find(e => e.kind === 'useful_frame_opportunity_2raf')?.evidence).toBe('approximation');
  });
  it('does not emit an old RAF candidate after a rapid superseding request', async () => {
    const { render, navigationPerf, flush } = await setup();
    navigationPerf.handler('progress'); navigationPerf.selection('progress'); render(true);
    flush(); navigationPerf.touch('nutrition'); navigationPerf.handler('nutrition'); flush();
    expect(navigationPerf.snapshot().events.some(e => e.kind === 'frame_opportunity_2raf')).toBe(false);
  });
  it('cancels candidates on blur, and suppresses candidates after background', async () => {
    const { render, navigationPerf, flush, pending } = await setup();
    navigationPerf.handler('progress'); navigationPerf.selection('progress'); render(true);
    harness.active = false; render(true); expect(pending.size).toBe(0);
    harness.active = true; render(true); navigationPerf.foreground(false); flush(); flush();
    expect(navigationPerf.snapshot().events.some(e => e.kind === 'frame_opportunity_2raf')).toBe(false);
  });
  it('uses the committed wrapper activity for Profiler before parent selection effects run', async () => {
    const { navigationPerf } = await setup();
    const { createNavigationProfilerObserver } = await import('../useNavigationPerf');
    navigationPerf.selection('home');
    createNavigationProfilerObserver(true)('progress', 'update', 2, 3, 0, 0);
    createNavigationProfilerObserver(false)('home', 'update', 2, 3, 0, 0);
    expect(navigationPerf.snapshot().events.filter(e => e.kind === 'react_profiler').map(e => e.active)).toEqual([true, false]);
  });
  it('reschedules a candidate after Strict Mode replays mount cleanup/setup', async () => {
    const { render, navigationPerf, flush, pending } = await setup();
    navigationPerf.handler('progress'); navigationPerf.selection('progress'); render(true);
    const cleanup = harness.mounts[0]();
    if (cleanup) cleanup();
    expect(pending.size).toBe(0);
    render(true); flush(); flush();
    expect(navigationPerf.snapshot().events.some(e => e.kind === 'useful_frame_opportunity_2raf')).toBe(true);
  });
});
