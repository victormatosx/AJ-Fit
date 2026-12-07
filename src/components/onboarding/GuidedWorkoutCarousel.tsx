import React, { useCallback, useEffect, useState } from 'react';
import { View, Text, ScrollView, Animated, useWindowDimensions } from 'react-native';
import { useTranslation } from 'react-i18next';
import { VideoView } from 'expo-video';
import { getGuidedWorkoutVideoPlayers } from '../../onboarding/onboardingVideoPreload';
import { CarouselIndicators } from './CarouselIndicators';
import { useLoopingCarousel } from './useLoopingCarousel';
import { sizes, spacing } from '../../theme/tokens';
import { useTheme } from '../../theme';
import { useReducedMotionPreference } from '../../lib/reducedMotion';
import { guidedWorkoutShowcaseSlides } from '../../data/guidedWorkoutShowcase';

const GAP = 18;
const VIDEO_ASPECT_RATIO = 384 / 848;
const PHONE_BEZEL = 6;
const AUTO_ADVANCE_INTERVAL_MS = 6000;
const COUNT = guidedWorkoutShowcaseSlides.length;


export function GuidedWorkoutCarousel() {
  const { t } = useTranslation('onboarding');
  const { theme } = useTheme();
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const reduceMotion = useReducedMotionPreference();
  const rowWidth = Math.min(windowWidth, sizes.contentMaxWidth);
  const screenHeight = Math.min(windowHeight * 0.42, rowWidth * 0.62 / VIDEO_ASPECT_RATIO);
  const screenWidth = screenHeight * VIDEO_ASPECT_RATIO;
  const players = getGuidedWorkoutVideoPlayers();
  // Size the cell from the actual phone, so short devices still show neighbours.
  const itemWidth = screenWidth + PHONE_BEZEL * 2;
  const snapInterval = itemWidth + GAP;
  const sidePad = (rowWidth - itemWidth) / 2;
  const [activeIndex, setActiveIndex] = useState(0);
  const pauseVideos = useCallback(() => {
    for (const slide of guidedWorkoutShowcaseSlides) players[slide.id].pause();
  }, [players]);
  const playCenteredVideo = useCallback((index: number) => {
    for (const [slideIndex, slide] of guidedWorkoutShowcaseSlides.entries()) {
      if (!reduceMotion && slideIndex === index) players[slide.id].play();
      else players[slide.id].pause();
    }
  }, [players, reduceMotion]);
  useEffect(() => {
    playCenteredVideo(activeIndex);
    return pauseVideos;
  }, [activeIndex, playCenteredVideo, pauseVideos]);
  const { listRef, scrollX, onScrollBeginDrag, onScrollEndDrag, onScroll, onMomentumScrollEnd } = useLoopingCarousel({
    count: COUNT,
    snapInterval,
    reduceMotion,
    autoAdvanceIntervalMs: AUTO_ADVANCE_INTERVAL_MS,
    onIndexChange: setActiveIndex,
    onMoveStart: pauseVideos,
    onSettled: playCenteredVideo,
  });

  const active = guidedWorkoutShowcaseSlides[activeIndex];
  return (
    <View style={{ width: rowWidth, alignSelf: 'center' }}>
      <View style={{ height: screenHeight + PHONE_BEZEL * 2 + 24, overflow: 'hidden' }}>
      <ScrollView
        style={{ height: '100%' }}
        ref={listRef}
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{ paddingHorizontal: sidePad, gap: GAP, paddingVertical: 12 }}
        contentOffset={{ x: COUNT * snapInterval, y: 0 }}
        snapToInterval={snapInterval}
        decelerationRate="normal"
        disableIntervalMomentum
        bounces={false}
        scrollEventThrottle={16}
        onScrollBeginDrag={onScrollBeginDrag}
        onScrollEndDrag={onScrollEndDrag}
        onScroll={onScroll}
        onMomentumScrollEnd={onMomentumScrollEnd}
        accessibilityLabel={t('interstitials.guidedWorkout.carouselLabel')}
      >
        {/* The scroll track handles gestures only. Video surfaces live above
            it and keep their identity while orbiting, including at the seam. */}
        <View style={{ width: COUNT * 3 * snapInterval - GAP, height: screenHeight + PHONE_BEZEL * 2 }} />
      </ScrollView>
      <View pointerEvents="none" style={{ position: 'absolute', top: 12, left: 0, right: 0 }}>
        {guidedWorkoutShowcaseSlides.map((item, index) => {
          const period = COUNT * snapInterval;
          // Wrap only once a card is fully outside the viewport. The video
          // itself is never replaced, cloned or remounted during the loop.
          const position = Animated.subtract(Animated.modulo(Animated.add(
            Animated.multiply(scrollX, -1), index * snapInterval + period * 100 + period / 2,
          ), period), period / 2);
          return (
            <Animated.View key={item.id} style={{
              position: 'absolute', left: sidePad, width: itemWidth,
              opacity: reduceMotion ? 1 : position.interpolate({
                inputRange: [-period / 2, -snapInterval, 0, snapInterval, period / 2],
                outputRange: [0, 0.65, 1, 0.65, 0], extrapolate: 'clamp',
              }),
              transform: [
                { translateX: position },
                { perspective: 900 },
                { rotateY: reduceMotion ? '0deg' : position.interpolate({
                  inputRange: [-snapInterval, 0, snapInterval],
                  outputRange: ['-42deg', '0deg', '42deg'], extrapolate: 'clamp',
                }) },
                { scale: reduceMotion ? 1 : position.interpolate({
                  inputRange: [-snapInterval, 0, snapInterval],
                  outputRange: [0.88, 1, 0.88], extrapolate: 'clamp',
                }) },
              ],
            }}>
              <View style={{ width: itemWidth, height: screenHeight + PHONE_BEZEL * 2,
                padding: PHONE_BEZEL, borderRadius: 28, borderWidth: 1,
                backgroundColor: theme.colors.backgroundSecondary, borderColor: theme.colors.borderStrong }}>
                <View style={{ flex: 1, borderRadius: 22, overflow: 'hidden', backgroundColor: theme.colors.background }}>
                  <VideoView player={players[item.id]} contentFit="cover"
                    surfaceType="textureView" nativeControls={false} allowsPictureInPicture={false}
                    pointerEvents="none"
                    accessibilityLabel={t(`interstitials.guidedWorkout.slides.${item.id}.body`)}
                    style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 }} />
                </View>
              </View>
            </Animated.View>
          );
        })}
      </View>
      </View>

      <CarouselIndicators count={guidedWorkoutShowcaseSlides.length} activeIndex={activeIndex} />

      <Animated.View
        style={{
          opacity: 1,
          marginTop: spacing[4],
          minHeight: 100,
          alignItems: 'center',
          paddingHorizontal: spacing[2],
        }}
      >
        <Text style={{ fontFamily: theme.fonts.uiBold, fontSize: 16, lineHeight: 22,
          color: theme.colors.textPrimary, textAlign: 'center', maxWidth: 320 }}>
          {t(`interstitials.guidedWorkout.slides.${active.id}.body`)}
        </Text>
      </Animated.View>
    </View>
  );
}
