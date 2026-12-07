import { useCallback, useEffect, useRef } from 'react';
import { Animated, Easing, type NativeScrollEvent, type NativeSyntheticEvent, type ScrollView } from 'react-native';

const TRANSITION_MS = 850;
const SETTLE_DELAY_MS = 200;

/**
 * Motion for the three-copy onboarding carousels. Rendering, dimensions and
 * index state stay with each caller; media callbacks keep the guided player's
 * existing pause/play order without moving player ownership into this hook.
 */
export function useLoopingCarousel({
  count,
  snapInterval,
  reduceMotion,
  autoAdvanceIntervalMs,
  onIndexChange,
  initialIndex = 0,
  direction = 1,
  onMoveStart,
  onSettled,
}: {
  count: number;
  snapInterval: number;
  reduceMotion: boolean;
  autoAdvanceIntervalMs: number;
  onIndexChange: (index: number) => void;
  initialIndex?: number;
  direction?: 1 | -1;
  onMoveStart?: () => void;
  onSettled?: (index: number) => void;
}) {
  const listRef = useRef<ScrollView>(null);
  const offsetRef = useRef((count + initialIndex) * snapInterval);
  const selectedRef = useRef(count + initialIndex);
  const movingRef = useRef(false);
  const draggingRef = useRef(false);
  const driver = useRef(new Animated.Value(0)).current;
  const scrollX = useRef(new Animated.Value((count + initialIndex) * snapInterval)).current;
  const settleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const settle = useCallback(() => {
    if (settleTimer.current) clearTimeout(settleTimer.current);
    settleTimer.current = null;
    const index = Math.round(offsetRef.current / snapInterval);
    const logical = ((index % count) + count) % count;
    const middle = count + logical;
    selectedRef.current = middle;
    const needsRecenter = Math.abs(offsetRef.current - middle * snapInterval) > 0.5;
    offsetRef.current = middle * snapInterval;
    onIndexChange(logical);
    onSettled?.(logical);
    // The same slide and neighbours surround this non-animated recenter.
    if (needsRecenter) listRef.current?.scrollTo({ x: middle * snapInterval, animated: false });
    scrollX.setValue(middle * snapInterval);
  }, [count, snapInterval, scrollX, onIndexChange, onSettled]);

  useEffect(() => {
    const listener = driver.addListener(({ value }) => {
      offsetRef.current = value;
      scrollX.setValue(value);
      listRef.current?.scrollTo({ x: value, animated: false });
    });
    return () => { driver.stopAnimation(); driver.removeListener(listener); };
  }, [driver, scrollX]);

  useEffect(() => {
    // Preserve the last selected logical page when the viewport changes.
    const index = count + selectedRef.current % count;
    selectedRef.current = index;
    offsetRef.current = index * snapInterval;
    scrollX.setValue(offsetRef.current);
    listRef.current?.scrollTo({ x: offsetRef.current, animated: false });
  }, [count, snapInterval, scrollX]);

  useEffect(() => {
    if (reduceMotion) return;
    const timer = setInterval(() => {
      if (movingRef.current || draggingRef.current || settleTimer.current) return;
      if (settleTimer.current) clearTimeout(settleTimer.current);
      movingRef.current = true;
      onMoveStart?.();
      driver.setValue(offsetRef.current);
      Animated.timing(driver, {
        toValue: (selectedRef.current + direction) * snapInterval,
        duration: TRANSITION_MS,
        easing: Easing.inOut(Easing.cubic),
        useNativeDriver: false,
      }).start(({ finished }) => {
        movingRef.current = false;
        if (finished) settle();
      });
    }, autoAdvanceIntervalMs);
    return () => { clearInterval(timer); driver.stopAnimation(); movingRef.current = false; };
  }, [reduceMotion, count, snapInterval, direction, autoAdvanceIntervalMs, driver, settle, onMoveStart]);

  useEffect(() => () => {
    if (settleTimer.current) clearTimeout(settleTimer.current);
  }, []);

  return {
    listRef,
    scrollX,
    onScrollBeginDrag: () => {
      draggingRef.current = true;
      onMoveStart?.();
      driver.stopAnimation();
      movingRef.current = false;
      if (settleTimer.current) clearTimeout(settleTimer.current);
    },
    onScrollEndDrag: () => {
      draggingRef.current = false;
      settleTimer.current = setTimeout(settle, SETTLE_DELAY_MS);
    },
    onScroll: (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      if (movingRef.current) return;
      const x = event.nativeEvent.contentOffset.x;
      offsetRef.current = x;
      scrollX.setValue(x);
      if (!draggingRef.current) {
        if (settleTimer.current) clearTimeout(settleTimer.current);
        settleTimer.current = setTimeout(settle, SETTLE_DELAY_MS);
      }
    },
    onMomentumScrollEnd: () => {
      if (!movingRef.current) {
        if (settleTimer.current) clearTimeout(settleTimer.current);
        settle();
      }
    },
  };
}
