import { useEffect, useLayoutEffect, useRef, type ProfilerOnRenderCallback } from 'react';
import { AppState } from 'react-native';
import { useIsScreenActive } from '../../state/ScreenActivity';
import { NAV_PERF_BUILD, navigationPerf, type NavDataState, type NavScreen } from '../../lib/navigationPerf';

function useEnabledScreenPerf(screen: NavScreen, data: NavDataState, activeOverride?: boolean) {
  const contextActive = useIsScreenActive();
  const active = activeOverride ?? contextActive;
  const instance = useRef(0);
  const render = useRef(0);
  const frame = useRef<{ key: string; handles: number[] }>({ key: '', handles: [] });
  if (navigationPerf.isRecording()) {
    if (!instance.current) instance.current = navigationPerf.nextInstance();
    navigationPerf.emit({ kind: 'render_attempt', screen, instance: instance.current,
      count: ++render.current, active, attempt: navigationPerf.attempt(screen), data });
  }
  useEffect(() => {
    navigationPerf.emit({ kind: 'mount_effect', screen, instance: instance.current, evidence: 'react_observed' });
    return () => {
      navigationPerf.emit({ kind: 'unmount_effect', screen, instance: instance.current, evidence: 'react_observed' });
      frame.current.handles.forEach(cancelAnimationFrame);
      frame.current = { key: '', handles: [] }; // allow Strict Mode effect replay to reschedule
    };
  }, [screen]);
  useLayoutEffect(() => {
    if (!navigationPerf.isRecording()) return;
    const attempt = navigationPerf.attempt(screen);
    const generation = navigationPerf.generation();
    navigationPerf.emit({ kind: 'screen_commit', screen, instance: instance.current,
      count: render.current, active, data, attempt, evidence: 'react_observed' });
    navigationPerf.data(screen, data, active);
    const key = `${generation}:${attempt}:${active}:${data === 'ready'}`;
    if (frame.current.key === key) return;
    frame.current.handles.forEach(cancelAnimationFrame);
    frame.current = { key, handles: [] };
    if (!active || attempt === undefined) return;
    frame.current.handles.push(requestAnimationFrame(() => {
      frame.current.handles.push(requestAnimationFrame(() => {
        if (generation !== navigationPerf.generation() || navigationPerf.attempt(screen) !== attempt || !navigationPerf.visible(screen)) return;
        navigationPerf.emit({ kind: 'frame_opportunity_2raf', screen, attempt, evidence: 'approximation' });
        if (data === 'ready') navigationPerf.emit({ kind: 'useful_frame_opportunity_2raf', screen, attempt, data, evidence: 'approximation' });
      }));
    }));
  });
}

/** Disabled bundles install no hooks, effects, timers or Profiler boundaries. */
export const useScreenNavigationPerf = NAV_PERF_BUILD ? useEnabledScreenPerf : (_screen: NavScreen, _data: NavDataState, _active?: boolean) => {};

function useEnabledSelection(tab: NavScreen) {
  useLayoutEffect(() => { navigationPerf.selection(tab); }, [tab]);
}
export const useNavigationSelectionPerf = NAV_PERF_BUILD ? useEnabledSelection : (_tab: NavScreen) => {};

function useEnabledNavbar(tab: NavScreen) {
  useLayoutEffect(() => {
    if (!navigationPerf.isRecording()) return;
    navigationPerf.emit({ kind: 'navbar_commit', screen: tab, attempt: navigationPerf.attempt(tab), evidence: 'react_observed' });
  });
}
export const useNavbarNavigationPerf = NAV_PERF_BUILD ? useEnabledNavbar : (_tab: NavScreen) => {};

function useEnabledVisibility(covered: boolean, execution: boolean) {
  useLayoutEffect(() => { navigationPerf.visibility(AppState.currentState === 'active', covered, execution); }, [covered, execution]);
}
export const useNavigationVisibilityPerf = NAV_PERF_BUILD ? useEnabledVisibility : (_covered: boolean, _execution: boolean) => {};

/** In normal Release React disables this callback; hook commits still work. */
export function createNavigationProfilerObserver(active: boolean): ProfilerOnRenderCallback {
  // Capture the wrapper's committed activity; the parent's selection effect
  // can run AFTER this child callback during the same commit.
  return (id, phase, actualDuration) => {
    navigationPerf.emit({ kind: 'react_profiler', screen: id as NavScreen, phase,
      ms: actualDuration, active,
      attempt: navigationPerf.attempt(), evidence: 'react_observed' });
  };
}
