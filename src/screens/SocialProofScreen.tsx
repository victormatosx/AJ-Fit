import React, { useRef } from 'react';
import { View, Text } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';
import { Display, Slash } from '../components/ui/Display';
import { AqPrimaryButton } from '../components/ui/AcquisitionControls';
import { Icon } from '../components/ui/Icon';
import { SocialProofCarousel } from '../components/onboarding/SocialProofCarousel';
import { sizes, spacing } from '../theme/tokens';
import { useTheme } from '../theme';

export function SocialProofScreen({ onDone }: { onDone: () => void }) {
  const { t } = useTranslation('onboarding');
  const { theme } = useTheme();
  const insets = useSafeAreaInsets();
  // Guards against a fast double-tap firing onDone twice.
  const advancing = useRef(false);

  const handleContinue = () => {
    if (advancing.current) return;
    advancing.current = true;
    onDone();
  };

  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.background }}>
      <View style={{ flex: 1, paddingTop: insets.top, paddingBottom: insets.bottom }}>
        <View
          style={{
            flex: 1,
            paddingHorizontal: sizes.screenGutter,
            paddingTop: spacing[6],
            paddingBottom: spacing[3],
          }}
        >
          <View style={{ alignItems: 'center' }}>
            <Slash>{t('socialProof.eyebrow')}</Slash>

            <View style={{ alignItems: 'center', marginTop: spacing[1.5] }}>
              <Display size={28} skew={false} style={{ textAlign: 'center' }}>
                {t('socialProof.headlineLine1')}
              </Display>
              <Display size={28} skew={false} color={theme.colors.primaryEmphasis} style={{ textAlign: 'center' }}>
                {t('socialProof.headlineLine2')}
              </Display>
            </View>

          </View>

          <View style={{ flex: 1, marginTop: spacing[3] }}>
            <SocialProofCarousel />
          </View>

          <AqPrimaryButton
            onPress={handleContinue}
            accessibilityLabel={t('socialProof.accessibility.continue')}
            label={t('socialProof.cta')}
            style={{ marginTop: spacing[3] }}
          />

          <View
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 6,
              marginTop: spacing[2],
            }}
          >
            <Icon name="lock" size={12} color={theme.colors.textFaint} />
            <Text style={{ fontFamily: theme.fonts.ui, fontSize: 11.5, color: theme.colors.textFaint }}>
              {t('socialProof.privacy')}
            </Text>
          </View>
        </View>
      </View>
    </View>
  );
}
