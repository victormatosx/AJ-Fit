import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { View, ScrollView, Pressable, Modal, Text, Platform } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Constants from 'expo-constants';
import { useTranslation } from 'react-i18next';
import { ScreenBg } from '../components/ui/ScreenBg';
import { MonoLabel } from '../components/ui/Display';
import { Icon } from '../components/ui/Icon';
import { SettingsSection } from '../components/ui/SettingsSection';
import { useAuth } from '../state/AuthContext';
import { useScreenFocusEffect } from '../state/ScreenActivity';
import { THEME_MODES, useTheme, type ThemeMode } from '../theme';
import { SUPPORTED_LANGUAGES, type SupportedLanguage } from '../types/language';
import { normalizeLanguage } from '../i18n/normalizeLanguage';
import { changeLocalLanguage } from '../i18n/changeLocalLanguage';
import { changeLanguageForUser } from '../i18n/syncLanguage';
import { logError } from '../lib/logError';
import {
  UNITS_PREFERENCES,
  type UnitsPreference,
} from '../types/units';
import { writeStoredUnitsPreference } from '../units/unitsStorage';
import { changeUnitsForUser } from '../units/syncUnits';
import { getUnitsSummaryKey } from '../units/unitsPresentation';
import { useUnits } from '../state/UnitsContext';
import { useDevSubscriptionOverrideContext } from '../dev/DevSubscriptionOverrideContext';
import {
  DevSubscriptionOverridePickerSheet,
  DEV_OVERRIDE_LABELS,
} from '../dev/DevSubscriptionOverridePickerSheet';
import { isWorkoutLifecycleQaPanelAllowed } from '../dev/workoutLifecycle/qaPanelGate';
import { WorkoutLifecycleQaSheet } from '../dev/workoutLifecycle/WorkoutLifecycleQaSheet';
import { isPushNotificationQaPanelAllowed } from '../dev/pushNotifications/qaPanelGate';
import { PushNotificationQaSheet } from '../dev/pushNotifications/PushNotificationQaSheet';
import { isHealthSpikeQaPanelAllowed } from '../dev/health/healthSpikeGate';
import { HealthSpikeQaSheet } from '../dev/health/HealthSpikeQaSheet';
import { isHealthIntegrationQaPanelAllowed } from '../dev/health/healthIntegrationQaGate';
import { HealthIntegrationQaSheet } from '../dev/health/HealthIntegrationQaSheet';
import {
  getLastKnownHealthIntegrationIntent,
  readHealthIntegrationIntent,
} from '../services/healthIntegrationPreferences';
import type { HealthConnectionIntent } from '../types/healthIntegration';
import { healthIntegrationEnabledLabelKey } from './healthIntegrationPresentation';
import { useSubscription } from '../hooks/useSubscription';
import { PREMIUM_ENTITLEMENT_ID } from '../lib/subscriptionConstants';
import type { CustomerInfo } from 'react-native-purchases';
import { LegalDocumentModal, type LegalDocumentKind } from '../components/legal/LegalDocumentModal';

type UnitsOptionCopy = {
  label: string;
  description: string;
};

export function SettingsScreen({
  onBack,
  onOpenEditProfile,
  onOpenSecurity,
  onOpenNotifications,
  onOpenConnectedApps,
  onOpenAccount,
  onOpenHelpCenter,
  onReportProblem,
  onSendSuggestion,
}: {
  onBack?: () => void;
  onOpenEditProfile?: () => void;
  onOpenSecurity?: () => void;
  onOpenNotifications?: () => void;
  onOpenConnectedApps?: () => void;
  onOpenAccount?: () => void;
  onOpenHelpCenter?: () => void;
  onReportProblem?: () => void;
  onSendSuggestion?: () => void;
}) {
  const { theme, mode: currentTheme, setTheme } = useTheme();
  const { user } = useAuth();
  const { t, i18n } = useTranslation(['common', 'settings']);
  // Plain `useSafeAreaInsets()` + explicit padding, deliberately not
  // `<SafeAreaView>` — the native host component performs its own
  // native-side inset measurement on every MOUNT, independent of the
  // already-warm root `SafeAreaProvider`.
  const insets = useSafeAreaInsets();
  // Seeded from the synchronous in-memory hint (correct whenever the health
  // screen has already been opened this session) and then always confirmed
  // against the persisted value — a cold app start has no warm hint, so
  // without this the row would flash "not configured" for a user whose real,
  // persisted preference is "enabled" until the health screen happened to be
  // opened. `healthIntegrationUidRef` guards the async confirmation: if the
  // account changes before `readHealthIntegrationIntent` resolves, the stale
  // read for the outgoing uid is dropped instead of overwriting the new
  // account's row.
  const [healthIntegrationIntent, setHealthIntegrationIntent] = useState<HealthConnectionIntent | 'loading'>(
    () => (user ? getLastKnownHealthIntegrationIntent(user.uid) ?? 'loading' : 'not_configured'),
  );
  const healthIntegrationUidRef = useRef<string | null>(null);
  const uid = user?.uid ?? null;

  const refreshHealthIntegrationIntent = useCallback(() => {
    healthIntegrationUidRef.current = uid;
    if (!uid) {
      setHealthIntegrationIntent('not_configured');
      return;
    }
    setHealthIntegrationIntent(getLastKnownHealthIntegrationIntent(uid) ?? 'loading');
    void readHealthIntegrationIntent(uid).then((intent) => {
      if (healthIntegrationUidRef.current !== uid) return;
      setHealthIntegrationIntent(intent);
    });
  }, [uid]);

  // Covers both triggers, same convention as NotificationSettingsScreen:
  // a cold mount / account switch (this effect) and this already-mounted
  // screen (PersistentScreen, AppShell.tsx) regaining focus after the user
  // returns from connecting/disconnecting on the dedicated health screen.
  useEffect(() => {
    refreshHealthIntegrationIntent();
  }, [refreshHealthIntegrationIntent]);
  useScreenFocusEffect(() => {
    refreshHealthIntegrationIntent();
  });

  const healthIntegrationStatusLabel = healthIntegrationIntent === 'loading'
    ? t('settings:values.healthIntegrationLoading')
    : healthIntegrationIntent === 'enabled'
      ? t(healthIntegrationEnabledLabelKey(Platform.OS))
      : healthIntegrationIntent === 'disabled'
        ? t('settings:values.healthIntegrationDisabled')
        : t('settings:values.healthIntegrationNotConfigured');
  const [themePickerOpen, setThemePickerOpen] = useState(false);
  const [langPickerOpen, setLangPickerOpen] = useState(false);
  const [langError, setLangError] = useState<string | null>(null);
  const [savingLang, setSavingLang] = useState<SupportedLanguage | null>(null);
  const [unitsPickerOpen, setUnitsPickerOpen] = useState(false);
  const [unitsError, setUnitsError] = useState<string | null>(null);
  const [savingUnits, setSavingUnits] = useState<UnitsPreference | null>(null);
  const [syncNotice, setSyncNotice] = useState<'language' | 'units' | null>(null);
  const { preference: currentUnits, resolvedUnits } = useUnits();
  const {
    allowed: devOverrideAllowed,
    override: devOverride,
    setOverride: setDevOverride,
  } = useDevSubscriptionOverrideContext();
  const {
    realCustomerInfo,
    effectiveCustomerInfo,
    realIsPremium,
    effectiveIsPremium,
  } = useSubscription();
  const [devOverridePickerOpen, setDevOverridePickerOpen] = useState(false);
  const workoutLifecycleQaPanelAllowed = isWorkoutLifecycleQaPanelAllowed();
  const [workoutLifecycleQaSheetOpen, setWorkoutLifecycleQaSheetOpen] = useState(false);
  const [legalDocument, setLegalDocument] = useState<LegalDocumentKind | null>(null);
  const pushNotificationQaPanelAllowed = isPushNotificationQaPanelAllowed();
  const [pushNotificationQaSheetOpen, setPushNotificationQaSheetOpen] = useState(false);
  const healthSpikeQaPanelAllowed = isHealthSpikeQaPanelAllowed();
  const [healthSpikeQaSheetOpen, setHealthSpikeQaSheetOpen] = useState(false);
  const healthIntegrationQaPanelAllowed = isHealthIntegrationQaPanelAllowed();
  const [healthIntegrationQaSheetOpen, setHealthIntegrationQaSheetOpen] = useState(false);

  // `i18n.language` is the runtime source of truth — DO NOT read
  // `profile.preferences.language` here. That field will diverge from the
  // local i18n state while remote reconciliation is pending; picking the
  // profile value as "the truth" here creates a flicker on cold start. Normalize
  // to be safe against any transient state during Fast Refresh / tests.
  const currentLang = normalizeLanguage(i18n.language);

  // The native language names ("Português", "English", "Español") are
  // rendered identically in every locale — they live in each settings.json
  // so future locale-specific display tweaks stay in the translation layer,
  // not sprinkled through code.
  const languageOptions = useMemo(
    () =>
      t('settings:language.options', { returnObjects: true }) as Record<
        SupportedLanguage,
        string
      >,
    [t],
  );

  const unitsOptions = useMemo(
    () =>
      t('settings:units.options', { returnObjects: true }) as Record<
        UnitsPreference,
        UnitsOptionCopy
      >,
    [t],
  );

  const themeOptions = useMemo(
    () =>
      t('settings:theme.options', { returnObjects: true }) as Record<ThemeMode, string>,
    [t],
  );

  const themeLabel = themeOptions[currentTheme];
  const unitsLabel = t(getUnitsSummaryKey(currentUnits, resolvedUnits));
  const appVersion = Constants.expoConfig?.version;
  const appVersionLabel = appVersion ? `v${appVersion}` : '—';

  const handleSelectLanguage = async (next: SupportedLanguage) => {
    setLangError(null);
    if (next === currentLang) {
      setLangPickerOpen(false);
      return;
    }
    setSavingLang(next);
    try {
      // Authenticated path goes through syncLanguage. The awaited part is
      // fast (local i18n + AsyncStorage + pending write). The remote push is
      // returned as a background promise — DO NOT await it here: the Firebase
      // JS SDK leaves updateDoc's promise pending indefinitely while offline,
      // which would freeze the picker forever. Pre-auth (`user === null`)
      // keeps the local-only fast path.
      if (user) {
        const { remote } = await changeLanguageForUser({ uid: user.uid, next });
        setLangPickerOpen(false);
        // Fire-and-track: the sheet is already closed. When the server
        // eventually responds, we only need to log — the rollback (if any)
        // already happened inside syncLanguage. A toast layer will pick this
        // up in a later phase; for now, logging is enough observability.
        remote.then((outcome) => {
          if (outcome.status === 'rolled-back') {
            logError(
              'settings:remote-language-rolled-back',
              outcome.error,
              { uid: user.uid, attempted: next, previous: currentLang },
            );
            setSyncNotice('language');
          }
        });
      } else {
        await changeLocalLanguage(next);
        setLangPickerOpen(false);
      }
    } catch (err) {
      logError('settings:change-language', err, {
        next,
        previous: currentLang,
        authenticated: !!user,
      });
      setLangError(t('settings:language.errors.changeFailed'));
    } finally {
      setSavingLang(null);
    }
  };

  const handleSelectTheme = (next: ThemeMode) => {
    if (next !== currentTheme) void setTheme(next);
    setThemePickerOpen(false);
  };

  const handleSelectUnits = async (next: UnitsPreference) => {
    setUnitsError(null);
    if (next === currentUnits) {
      setUnitsPickerOpen(false);
      return;
    }

    const previous = currentUnits;
    setSavingUnits(next);

    try {
      if (user) {
        const { remote } = await changeUnitsForUser({ uid: user.uid, next });
        setUnitsPickerOpen(false);
        remote.then((outcome) => {
          if (outcome.status === 'rolled-back') {
            logError('settings:remote-units-rolled-back', outcome.error, {
              uid: user.uid,
              attempted: next,
              previous,
            });
            setSyncNotice('units');
          }
        });
      } else {
        await writeStoredUnitsPreference(next);
        setUnitsPickerOpen(false);
      }
    } catch (err) {
      logError('settings:change-units', err, {
        next,
        previous,
        authenticated: !!user,
      });
      setUnitsError(t('settings:units.errors.changeFailed'));
    } finally {
      setSavingUnits(null);
    }
  };

  return (
    <ScreenBg>
      <View style={{ flex: 1, paddingTop: insets.top }}>
        <View
          style={{
            paddingHorizontal: 22,
            paddingBottom: 8,
            paddingTop: 12,
            flexDirection: 'row',
            alignItems: 'center',
            gap: 12,
          }}
        >
          <Pressable
            onPress={onBack}
            accessibilityRole="button"
            accessibilityLabel={t('common:actions.back')}
            style={{
              width: 38,
              height: 38,
              borderRadius: 10,
              backgroundColor: theme.colors.controlBackground,
              borderWidth: 1,
              borderColor: theme.colors.controlBorder,
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <Icon name="arrow-left" size={17} color={theme.colors.textPrimary} />
          </Pressable>
          <View style={{ flex: 1, alignItems: 'center' }}>
            <MonoLabel>{t('settings:screenTitle').toUpperCase()}</MonoLabel>
          </View>
          <View style={{ width: 38 }} />
        </View>

        <ScrollView
          contentContainerStyle={{ paddingTop: 14, paddingBottom: 28 }}
          showsVerticalScrollIndicator={false}
        >
          {syncNotice ? (
            <Pressable
              accessibilityRole="alert"
              onPress={() => setSyncNotice(null)}
              style={{
                marginHorizontal: 22,
                marginBottom: 14,
                paddingHorizontal: 14,
                paddingVertical: 11,
                borderRadius: 10,
                backgroundColor: theme.colors.feedbackErrorBackground,
                borderWidth: 1,
                borderColor: theme.colors.feedbackErrorBorder,
              }}
            >
              <Text style={{ fontFamily: theme.fonts.ui, fontSize: 13, color: theme.colors.feedbackErrorText }}>
                {t(`settings:${syncNotice}.errors.rolledBack`)}
              </Text>
            </Pressable>
          ) : null}
          <SettingsSection
            title={t('settings:sections.account').toUpperCase()}
            items={[
              { icon: 'user', label: t('settings:items.editProfile'), onPress: onOpenEditProfile },
              { icon: 'shield', label: t('settings:items.security'), onPress: onOpenSecurity },
            ]}
          />

          <SettingsSection
            title={t('settings:sections.notifications').toUpperCase()}
            items={[
              { icon: 'bell', label: t('settings:items.notifications'), onPress: onOpenNotifications },
            ]}
          />

          <SettingsSection
            title={t('settings:sections.healthIntegration').toUpperCase()}
            items={[
              {
                icon: 'heart',
                label: t('settings:items.healthIntegration'),
                value: healthIntegrationStatusLabel,
                onPress: onOpenConnectedApps,
              },
            ]}
          />

          <SettingsSection
            title={t('settings:sections.preferences').toUpperCase()}
            items={[
              {
                icon: 'moon',
                label: t('settings:theme.title'),
                value: themeLabel,
                onPress: () => setThemePickerOpen(true),
              },
              {
                icon: 'globe',
                label: t('settings:language.title'),
                value: languageOptions[currentLang],
                onPress: () => {
                  setLangError(null);
                  setSyncNotice(null);
                  setLangPickerOpen(true);
                },
              },
              {
                icon: 'ruler',
                label: t('settings:units.title'),
                value: unitsLabel,
                onPress: () => {
                  setUnitsError(null);
                  setSyncNotice(null);
                  setUnitsPickerOpen(true);
                },
              },
            ]}
          />

          <SettingsSection
            title={t('settings:sections.privacyAndData').toUpperCase()}
            items={[
              { icon: 'user', label: t('settings:items.account'), onPress: onOpenAccount },
              { icon: 'shield', label: t('settings:items.privacyPolicy'), onPress: () => setLegalDocument('privacy') },
              { icon: 'file-text', label: t('settings:items.termsOfUse'), onPress: () => setLegalDocument('terms') },
            ]}
          />

          <SettingsSection
            title={t('settings:sections.support').toUpperCase()}
            items={[
              { icon: 'help-circle', label: t('settings:items.helpCenter'), onPress: onOpenHelpCenter },
              { icon: 'alert-triangle', label: t('settings:items.reportProblem'), onPress: onReportProblem },
              { icon: 'message', label: t('settings:items.sendSuggestion'), onPress: onSendSuggestion },
            ]}
          />

          <SettingsSection
            title={t('settings:sections.about').toUpperCase()}
            items={[
              { icon: 'info', label: t('settings:items.version'), value: appVersionLabel },
              { icon: 'file-text', label: t('settings:items.licenses'), onPress: () => setLegalDocument('licenses') },
            ]}
          />

          {/* Dev/QA only — never rendered outside a development build (see
              `useDevSubscriptionOverrideContext`'s `allowed`). */}
          {devOverrideAllowed || workoutLifecycleQaPanelAllowed || pushNotificationQaPanelAllowed || healthSpikeQaPanelAllowed || healthIntegrationQaPanelAllowed ? (
            <SettingsSection
              title="DEVELOPER"
              items={[
                ...(devOverrideAllowed ? [{
                  icon: 'key' as const,
                  label: devOverride === 'REAL'
                    ? 'Subscription Override'
                    : 'DEV · Simulated subscription',
                  value: DEV_OVERRIDE_LABELS[devOverride],
                  description: devOverride === 'REAL'
                    ? 'RevenueCat controls the effective state.'
                    : 'Session-only; resets on restart, logout, or account change.',
                  onPress: () => setDevOverridePickerOpen(true),
                }, {
                  icon: 'info' as const,
                  label: 'RevenueCat real',
                  value: realIsPremium ? 'Premium: YES' : 'Premium: NO',
                  description: describeDevSubscriptionSnapshot(realCustomerInfo),
                }, {
                  icon: 'check' as const,
                  label: 'Effective state',
                  value: effectiveIsPremium ? 'Premium: YES' : 'Premium: NO',
                  description: describeDevSubscriptionSnapshot(effectiveCustomerInfo),
                }] : []),
                ...(workoutLifecycleQaPanelAllowed && user ? [{
                  icon: 'chart' as const,
                  label: 'Workout Lifecycle',
                  onPress: () => setWorkoutLifecycleQaSheetOpen(true),
                }] : []),
                ...(pushNotificationQaPanelAllowed && user ? [{
                  icon: 'bell' as const,
                  label: 'Push Notifications',
                  onPress: () => setPushNotificationQaSheetOpen(true),
                }] : []),
                ...(healthSpikeQaPanelAllowed ? [{
                  icon: 'heart' as const,
                  label: 'Health Spike (Fase 0)',
                  description: 'Validação técnica Apple Health / Health Connect',
                  onPress: () => setHealthSpikeQaSheetOpen(true),
                }] : []),
                ...(healthIntegrationQaPanelAllowed ? [{
                  icon: 'heart' as const,
                  label: 'Health Integration (Fase 1)',
                  description: 'Serviço de produção: disponibilidade, permissões, intenção',
                  onPress: () => setHealthIntegrationQaSheetOpen(true),
                }] : []),
              ]}
            />
          ) : null}
        </ScrollView>
      </View>

      <ThemePickerSheet
        visible={themePickerOpen}
        current={currentTheme}
        options={themeOptions}
        onSelect={handleSelectTheme}
        onDismiss={() => setThemePickerOpen(false)}
        cancelLabel={t('common:actions.cancel')}
        title={t('settings:theme.chooseTitle')}
      />
      <LanguagePickerSheet
        visible={langPickerOpen}
        current={currentLang}
        options={languageOptions}
        savingLang={savingLang}
        error={langError}
        onSelect={handleSelectLanguage}
        onDismiss={() => setLangPickerOpen(false)}
        cancelLabel={t('common:actions.cancel')}
        title={t('settings:language.chooseTitle')}
      />
      <UnitsPickerSheet
        visible={unitsPickerOpen}
        current={currentUnits}
        options={unitsOptions}
        savingUnits={savingUnits}
        error={unitsError}
        onSelect={handleSelectUnits}
        onDismiss={() => setUnitsPickerOpen(false)}
        cancelLabel={t('common:actions.cancel')}
        title={t('settings:units.chooseTitle')}
      />
      {devOverrideAllowed ? (
        <DevSubscriptionOverridePickerSheet
          visible={devOverridePickerOpen}
          current={devOverride}
          onSelect={(next) => {
            void setDevOverride(next);
            setDevOverridePickerOpen(false);
          }}
          onDismiss={() => setDevOverridePickerOpen(false)}
        />
      ) : null}
      {workoutLifecycleQaPanelAllowed && user ? (
        <WorkoutLifecycleQaSheet
          visible={workoutLifecycleQaSheetOpen}
          uid={user.uid}
          onDismiss={() => setWorkoutLifecycleQaSheetOpen(false)}
        />
      ) : null}
      <LegalDocumentModal document={legalDocument} onClose={() => setLegalDocument(null)} />
      {pushNotificationQaPanelAllowed && user ? (
        <PushNotificationQaSheet
          key={user.uid}
          visible={pushNotificationQaSheetOpen}
          uid={user.uid}
          onDismiss={() => setPushNotificationQaSheetOpen(false)}
        />
      ) : null}
      {healthSpikeQaPanelAllowed ? (
        <HealthSpikeQaSheet
          visible={healthSpikeQaSheetOpen}
          onDismiss={() => setHealthSpikeQaSheetOpen(false)}
        />
      ) : null}
      {healthIntegrationQaPanelAllowed ? (
        <HealthIntegrationQaSheet
          visible={healthIntegrationQaSheetOpen}
          uid={user?.uid ?? null}
          onDismiss={() => setHealthIntegrationQaSheetOpen(false)}
        />
      ) : null}
    </ScreenBg>
  );
}

function describeDevSubscriptionSnapshot(customerInfo: CustomerInfo | null): string {
  if (!customerInfo) return 'Status: unresolved · Expiration: —';
  const entitlement =
    customerInfo.entitlements.active[PREMIUM_ENTITLEMENT_ID]
    ?? customerInfo.entitlements.all[PREMIUM_ENTITLEMENT_ID];
  if (!entitlement) return 'Status: no subscription · Expiration: —';
  const status = entitlement.isActive
    ? entitlement.willRenew ? 'active · renewing' : 'active · not renewing'
    : 'expired';
  const expiration = entitlement.expirationDate
    ? new Date(entitlement.expirationDate).toISOString().slice(0, 10)
    : '—';
  return `Status: ${status} · Expiration: ${expiration}`;
}

function ThemePickerSheet({
  visible,
  current,
  options,
  onSelect,
  onDismiss,
  cancelLabel,
  title,
}: {
  visible: boolean;
  current: ThemeMode;
  options: Record<ThemeMode, string>;
  onSelect: (next: ThemeMode) => void;
  onDismiss: () => void;
  cancelLabel: string;
  title: string;
}) {
  const { theme } = useTheme();

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={onDismiss}
    >
      <Pressable
        onPress={onDismiss}
        style={{ flex: 1, backgroundColor: theme.colors.sheetBackdrop, justifyContent: 'flex-end' }}
      >
        <Pressable
          onPress={() => {}}
          style={{
            backgroundColor: theme.colors.sheetBackground,
            borderTopLeftRadius: 20,
            borderTopRightRadius: 20,
            borderTopWidth: 1,
            borderColor: theme.colors.sheetBorder,
            paddingBottom: 24,
          }}
        >
          <View
            style={{
              paddingHorizontal: 22,
              paddingTop: 18,
              paddingBottom: 14,
              borderBottomWidth: 1,
              borderColor: theme.colors.sheetDivider,
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'space-between',
            }}
          >
            <Text
              style={{
                fontFamily: theme.fonts.mono,
                fontSize: 11,
                letterSpacing: 1.8,
                color: theme.colors.textFaint,
              }}
            >
              {title.toUpperCase()}
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={cancelLabel}
              onPress={onDismiss}
              hitSlop={10}
            >
              <Text
                style={{
                  fontFamily: theme.fonts.mono,
                  fontSize: 11,
                  letterSpacing: 1.5,
                  color: theme.colors.textFaint,
                }}
              >
                {cancelLabel.toUpperCase()}
              </Text>
            </Pressable>
          </View>

          <View style={{ paddingHorizontal: 12, paddingTop: 6 }}>
            {THEME_MODES.map((mode) => {
              const active = mode === current;
              return (
                <Pressable
                  key={mode}
                  testID={`theme-option-${mode}`}
                  onPress={() => onSelect(mode)}
                  accessibilityRole="radio"
                  accessibilityLabel={options[mode]}
                  accessibilityState={{ selected: active }}
                  style={({ pressed }) => ({
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 14,
                    paddingVertical: 16,
                    paddingHorizontal: 14,
                    marginVertical: 3,
                    borderRadius: 12,
                    backgroundColor: active
                      ? theme.colors.choiceSelectedBackground
                      : pressed
                        ? theme.colors.inputBackgroundSubtle
                        : 'transparent',
                    borderWidth: 1,
                    borderColor: active
                      ? theme.colors.choiceSelectedBorder
                      : theme.colors.sheetDivider,
                  })}
                >
                  <View style={{ width: 22, alignItems: 'center' }}>
                    {active ? (
                      <Icon name="check" size={16} color={theme.colors.primaryEmphasis} />
                    ) : null}
                  </View>
                  <Text
                    style={{
                      flex: 1,
                      fontFamily: theme.fonts.uiSemi,
                      fontSize: 15,
                      color: active
                        ? theme.colors.choiceText
                        : theme.colors.choiceTextSecondary,
                    }}
                  >
                    {options[mode]}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

function LanguagePickerSheet({
  visible,
  current,
  options,
  savingLang,
  error,
  onSelect,
  onDismiss,
  cancelLabel,
  title,
}: {
  visible: boolean;
  current: SupportedLanguage;
  options: Record<SupportedLanguage, string>;
  savingLang: SupportedLanguage | null;
  error: string | null;
  onSelect: (next: SupportedLanguage) => void;
  onDismiss: () => void;
  cancelLabel: string;
  title: string;
}) {
  const { theme } = useTheme();
  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={onDismiss}
    >
      <Pressable
        onPress={onDismiss}
        style={{ flex: 1, backgroundColor: theme.colors.sheetBackdrop, justifyContent: 'flex-end' }}
      >
        <Pressable
          onPress={() => {}}
          style={{
            backgroundColor: theme.colors.sheetBackground,
            borderTopLeftRadius: 20,
            borderTopRightRadius: 20,
            borderTopWidth: 1,
            borderColor: theme.colors.sheetBorder,
            paddingBottom: 24,
          }}
        >
          <View
            style={{
              paddingHorizontal: 22,
              paddingTop: 18,
              paddingBottom: 14,
              borderBottomWidth: 1,
              borderColor: theme.colors.sheetDivider,
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'space-between',
            }}
          >
            <Text
              style={{
                fontFamily: theme.fonts.mono,
                fontSize: 11,
                letterSpacing: 1.8,
                color: theme.colors.textFaint,
              }}
            >
              {title.toUpperCase()}
            </Text>
            <Pressable onPress={onDismiss} hitSlop={10}>
              <Text
                style={{
                  fontFamily: theme.fonts.mono,
                  fontSize: 11,
                  letterSpacing: 1.5,
                  color: theme.colors.textFaint,
                }}
              >
                {cancelLabel.toUpperCase()}
              </Text>
            </Pressable>
          </View>

          <View style={{ paddingHorizontal: 12, paddingTop: 6 }}>
            {SUPPORTED_LANGUAGES.map((lang) => {
              const active = lang === current;
              const busy = savingLang === lang;
              return (
                <Pressable
                  key={lang}
                  onPress={() => onSelect(lang)}
                  disabled={savingLang !== null}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active, busy }}
                  style={({ pressed }) => ({
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 14,
                    paddingVertical: 16,
                    paddingHorizontal: 14,
                    marginVertical: 3,
                    borderRadius: 12,
                    backgroundColor: active
                      ? theme.colors.choiceSelectedBackground
                      : pressed
                        ? theme.colors.inputBackgroundSubtle
                        : 'transparent',
                    borderWidth: 1,
                    borderColor: active
                      ? theme.colors.choiceSelectedBorder
                      : theme.colors.sheetDivider,
                    opacity: savingLang !== null && !busy ? 0.4 : 1,
                  })}
                >
                  <View style={{ width: 22, alignItems: 'center' }}>
                    {active ? (
                      <Icon name="check" size={16} color={theme.colors.primaryEmphasis} />
                    ) : null}
                  </View>
                  <Text
                    style={{
                      flex: 1,
                      fontFamily: theme.fonts.uiSemi,
                      fontSize: 15,
                      color: active
                        ? theme.colors.choiceText
                        : theme.colors.choiceTextSecondary,
                    }}
                  >
                    {options[lang]}
                  </Text>
                  <Text
                    style={{
                      fontFamily: theme.fonts.mono,
                      fontSize: 10,
                      letterSpacing: 1.5,
                      color: theme.colors.textFaint,
                    }}
                  >
                    {lang.toUpperCase()}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          {error ? (
            <View
              style={{
                marginTop: 6,
                marginHorizontal: 14,
                paddingVertical: 10,
                paddingHorizontal: 14,
                borderRadius: 10,
                backgroundColor: theme.colors.feedbackErrorBackground,
                borderWidth: 1,
                borderColor: theme.colors.feedbackErrorBorder,
              }}
            >
              <Text
                style={{
                  fontFamily: theme.fonts.ui,
                  fontSize: 13,
                  color: theme.colors.feedbackErrorText,
                }}
              >
                {error}
              </Text>
            </View>
          ) : null}
        </Pressable>
      </Pressable>
    </Modal>
  );
}

function UnitsPickerSheet({
  visible,
  current,
  options,
  savingUnits,
  error,
  onSelect,
  onDismiss,
  cancelLabel,
  title,
}: {
  visible: boolean;
  current: UnitsPreference;
  options: Record<UnitsPreference, UnitsOptionCopy>;
  savingUnits: UnitsPreference | null;
  error: string | null;
  onSelect: (next: UnitsPreference) => void;
  onDismiss: () => void;
  cancelLabel: string;
  title: string;
}) {
  const { theme } = useTheme();
  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={onDismiss}
    >
      <Pressable
        onPress={onDismiss}
        style={{ flex: 1, backgroundColor: theme.colors.sheetBackdrop, justifyContent: 'flex-end' }}
      >
        <Pressable
          onPress={() => {}}
          style={{
            backgroundColor: theme.colors.sheetBackground,
            borderTopLeftRadius: 20,
            borderTopRightRadius: 20,
            borderTopWidth: 1,
            borderColor: theme.colors.sheetBorder,
            paddingBottom: 24,
          }}
        >
          <View
            style={{
              paddingHorizontal: 22,
              paddingTop: 18,
              paddingBottom: 14,
              borderBottomWidth: 1,
              borderColor: theme.colors.sheetDivider,
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'space-between',
            }}
          >
            <Text
              style={{
                fontFamily: theme.fonts.mono,
                fontSize: 11,
                letterSpacing: 1.8,
                color: theme.colors.textFaint,
              }}
            >
              {title.toUpperCase()}
            </Text>
            <Pressable onPress={onDismiss} hitSlop={10}>
              <Text
                style={{
                  fontFamily: theme.fonts.mono,
                  fontSize: 11,
                  letterSpacing: 1.5,
                  color: theme.colors.textFaint,
                }}
              >
                {cancelLabel.toUpperCase()}
              </Text>
            </Pressable>
          </View>

          <View style={{ paddingHorizontal: 12, paddingTop: 6 }}>
            {UNITS_PREFERENCES.map((preference) => {
              const active = preference === current;
              const busy = savingUnits === preference;
              const option = options[preference];

              return (
                <Pressable
                  key={preference}
                  onPress={() => onSelect(preference)}
                  disabled={savingUnits !== null}
                  accessibilityRole="button"
                  accessibilityLabel={`${option.label}. ${option.description}`}
                  accessibilityState={{ selected: active, busy }}
                  style={({ pressed }) => ({
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 14,
                    paddingVertical: 14,
                    paddingHorizontal: 14,
                    marginVertical: 3,
                    borderRadius: 12,
                    backgroundColor: active
                      ? theme.colors.choiceSelectedBackground
                      : pressed
                        ? theme.colors.inputBackgroundSubtle
                        : 'transparent',
                    borderWidth: 1,
                    borderColor: active
                      ? theme.colors.choiceSelectedBorder
                      : theme.colors.sheetDivider,
                    opacity: savingUnits !== null && !busy ? 0.4 : 1,
                  })}
                >
                  <View style={{ width: 22, alignItems: 'center' }}>
                    {active ? (
                      <Icon name="check" size={16} color={theme.colors.primaryEmphasis} />
                    ) : null}
                  </View>
                  <View style={{ flex: 1, gap: 3 }}>
                    <Text
                      style={{
                        fontFamily: theme.fonts.uiSemi,
                        fontSize: 15,
                        color: active
                          ? theme.colors.choiceText
                          : theme.colors.choiceTextSecondary,
                      }}
                    >
                      {option.label}
                    </Text>
                    <Text
                      style={{
                        fontFamily: theme.fonts.ui,
                        fontSize: 12,
                        color: theme.colors.textFaint,
                      }}
                    >
                      {option.description}
                    </Text>
                  </View>
                </Pressable>
              );
            })}
          </View>

          {error ? (
            <View
              style={{
                marginTop: 6,
                marginHorizontal: 14,
                paddingVertical: 10,
                paddingHorizontal: 14,
                borderRadius: 10,
                backgroundColor: theme.colors.feedbackErrorBackground,
                borderWidth: 1,
                borderColor: theme.colors.feedbackErrorBorder,
              }}
            >
              <Text style={{ fontFamily: theme.fonts.ui, fontSize: 13, color: theme.colors.feedbackErrorText }}>
                {error}
              </Text>
            </View>
          ) : null}
        </Pressable>
      </Pressable>
    </Modal>
  );
}
