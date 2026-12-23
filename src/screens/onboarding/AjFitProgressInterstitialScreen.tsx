import React from 'react';
import { View, ScrollView, Text } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';
import { Display, Slash } from '../../components/ui/Display';
import { AqPrimaryButton } from '../../components/ui/AcquisitionControls';
import { SegBar } from '../../components/ui/SegBar';
import { AjFitProgressCarousel } from '../../components/onboarding/AjFitProgressCarousel';
import { sizes, spacing } from '../../theme/tokens';
import { useTheme } from '../../theme';
import type { OnboardingProgress } from '../../onboarding/useOnboardingFunnel';

/** Restore the product-led composition, with AJ beside the headline. */
export function AjFitProgressInterstitialScreen({ name, progress, onContinue }: {
  name: string | null;
  progress: OnboardingProgress;
  onContinue: () => void;
}) {
  const { t } = useTranslation('onboarding');
  const { theme } = useTheme();
  const insets = useSafeAreaInsets();

  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.background }}>
      <View style={{ flex: 1, paddingTop: insets.top, paddingBottom: insets.bottom }}>
        <View style={{ paddingHorizontal: sizes.screenGutter, paddingTop: 15 }}>
          <SegBar value={progress.total ? progress.current / progress.total : 0} segs={progress.total || 1} />
        </View>
        <ScrollView
          style={{ flex: 1 }}
          contentContainerStyle={{ flexGrow: 1, paddingTop: spacing[6], paddingBottom: spacing[4] }}
          showsVerticalScrollIndicator={false}
        >
          <View accessibilityRole="header" style={{ paddingHorizontal: sizes.screenGutter, paddingRight: sizes.screenGutter + 88 }}>
            {/* The sentence starts beside AJ, with no reserved row above it.
                One Text flow keeps the emphasis inline and wraps by word. */}
            <Slash>{t('interstitials.ajFitProgress.eyebrow')}</Slash>
            <Display size={34} style={{ marginTop: spacing[3] }}>
              {name
                ? t('interstitials.ajFitProgress.titleLine1', { name })
                : t('interstitials.ajFitProgress.titleLine1NoName')}
              {' '}
              <Text style={{ color: theme.colors.primaryEmphasis }}>
                {t('interstitials.ajFitProgress.titleLine2')}
              </Text>
            </Display>
          </View>
          <View style={{ flexGrow: 1, justifyContent: 'center', paddingTop: spacing[5] }}>
            <AjFitProgressCarousel />
          </View>
        </ScrollView>
        <View style={{ paddingHorizontal: sizes.screenGutter, paddingTop: 12, paddingBottom: 12 }}>
          <AqPrimaryButton onPress={onContinue} label={t('interstitials.ajFitProgress.cta')} />
        </View>
      </View>
    </View>
  );
}
