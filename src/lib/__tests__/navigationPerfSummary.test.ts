import { describe, expect, it } from 'vitest';
import { createNavigationPerf } from '../navigationPerf';
import { percentiles, summarizeNavigationCapture } from '../navigationPerfSummary';

describe('baseline statistics (synthetic fixtures, never device benchmarks)', () => {
  it('uses the usual median and nearest-rank tails and preserves empty samples', () => {
    expect(percentiles([])).toEqual({ n: 0, median: null, p95: null, p99: null });
    expect(percentiles([1, 2, 3, 4])).toEqual({ n: 4, median: 2.5, p95: 4, p99: 4 });
    expect(percentiles(Array.from({ length: 100 }, (_, i) => i + 1))).toEqual({ n: 100, median: 50.5, p95: 95, p99: 99 });
  });
  it('does not mix superseded, same-tab or missing touches into completed touch metrics', () => {
    let now = 0; const perf = createNavigationPerf(true, () => now);
    perf.start({ scenario: 'rapid', platform: 'android', build: 'release' });
    perf.handler('home'); // same tab, handler-only
    perf.touch('progress'); perf.handler('progress');
    perf.touch('nutrition'); perf.handler('nutrition');
    now = 25;
    perf.emit({ kind: 'screen_commit', screen: 'nutrition', attempt: perf.attempt('nutrition'), active: true });
    perf.stop();
    const summary = summarizeNavigationCapture(perf.snapshot());
    expect(summary.latencyMs.find(g => g.group === 'progress:touch-js')?.superseded).toBe(1);
    expect(summary.latencyMs.find(g => g.group === 'home:handler-only')?.sameTab).toBe(1);
    expect(summary.latencyMs.find(g => g.group === 'nutrition:touch-js')?.metrics.handler_to_screen_commit).toEqual({ n: 1, median: 25, p95: 25, p99: 25 });
    expect(summary.quality.nativePresentationMeasured).toBe(false);
  });
  it('refuses latency percentiles from a truncated buffer', () => {
    const perf = createNavigationPerf(true, () => 0, 2);
    perf.start({ scenario: 'warm', platform: 'ios', build: 'release' });
    perf.touch('progress'); perf.handler('progress'); perf.stop();
    const summary = summarizeNavigationCapture(perf.snapshot());
    expect(summary.quality.truncated).toBe(true);
    expect(summary.latencyMs).toEqual([]);
  });
  it('does not count an abandoned render or replayed effects as a remount', () => {
    const perf = createNavigationPerf(true, () => 0);
    perf.start({ scenario: 'cold', platform: 'ios', build: 'development' });
    perf.emit({ kind: 'render_attempt', screen: 'progress', instance: 1 });
    perf.emit({ kind: 'render_attempt', screen: 'progress', instance: 2 });
    perf.emit({ kind: 'screen_commit', screen: 'progress', instance: 2 });
    perf.emit({ kind: 'mount_effect', screen: 'progress', instance: 2 });
    perf.emit({ kind: 'unmount_effect', screen: 'progress', instance: 2 });
    perf.emit({ kind: 'mount_effect', screen: 'progress', instance: 2 });
    const screen = summarizeNavigationCapture(perf.snapshot()).screenCounts.progress;
    expect(screen.renders).toBe(2);
    expect(screen.instances).toBe(1);
    expect(screen.additionalInstancesInCapture).toBe(0);
  });
});
