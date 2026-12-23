import { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';
import { LinearGradient } from 'expo-linear-gradient';

import { JotinhaPlanDropdown } from '../../components/plan/JotinhaPlanDropdown';
import { useAjFunnelDirector } from '../../components/onboarding/AjFunnelStage';
import { CtaButton } from '../../components/ui/CtaButton';
import { Icon, type IconName } from '../../components/ui/Icon';
import { SegBar } from '../../components/ui/SegBar';
import { displayLineHeight, spacing, sizes } from '../../theme/tokens';
import { useTheme } from '../../theme';
import { getNotificationPermissionStatus, requestNotificationPermission } from '../../services/pushNotifications';
import { createNotificationPermissionActions } from '../../onboarding/notificationPermissionActions';
import type { OnboardingNotificationChoice } from '../../onboarding/draftStorage';
import type { OnboardingProgress } from '../../onboarding/useOnboardingFunnel';

const BENEFITS = [
  { key: 'workouts', icon: 'dumbbell' },
  { key: 'nutrition', icon: 'utensils' },
  { key: 'progress', icon: 'chart' },
] as const satisfies readonly { key: string; icon: IconName }[];

export function NotificationPermissionOnboardingScreen({ onChoose, progress, onBack, onNext }: {
  onChoose: (choice: OnboardingNotificationChoice) => void;
  progress: OnboardingProgress;
  onBack: (() => void) | null;
  onNext: () => void;
}) {
  const { t } = useTranslation(['onboarding', 'common']);
  const { theme } = useTheme();
  const insets = useSafeAreaInsets();
  const [busy, setBusy] = useState(false);
  const aj = useAjFunnelDirector();
  const [jotinhaVisible, setJotinhaVisible] = useState(true);
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  const actions = useMemo(() => createNotificationPermissionActions({
    getStatus: getNotificationPermissionStatus,
    requestPermission: requestNotificationPermission,
    onChoose,
    onNext,
    onBusy: setBusy,
    isActive: () => active.current,
  }), [onChoose, onNext]);

  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.background }}>
      <View style={{ flex: 1, paddingTop: insets.top, paddingBottom: insets.bottom }}>
        <View style={{ paddingHorizontal: sizes.screenGutter, paddingTop: 12, flexDirection: 'row', alignItems: 'center', gap: 14 }}>
          <Pressable
            onPress={onBack ?? undefined}
            disabled={!onBack || busy}
            accessibilityRole="button"
            accessibilityLabel={t('common:actions.back')}
            accessibilityState={{ disabled: !onBack || busy }}
            hitSlop={4}
            style={{ width: 38, height: 38, borderRadius: 19, backgroundColor: theme.colors.surfaceElevated,
              borderWidth: 1, borderColor: theme.colors.inputBorderSubtle, alignItems: 'center', justifyContent: 'center', opacity: !onBack || busy ? 0.3 : 1 }}
          >
            <Icon name="arrow-left" size={17} color={theme.colors.textPrimary} />
          </Pressable>
          <View style={{ flex: 1 }}>
            <SegBar value={progress.total ? progress.current / progress.total : 0} segs={progress.total || 1} />
          </View>
          <Text style={{ fontFamily: theme.fonts.mono, fontSize: 12, letterSpacing: 1, color: theme.colors.textFaint }}>
            {progress.current} / {progress.total}
          </Text>
        </View>

        <ScrollView
          style={{ flex: 1 }}
          contentContainerStyle={{ flexGrow: 1, paddingHorizontal: sizes.screenGutter, paddingTop: spacing[8], paddingBottom: spacing[6] }}
          showsVerticalScrollIndicator={false}
          onScroll={(event) => {
            const y = event.nativeEvent.contentOffset.y;
            setJotinhaVisible((visible) => visible ? y < 48 : y <= 16);
          }}
          scrollEventThrottle={16}
        >
          <View style={{ width: '100%', maxWidth: 520, alignSelf: 'center', flexGrow: 1, justifyContent: 'space-between', gap: spacing[8] }}>
            <View>
              <Text accessibilityRole="header" accessibilityLabel={t('onboarding:notifications.title')}
                style={{ fontFamily: theme.fonts.display, fontSize: 35, lineHeight: displayLineHeight(35),
                  letterSpacing: 0.5, textTransform: 'uppercase', transform: [{ skewX: '-8deg' }],
                  paddingHorizontal: 3, paddingRight: 76, minHeight: 64, color: theme.colors.textPrimary }}>
                {t('onboarding:notifications.headlineLead')}{'\n'}
                <Text style={{ color: theme.colors.primaryEmphasis }}>{t('onboarding:notifications.headlineAccent')}</Text>
              </Text>
              <Text style={[theme.typography.body, { color: theme.colors.textSecondary, marginTop: spacing[4], lineHeight: 23, maxWidth: 380 }]}>
                {t('onboarding:notifications.description')}
              </Text>
            </View>

            <View style={{ paddingTop: 10, paddingRight: 8 }}>
              {/* An offset outline gives the notification surface depth without another card of content. */}
              <View pointerEvents="none" accessible={false} style={{ position: 'absolute', top: 0, left: 14, right: 0, bottom: 14,
                borderRadius: 26, borderBottomRightRadius: 8, borderWidth: 1, borderColor: theme.colors.borderStrong,
                backgroundColor: theme.colors.surfaceSubtle }} />
              <View style={{ overflow: 'hidden', borderRadius: 26, borderBottomRightRadius: 8,
                borderWidth: 1, borderColor: theme.colors.cardBorder, backgroundColor: theme.colors.backgroundSecondary }}>
                <LinearGradient colors={theme.gradients.accentSummary} start={{ x: 1, y: 0 }} end={{ x: 0, y: 1 }}
                  style={{ paddingHorizontal: spacing[5], paddingTop: spacing[5], paddingBottom: spacing[2] }}>
                  <View pointerEvents="none" accessible={false} accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
                    style={{ position: 'absolute', width: 180, height: 180, borderRadius: 90, right: -70, top: -85,
                      borderWidth: 1, borderColor: theme.colors.primarySoft }} />
                  <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: spacing[3] }}>
                    <View accessible={false} accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
                      style={{ flexDirection: 'row', alignItems: 'center', gap: spacing[2] }}>
                      <View style={{ width: 3, height: 16, backgroundColor: theme.colors.primaryEmphasis, transform: [{ skewX: '-14deg' }] }} />
                      <Text style={{ fontFamily: theme.fonts.display, fontSize: 17, letterSpacing: 1.5, color: theme.colors.textPrimary }}>AJ FIT</Text>
                    </View>
                    <View accessible={false} accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
                      style={{ width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center', backgroundColor: theme.colors.primarySoft }}>
                      <Icon name="bell" size={17} color={theme.colors.primaryEmphasis} />
                    </View>
                  </View>
                  {BENEFITS.map(({ key, icon }, index) => (
                    <View key={key} style={{ flexDirection: 'row', alignItems: 'center', gap: spacing[3], paddingVertical: spacing[4],
                      borderTopWidth: index === 0 ? 0 : 1, borderTopColor: theme.colors.divider }}>
                      <View accessible={false} accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
                        style={{ width: 36, height: 36, borderRadius: 12, backgroundColor: theme.colors.primarySoft, alignItems: 'center', justifyContent: 'center' }}>
                        <Icon name={icon} size={19} color={theme.colors.primaryEmphasis} />
                      </View>
                      <Text style={{ flex: 1, fontFamily: theme.fonts.uiMed, fontSize: 15, lineHeight: 21, color: theme.colors.textPrimary }}>
                        {t(`onboarding:notifications.benefits.${key}`)}
                      </Text>
                      <View accessible={false} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
                        <Icon name="check" size={14} color={theme.colors.primaryEmphasis} />
                      </View>
                    </View>
                  ))}
                </LinearGradient>
              </View>
            </View>
          </View>
        </ScrollView>

        <View style={{ paddingHorizontal: sizes.screenGutter, paddingTop: spacing[1], paddingBottom: spacing[4], gap: spacing[2], width: '100%', maxWidth: 564, alignSelf: 'center' }}>
          <CtaButton onPress={() => { void actions.enable(); }} disabled={busy}
            accessibilityLabel={t('onboarding:notifications.enableAction')} accessibilityState={{ busy }}>
            {busy ? <ActivityIndicator color={theme.colors.primaryForeground} /> : t('onboarding:notifications.enableAction')}
          </CtaButton>
          <Pressable onPress={actions.skip} disabled={busy} accessibilityRole="button"
            accessibilityLabel={t('onboarding:notifications.skipAction')} accessibilityState={{ disabled: busy }}
            style={({ pressed }) => ({ minHeight: 48, paddingVertical: spacing[3], alignItems: 'center', justifyContent: 'center', opacity: busy ? 0.4 : pressed ? 0.6 : 1 })}>
            <Text style={{ fontFamily: theme.fonts.uiMed, fontSize: 15, color: theme.colors.textSecondary }}>
              {t('onboarding:notifications.skipAction')}
            </Text>
          </Pressable>
        </View>
      </View>
      <JotinhaPlanDropdown aj={aj} reduceMotion={aj.reduceMotion} visible={jotinhaVisible} />
    </View>
  );
}
