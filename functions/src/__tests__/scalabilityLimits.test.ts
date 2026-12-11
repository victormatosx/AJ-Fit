import { describe, expect, it } from 'vitest';

import {
  adminCreatePromoCode,
  adminGetCoupon,
  adminGetUser,
  adminGrantFreeAccess,
  adminListCoupons,
  adminListPromoCodes,
  adminListUsers,
  adminReplyAndCloseSupportCase,
  adminRevokeFreeAccess,
  adminSendSupportChatMessage,
  adminSetPromoCodeActive,
  adminUpdatePromoCode,
  applyExerciseSubstitution,
  authorizePromoPurchase,
  authorizeWorkoutLifecycleMutation,
  dispatchTestNotification,
  finalizeWorkoutSession,
  initializeWorkoutProgramV127,
  installActiveWorkoutProgram,
  recordWorkoutLifecycleTelemetry,
  revenueCatWebhook,
  sendSupportChatMessage,
  validatePromoCode,
} from '../index';
import { evaluateDailyWorkoutNotifications } from '../notifications/dailyScheduler';
import { requestNutritionPlanGeneration } from '../nutrition/generation/request';
import {
  onNutritionGenerationJobCreated,
  retryNutritionGenerationJobs,
} from '../nutrition/generation/worker';
import { requestNutritionMealAlternative } from '../nutrition/generation/mealAlternativeRequest';
import { cleanupPendingAccountDeletions } from '../accountDeletion/reconciliation/scheduler';
import { cleanupSupportV2 } from '../supportV2/cleanup';
import { confirmCommercialGate } from '../billing/confirmCommercialGate';
import { createVault } from '../photoVault/createVault';
import { recoverVaultKey } from '../photoVault/recoverVaultKey';
import { monitorNutritionAiOperations } from '../nutrition/observability/alerts';
import { mutateNutritionDiaryV1 } from '../nutrition/diary/mutate';
import { onAccountDeletionRequested } from '../accountDeletion/immediateDispatch';
import { onNutritionGenerationCompleted } from '../notifications/nutritionNotifications';
import { onSupportAdminMessageCreated } from '../supportV2/supportV2Triggers';
import { onTrustedWorkoutLifecycleEventCreated } from '../telemetry/trustedWorkoutLifecycleTelemetry';
import { requestAccountDeletion } from '../accountDeletion/requestAccountDeletion';
import { retryNotificationDispatches } from '../notifications/retryScheduler';
import { createNutritionRecipeV1, deleteNutritionRecipeV1, updateNutritionRecipeV1 } from '../nutrition/library/recipes';
import { deleteCustomFoodV1 } from '../nutrition/library/foods';

/**
 * `maxInstances` caps the blast radius of retries/fan-out (legacy workout
 * migration, AI generation workers, admin/support surfaces) under a real
 * incident. Production carried `3` for all 41 of these as a manual,
 * code-less Cloud Run override — the next `firebase deploy` of any one of
 * them would have silently dropped it back to the platform default (~100),
 * because Firebase recomputes the whole service from source on every
 * deploy. This suite reads `__endpoint`, the exact manifest object
 * `firebase-tools` serializes into functions.yaml for deployment — the
 * same value a real deploy would send — so a dropped cap fails here
 * instead of in production telemetry.
 */
const PROTECTED_FUNCTIONS: readonly (readonly [string, unknown])[] = [
  // Fixed in the first pass (workout lifecycle).
  ['authorizeWorkoutLifecycleMutation', authorizeWorkoutLifecycleMutation],
  ['initializeWorkoutProgramV127', initializeWorkoutProgramV127],
  ['installActiveWorkoutProgram', installActiveWorkoutProgram],
  ['evaluateDailyWorkoutNotifications', evaluateDailyWorkoutNotifications],
  // Already correct in source before this suite existed (nutrition generation).
  ['requestNutritionPlanGeneration', requestNutritionPlanGeneration],
  ['onNutritionGenerationJobCreated', onNutritionGenerationJobCreated],
  ['retryNutritionGenerationJobs', retryNutritionGenerationJobs],
  ['requestNutritionMealAlternative', requestNutritionMealAlternative],
  // Fixed in this pass (remaining 33 with a manual-only production cap).
  ['revenueCatWebhook', revenueCatWebhook],
  ['validatePromoCode', validatePromoCode],
  ['authorizePromoPurchase', authorizePromoPurchase],
  ['recordWorkoutLifecycleTelemetry', recordWorkoutLifecycleTelemetry],
  ['applyExerciseSubstitution', applyExerciseSubstitution],
  ['finalizeWorkoutSession', finalizeWorkoutSession],
  ['adminListPromoCodes', adminListPromoCodes],
  ['adminCreatePromoCode', adminCreatePromoCode],
  ['adminUpdatePromoCode', adminUpdatePromoCode],
  ['adminSetPromoCodeActive', adminSetPromoCodeActive],
  ['adminListUsers', adminListUsers],
  ['adminGetUser', adminGetUser],
  ['adminGrantFreeAccess', adminGrantFreeAccess],
  ['adminRevokeFreeAccess', adminRevokeFreeAccess],
  ['adminListCoupons', adminListCoupons],
  ['adminGetCoupon', adminGetCoupon],
  ['dispatchTestNotification', dispatchTestNotification],
  ['sendSupportChatMessage', sendSupportChatMessage],
  ['adminReplyAndCloseSupportCase', adminReplyAndCloseSupportCase],
  ['adminSendSupportChatMessage', adminSendSupportChatMessage],
  ['cleanupPendingAccountDeletions', cleanupPendingAccountDeletions],
  ['cleanupSupportV2', cleanupSupportV2],
  ['confirmCommercialGate', confirmCommercialGate],
  ['createVault', createVault],
  ['recoverVaultKey', recoverVaultKey],
  ['monitorNutritionAiOperations', monitorNutritionAiOperations],
  ['mutateNutritionDiaryV1', mutateNutritionDiaryV1],
  ['onAccountDeletionRequested', onAccountDeletionRequested],
  ['onNutritionGenerationCompleted', onNutritionGenerationCompleted],
  ['onSupportAdminMessageCreated', onSupportAdminMessageCreated],
  ['onTrustedWorkoutLifecycleEventCreated', onTrustedWorkoutLifecycleEventCreated],
  ['requestAccountDeletion', requestAccountDeletion],
  ['retryNotificationDispatches', retryNotificationDispatches],
  // Etapa 6 auditoria (2026-12) — Minha Biblioteca referential integrity moved server-side.
  ['createNutritionRecipeV1', createNutritionRecipeV1],
  ['updateNutritionRecipeV1', updateNutritionRecipeV1],
  ['deleteNutritionRecipeV1', deleteNutritionRecipeV1],
  ['deleteCustomFoodV1', deleteCustomFoodV1],
];

const REQUIRED_MAX_INSTANCES = 3;

function resolvedMaxInstances(fn: unknown): number | null | undefined {
  return (fn as { __endpoint?: { maxInstances?: number | null } }).__endpoint?.maxInstances;
}

describe('Cloud Functions scalability ceiling — resolved deploy manifest', () => {
  it(`protects exactly ${PROTECTED_FUNCTIONS.length} functions (update this suite deliberately, not by accident, if that count changes)`, () => {
    expect(PROTECTED_FUNCTIONS).toHaveLength(45);
  });

  for (const [name, fn] of PROTECTED_FUNCTIONS) {
    it(`${name} resolves maxInstances=${REQUIRED_MAX_INSTANCES} in the manifest firebase-tools deploys from`, () => {
      expect(
        resolvedMaxInstances(fn),
        `${name}.__endpoint.maxInstances must be ${REQUIRED_MAX_INSTANCES} — if this fails, the cap was removed or changed in source (or the function's options object was refactored away from a literal maxInstances field).`,
      ).toBe(REQUIRED_MAX_INSTANCES);
    });
  }

  it('fails the way production regressed: a cap silently dropped (undefined)', () => {
    const regressedByRemoval = { __endpoint: {} };
    expect(resolvedMaxInstances(regressedByRemoval)).not.toBe(REQUIRED_MAX_INSTANCES);
  });

  it('fails the way a well-meaning edit could regress: a cap silently widened', () => {
    const regressedByWidening = { __endpoint: { maxInstances: 100 } };
    expect(resolvedMaxInstances(regressedByWidening)).not.toBe(REQUIRED_MAX_INSTANCES);
  });

  it('passes for a correctly declared function (sanity check for the two fixtures above)', () => {
    const correct = { __endpoint: { maxInstances: 3 } };
    expect(resolvedMaxInstances(correct)).toBe(REQUIRED_MAX_INSTANCES);
  });
});
