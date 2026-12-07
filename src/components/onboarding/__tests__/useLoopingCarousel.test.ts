import React from 'react';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import type { NativeScrollEvent, NativeSyntheticEvent, ScrollView } from 'react-native';
import ts from 'typescript';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useLoopingCarousel } from '../useLoopingCarousel';

const { renderToStaticMarkup } = createRequire(import.meta.url)('react-dom/server') as {
  renderToStaticMarkup: (element: React.ReactNode) => string;
};
type Value = {
  value: number; listeners: Map<string, (value: { value: number }) => void>;
  setValue: (value: number) => void; stopCount: number;
};
type Animation = {
  running: boolean; finish: (finished: boolean) => void;
  config: { toValue: number; duration: number; useNativeDriver: boolean; easing: unknown };
};
const captured = vi.hoisted(() => ({
  effects: [] as (() => void | (() => void))[], values: [] as Value[], animations: [] as Animation[],
}));
vi.mock('react', async (original) => {
  const actual = await original<typeof import('react')>();
  return { ...actual, useEffect: (effect: () => void | (() => void)) => { captured.effects.push(effect); } };
});
vi.mock('react-native', () => {
  // Controlled native boundary only. Real React refs/callbacks and production
  // effects run below; timers are advanced by Vitest, never auto-completed.
  class AnimatedValue {
    value: number;
    listeners = new Map<string, (value: { value: number }) => void>();
    stopCount = 0;
    animation?: Animation;
    constructor(value: number) { this.value = value; captured.values.push(this); }
    setValue(value: number) { this.value = value; this.listeners.forEach((callback) => callback({ value })); }
    addListener(callback: (value: { value: number }) => void) { const id = String(this.listeners.size); this.listeners.set(id, callback); return id; }
    removeListener(id: string) { this.listeners.delete(id); }
    stopAnimation() { this.stopCount++; this.animation?.finish(false); }
  }
  return {
    Easing: { cubic: 'cubic', inOut: (curve: string) => `inOut:${curve}` },
    Animated: {
      Value: AnimatedValue,
      timing: (value: AnimatedValue, config: Animation['config']) => ({
        start: (callback: (event: { finished: boolean }) => void) => {
          const animation: Animation = { running: true, config, finish: (finished) => {
            if (!animation.running) return;
            animation.running = false;
            if (finished) value.setValue(config.toValue);
            callback({ finished });
          } };
          value.animation = animation;
          captured.animations.push(animation);
        },
      }),
    },
  };
});

type Options = Parameters<typeof useLoopingCarousel>[0];
type Controls = ReturnType<typeof useLoopingCarousel>;
const variants = [
  { name: 'SocialProofCarousel', interval: 6000, direction: 1, initial: 0, media: false },
  { name: 'EvolutionCarousel', interval: 5000, direction: 1, initial: 0, media: false },
  { name: 'AjFitProgressCarousel', interval: 5000, direction: -1, initial: 1, media: false },
  { name: 'GuidedWorkoutCarousel', interval: 6000, direction: 1, initial: 0, media: true },
] as const;

function wiredOptions(variant: typeof variants[number], onIndexChange: Options['onIndexChange'],
  onMoveStart: () => void, onSettled: (index: number) => void): Options {
  const text = readFileSync(new URL(`../${variant.name}.tsx`, import.meta.url), 'utf8');
  const source = ts.createSourceFile(variant.name, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let options: ts.Expression | undefined;
  let interval: ts.Expression | undefined;
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && node.expression.getText(source) === 'useLoopingCarousel') options = node.arguments[0];
    if (ts.isVariableDeclaration(node) && node.name.getText(source) === 'AUTO_ADVANCE_INTERVAL_MS') interval = node.initializer;
    ts.forEachChild(node, visit);
  };
  visit(source);
  if (!options || !interval) throw new Error(`${variant.name} is not wired to the shared carousel`);
  const code = ts.transpileModule(`(${options.getText(source)})`, { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText;
  return runInNewContext(code, {
    COUNT: 3, snapInterval: 100, reduceMotion: false, INITIAL_INDEX: 1,
    AUTO_ADVANCE_INTERVAL_MS: runInNewContext(interval.getText(source)),
    setActiveIndex: onIndexChange, pauseVideos: onMoveStart, playCenteredVideo: onSettled,
  }) as Options;
}

let unmounts: (() => void)[] = [];
function mount(variant = variants[0] as typeof variants[number], overrides: Partial<Options> = {}) {
  const onIndexChange = vi.fn<(index: number) => void>();
  const onMoveStart = vi.fn<() => void>();
  const onSettled = vi.fn<(index: number) => void>();
  const options = { ...wiredOptions(variant, onIndexChange, onMoveStart, onSettled), ...overrides };
  let controls: Controls | undefined;
  function Harness() { controls = useLoopingCarousel(options); return null; }
  renderToStaticMarkup(React.createElement(Harness));
  if (!controls) throw new Error('Carousel hook did not render');
  const scrollTo = vi.fn();
  controls.listRef.current = { scrollTo } as unknown as ScrollView;
  // Passive effects run after the native ref attaches, in declaration order.
  const cleanups = captured.effects.map((setup) => setup());
  let mounted = true;
  const unmount = () => { if (!mounted) return; mounted = false; cleanups.forEach((cleanup) => cleanup?.()); };
  unmounts.push(unmount);
  return { controls, options, scrollTo, onIndexChange, onMoveStart, onSettled,
    driver: captured.values[0], scrollX: captured.values[1], unmount };
}
const event = (x: number) => ({ nativeEvent: { contentOffset: { x, y: 0 } } }) as NativeSyntheticEvent<NativeScrollEvent>;

beforeEach(() => { vi.useFakeTimers(); captured.effects = []; captured.values = []; captured.animations = []; unmounts = []; });
afterEach(() => { unmounts.forEach((unmount) => unmount()); vi.clearAllTimers(); vi.useRealTimers(); });

describe('shared looping carousel: real hook and caller wiring', () => {
  it.each(variants)('$name preserves its initial page, interval, direction and animation', (variant) => {
    const f = mount(variant);
    expect(f.options.autoAdvanceIntervalMs).toBe(variant.interval);
    expect(f.options.direction ?? 1).toBe(variant.direction);
    expect(f.options.initialIndex ?? 0).toBe(variant.initial);
    expect(f.scrollTo).toHaveBeenLastCalledWith({ x: (3 + variant.initial) * 100, animated: false });
    expect(f.driver.listeners.size).toBe(1);
    for (let turn = 1; turn <= 3; turn++) {
      const current = ((variant.initial + (turn - 1) * variant.direction) % 3 + 3) % 3;
      vi.advanceTimersByTime(variant.interval - 1);
      expect(captured.animations).toHaveLength(turn - 1);
      vi.advanceTimersByTime(1);
      const animation = captured.animations[turn - 1];
      expect(animation.config).toEqual({ toValue: (3 + current + variant.direction) * 100,
        duration: 850, easing: 'inOut:cubic', useNativeDriver: false });
      expect(f.onIndexChange).toHaveBeenCalledTimes(turn - 1);
      animation.finish(true);
      const logical = ((variant.initial + turn * variant.direction) % 3 + 3) % 3;
      expect(f.onIndexChange).toHaveBeenLastCalledWith(logical);
      expect(f.scrollX.value).toBe((3 + logical) * 100);
      if (variant.media) {
        expect(f.onMoveStart).toHaveBeenCalledTimes(turn);
        expect(f.onSettled).toHaveBeenLastCalledWith(logical);
      } else {
        expect(f.onMoveStart).not.toHaveBeenCalled();
        expect(f.onSettled).not.toHaveBeenCalled();
      }
    }
    expect(f.scrollTo.mock.calls.every(([call]) => call.animated === false)).toBe(true);
  });

  it.each([-1, 0, 1, 2, 3, 4, 5, 6, 8])('manual virtual page %i wraps to the middle copy', (virtual) => {
    const f = mount(); f.scrollTo.mockClear();
    f.controls.onScrollBeginDrag(); f.controls.onScroll(event(virtual * 100)); f.controls.onScrollEndDrag();
    vi.advanceTimersByTime(199); expect(f.onIndexChange).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    const logical = ((virtual % 3) + 3) % 3;
    expect(f.onIndexChange).toHaveBeenCalledExactlyOnceWith(logical);
    expect(f.scrollX.value).toBe((3 + logical) * 100);
    expect(f.scrollTo.mock.calls.length).toBe(virtual >= 3 && virtual < 6 ? 0 : 1);
  });

  it.each([300.4, 300.6, 299.6, 299.4])('preserves the half-pixel recenter tolerance at %f', (offset) => {
    const f = mount(); f.scrollTo.mockClear(); f.controls.onScroll(event(offset)); f.controls.onMomentumScrollEnd();
    expect(f.onIndexChange).toHaveBeenCalledExactlyOnceWith(0);
    expect(f.scrollTo).toHaveBeenCalledTimes(Math.abs(offset - 300) > 0.5 ? 1 : 0);
    expect(f.scrollX.value).toBe(300);
  });

  it('debounces native trailing scroll and lets momentum settle exactly once', () => {
    const f = mount(); f.controls.onScrollBeginDrag(); f.controls.onScroll(event(410)); f.controls.onScrollEndDrag();
    vi.advanceTimersByTime(150); f.controls.onScroll(event(500));
    vi.advanceTimersByTime(199); expect(f.onIndexChange).not.toHaveBeenCalled();
    f.controls.onMomentumScrollEnd(); expect(f.onIndexChange).toHaveBeenCalledExactlyOnceWith(2);
    vi.advanceTimersByTime(1000); expect(f.onIndexChange).toHaveBeenCalledTimes(1);
  });

  it('does not start an auto advance while dragging or waiting for native settle', () => {
    const f = mount(); f.controls.onScrollBeginDrag(); vi.advanceTimersByTime(6000);
    expect(captured.animations).toHaveLength(0);
    vi.advanceTimersByTime(5900); f.controls.onScrollEndDrag(); vi.advanceTimersByTime(100);
    expect(captured.animations).toHaveLength(0);
    vi.advanceTimersByTime(100); expect(f.onIndexChange).toHaveBeenCalledTimes(1);
  });

  it('uses driver frames, ignores competing scroll/momentum and prevents overlapping advances', () => {
    const f = mount(); vi.advanceTimersByTime(6000);
    f.driver.setValue(350); f.controls.onScroll(event(999)); f.controls.onMomentumScrollEnd();
    expect(f.scrollX.value).toBe(350); expect(f.onIndexChange).not.toHaveBeenCalled();
    vi.advanceTimersByTime(6000); expect(captured.animations).toHaveLength(1);
    captured.animations[0].finish(true); expect(f.onIndexChange).toHaveBeenCalledExactlyOnceWith(1);
  });

  it('a drag interrupts automatic motion and keeps guided media pause/settle callbacks', () => {
    const f = mount(variants[3]); vi.advanceTimersByTime(6000); f.driver.setValue(340);
    f.controls.onScrollBeginDrag(); expect(captured.animations[0].running).toBe(false);
    expect(f.onIndexChange).not.toHaveBeenCalled(); expect(f.onMoveStart).toHaveBeenCalledTimes(2);
    f.controls.onScroll(event(500)); f.controls.onScrollEndDrag(); f.controls.onMomentumScrollEnd();
    expect(f.onIndexChange).toHaveBeenCalledExactlyOnceWith(2); expect(f.onSettled).toHaveBeenCalledExactlyOnceWith(2);
  });

  it('an unfinished animation does not select a page and permits a later advance', () => {
    const f = mount(); vi.advanceTimersByTime(6000); f.driver.setValue(350); captured.animations[0].finish(false);
    expect(f.onIndexChange).not.toHaveBeenCalled(); vi.advanceTimersByTime(6000);
    expect(captured.animations).toHaveLength(2);
    captured.animations[1].finish(true); expect(f.onIndexChange).toHaveBeenCalledExactlyOnceWith(1);
  });

  it('Reduce Motion disables automatic movement while keeping manual navigation', () => {
    const f = mount(variants[3], { reduceMotion: true }); vi.advanceTimersByTime(60000);
    expect(captured.animations).toHaveLength(0);
    f.controls.onScrollBeginDrag(); f.controls.onScroll(event(400)); f.controls.onScrollEndDrag();
    vi.advanceTimersByTime(200); expect(f.onIndexChange).toHaveBeenCalledExactlyOnceWith(1);
    expect(f.onSettled).toHaveBeenCalledExactlyOnceWith(1);
  });

  it('a one-slide data set stays on its only logical page', () => {
    const f = mount(variants[0], { count: 1 }); vi.advanceTimersByTime(6000); captured.animations[0].finish(true);
    expect(f.onIndexChange).toHaveBeenCalledExactlyOnceWith(0); expect(f.scrollX.value).toBe(100);
  });

  it('unmount clears frames, listeners, interval and pending settle without selecting a page', () => {
    const f = mount(); f.controls.onScroll(event(400)); f.unmount();
    expect(f.driver.listeners.size).toBe(0); expect(f.driver.stopCount).toBeGreaterThan(0);
    vi.advanceTimersByTime(60000); expect(captured.animations).toHaveLength(0); expect(f.onIndexChange).not.toHaveBeenCalled();
  });

  it('unmount interrupts an in-flight animation and cancels later auto ticks', () => {
    const f = mount(); vi.advanceTimersByTime(6000); f.unmount();
    expect(captured.animations[0].running).toBe(false); vi.advanceTimersByTime(60000);
    expect(captured.animations).toHaveLength(1); expect(f.onIndexChange).not.toHaveBeenCalled();
  });
});
