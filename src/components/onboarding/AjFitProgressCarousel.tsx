import React, { useState } from 'react';
import { View, Text, ScrollView, Animated, useWindowDimensions } from 'react-native';
import { useTranslation } from 'react-i18next';
import { PhoneFrame } from '../ui/PhoneFrame';
import { CarouselIndicators } from './CarouselIndicators';
import { useLoopingCarousel } from './useLoopingCarousel';
import { sizes, spacing } from '../../theme/tokens';
import { useTheme } from '../../theme';
import { useReducedMotionPreference } from '../../lib/reducedMotion';
import { ajFitProgressFeatures } from '../../data/ajFitProgressShowcase';

const GAP = 18;
const VIDEO_ASPECT_RATIO = 384 / 848;
const AUTO_ADVANCE_INTERVAL_MS = 5000;
const COUNT = ajFitProgressFeatures.length;
const INITIAL_INDEX = ajFitProgressFeatures.findIndex((feature) => feature.id === 'loads');
const INITIAL_VIRTUAL_INDEX = COUNT + INITIAL_INDEX;
// Identical neighbours surround the middle copy, including at the seam.
const LOOP_SLIDES = [...ajFitProgressFeatures, ...ajFitProgressFeatures, ...ajFitProgressFeatures];

export function AjFitProgressCarousel() {
  const { t } = useTranslation('onboarding');
  const { theme } = useTheme();
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const reduceMotion = useReducedMotionPreference();
  const rowWidth = Math.min(windowWidth, sizes.contentMaxWidth);
  const screenHeight = Math.min(windowHeight * 0.42, rowWidth * 0.62 / VIDEO_ASPECT_RATIO);
  const screenWidth = screenHeight * VIDEO_ASPECT_RATIO;
  // PhoneFrame uses a 4px bezel; guided workout uses 6px. Compensate
  // internally so both cards have exactly the same outer width and height.
  const phoneWidth = screenWidth + 4;
  const screenAspectRatio = phoneWidth / (screenHeight + 4);
  // Size the cell from the actual phone, so short devices still show neighbours.
  const itemWidth = phoneWidth + 8;
  const snapInterval = itemWidth + GAP;
  const sidePad = (rowWidth - itemWidth) / 2;
  const [activeIndex, setActiveIndex] = useState(INITIAL_INDEX);
  const { listRef, scrollX, onScrollBeginDrag, onScrollEndDrag, onScroll, onMomentumScrollEnd } = useLoopingCarousel({
    count: COUNT,
    snapInterval,
    reduceMotion,
    autoAdvanceIntervalMs: AUTO_ADVANCE_INTERVAL_MS,
    onIndexChange: setActiveIndex,
    initialIndex: INITIAL_INDEX,
    direction: -1,
  });

  const active = ajFitProgressFeatures[activeIndex];
  return (
    <View style={{ width: rowWidth, alignSelf: 'center' }}>
      <ScrollView
        ref={listRef}
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{ paddingHorizontal: sidePad, gap: GAP, paddingVertical: 12 }}
        contentOffset={{ x: INITIAL_VIRTUAL_INDEX * snapInterval, y: 0 }}
        snapToInterval={snapInterval}
        decelerationRate="normal"
        disableIntervalMomentum
        bounces={false}
        scrollEventThrottle={16}
        onScrollBeginDrag={onScrollBeginDrag}
        onScrollEndDrag={onScrollEndDrag}
        onScroll={onScroll}
        onMomentumScrollEnd={onMomentumScrollEnd}
        accessibilityLabel={t('interstitials.ajFitProgress.carouselLabel')}
      >
        {LOOP_SLIDES.map((item, index) => (
          <Animated.View key={`${item.id}-${index}`} style={{
            width: itemWidth,
            alignItems: 'center',
            opacity: reduceMotion ? 1 : scrollX.interpolate({
              inputRange: [(index - 1) * snapInterval, index * snapInterval, (index + 1) * snapInterval],
              outputRange: [0.65, 1, 0.65], extrapolate: 'clamp',
            }),
            transform: [
              { perspective: 900 },
              { translateX: reduceMotion ? 0 : scrollX.interpolate({
                inputRange: [(index - 1) * snapInterval, index * snapInterval, (index + 1) * snapInterval],
                outputRange: [-14, 0, 14], extrapolate: 'clamp',
              }) },
              { rotateY: reduceMotion ? '0deg' : scrollX.interpolate({
                inputRange: [(index - 1) * snapInterval, index * snapInterval, (index + 1) * snapInterval],
                outputRange: ['42deg', '0deg', '-42deg'], extrapolate: 'clamp',
              }) },
              { scale: reduceMotion ? 1 : scrollX.interpolate({
                inputRange: [(index - 1) * snapInterval, index * snapInterval, (index + 1) * snapInterval],
                outputRange: [0.88, 1, 0.88], extrapolate: 'clamp',
              }) },
            ],
          }}>
            <PhoneFrame width={phoneWidth} screenAspectRatio={screenAspectRatio}
              image={item.image} placeholderIcon={item.icon}
              placeholderLabel={t('interstitials.ajFitProgress.screenshotPlaceholder', { index: index % COUNT + 1 })}
              accessibilityLabel={t(`interstitials.ajFitProgress.features.${item.id}.title`)} />
          </Animated.View>
        ))}
      </ScrollView>

      <CarouselIndicators count={ajFitProgressFeatures.length} activeIndex={activeIndex} />

      <Animated.View
        style={{
          opacity: 1,
          marginTop: spacing[4],
          minHeight: 100,
          alignItems: 'center',
          paddingHorizontal: spacing[2],
        }}
      >
        <Text
          style={{
            fontFamily: theme.fonts.uiBold,
            fontSize: 18,
            color: theme.colors.textPrimary,
            textAlign: 'center',
          }}
        >
          {t(`interstitials.ajFitProgress.features.${active.id}.title`)}
        </Text>
        <Text
          style={{
            marginTop: spacing[1.5],
            fontFamily: theme.fonts.ui,
            fontSize: 14,
            lineHeight: 20,
            color: theme.colors.textMuted,
            textAlign: 'center',
            maxWidth: 320,
          }}
        >
          {t(`interstitials.ajFitProgress.features.${active.id}.body`)}
        </Text>
      </Animated.View>
    </View>
  );
}
