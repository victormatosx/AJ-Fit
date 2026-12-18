import { createElement, Fragment } from 'react';
import { describe, expect, it } from 'vitest';
import { sameScreenContent } from '../ScreenContent';

const Screen = (_props: { value: object; onPress: () => void }) => null;
const value = {};
const onPress = () => {};

describe('persistent content equivalence', () => {
  it('reuses equivalent freshly-created elements during a parent tab update', () => {
    expect(sameScreenContent(createElement(Screen, { value, onPress }), createElement(Screen, { value, onPress }))).toBe(true);
  });
  it('never freezes a new callback or new data behind the memo boundary', () => {
    const before = createElement(Screen, { value, onPress });
    expect(sameScreenContent(before, createElement(Screen, { value, onPress: () => {} }))).toBe(false);
    expect(sameScreenContent(before, createElement(Screen, { value: {}, onPress }))).toBe(false);
  });
  it('preserves explicit remount boundaries and never equates unrelated screens', () => {
    const OtherScreen = () => null;
    expect(sameScreenContent(createElement(Screen, { key: 'A', value, onPress }), createElement(Screen, { key: 'B', value, onPress }))).toBe(false);
    expect(sameScreenContent(createElement(Screen, { value, onPress }), createElement(OtherScreen))).toBe(false);
  });
  it('allows structural changes, empty screens and new fragment children through', () => {
    const screen = createElement(Screen, { value, onPress });
    expect(sameScreenContent(null, screen)).toBe(false);
    expect(sameScreenContent(screen, null)).toBe(false);
    expect(sameScreenContent(null, null)).toBe(true);
    expect(sameScreenContent(createElement(Fragment, null, screen), createElement(Fragment, null, createElement(Screen, { value: {}, onPress })))).toBe(false);
  });
});
