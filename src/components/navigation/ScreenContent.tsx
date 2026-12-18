import { isValidElement, memo, type ReactNode } from 'react';

/** Compare actual props, including callback identity and element key. Never
 * ignore callbacks or freeze an inactive screen: state/context updates must
 * still reach it (especially focus cleanup and the photo vault).
 */
export function sameScreenContent(previous: ReactNode, next: ReactNode): boolean {
  if (Object.is(previous, next)) return true;
  if (!isValidElement<Record<string, unknown>>(previous) || !isValidElement<Record<string, unknown>>(next)) return false;
  if (previous.type !== next.type || previous.key !== next.key) return false;
  const keys = Object.keys(previous.props);
  return keys.length === Object.keys(next.props).length && keys.every(key =>
    Object.prototype.hasOwnProperty.call(next.props, key) && Object.is(previous.props[key], next.props[key]));
}

/** No host view and no lifecycle policy; only skip equivalent parent input. */
export const ScreenContent = memo(function ScreenContent({ children }: { children: ReactNode }) {
  return children;
}, (previous, next) => sameScreenContent(previous.children, next.children));
