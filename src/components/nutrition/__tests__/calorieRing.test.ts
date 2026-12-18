import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { calorieRingPresentation } from '../calorieRing';
import { DailyNutritionSummary } from '../MacroProgress';
import { NU, NuRing } from '../NuKit';

const animation = vi.hoisted(() => {
  class Value {
    constructor(public value: number | string) {}
    addListener() { return 'listener'; }
    removeListener() {}
  }
  const stop = vi.fn();
  const timing = vi.fn(() => ({ start: vi.fn(), stop }));
  return { Value, timing, stop, colorTiming: vi.fn((value: string, _options: unknown) => value),
    sharedColor: { value: '', set(value: string) { this.value = value; } }, cancel: vi.fn(), refs: [] as { current: unknown }[], index: 0, cleanups: [] as (() => void)[] };
});

vi.mock('react', async (original) => ({
  ...await original<typeof import('react')>(),
  useRef: <T,>(value: T) => {
    const index = animation.index++;
    return animation.refs[index] ??= { current: value };
  },
  useState: <T,>(value: T) => [value, vi.fn()],
  useEffect: (effect: () => (() => void) | void) => {
    const cleanup = effect();
    if (cleanup) animation.cleanups.push(cleanup);
  },
}));
vi.mock('react-native', () => ({
  Animated: { Value: animation.Value, timing: animation.timing },
  Easing: { bezier: vi.fn(), inOut: vi.fn(), ease: 'ease' },
  StyleSheet: { absoluteFill: {} }, Platform: { OS: 'ios' }, Text: 'Text', View: 'View',
}));
vi.mock('expo-linear-gradient', () => ({ LinearGradient: 'LinearGradient' }));
vi.mock('react-native-svg', () => ({ default: 'Svg', Circle: 'Circle' }));
vi.mock('react-native-reanimated', () => ({
  default: { createAnimatedComponent: () => 'AnimatedCircle', Text: 'AnimatedText' },
  useSharedValue: () => animation.sharedColor,
  useAnimatedProps: (factory: () => { stroke: string }) => ({ get stroke() { return factory().stroke; } }),
  useAnimatedStyle: (factory: () => { color: string }) => ({ get color() { return factory().color; } }),
  withTiming: animation.colorTiming,
  cancelAnimation: animation.cancel,
}));
vi.mock('../../ui/Icon', () => ({ Icon: 'Icon' }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

type Node = React.ReactElement<Record<string, unknown>>;
function nodes(tree: unknown): Node[] {
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  if (!React.isValidElement<Record<string, unknown>>(tree)) return [];
  return [tree, ...nodes(tree.props.children)];
}
function renderRing(props: React.ComponentProps<typeof NuRing>) {
  animation.cleanups.splice(0).forEach((cleanup) => cleanup());
  animation.index = 0;
  animation.timing.mockClear();
  animation.colorTiming.mockClear();
  return NuRing(props);
}

describe('calorie ring color and fill', () => {
  it.each([
    [0, NU.white, 0], [25, '#b3d2fd', 25], [50, '#67a6fb', 50],
    [79, '#0e72f9', 79], [80, NU.blue, 80], [100, NU.blue, 100],
    [100.001, NU.yellow, 100], [105, '#f89f3a', 100],
    [110, '#fa9852', 100], [111, '#fb9756', 100], [120, NU.danger, 100], [150, NU.danger, 100],
  ])('%s%% uses %s and caps fill at %s%%', (pct, color, fill) => {
    animation.refs = [];
    const presentation = calorieRingPresentation(pct * 10, 1000, NU);
    expect(presentation.color).toBe(color);
    expect(presentation.pct).toBeCloseTo(pct);
    const tree = renderRing({ size: 212, stroke: 12, ...presentation, animateColor: true });
    const calls = animation.timing.mock.calls as unknown as [unknown, { toValue: unknown; duration: number }][];
    expect(calls.find(([, options]) => options.duration === 1300)?.[1].toValue).toBe(fill);
    expect(animation.colorTiming).toHaveBeenCalledWith(color, { duration: 300 });
    const track = nodes(tree).find((node) => node.type === 'Circle')!;
    expect(track.props.stroke).toBe(NU.track);
    expect(track.props.strokeWidth).toBe(12);
    expect(nodes(tree).filter((node) => node.type === 'AnimatedCircle')).toHaveLength(pct > 0 ? 1 : 0);
  });

  it.each([[10, 0], [10, -1], [10, NaN], [10, Infinity], [NaN, 100],
    [Infinity, 100], [-10, 100], [Number.MAX_VALUE, Number.MIN_VALUE]])(
    'handles invalid or unavailable data (%s / %s) as empty white', (consumed, goal) => {
      expect(calorieRingPresentation(consumed, goal, NU)).toEqual({ pct: 0, color: NU.white });
    },
  );

  it('keeps fractional gradients and validates both sides of the 80%, 100% and 120% boundaries', () => {
    expect(calorieRingPresentation(25.5, 100, NU).color).not.toBe(calorieRingPresentation(25, 100, NU).color);
    expect(calorieRingPresentation(79.8, 100, NU).color).not.toBe(NU.blue);
    expect(calorieRingPresentation(80.001, 100, NU).color).toBe(NU.blue);
    expect(calorieRingPresentation(99.999, 100, NU).color).toBe(NU.blue);
    expect(calorieRingPresentation(100.001, 100, NU).color).toBe(NU.yellow);
    expect(calorieRingPresentation(119.8, 100, NU).color).not.toBe(NU.danger);
    expect(calorieRingPresentation(120.001, 100, NU).color).toBe(NU.danger);
  });

  it('animates consumption updates using the same color value and stops previous animations', () => {
    animation.refs = [];
    renderRing({ size: 212, stroke: 12, ...calorieRingPresentation(500, 1000, NU), animateColor: true });
    renderRing({ size: 212, stroke: 12, ...calorieRingPresentation(1500, 1000, NU), animateColor: true });
    expect(animation.cancel).toHaveBeenCalledWith(animation.sharedColor);
    expect(animation.colorTiming).toHaveBeenCalledWith(NU.danger, { duration: 300 });
    expect(animation.sharedColor.value).toBe(NU.danger);
  });

  it('enables the behavior only for the calorie hero ring', () => {
    const totals = { kcal: 1500, proteinG: 0, carbsG: 0, fatG: 0, fiberG: 0 };
    const tree = DailyNutritionSummary({ totals, goals: { ...totals, kcal: 1000 } });
    const rings = nodes(tree).filter((node) => node.type === NuRing);
    expect(rings).toHaveLength(1);
    expect(rings[0].props).toMatchObject({ animateColor: true, color: NU.danger, size: 212, stroke: 12 });
    animation.refs = [];
    const macro = renderRing({ size: 60, stroke: 4.5, pct: 150, color: NU.strong });
    expect(nodes(macro).find((node) => node.props.stroke === NU.warn)).toBeDefined();
    expect(animation.colorTiming).not.toHaveBeenCalled();
  });

  it('uses a single 300 ms animation for the arc and central number, including interrupted transitions', () => {
    const totals = { kcal: 500, proteinG: 0, carbsG: 0, fatG: 0, fiberG: 0 };
    const summary = DailyNutritionSummary({ totals, goals: { ...totals, kcal: 1000 } });
    const ring = nodes(summary).find((node) => node.type === NuRing)!;
    animation.refs = [];
    const tree = renderRing(ring.props as React.ComponentProps<typeof NuRing>);
    const arc = nodes(tree).find((node) => node.type === 'AnimatedCircle')!;
    const number = nodes(tree).find((node) => node.type === 'AnimatedText')!;
    expect(number.props.children).toBe(500);
    const colorProps = arc.props.animatedProps as { stroke: string };
    const styles = number.props.style as [{ fontSize: number; marginTop: number }, { color: string }];
    expect(styles[0]).toMatchObject({ fontSize: 46, marginTop: 10 });
    // Simulate intermediate UI-thread frames: both bindings read the same live shared value.
    for (const color of ['#ffffff', '#a5cefc', '#0b70f9', '#f5a623', '#fa9852', '#ff8a80']) {
      animation.sharedColor.value = color;
      expect(colorProps.stroke).toBe(color);
      expect(styles[1].color).toBe(color);
    }
    expect(animation.colorTiming).toHaveBeenCalledTimes(1);
    expect(animation.colorTiming).toHaveBeenCalledWith(ring.props.color, { duration: 300 });
    renderRing({ ...ring.props, color: NU.danger } as React.ComponentProps<typeof NuRing>);
    animation.sharedColor.value = '#fa9852';
    expect(colorProps.stroke).toBe(styles[1].color);
    expect(animation.cancel).toHaveBeenCalledWith(animation.sharedColor);
  });
});
