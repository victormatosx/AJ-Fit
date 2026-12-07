import React from 'react';
import { ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';
import { SegBar } from '../../components/ui/SegBar';
import { AqPrimaryButton } from '../../components/ui/AcquisitionControls';
import { AjSpeechText } from '../../components/aj/AjSpeechText';
import { AJ_TYPING_MS_PER_CHAR } from '../../components/aj/ajMomentTiming';
import { useAjFunnelDirector } from '../../components/onboarding/AjFunnelStage';
import { EvolutionCarousel } from '../../components/onboarding/EvolutionCarousel';
import { displayLineHeight, sizes } from '../../theme/tokens';
import { useTheme } from '../../theme';
import type { OnboardingProgress } from '../../onboarding/useOnboardingFunnel';

/** Product preview leads; AJ introduces it from the header corner. */
export function EvolutionInterstitialScreen({ progress, onContinue }: {
  progress: OnboardingProgress;
  onContinue: () => void;
}) {
  const { t } = useTranslation('onboarding');
  const { theme } = useTheme();
  const aj = useAjFunnelDirector();

  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.background }}>
      <SafeAreaView style={{ flex: 1 }} edges={['top', 'bottom']}>
        <View style={{ paddingHorizontal: sizes.screenGutter, paddingTop: 15 }}>
          <SegBar value={progress.total ? progress.current / progress.total : 0} segs={progress.total || 1} />
        </View>
        <ScrollView
          style={{ flex: 1 }}
          contentContainerStyle={{ flexGrow: 1, paddingTop: 30, paddingBottom: 20 }}
          showsVerticalScrollIndicator={false}
        >
          <View style={{ paddingHorizontal: sizes.screenGutter }}>
            <View style={{ paddingRight: 88, minHeight: 80, justifyContent: 'center' }}>
              {(['titleLine1', 'titleLine2'] as const).map((line, index) => (
                <Text
                  key={line}
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  style={{
                    fontFamily: theme.fonts.display,
                    fontSize: 28,
                    lineHeight: displayLineHeight(28),
                    letterSpacing: 0.5,
                    textTransform: 'uppercase',
                    transform: [{ skewX: '-8deg' }],
                    color: index === 0 ? theme.colors.textPrimary : theme.colors.primaryEmphasis,
                  }}
                >
                  {t(`interstitials.evolution.${line}`)}
                </Text>
              ))}
            </View>
            <AjSpeechText
              text={t('interstitials.evolution.intro')}
              msPerChar={AJ_TYPING_MS_PER_CHAR.explanation}
              reduceMotion={aj.reduceMotion}
              onStart={() => { aj.setTalking(true); aj.setMood('talk'); }}
              onDone={() => { aj.setTalking(false); aj.setMood('happy'); }}
              style={{ marginTop: 14, fontFamily: theme.fonts.uiMed, fontSize: 15,
                lineHeight: 22, color: theme.colors.textMuted }}
            />
          </View>
          <View style={{ flexGrow: 1, justifyContent: 'center', paddingTop: 24 }}>
            <EvolutionCarousel />
          </View>
        </ScrollView>
        <View style={{ paddingHorizontal: sizes.screenGutter, paddingTop: 12, paddingBottom: 12 }}>
          <AqPrimaryButton label={t('interstitials.evolution.cta')} onPress={onContinue} />
        </View>
      </SafeAreaView>
    </View>
  );
}
