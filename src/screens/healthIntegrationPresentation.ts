import type { HealthConnectionIntent, HealthPlatform } from '../types/healthIntegration';
import type { HealthWeightSyncStatus } from '../types/healthWeightSync';
import type { HealthWorkoutExportUiStatus } from '../types/healthWorkoutExport';

/** Local intent is not evidence of HealthKit read authorization. */
export function healthIntegrationEnabledLabelKey(platform: string) {
  return platform === 'ios'
    ? 'settings:values.healthIntegrationIosEnabled' as const
    : 'settings:values.healthIntegrationEnabled' as const;
}

/** Present the current operation result, never infer access from an old date
 * or a previously imported count after a later failure/empty query. Android
 * keeps its existing granular authorization and presentation unchanged. */
export function iosHealthIntegrationSyncNotes(input: {
  platform: HealthPlatform | 'unsupported';
  intent: HealthConnectionIntent;
  weightStatus: HealthWeightSyncStatus;
  importedCount: number;
  workoutStatus: HealthWorkoutExportUiStatus;
  exportedCount: number;
}) {
  if (input.platform !== 'ios' || input.intent !== 'enabled') return null;
  return {
    weightKey: input.weightStatus === 'success' && input.importedCount > 0
      ? 'health:sync.importedCount' as const
      : input.weightStatus === 'permission_required'
        ? 'health:sync.iosPermissionReview' as const
        : `health:sync.status.${input.weightStatus}` as const,
    workoutKey: input.workoutStatus === 'success' && input.exportedCount > 0
      ? 'health:export.exportedCount' as const
      : `health:export.status.${input.workoutStatus}` as const,
  };
}
