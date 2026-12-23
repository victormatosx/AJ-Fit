import { Modal, Pressable, ScrollView, Text, View } from 'react-native';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';
import { Icon } from '../ui/Icon';
import { MonoLabel } from '../ui/Display';
import { useTheme, type AppTheme } from '../../theme';

export type LegalDocumentKind = 'terms' | 'privacy' | 'licenses';

export function LegalDocumentModal({
  document,
  onClose,
}: {
  document: LegalDocumentKind | null;
  onClose: () => void;
}) {
  const { theme } = useTheme();
  const { t } = useTranslation(['common', 'settings']);
  const tLoose = t as unknown as (key: string) => string;
  const title = document
    ? t(`settings:items.${document === 'terms' ? 'termsOfUse' : document === 'privacy' ? 'privacyPolicy' : 'licenses'}`)
    : '';

  return (
    <Modal
      visible={document !== null}
      animationType="slide"
      onRequestClose={onClose}
      statusBarTranslucent
    >
      {/* A native Modal has its own root view, so it needs its own
          `SafeAreaProvider` — it can't inherit the app's single root
          instance. `useSafeAreaInsets()` is still called below
          (`LegalDocumentModalContent`), deliberately not `<SafeAreaView>`,
          to avoid stacking a second native remeasurement on top of this
          provider's own bootstrap one. */}
      <SafeAreaProvider>
        <LegalDocumentModalContent theme={theme} title={title} onClose={onClose} t={tLoose} />
      </SafeAreaProvider>
    </Modal>
  );
}

function LegalDocumentModalContent({
  theme,
  title,
  onClose,
  t,
}: {
  theme: AppTheme;
  title: string;
  onClose: () => void;
  t: (key: string) => string;
}) {
  const insets = useSafeAreaInsets();
  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.background }}>
      <View style={{ flex: 1, paddingTop: insets.top, paddingBottom: insets.bottom }}>
        <View
          style={{
            paddingHorizontal: 22,
            paddingVertical: 12,
            flexDirection: 'row',
            alignItems: 'center',
            borderBottomWidth: 1,
            borderColor: theme.colors.divider,
          }}
        >
          <View style={{ flex: 1 }}>
            <MonoLabel>{title.toUpperCase()}</MonoLabel>
          </View>
          <Pressable
            onPress={onClose}
            accessibilityRole="button"
            accessibilityLabel={t('common:actions.close')}
            hitSlop={10}
            style={{ padding: 8 }}
          >
            <Icon name="x" size={20} color={theme.colors.textPrimary} />
          </Pressable>
        </View>
        <ScrollView contentContainerStyle={{ padding: 24 }}>
          <View
            style={{
              padding: 18,
              borderRadius: 14,
              borderWidth: 1,
              borderColor: theme.colors.border,
              backgroundColor: theme.colors.cardBackground,
            }}
          >
            <Text style={{ color: theme.colors.textPrimary, fontFamily: theme.fonts.uiSemi, fontSize: 15 }}>
              {t('common:legal.placeholderTitle')}
            </Text>
            <Text style={{ marginTop: 8, color: theme.colors.textMuted, fontFamily: theme.fonts.ui, fontSize: 14, lineHeight: 21 }}>
              {t('common:legal.placeholderBody')}
            </Text>
          </View>
        </ScrollView>
      </View>
    </View>
  );
}
