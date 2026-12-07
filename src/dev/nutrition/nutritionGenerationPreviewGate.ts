/**
 * Read-only visual preview (ring/checklist/notification), never a mutation —
 * same single-gate category as `pushNotifications/qaPanelGate.ts`, not the
 * double-gated `subscriptionOverride.ts` (which can change effective app
 * state). The UI is dead-code gated by Metro's development constant.
 */
export function isNutritionGenerationPreviewAllowed(): boolean {
  return typeof __DEV__ !== 'undefined' && __DEV__;
}
