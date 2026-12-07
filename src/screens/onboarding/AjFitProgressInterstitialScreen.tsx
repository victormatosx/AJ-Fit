import React from 'react';
import { View, ScrollView, Text } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';
import { Slash } from '../../components/ui/Display';
import { AqPrimaryButton } from '../../components/ui/AcquisitionControls';
import { SegBar } from '../../components/ui/SegBar';
import { AjFitProgressCarousel } from '../../components/onboarding/AjFitProgressCarousel';
import { displayLineHeight, sizes, spacing } from '../../theme/tokens';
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

  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.background }}>
      <SafeAreaView style={{ flex: 1 }} edges={['top', 'bottom']}>
        <View style={{ paddingHorizontal: sizes.screenGutter, paddingTop: 15 }}>
          <SegBar value={progress.total ? progress.current / progress.total : 0} segs={progress.total || 1} />
        </View>
        <ScrollView
          style={{ flex: 1 }}
          contentContainerStyle={{ flexGrow: 1, paddingTop: spacing[6], paddingBottom: spacing[4] }}
          showsVerticalScrollIndicator={false}
        >
          <View style={{ paddingHorizontal: sizes.screenGutter, paddingRight: sizes.screenGutter + 88 }}>
            <Slash>{t('interstitials.ajFitProgress.eyebrow')}</Slash>
            <View style={{ marginTop: spacing[3] }}>
              {[
                name
                  ? t('interstitials.ajFitProgress.titleLine1', { name })
                  : t('interstitials.ajFitProgress.titleLine1NoName'),
                t('interstitials.ajFitProgress.titleLine2'),
              ].map((line, index) => (
                <Text
                  key={index}
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  style={{
                    fontFamily: theme.fonts.display,
                    fontSize: 30,
                    lineHeight: displayLineHeight(30),
                    letterSpacing: 0.5,
                    textTransform: 'uppercase',
                    transform: [{ skewX: '-8deg' }],
                    color: index === 0 ? theme.colors.textPrimary : theme.colors.primaryEmphasis,
                  }}
                >
                  {line}
                </Text>
              ))}
            </View>
          </View>
          <View style={{ flexGrow: 1, justifyContent: 'center', paddingTop: spacing[5] }}>
            <AjFitProgressCarousel />
          </View>
        </ScrollView>
        <View style={{ paddingHorizontal: sizes.screenGutter, paddingTop: 12, paddingBottom: 12 }}>
          <AqPrimaryButton onPress={onContinue} label={t('interstitials.ajFitProgress.cta')} />
        </View>
      </SafeAreaView>
    </View>
  );
}
