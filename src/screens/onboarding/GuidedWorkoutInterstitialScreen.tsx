import React from 'react';
import { ScrollView, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Display, Slash } from '../../components/ui/Display';
import { AqPrimaryButton } from '../../components/ui/AcquisitionControls';
import { SegBar } from '../../components/ui/SegBar';
import { AjSpeechText } from '../../components/aj/AjSpeechText';
import { AJ_TYPING_MS_PER_CHAR } from '../../components/aj/ajMomentTiming';
import { useAjFunnelDirector } from '../../components/onboarding/AjFunnelStage';
import { GuidedWorkoutCarousel } from '../../components/onboarding/GuidedWorkoutCarousel';
import { sizes, spacing } from '../../theme/tokens';
import { useTheme } from '../../theme';
import type { OnboardingProgress } from '../../onboarding/useOnboardingFunnel';

/** The original product-demo composition, with AJ beside the heading. */
export function GuidedWorkoutInterstitialScreen({ progress, onContinue }: {
  progress: OnboardingProgress;
  onContinue: () => void;
}) {
  const { t } = useTranslation('onboarding');
  const { theme } = useTheme();
  const aj = useAjFunnelDirector();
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
            <Slash>{t('interstitials.guidedWorkout.eyebrow')}</Slash>
            <Display size={34} style={{ marginTop: spacing[3] }}>
              {t('interstitials.guidedWorkout.titleLine1')}{' '}
              <Text style={{ color: theme.colors.primaryEmphasis }}>
                {t('interstitials.guidedWorkout.titleLine2')}
              </Text>
            </Display>
          </View>
          <View style={{ flexGrow: 1, justifyContent: 'center', alignItems: 'center',
            transform: [{ translateY: 16 }], paddingVertical: spacing[5] }}>
            <GuidedWorkoutCarousel />
          </View>
          <AjSpeechText
            text={t('interstitials.guidedWorkout.body')}
            msPerChar={AJ_TYPING_MS_PER_CHAR.explanation}
            reduceMotion={aj.reduceMotion}
            onStart={() => { aj.setTalking(true); aj.setMood('talk'); }}
            onDone={() => { aj.setTalking(false); aj.setMood('happy'); }}
            style={{ fontFamily: theme.fonts.uiMed, fontSize: 15, lineHeight: 22,
              color: theme.colors.textMuted, textAlign: 'center', maxWidth: 300,
              paddingHorizontal: 12, alignSelf: 'center', transform: [{ translateY: 16 }] }}
          />
        </ScrollView>
        <View style={{ paddingHorizontal: sizes.screenGutter, paddingTop: 12, paddingBottom: 12 }}>
          <AqPrimaryButton onPress={onContinue} label={t('interstitials.guidedWorkout.cta')} />
        </View>
      </View>
    </View>
  );
}
