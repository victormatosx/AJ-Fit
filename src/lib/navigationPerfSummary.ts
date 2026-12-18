import type { createNavigationPerf, NavEvent } from './navigationPerf';

export type NavigationCapture = ReturnType<ReturnType<typeof createNavigationPerf>['snapshot']>;

export function percentiles(values: number[]) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  const n = sorted.length;
  if (!n) return { n: 0, median: null, p95: null, p99: null };
  const rank = (p: number) => sorted[Math.max(0, Math.ceil(p * n) - 1)];
  return { n, median: n % 2 ? sorted[(n - 1) / 2] : (sorted[n / 2 - 1] + sorted[n / 2]) / 2,
    p95: rank(0.95), p99: rank(0.99) };
}

/** Summaries never equate callback/commit/RAF latency with native presentation. */
export function summarizeNavigationCapture(capture: NavigationCapture) {
  if (capture.schema !== 1 || !Array.isArray(capture.events)) throw new Error('Unsupported navigation capture');
  const attempts = new Map<number, NavEvent[]>();
  const screens = new Map<string, { renders: number; commits: number; inactiveCommits: number; instances: Set<number>; mountEffects: number; cleanupEffects: number }>();
  const counts: Record<string, number> = {};
  for (const event of capture.events) {
    counts[event.kind] = (counts[event.kind] ?? 0) + 1;
    if (event.attempt !== undefined) {
      const list = attempts.get(event.attempt) ?? [];
      list.push(event); attempts.set(event.attempt, list);
    }
    if (event.screen) {
      const item = screens.get(event.screen) ?? { renders: 0, commits: 0, inactiveCommits: 0, instances: new Set<number>(), mountEffects: 0, cleanupEffects: 0 };
      if (event.kind === 'render_attempt') item.renders++;
      if (event.kind === 'screen_commit') {
        item.commits++;
        if (event.instance) item.instances.add(event.instance);
        if (event.active === false) item.inactiveCommits++;
      }
      if (event.kind === 'mount_effect') item.mountEffects++;
      if (event.kind === 'unmount_effect') item.cleanupEffects++;
      screens.set(event.screen, item);
    }
  }
  const groups = new Map<string, { handlers: number; sameTab: number; superseded: number; missingCommit: number; values: Record<string, number[]> }>();
  for (const events of attempts.values()) {
    const handler = events.find(e => e.kind === 'handler');
    if (!handler) continue; // abandoned touch, not a completed navigation request
    const touch = events.find(e => e.kind === 'touch_start_js');
    const key = `${handler.screen}:${touch ? 'touch-js' : 'handler-only'}`;
    const group = groups.get(key) ?? { handlers: 0, sameTab: 0, superseded: 0, missingCommit: 0, values: {} };
    groups.set(key, group); group.handlers++;
    if (events.some(e => e.kind === 'same_tab')) { group.sameTab++; continue; }
    if (events.some(e => e.kind === 'superseded')) { group.superseded++; continue; }
    const commit = events.find(e => e.kind === 'screen_commit' && e.screen === handler.screen && e.active);
    if (!commit) group.missingCommit++;
    const add = (metric: string, end: NavEvent | undefined, start = handler) => {
      if (!end || end.at < start.at) return;
      (group.values[metric] ??= []).push(end.at - start.at);
    };
    if (touch) add('touch_js_to_handler', handler, touch);
    add('handler_to_screen_commit', commit);
    add('handler_to_selection_commit', events.find(e => e.kind === 'selection_commit' && e.screen === handler.screen));
    add('handler_to_navbar_commit', events.find(e => e.kind === 'navbar_commit' && e.screen === handler.screen));
    add('handler_to_data_available_commit', events.find(e => e.kind === 'data_available' && e.screen === handler.screen));
    add('handler_to_2raf_opportunity_APPROXIMATION', events.find(e => e.kind === 'frame_opportunity_2raf' && e.screen === handler.screen));
    add('handler_to_useful_2raf_opportunity_APPROXIMATION', events.find(e => e.kind === 'useful_frame_opportunity_2raf' && e.screen === handler.screen));
    if (touch) add('touch_js_to_navbar_commit', events.find(e => e.kind === 'navbar_commit' && e.screen === handler.screen), touch);
  }
  const sourceCounts: Record<string, { queries: number; listenerStarts: number; existingListeners: number; callbacks: number; hiddenCallbacks: number; callbackMs: number }> = {};
  for (const event of capture.events) {
    if (!event.source) continue;
    const item = sourceCounts[event.source] ??= { queries: 0, listenerStarts: 0, existingListeners: 0, callbacks: 0, hiddenCallbacks: 0, callbackMs: 0 };
    if (event.kind === 'query_start') item.queries++;
    if (event.kind === 'listener_start') item.listenerStarts++;
    if (event.kind === 'listener_existing') item.existingListeners++;
    if (event.kind === 'callback_end') { item.callbacks++; item.callbackMs += event.ms ?? 0; if (event.active === false) item.hiddenCallbacks++; }
  }
  const invalid = capture.overwritten > 0;
  return {
    schema: 1, metadata: capture.metadata,
    quality: { truncated: invalid, overwritten: capture.overwritten, untrackedListeners: capture.untrackedListeners, untrackedLoops: capture.untrackedLoops,
      completeCapture: !capture.recording, nativePresentationMeasured: false,
      reactProfilerObserved: (counts.react_profiler ?? 0) > 0,
      note: 'JS/React observations only. RAF is an approximation. No visual SLA verdict. Percentiles use nearest rank; inspect n; prefer >=1000 for p99.' },
    latencyMs: invalid ? [] : [...groups].map(([group, value]) => ({ group, handlers: value.handlers,
      sameTab: value.sameTab, superseded: value.superseded, missingCommit: value.missingCommit,
      metrics: Object.fromEntries(Object.entries(value.values).map(([key, values]) => [key, percentiles(values)])) })),
    screenCounts: Object.fromEntries([...screens].map(([screen, value]) => [screen, { ...value, instances: value.instances.size,
      additionalInstancesInCapture: Math.max(0, value.instances.size - 1) }])),
    sourceCounts, counts,
    hiddenWorkCallbacks: capture.events.filter(e => e.kind === 'work' && e.active === false).length,
    prewarmDispatches: capture.events.filter(e => e.kind === 'prewarm_dispatch').length,
    limitations: ['render_attempt can include abandoned/Strict Mode renders', 'mount/cleanup effects may replay without remount',
      'SDK calls are not billable document reads', 'temporal association does not establish navigation causality',
      'loop lifetime is not CPU time; native frames/energy/memory require platform tooling'],
  };
}
