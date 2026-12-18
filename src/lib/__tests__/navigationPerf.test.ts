import { describe, expect, it } from 'vitest';
import { createNavigationPerf } from '../navigationPerf';
import { parseNavigationPerfControl } from '../navigationPerfControl';

const metadata = { scenario: 'warm', platform: 'android', build: 'release' } as const;
function recorder(enabled = true, capacity = 12000) {
  let time = 10;
  const perf = createNavigationPerf(enabled, () => time, capacity);
  return { perf, tick: (ms: number) => { time += ms; } };
}

describe('navigation capture integrity', () => {
  it('does no recording when the bundle gate is off, even if started', () => {
    const { perf } = recorder(false);
    perf.start(metadata); perf.touch('progress'); perf.handler('progress');
    expect(perf.operation('assessments')).toBeUndefined();
    expect(perf.snapshot().events).toEqual([]);
    expect(perf.isRecording()).toBe(false);
  });
  it('keeps touch receipt, handler, commit and frame approximation distinct', () => {
    const { perf, tick } = recorder();
    perf.start(metadata); perf.touch('progress', 998877); tick(5); perf.handler('progress'); tick(20);
    perf.emit({ kind: 'screen_commit', screen: 'progress', active: true, attempt: perf.attempt('progress'), evidence: 'react_observed' });
    perf.emit({ kind: 'frame_opportunity_2raf', screen: 'progress', evidence: 'approximation' });
    const events = perf.snapshot().events;
    expect(events.find(e => e.kind === 'handler')?.at).toBe(5);
    expect(events.find(e => e.kind === 'screen_commit')?.at).toBe(25);
    expect(events.find(e => e.kind === 'touch_start_js')?.nativeTimestamp).toBe(998877);
    expect(events.at(-1)?.evidence).toBe('approximation');
    expect(perf.snapshot().nativePresentationMeasured).toBe(false);
  });
  it('bounds memory and reports lost events rather than silently truncating', () => {
    const { perf } = recorder(true, 3); perf.start(metadata);
    for (let i = 0; i < 7; i++) perf.work('home', 'session-tick');
    expect(perf.snapshot().events.map(e => e.seq)).toEqual([5, 6, 7]);
    expect(perf.snapshot().overwritten).toBe(5);
  });
  it('does not attribute a superseded screen to the latest rapid tap', () => {
    const { perf } = recorder(); perf.start(metadata);
    perf.touch('progress'); perf.handler('progress'); const old = perf.attempt('progress');
    perf.touch('nutrition'); perf.handler('nutrition');
    expect(perf.attempt('progress')).toBeUndefined();
    expect(perf.snapshot().events.find(e => e.kind === 'superseded')?.attempt).toBe(old);
    perf.emit({ kind: 'screen_commit', screen: 'nutrition', active: true, attempt: perf.attempt('nutrition') });
    perf.touch('home');
    expect(perf.snapshot().events.filter(e => e.kind === 'superseded')).toHaveLength(1);
  });
  it('marks same-tab and accessibility activations without inventing a touch', () => {
    const { perf } = recorder(); perf.start(metadata); perf.handler('home');
    expect(perf.snapshot().events.map(e => e.kind)).toContain('same_tab');
    expect(perf.snapshot().events.some(e => e.kind === 'touch_start_js')).toBe(false);
  });
  it('rejects old query completions after reset/account boundary/new capture', () => {
    const { perf } = recorder(); perf.start(metadata);
    const op = perf.operation('assessments'); perf.reset(); perf.start(metadata); op?.result();
    expect(perf.snapshot().events.map(e => e.kind)).toEqual(['capture_start']);
  });
  it('carries existing listener counts across capture boundaries without stale causality', () => {
    const { perf } = recorder(); const op = perf.operation('nutrition-plans', 'nutrition', true);
    perf.start(metadata); op?.result(); op?.stop(); op?.stop();
    const events = perf.snapshot().events;
    expect(events.filter(e => e.kind === 'listener_existing')).toHaveLength(1);
    expect(events.filter(e => e.kind === 'listener_stop')).toHaveLength(1);
    expect(events.find(e => e.kind === 'listener_result')?.attempt).toBeUndefined();
  });
  it('only labels synchronous focus scope as causal, and restores scope on exception', () => {
    const { perf } = recorder(); perf.start(metadata); perf.handler('progress');
    expect(() => perf.focus('progress', () => { perf.operation('assessments'); throw new Error('test'); })).toThrow();
    perf.operation('assessments');
    expect(perf.snapshot().events.filter(e => e.kind === 'query_start').map(e => e.cause)).toEqual(['focus', 'temporal']);
  });
  it('records hidden timer work, and separates data availability from presentation', () => {
    const { perf } = recorder(); perf.start(metadata); perf.selection('profile');
    perf.work('execution', 'session-tick'); perf.data('profile', 'ready', true); perf.data('profile', 'ready', true);
    expect(perf.snapshot().events.find(e => e.kind === 'work')?.active).toBe(false);
    expect(perf.snapshot().events.filter(e => e.kind === 'data_available')).toHaveLength(1);
    perf.foreground(false); expect(perf.visible('profile')).toBe(false);
  });
  it('diagnostic controls never accept product routes, arbitrary labels or credentials', () => {
    expect(parseNavigationPerfControl('ajfit://nav-perf/start?scenario=rapid')).toEqual({ action: 'start', scenario: 'rapid' });
    for (const url of ['ajfit://workout/active', 'https://nav-perf/start', 'ajfit://x@nav-perf/start', 'ajfit://nav-perf/start?uid=abc', 'ajfit://nav-perf/start?scenario=email@example.com', 'ajfit://nav-perf/export#x']) {
      expect(parseNavigationPerfControl(url)).toBeNull();
    }
  });
});
