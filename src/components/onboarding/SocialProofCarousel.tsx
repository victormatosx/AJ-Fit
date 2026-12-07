import React, { useState } from 'react';
import { View, ScrollView, useWindowDimensions } from 'react-native';
import { useTranslation } from 'react-i18next';
import { BeforeAfterCard } from './BeforeAfterCard';
import { TestimonialCard } from './TestimonialCard';
import type { SocialProofTestimonial } from '../../types/socialProof';
import { CarouselIndicators } from './CarouselIndicators';
import { useLoopingCarousel } from './useLoopingCarousel';
import { sizes } from '../../theme/tokens';
import { useReducedMotionPreference } from '../../lib/reducedMotion';
import { socialProofTestimonials } from '../../data/socialProofTestimonials';

const GAP = 14;
const AUTO_ADVANCE_INTERVAL_MS = 6000;
const COUNT = socialProofTestimonials.length;
// Identical neighbours surround the middle copy, including at the seam.
const LOOP_SLIDES = [...socialProofTestimonials, ...socialProofTestimonials, ...socialProofTestimonials];

export function SocialProofCarousel() {
  const { t } = useTranslation('onboarding');
  const { width: windowWidth } = useWindowDimensions();
  const reduceMotion = useReducedMotionPreference();
  const rowWidth = Math.min(windowWidth - sizes.screenGutter * 2, sizes.contentMaxWidth);
  const snapInterval = rowWidth + GAP;
  const [activeIndex, setActiveIndex] = useState(0);
  const { listRef, onScrollBeginDrag, onScrollEndDrag, onScroll, onMomentumScrollEnd } = useLoopingCarousel({
    count: COUNT,
    snapInterval,
    reduceMotion,
    autoAdvanceIntervalMs: AUTO_ADVANCE_INTERVAL_MS,
    onIndexChange: setActiveIndex,
  });

  return (
    <View style={{ flex: 1, width: rowWidth, alignSelf: 'center' }}>
      <ScrollView
        ref={listRef}
        style={{ flex: 1 }}
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{ gap: GAP }}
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
        accessibilityLabel={t('socialProof.carouselLabel')}
      >
        {LOOP_SLIDES.map((item, index) => (
          <View key={`${item.id}-${index}`} style={{ width: rowWidth }}>
            <CarouselItem item={item} width={rowWidth} />
          </View>
        ))}
      </ScrollView>
      <CarouselIndicators count={COUNT} activeIndex={activeIndex} />
    </View>
  );
}

// Memoized so scrolling (which only moves `activeIndex` in the parent)
// never re-renders the off-screen cards.
const CarouselItem = React.memo(function CarouselItem({
  item,
  width,
}: {
  item: SocialProofTestimonial;
  width: number;
}) {
  const { t } = useTranslation('onboarding');
  const name = t(`socialProof.testimonials.${item.id}.name`);
  return (
    <View style={{ width, flex: 1 }}>
      <BeforeAfterCard name={name} beforeImage={item.beforeImage} afterImage={item.afterImage} />
      <TestimonialCard testimonial={item} />
    </View>
  );
});
