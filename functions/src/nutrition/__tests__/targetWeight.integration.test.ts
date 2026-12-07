import { randomUUID } from 'node:crypto';
import { Timestamp } from 'firebase-admin/firestore';
import type { CallableRequest } from 'firebase-functions/v2/https';
import { describe, expect, it, vi } from 'vitest';
import { db } from '../../lib/firebaseAdmin';
import { loadGenerationContext } from '../generation/context';
import { requestNutritionPlanGenerationHandler } from '../generation/request';
import { processNutritionGenerationJob } from '../generation/worker';
import { FOOD_CATALOG_VERSION_PLACEHOLDER } from '../ai/config';
import { approveReview } from './reviewFixture';

// Only emulator state and mock providers. Never construct a real AI provider.
describe.skipIf(!process.env.FIRESTORE_EMULATOR_HOST)('target-weight generation and consistency (emulator)', () => {
  async function seed(targetWeightKg = 75, currentWeightKg = 80, goal = 'gain_muscle') {
    const uid = `target-weight-${randomUUID()}`;
    const user = db.collection('users').doc(uid);
    const now = Timestamp.now();
    await user.set({ profile: { birthDate: Timestamp.fromDate(new Date('1995-01-01')), height: 180 } });
    await user.collection('questionnaires').doc('q').set({ createdAt: now,
      answers: { sex: 'm', goal, weight: 90, days: 3 } });
    await user.collection('assessments').doc('a').set({ measuredAt: now, createdAt: now, weight: currentWeightKg });
    await user.collection('nutritionProfile').doc('current').set({ questionnaireVersion: 1,
      nonTrainingActivityLevel: 'active', mealSlots: ['breakfast', 'lunch', 'dinner'], dietaryPattern: 'omnivore',
      progressionPace: 'moderate', targetWeightKg, preferredFoodIds: [], usualFoodIds: [], excludedFoodIds: [],
      supplements: [], pregnant: false, breastfeeding: false, varietyPreference: 'indifferent', updatedAt: now });
    await db.collection('nutritionRolloutConfig').doc('active').set({
      nutritionEnabled: { schemaVersion: 1, enabled: true, percentage: 100 },
      nutritionPlanGenerationEnabled: { schemaVersion: 1, enabled: true, percentage: 100 } });
    const context = await loadGenerationContext(db, uid);
    const output = { meals: context.engine.mealTargets.map(t => ({ slot: t.slot, foods: [{
      name: 'Arroz cozido', quantity: 100, unit: 'g', preparationNote: '', allergens: [],
      ingredients: [{ name: 'Arroz', origin: 'plant' }],
      estimatedNutrition: { kcal: t.kcal.target, proteinG: t.proteinG.target, carbsG: t.carbsG.target,
        fatG: t.fatG.target, fiberG: t.fiberG!.target },
    }] })) };
    const provider = { generatePlan: vi.fn().mockResolvedValue({ output, model: 'fake', latencyMs: 1,
      usage: { inputTokens: 1, outputTokens: 1, cachedInputTokens: 0 } }), reviewPlan: vi.fn(approveReview) };
    const request = { auth: { uid }, data: { requestId: randomUUID() } } as unknown as CallableRequest;
    const job = await requestNutritionPlanGenerationHandler(request, db);
    return { uid, user, context, provider, generationId: job.generationId };
  }
  for (const goal of ['lose_fat', 'health', 'gain_muscle'] as const) {
    it.each([180, 181, 200, 260])(`loads and edits target %s kg for ${goal} without regenerating an active diet`, async target => {
      const current = target + (goal === 'lose_fat' ? 10 : goal === 'gain_muscle' ? -10 : 0);
      const f = await seed(target, current, goal);
      expect(f.context.profile.targetWeightKg).toBe(target);
      expect(f.context.physical.weightKg).toBe(current);
      expect(f.context.engine.calculationTrace.requestedEnergyDirection).toBe(
        goal === 'lose_fat' ? 'deficit' : goal === 'gain_muscle' ? 'surplus' : 'maintenance');
      const planRef = f.user.collection('nutritionPlans').doc('existing-active');
      const active = { status: 'active', engineSnapshot: { output: f.context.engine } };
      await planRef.set(active);
      const edited = target === 260 ? 200 : 260;
      await f.user.collection('nutritionProfile').doc('current').update({ targetWeightKg: edited });
      expect((await loadGenerationContext(db, f.uid)).profile.targetWeightKg).toBe(edited);
      expect((await planRef.get()).data()).toEqual(active);
      expect(f.provider.generatePlan).not.toHaveBeenCalled();
      expect(f.provider.reviewPlan).not.toHaveBeenCalled();
    });
  }
  it('uses assessment weight, persists priority and original protein with one creator/reviewer pair', async () => {
    const f = await seed();
    expect(f.context.physical.sources.weight).toBe('assessment');
    expect(f.context.engine.macros.proteinG).toBe(144);
    expect(f.context.engine.energy.targetKcal).toBe(f.context.engine.energy.tdeeKcal * .85);
    expect(await processNutritionGenerationJob(f.uid, f.generationId, f.provider, db)).toBe(true);
    expect(f.provider.generatePlan).toHaveBeenCalledTimes(1);
    expect(f.provider.reviewPlan).toHaveBeenCalledTimes(1);
    const plan = await f.user.collection('nutritionPlans').doc(f.generationId).get();
    expect(plan.get('engineSnapshot.output')).toEqual({ ...f.context.engine,
      versions: { ...f.context.engine.versions, foodCatalogVersion: FOOD_CATALOG_VERSION_PLACEHOLDER } });
    expect(plan.get('engineSnapshot.output.calculationTrace')).toMatchObject({
      energyDecisionSource: 'target_weight', resolvedGoalCategory: 'muscle_gain', energyAdjustmentCategory: 'weight_loss' });
    expect((await f.user.collection('nutritionGenerationJobs').doc(f.generationId).get()).get('aiCallCount')).toBe(2);
    expect(f.provider.reviewPlan.mock.calls[0][0].targets).toMatchObject({ engine: f.context.engine });
  });
  it('rejects a profile changed during generation without activating a stale diet', async () => {
    const f = await seed();
    const response = await f.provider.generatePlan();
    f.provider.generatePlan.mockImplementationOnce(async () => {
      await f.user.collection('nutritionProfile').doc('current').update({ targetWeightKg: 85,
        updatedAt: Timestamp.fromMillis(Date.now() + 1000) });
      return response;
    });
    expect(await processNutritionGenerationJob(f.uid, f.generationId, f.provider, db)).toBe(false);
    expect((await f.user.collection('nutritionPlans').doc(f.generationId).get()).exists).toBe(false);
  });
});
