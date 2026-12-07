import React from 'react';
import { createRequire } from 'node:module';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { darkTheme, lightTheme } from '../../../theme/theme';
import { UnitToggle } from '../UnitToggle';
import { ScheduleModeLink, WeeklySchedulePicker } from '../WeeklySchedulePicker';

const { renderToStaticMarkup } = createRequire(import.meta.url)('react-dom/server') as {
  renderToStaticMarkup: (element: React.ReactNode) => string;
};

const capture = vi.hoisted(() => ({
  mode: 'light' as 'light' | 'dark',
  nodes: [] as { kind: string; props: Record<string, unknown>; style: Record<string, unknown> }[],
}));
vi.mock('../../../theme', async () => {
  const { darkTheme, lightTheme } = await import('../../../theme/theme');
  return { useTheme: () => ({ theme: capture.mode === 'light' ? lightTheme : darkTheme }) };
});
vi.mock('react-native', async () => {
  const { createElement } = await import('react');
  const flatten = (value: unknown): Record<string, unknown> => Array.isArray(value)
    ? Object.assign({}, ...value.map(flatten))
    : (value ?? {}) as Record<string, unknown>;
  const host = (kind: string) => (props: Record<string, unknown>) => {
    capture.nodes.push({ kind, props, style: flatten(props.style) });
    return createElement('div', null, props.children as React.ReactNode);
  };
  return { View: host('View'), Text: host('Text'), Pressable: host('Pressable'),
    StyleSheet: { create: (styles: unknown) => styles, absoluteFill: {} } };
});
vi.mock('react-native-reanimated', async () => {
  const { View } = await import('react-native');
  return { default: { View }, Easing: { bezier: () => undefined },
    useSharedValue: (value: number) => ({ value }), useAnimatedStyle: (fn: () => unknown) => fn(),
    withTiming: (value: number) => value };
});
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('../../../state/AppState', () => ({
  defaultQuiz: {}, WEEKDAY_ORDER: ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'],
}));
vi.mock('../AjFunnelStage', () => ({ useAjFunnelDirector: () => ({ setLook: vi.fn(), play: vi.fn() }) }));
vi.mock('../../ui/Icon', () => ({ Icon: (props: Record<string, unknown>) => {
  capture.nodes.push({ kind: 'Icon', props, style: {} });
  return null;
} }));

// WCAG relative luminance, including alpha compositing on the actual parent.
function rgb(color: string, parent: string | number[] = '#ffffff'): number[] {
  if (color.startsWith('#')) return color.slice(1).match(/../g)!.map((v) => parseInt(v, 16));
  const [r, g, b, a = 1] = color.match(/[\d.]+/g)!.map(Number);
  const underneath = typeof parent === 'string' ? rgb(parent) : parent;
  return [r, g, b].map((v, i) => v * a + underneath[i] * (1 - a));
}
function contrast(foreground: string, background: string, parent = '#ffffff') {
  const luminance = (channels: number[]) => channels.map((v) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  }).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
  const surface = rgb(background, parent);
  const f = luminance(rgb(foreground, surface));
  const b = luminance(surface);
  return (Math.max(f, b) + 0.05) / (Math.min(f, b) + 0.05);
}
const noop = () => {};
function render(element: React.ReactElement) {
  capture.nodes = [];
  renderToStaticMarkup(element);
  return capture.nodes;
}
const color = (node: typeof capture.nodes[number], key: string) => String(node.style[key]);

describe.each(['light', 'dark'] as const)('%s onboarding selection contrast', (mode) => {
  beforeEach(() => { capture.mode = mode; });
  const theme = mode === 'light' ? lightTheme : darkTheme;

  it.each([
    ['height', 'cm'], ['height', 'ft'], ['weight', 'kg'], ['weight', 'lb'],
  ] as const)('keeps %s / %s legible in both unit states', (kind, value) => {
    const change = vi.fn();
    const nodes = render(React.createElement(UnitToggle, { kind, value, onChange: change }));
    const indicator = nodes.find((n) => n.style.position === 'absolute')!;
    const labels = nodes.filter((n) => n.kind === 'Text');
    const selectedIndex = value === 'cm' || value === 'kg' ? 0 : 1;
    expect(contrast(color(labels[selectedIndex], 'color'), color(indicator, 'backgroundColor'))).toBeGreaterThanOrEqual(4.5);
    if (mode === 'light') {
      expect(contrast(color(indicator, 'backgroundColor'), theme.colors.choiceBackground)).toBeGreaterThanOrEqual(3);
    }
    expect(contrast(color(labels[1 - selectedIndex], 'color'), theme.colors.choiceBackground, theme.colors.background)).toBeGreaterThanOrEqual(4.5);
    const radios = nodes.filter((n) => n.kind === 'Pressable');
    expect(radios.map((n) => n.props.accessibilityState)).toEqual([
      { checked: selectedIndex === 0 }, { checked: selectedIndex === 1 },
    ]);
    (radios[selectedIndex].props.onPress as () => void)();
    expect(change).not.toHaveBeenCalled();
    (radios[1 - selectedIndex].props.onPress as () => void)();
    expect(change).toHaveBeenCalledExactlyOnceWith(kind === 'height' ? (value === 'cm' ? 'ft' : 'cm') : (value === 'kg' ? 'lb' : 'kg'));
    if (mode === 'dark') {
      expect(color(indicator, 'backgroundColor')).toBe('#ffffff');
      expect(color(labels[selectedIndex], 'color')).toBe(theme.colors.background);
    }
  });

  it.each(['fixed', 'flexible'] as const)('keeps %s schedule tabs legible', (scheduleMode) => {
    const nodes = render(React.createElement(ScheduleModeLink, { value: { scheduleMode, days: 3, trainingDays: [] }, onChange: noop }));
    const tabs = nodes.filter((n) => n.kind === 'Pressable');
    const labels = nodes.filter((n) => n.kind === 'Text');
    tabs.forEach((tab, i) => {
      expect(contrast(color(labels[i], 'color'), color(tab, 'backgroundColor'), theme.colors.background)).toBeGreaterThanOrEqual(4.5);
      if (mode === 'light' && (tab.props.accessibilityState as { checked: boolean }).checked) {
        expect(contrast(color(tab, 'backgroundColor'), theme.colors.choiceBackground)).toBeGreaterThanOrEqual(3);
      }
      if (mode === 'dark' && (tab.props.accessibilityState as { checked: boolean }).checked) {
        expect(color(tab, 'backgroundColor')).toBe('#ffffff');
        expect(color(labels[i], 'color')).toBe(theme.colors.background);
      }
    });
  });

  it.each([2, 3, 4, 5, 6])('keeps frequency %i and unselected control outlines discernible', (days) => {
    const nodes = render(React.createElement(WeeklySchedulePicker, { value: { scheduleMode: 'flexible', days, trainingDays: [] }, onChange: noop }));
    const circles = nodes.filter((n) => n.style.width === 42);
    const numbers = nodes.filter((n) => n.kind === 'Text' && /^[2-6]$/.test(String(n.props.children)));
    expect(circles).toHaveLength(5);
    circles.forEach((circle, i) => {
      expect(contrast(color(numbers[i], 'color'), color(circle, 'backgroundColor'), theme.colors.background)).toBeGreaterThanOrEqual(4.5);
      if (mode === 'light' && circle.style.borderWidth === 1) {
        expect(contrast(color(circle, 'borderColor'), theme.colors.background)).toBeGreaterThanOrEqual(3);
        expect(contrast(color(circle, 'borderColor'), color(circle, 'backgroundColor'))).toBeGreaterThanOrEqual(3);
      }
      if (mode === 'dark') {
        expect(color(circle, 'backgroundColor')).toBe(i + 2 === days ? theme.colors.scheduleDayActive : theme.colors.surfaceMuted);
        expect(color(circle, 'borderColor')).toBe(theme.colors.fieldBorderStrong);
      }
    });
  });

  it('keeps selected weekday icons, captions and validation messages legible', () => {
    const nodes = render(React.createElement(WeeklySchedulePicker, { value: { scheduleMode: 'fixed', trainingDays: ['MON'], days: 1 }, onChange: noop }));
    const selectedCircle = nodes.find((n) => n.style.width === 42 && n.style.borderWidth === 0)!;
    const icon = nodes.find((n) => n.kind === 'Icon')!;
    expect(contrast(String(icon.props.color), color(selectedCircle, 'backgroundColor'))).toBeGreaterThanOrEqual(3);
    nodes.filter((n) => n.kind === 'Text').forEach((n) => {
      expect(contrast(color(n, 'color'), theme.colors.background)).toBeGreaterThanOrEqual(4.5);
    });
    expect(nodes.find((n) => n.props.accessibilityRole === 'alert')).toBeDefined();
  });
});
