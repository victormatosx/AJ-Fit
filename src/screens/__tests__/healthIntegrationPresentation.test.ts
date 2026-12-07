import { readFileSync } from 'node:fs';
import { createInstance } from 'i18next';
import { describe, expect, it } from 'vitest';

import { healthIntegrationEnabledLabelKey, iosHealthIntegrationSyncNotes } from '../healthIntegrationPresentation';
import type { HealthWeightSyncStatus } from '../../types/healthWeightSync';
import type { HealthWorkoutExportUiStatus } from '../../types/healthWorkoutExport';

const input = {
  platform: 'ios' as const, intent: 'enabled' as const,
  weightStatus: 'idle' as HealthWeightSyncStatus, importedCount: 0,
  workoutStatus: 'idle' as HealthWorkoutExportUiStatus, exportedCount: 0,
};

describe('HealthKit intent and operation-result presentation', () => {
  it.each(['disabled', 'not_configured'] as const)('does not present sync results for %s intent', intent => {
    expect(iosHealthIntegrationSyncNotes({ ...input, intent, weightStatus: 'success', importedCount: 3 })).toBeNull();
  });

  it('presents enabled intent without claiming read authorization or completed sync', () => {
    expect(healthIntegrationEnabledLabelKey('ios')).toBe('settings:values.healthIntegrationIosEnabled');
    expect(iosHealthIntegrationSyncNotes(input)).toEqual({
      weightKey: 'health:sync.status.idle', workoutKey: 'health:export.status.idle',
    });
  });

  it('uses confirmed import/export counts only for a successful current result', () => {
    expect(iosHealthIntegrationSyncNotes({ ...input, weightStatus: 'success', importedCount: 2,
      workoutStatus: 'success', exportedCount: 1 })).toEqual({
      weightKey: 'health:sync.importedCount', workoutKey: 'health:export.exportedCount',
    });
  });

  it.each(['idle', 'syncing', 'no_data', 'permission_required', 'unavailable', 'error'] as const)(
    'does not promote old imports to current success when weight state is %s', weightStatus => {
      expect(iosHealthIntegrationSyncNotes({ ...input, weightStatus, importedCount: 10 })!.weightKey)
        .toBe(weightStatus === 'permission_required' ? 'health:sync.iosPermissionReview' : `health:sync.status.${weightStatus}`);
    },
  );

  it.each(['idle', 'exporting', 'no_data', 'permission_required', 'unavailable', 'error'] as const)(
    'does not promote old exports to current success when export state is %s', workoutStatus => {
      expect(iosHealthIntegrationSyncNotes({ ...input, workoutStatus, exportedCount: 10 })!.workoutKey)
        .toBe(`health:export.status.${workoutStatus}`);
    },
  );

  it.each(['android', 'unsupported'] as const)('keeps the existing %s presentation path', platform => {
    expect(iosHealthIntegrationSyncNotes({ ...input, platform })).toBeNull();
    expect(healthIntegrationEnabledLabelKey(platform)).toBe('settings:values.healthIntegrationEnabled');
  });
});

describe.each([
  ['pt-BR', 'Integração habilitada', 'Habilitada', 'Conectado'],
  ['en', 'Integration enabled', 'Enabled', 'Connected'],
  ['es', 'Integración habilitada', 'Habilitada', 'Conectado'],
])('health communication in %s', (language, enabledTitle, enabledLabel, androidLabel) => {
  const health = JSON.parse(readFileSync(`src/i18n/resources/${language}/health.json`, 'utf8'));
  const settings = JSON.parse(readFileSync(`src/i18n/resources/${language}/settings.json`, 'utf8'));

  it('separates iOS enabled intent from the unchanged Android connected label', () => {
    expect(health.connected.iosStatusTitle).toBe(enabledTitle);
    expect(settings.values.healthIntegrationIosEnabled).toBe(enabledLabel);
    expect(settings.values.healthIntegrationEnabled).toBe(androidLabel);
    expect(health.connected.statusTitle).toBe(androidLabel);
    expect(health.connected.iosStatusDescription).toContain('Apple Health');
    expect(health.connected.iosPermissionNotice.length).toBeGreaterThan(0);
    expect(health.connected.iosLastCheckSectionTitle).not.toBe(health.connected.lastSyncSectionTitle);
  });

  it('resolves every displayed operation state and count without language fallback', async () => {
    const i18n = createInstance();
    await i18n.init({ lng: language, fallbackLng: false, resources: { [language]: { health, settings } } });
    const keys = [
      healthIntegrationEnabledLabelKey('ios'),
      'health:connected.iosStatusTitle', 'health:connected.iosStatusDescription', 'health:connected.iosPermissionNotice',
      'health:connected.iosEnabledLabel', 'health:connected.iosWeightSubtitle', 'health:connected.iosWorkoutsSubtitle',
      'health:connected.iosLastCheckSectionTitle', 'health:deleteImportedConfirm.iosBody',
    ];
    for (const weightStatus of ['idle', 'syncing', 'success', 'no_data', 'permission_required', 'unavailable', 'error'] as const) {
      keys.push(iosHealthIntegrationSyncNotes({ ...input, weightStatus, importedCount: 2 })!.weightKey);
    }
    for (const workoutStatus of ['idle', 'exporting', 'success', 'no_data', 'permission_required', 'unavailable', 'error'] as const) {
      keys.push(iosHealthIntegrationSyncNotes({ ...input, workoutStatus, exportedCount: 2 })!.workoutKey);
    }
    for (const key of keys) {
      for (const count of [1, 2]) {
        expect(i18n.exists(key, { count })).toBe(true);
        const text = i18n.t(key, '__MISSING_HEALTH_COPY__', { count });
        expect(text).not.toBe('__MISSING_HEALTH_COPY__');
        expect(text).not.toBe(key);
        expect(text).not.toContain('{{');
        if (key.endsWith('Count')) expect(text).toContain(String(count));
      }
    }
  });
});

describe('iOS copy is wired into existing screen components', () => {
  it('reuses enabled-intent labels on both navigation screens', () => {
    const settings = readFileSync('src/screens/SettingsScreen.tsx', 'utf8');
    const connectedApps = readFileSync('src/screens/ConnectedAppsScreen.tsx', 'utf8');
    expect(settings).toContain('t(healthIntegrationEnabledLabelKey(Platform.OS))');
    expect(connectedApps).toContain('t(healthIntegrationEnabledLabelKey(platform))');
  });

  it('uses operation results and a visible privacy notice without changing sync actions', () => {
    const screen = readFileSync('src/screens/HealthIntegrationScreen.tsx', 'utf8');
    expect(screen).toContain('iosHealthIntegrationSyncNotes({');
    expect(screen).toContain('t(iosSyncNotes.weightKey, { count: weightSync.lastImportedCount })');
    expect(screen).toContain('t(iosSyncNotes.workoutKey, { count: workoutExport.lastExportedCount })');
    expect(screen).toContain('health:connected.iosPermissionNotice');
    expect(screen).toContain('onPress={() => void weightSync.syncNow()}');
    expect(screen).toContain('onPress={() => void workoutExport.retryNow()}');
    expect(screen).toContain('onPress={() => void health.openNativeSettings()}');
  });
});
