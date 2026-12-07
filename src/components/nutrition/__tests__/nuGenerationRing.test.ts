import React from 'react';
import { createRequire } from 'node:module';
import { describe, expect, it, vi } from 'vitest';
import { NuGenerationRing } from '../NuGenerationRing';

const { renderToStaticMarkup } = createRequire(import.meta.url)('react-dom/server') as {
  renderToStaticMarkup: (element: React.ReactNode) => string;
};

vi.mock('react-native', () => ({
  View: 'div',
  Animated: {
    View: 'div',
    Value: class {
      interpolate() { return 0; }
    },
  },
  Easing: {},
}));
vi.mock('react-native-svg', () => ({
  default: 'svg', Circle: 'circle', Defs: 'defs', Path: 'path',
  RadialGradient: 'radialGradient', Rect: 'rect', Stop: 'stop',
}));
vi.mock('../NuKit', () => ({ NU: { blue: '#0b70f9', blueHi: '#4da3ff', track: '#111', white: '#fff' } }));
vi.mock('../../ui/Icon', () => ({ Icon: ({ name }: { name: string }) => React.createElement('i', { 'data-icon': name }) }));
vi.mock('../../aj/AjBot', () => ({
  AjBot: ({ phase, mood, reduceMotion }: { phase: string; mood: string; reduceMotion: boolean }) =>
    React.createElement('div', { 'data-phase': phase, 'data-mood': mood, 'data-reduced-motion': String(reduceMotion) }),
}));

describe('generation ring mascot', () => {
  it('keeps Jotinha centered and thinking while generation is pending', () => {
    const html = renderToStaticMarkup(React.createElement(NuGenerationRing));
    expect(html).toContain('data-phase="nod"');
    expect(html).toContain('data-mood="think"');
    expect(html).not.toContain('data-icon="check"');
  });

  it.each([false, true])('keeps Jotinha visible and celebrates real completion with reduced motion %s', (reduceMotion) => {
    const html = renderToStaticMarkup(React.createElement(NuGenerationRing, { settled: true, reduceMotion }));
    expect(html).toContain(`data-phase="${reduceMotion ? 'idle' : 'hop'}"`);
    expect(html).toContain('data-mood="happy"');
    expect(html).toContain(`data-reduced-motion="${reduceMotion}"`);
    expect(html).toContain('data-icon="check"');
  });
});
