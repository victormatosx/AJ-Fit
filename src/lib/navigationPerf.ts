/** Opt-in at bundle time, including Release. Never enable in store bundles. */
export const NAV_PERF_BUILD = process.env.EXPO_PUBLIC_NAV_PERF === '1';

export const NAV_SCREENS = ['home', 'workout', 'nutrition', 'progress', 'profile', 'execution', 'shell', 'navbar'] as const;
export type NavScreen = typeof NAV_SCREENS[number];
export type NavDataState = 'loading' | 'ready' | 'partial' | 'error';
export const NAV_SCENARIOS = ['cold', 'warm', 'rapid', 'same-tab', 'active-workout', 'generation', 'prewarm', 'offline', 'slow-network'] as const;
export type NavScenario = typeof NAV_SCENARIOS[number];
export const NAV_SOURCES = [
  'assessments', 'health-weights', 'workout-executions', 'nutrition-plans',
  'nutrition-diary', 'nutrition-generation', 'nutrition-rollout', 'nutrition-shell',
  'nutrition-preferences', 'nutrition-context', 'workout-programs', 'user-profile',
  'schedule-config', 'support-inbox', 'activity', 'frequency', 'daily-streak',
  'home-streak', 'evolution', 'exercise-catalog', 'other',
  'session-tick', 'rest-tick', 'generation-pose', 'flame-loop', 'skeleton-loop',
] as const;
export type NavSource = typeof NAV_SOURCES[number];
export type NavEventKind =
  | 'capture_start' | 'capture_stop' | 'touch_start_js' | 'press_in_js' | 'press_out_js'
  | 'handler' | 'selection_requested' | 'selection_commit' | 'superseded' | 'same_tab'
  | 'render_attempt' | 'mount_effect' | 'unmount_effect' | 'screen_commit' | 'react_profiler'
  | 'navbar_commit' | 'frame_opportunity_2raf' | 'useful_frame_opportunity_2raf' | 'data_available'
  | 'query_start' | 'query_result' | 'query_error' | 'listener_start' | 'listener_existing' | 'listener_stop'
  | 'listener_result' | 'listener_error' | 'callback_end' | 'work' | 'work_start' | 'work_existing' | 'work_stop'
  | 'prewarm_scheduled' | 'prewarm_dispatch' | 'prewarm_cancel' | 'visibility';

/** Closed schema: never pass SDK objects, paths, URLs, IDs, errors or data. */
export interface NavEvent {
  seq: number;
  at: number;
  kind: NavEventKind;
  evidence: 'js_observed' | 'react_observed' | 'approximation';
  attempt?: number;
  screen?: NavScreen;
  source?: NavSource;
  operation?: number;
  instance?: number;
  active?: boolean;
  data?: NavDataState;
  ms?: number;
  count?: number;
  nativeTimestamp?: number;
  cause?: 'focus' | 'temporal';
  phase?: 'mount' | 'update' | 'nested-update';
  route?: string;
}

type EventInput = Omit<NavEvent, 'seq' | 'at' | 'evidence'> & { evidence?: NavEvent['evidence'] };
interface Attempt { id: number; target: NavScreen; handled: boolean; committed?: boolean }
interface CaptureMetadata { scenario: NavScenario; platform: 'ios' | 'android' | 'web' | 'other'; build: 'development' | 'release' }

/** Pure recorder, dependency-injected for tests. No I/O, timers or React state. */
export function createNavigationPerf(enabled: boolean, now: () => number, capacity = 12000) {
  let recording = false;
  let epoch = 0;
  let generation = 0;
  let sequence = 0;
  let ids = 0;
  let overwritten = 0;
  let buffer: NavEvent[] = [];
  let metadata: CaptureMetadata | null = null;
  let latest: Attempt | undefined;
  let selected: NavScreen = 'home';
  let foreground = true;
  let covered = false;
  let executionVisible = false;
  let focusCause: NavScreen | undefined;
  const available = new Set<string>();
  const listeners = new Map<number, { source: NavSource; screen?: NavScreen }>();
  const loops = new Map<number, { source: NavSource; screen: NavScreen }>();
  let untrackedListeners = 0;
  let untrackedLoops = 0;
  const sourceSet = new Set<string>(NAV_SOURCES);
  const routes = new Set(['PROGRESS', 'PROFILE', 'SETTINGS', 'SECURITY', 'NOTIFICATION_SETTINGS', 'ASSESSMENT', 'EDIT_PROFILE', 'SUPPORT', 'SUBSCRIPTION_CENTER', 'CHANGE_PASSWORD', 'DELETE_ACCOUNT']);
  const visibility = (screen?: NavScreen) => foreground && !covered &&
    (screen === 'shell' || screen === 'navbar' || (screen === 'execution' ? selected === 'workout' && executionVisible : selected === screen && !(screen === 'workout' && executionVisible)));
  function emit(event: EventInput) {
    if (!recording) return;
    if (event.kind === 'screen_commit' && event.active && latest && latest.id === event.attempt && latest.target === event.screen) latest.committed = true;
    const item: NavEvent = { ...event, seq: sequence++, at: now() - epoch, evidence: event.evidence ?? 'js_observed' };
    if (item.source && !sourceSet.has(item.source)) item.source = 'other';
    if (item.route && !routes.has(item.route)) delete item.route;
    if (buffer.length < capacity) buffer.push(item);
    else { buffer[item.seq % capacity] = item; overwritten++; }
  }
  function currentAttempt(screen?: NavScreen) {
    return latest?.handled && (screen === undefined || latest.target === screen) ? latest.id : undefined;
  }
  return {
    enabled,
    isRecording: () => recording,
    generation: () => generation,
    clock: now,
    visible: visibility,
    attempt: currentAttempt,
    nextInstance: () => recording ? ++ids : 0,
    emit,
    start(next: CaptureMetadata) {
      if (!enabled) return;
      generation++; epoch = now(); sequence = 0; overwritten = 0; buffer = [];
      latest = undefined; available.clear(); metadata = { ...next }; recording = true;
      emit({ kind: 'capture_start' });
      listeners.forEach((value, operation) => emit({ ...value, operation, kind: 'listener_existing', cause: 'temporal', active: value.screen ? visibility(value.screen) : undefined }));
      loops.forEach((value, operation) => emit({ ...value, operation, kind: 'work_existing', active: visibility(value.screen) }));
    },
    stop() { emit({ kind: 'capture_stop' }); recording = false; },
    reset() { recording = false; generation++; buffer = []; latest = undefined; available.clear(); metadata = null; },
    snapshot() {
      return { schema: 1, metadata, capacity, overwritten, untrackedListeners, untrackedLoops, recording, clock: 'performance.now (JS monotonic)',
        nativePresentationMeasured: false, events: buffer.slice().sort((a, b) => a.seq - b.seq) };
    },
    touch(target: NavScreen, nativeTimestamp?: number) {
      if (!recording) return;
      if (latest && !latest.committed) emit({ kind: 'superseded', attempt: latest.id, screen: latest.target });
      latest = { id: ++ids, target, handled: false };
      emit({ kind: 'touch_start_js', attempt: latest.id, screen: target, nativeTimestamp });
    },
    press(kind: 'press_in_js' | 'press_out_js', target: NavScreen) {
      emit({ kind, screen: target, attempt: latest?.target === target ? latest.id : undefined });
    },
    handler(target: NavScreen) {
      if (!recording) return;
      if (!latest || latest.target !== target || latest.handled) latest = { id: ++ids, target, handled: false };
      latest.handled = true;
      emit({ kind: 'handler', attempt: latest.id, screen: target });
      emit({ kind: target === selected ? 'same_tab' : 'selection_requested', attempt: latest.id, screen: target });
    },
    selection(screen: NavScreen) {
      selected = screen;
      emit({ kind: 'selection_commit', screen, attempt: currentAttempt(screen), evidence: 'react_observed' });
    },
    visibility(fg: boolean, overlay: boolean, execution: boolean) {
      foreground = fg; covered = overlay; executionVisible = execution;
      emit({ kind: 'visibility', screen: selected, active: visibility(selected) });
    },
    foreground(active: boolean) { foreground = active; emit({ kind: 'visibility', screen: selected, active: visibility(selected) }); },
    data(screen: NavScreen, state: NavDataState, active: boolean) {
      if (!recording || state !== 'ready' || !active) return;
      const attempt = currentAttempt(screen);
      const key = `${screen}:${attempt ?? 'initial'}`;
      if (available.has(key)) return;
      // Only the latest navigation per screen is useful; bound this auxiliary set too.
      if (available.size > 100) available.clear();
      available.add(key);
      emit({ kind: 'data_available', screen, attempt, data: state, evidence: 'react_observed' });
    },
    focus<T>(screen: NavScreen, task: () => T): T {
      if (!recording) return task();
      const previous = focusCause;
      focusCause = screen;
      try { return task(); } finally { focusCause = previous; }
    },
    operation(source: NavSource, owner?: NavScreen, listener = false) {
      if (!enabled || (!recording && !listener)) return undefined;
      const operation = ++ids;
      const operationGeneration = generation;
      const screen = focusCause ?? owner;
      const attempt = currentAttempt(focusCause);
      const cause = focusCause ? 'focus' as const : 'temporal' as const;
      const start = now();
      const base = { source, screen, operation, attempt, cause };
      let ended = false;
      if (listener) {
        if (listeners.size < 256) listeners.set(operation, { source, screen });
        else untrackedListeners++;
      }
      const currentBase = () => operationGeneration === generation ? base : { ...base, attempt: undefined, cause: 'temporal' as const };
      emit({ ...base, kind: listener ? 'listener_start' : 'query_start', active: screen ? visibility(screen) : undefined });
      return {
        result(error = false) {
          if (ended || (!listener && operationGeneration !== generation)) return;
          emit({ ...currentBase(), kind: listener ? (error ? 'listener_error' : 'listener_result') : (error ? 'query_error' : 'query_result'), ms: now() - start, active: screen ? visibility(screen) : undefined });
          if (listener && error) {
            ended = true;
            if (!listeners.delete(operation)) untrackedListeners = Math.max(0, untrackedListeners - 1);
          }
        },
        callback(ms: number) {
          if (listener || operationGeneration === generation) emit({ ...currentBase(), kind: 'callback_end', ms, active: screen ? visibility(screen) : undefined });
        },
        stop() {
          if (ended) return;
          ended = true;
          if (!listeners.delete(operation)) untrackedListeners = Math.max(0, untrackedListeners - 1);
          emit({ ...currentBase(), kind: 'listener_stop', active: screen ? visibility(screen) : undefined });
        },
      };
    },
    work(screen: NavScreen, source: NavSource) {
      emit({ kind: 'work', screen, source, active: visibility(screen), attempt: currentAttempt() });
    },
    loop(screen: NavScreen, source: NavSource) {
      if (!enabled) return undefined;
      const operation = ++ids;
      if (loops.size < 256) loops.set(operation, { source, screen });
      else untrackedLoops++;
      let stopped = false;
      emit({ kind: 'work_start', screen, source, operation, active: visibility(screen) });
      return () => {
        if (stopped) return;
        stopped = true;
        if (!loops.delete(operation)) untrackedLoops = Math.max(0, untrackedLoops - 1);
        emit({ kind: 'work_stop', screen, source, operation, active: visibility(screen) });
      };
    },
  };
}

export const navigationPerf = createNavigationPerf(NAV_PERF_BUILD, () => performance.now());
