import { PersistentScreen } from '../PersistentScreen';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactElement } from 'react';

const state = vi.hoisted(() => ({ mounted: false, set: vi.fn() }));
vi.mock('react', async importOriginal => ({
  ...await importOriginal<typeof import('react')>(),
  useState: () => [state.mounted, (value: boolean) => { state.mounted = value; state.set(value); }],
}));
vi.mock('react-native', () => ({ View: 'view', StyleSheet: { create: (styles: unknown) => styles }, AppState: { currentState: 'active' } }));

beforeEach(() => { state.mounted = false; state.set.mockClear(); });

describe('persistent screen first activation (render contract, not a native-frame benchmark)', () => {
  it('already returns content in the activation render without waiting for an effect', () => {
    expect(PersistentScreen({ active: false, children: 'screen' })).toBeNull();
    const first = PersistentScreen({ active: true, children: 'screen' }) as ReactElement<{ pointerEvents: string }>;
    expect(first).not.toBeNull(); expect(first.props.pointerEvents).toBe('auto');
    expect(state.set).toHaveBeenCalledExactlyOnceWith(true);
  });
  it('keeps its tree and hides interaction/accessibility after leaving', () => {
    PersistentScreen({ active: true, children: 'screen' });
    const hidden = PersistentScreen({ active: false, inactiveMode: 'materialized', children: 'screen' }) as ReactElement<{
      pointerEvents: string; accessibilityElementsHidden: boolean; importantForAccessibility: string;
    }>;
    expect(hidden).not.toBeNull(); expect(hidden.props.pointerEvents).toBe('none');
    expect(hidden.props.accessibilityElementsHidden).toBe(true);
    expect(hidden.props.importantForAccessibility).toBe('no-hide-descendants');
  });
  it('allows an initial prewarm render but never turns it into a visible activation', () => {
    const warm = PersistentScreen({ active: false, prewarm: true, children: 'screen' }) as ReactElement<{ pointerEvents: string }>;
    expect(warm).not.toBeNull(); expect(warm.props.pointerEvents).toBe('none');
  });
});
