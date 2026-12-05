import { randomUUID } from 'node:crypto';
import { Timestamp, FieldValue } from 'firebase-admin/firestore';
import type { CallableRequest } from 'firebase-functions/v2/https';
import { describe, expect, it, vi } from 'vitest';
import { db } from '../../lib/firebaseAdmin';
import { calculateNutritionTargets } from '../shared/nutrition/engine';
import { loadGenerationContext, loadNutritionContext } from '../generation/context';
import { requestNutritionMealAlternativeHandler } from '../generation/mealAlternativeRequest';
import { requestNutritionPlanGenerationHandler } from '../generation/request';
import { processNutritionGenerationJob } from '../generation/worker';
import { approveReview } from './reviewFixture';
import type { MealAlternativeRequest } from '../ai/provider';

describe.skipIf(!process.env.FIRESTORE_EMULATOR_HOST)('A1/A2: immutable targets without current energy dependency', () => {
  async function seed(version = 'legacy') {
    const uid = `snapshot-context-${randomUUID()}`; const user = db.collection('users').doc(uid); const now = Timestamp.now();
    await user.set({ profile: { birthDate: Timestamp.fromDate(new Date(new Date().getFullYear() - 70, 0, 1)), height: 140 } });
    await user.collection('questionnaires').doc('q').set({ createdAt: now, answers: { sex: 'm', goal: 'lose_fat', weight: 150, days: 0 } });
    const profile = { questionnaireVersion: 1, updatedAt: now, progressionPace: 'accelerated' as const, targetWeightKg: 140,
      mealSlots: ['lunch', 'dinner'] as ('lunch' | 'dinner')[], nonTrainingActivityLevel: 'sedentary' as const,
      dietaryPattern: 'omnivore' as const, preferredFoodIds: [], usualFoodIds: [], excludedFoodIds: [], supplements: [],
      pregnant: false, breastfeeding: false, varietyPreference: 'indifferent' as const };
    const profileRef = user.collection('nutritionProfile').doc('current'); await profileRef.set(profile);
    await db.collection('nutritionRolloutConfig').doc('active').set({
      nutritionEnabled: { schemaVersion: 1, enabled: true, percentage: 100 },
      nutritionPlanGenerationEnabled: { schemaVersion: 1, enabled: true, percentage: 100 } });
    // Prior surplus 2801.4 kcal is feasible. Rollback current goal is fat loss, so deficit remains infeasible.
    // Snapshot surplus remains authoritative and is never recalculated.
    const engine = calculateNutritionTargets({
      inherited: { sex: 'm', ageYears: 70, heightCm: 140, currentWeightKg: 150, goal: 'gain_muscle' },
      workout: { weeklyTrainingFrequency: 0 }, nutritionProfile: { ...profile, targetWeightKg: 160 } });
    const planRef = user.collection('nutritionPlans').doc('plan');
    await planRef.set({ planId: 'plan', status: 'active',
      versions: { planSchemaVersion: version === 'catalog' ? '3.0.0' : '2.0.0', nutritionEngineVersion: version === 'legacy' ? '1.0.0' : '2.0.0' },
      engineSnapshot: { output: { ...engine,
        versions: version === 'legacy' ? { ...engine.versions, nutritionEngineVersion: '1.0.0', energyRulesVersion: '1.0.0' } : engine.versions,
        calculationTrace: version === 'legacy' ? {} : engine.calculationTrace } },
      meals: [{ slot: 'lunch', recommendedOptionId: 'original', options: [{ id: 'original', foods: [{ name: 'Original' }] }] }] });
    const generateMealAlternative = vi.fn(async (request: MealAlternativeRequest) => {
      const t = request.target;
      const foods = [{ name: 'Arroz cozido', ingredients: [{ name: 'Arroz', origin: 'plant' }], quantity: 100, unit: 'g',
        preparationNote: '', allergens: [], estimatedNutrition: { kcal: t.kcal.target, proteinG: t.proteinG.target,
          carbsG: t.carbsG.target, fatG: t.fatG.target, fiberG: t.fiberG!.target } }];
      return { output: { recommendedOptionIndex: 0, options: [{ foods }, { foods }] }, model: 'mock', latencyMs: 1,
        usage: { inputTokens: 1, outputTokens: 1, cachedInputTokens: 0 } };
    });
    const provider = { generatePlan: vi.fn(), generateMealAlternative, reviewPlan: vi.fn(approveReview) };
    const requestId = randomUUID();
    const request = { auth: { uid }, data: { requestId, planId: 'plan', slot: 'lunch' } } as unknown as CallableRequest;
    return { uid, user, profileRef, planRef, engine, provider, request, requestId };
  }

  it.each(['legacy', 'current', 'catalog'])('substitutes %s plan with infeasible current energy and deduplicates replay', async version => {
    const f = await seed(version); const before = (await f.planRef.get()).data();
    await expect(loadGenerationContext(db, f.uid)).rejects.toMatchObject({ details: { reason: 'MACRO_ALLOCATION_INFEASIBLE' } });
    expect((await loadNutritionContext(db, f.uid)).physical).toMatchObject({ ageYears: 70, heightCm: 140, weightKg: 150 });
    const result = await requestNutritionMealAlternativeHandler(f.request, db, f.provider);
    expect(f.provider.generateMealAlternative.mock.calls[0][0].target).toEqual(f.engine.mealTargets[0]);
    expect(f.provider.reviewPlan).toHaveBeenCalledTimes(1);
    expect((await f.planRef.get()).data()).toEqual(before);
    expect(await requestNutritionMealAlternativeHandler(f.request, db, f.provider)).toEqual(result);
    expect(f.provider.generateMealAlternative).toHaveBeenCalledTimes(1);
    expect((await db.collection('nutritionAiOperations').doc(`${f.requestId}-budget`).get()).get('aiCallCount')).toBe(2);
  });

  it('rejects full generation and a queued worker with true cause and zero AI calls', async () => {
    const f = await seed();
    await expect(requestNutritionPlanGenerationHandler({ auth: { uid: f.uid }, data: { requestId: randomUUID() } } as unknown as CallableRequest, db))
      .rejects.toMatchObject({ message: 'INVALID_NUTRITION_CONTEXT', details: { reason: 'MACRO_ALLOCATION_INFEASIBLE' } });
    const id = randomUUID(); const job = f.user.collection('nutritionGenerationJobs').doc(id);
    await job.set({ status: 'queued', generationId: id, aiCallCount: 0 });
    await db.collection('nutritionRateLimits').doc(f.uid).set({ activeGenerationId: id });
    expect(await processNutritionGenerationJob(f.uid, id, f.provider, db)).toBe(false);
    expect((await job.get()).data()).toMatchObject({ status: 'failed', aiCallCount: 0,
      errorCode: 'INVALID_NUTRITION_CONTEXT', lastFailureCode: 'INVALID_NUTRITION_CONTEXT', lastFailureReason: 'MACRO_ALLOCATION_INFEASIBLE' });
    expect(f.provider.generatePlan).not.toHaveBeenCalled();
    expect((await f.user.collection('nutritionPlans').get()).size).toBe(1);
  });

  it.each(['missing', 'range', 'slot', 'duplicate'])('rejects %s snapshot before IA with correct classification', async kind => {
    const f = await seed(); const target = f.engine.mealTargets[0];
    await f.planRef.update({ engineSnapshot: kind === 'missing' ? FieldValue.delete() : { output: { mealTargets:
      kind === 'range' ? [{ ...target, kcal: { min: 2, target: 1, max: 3 } }]
        : kind === 'slot' ? [f.engine.mealTargets[1]] : [target, target] } } });
    await expect(requestNutritionMealAlternativeHandler(f.request, db, f.provider))
      .rejects.toMatchObject({ code: 'failed-precondition', details: { reason: 'INVALID_MEAL_TARGET_SNAPSHOT' } });
    expect((await db.collection('nutritionAiOperations').doc(`${f.requestId}-budget`).get()).data()).toMatchObject({
      aiCallCount: 0, status: 'failed', lastFailureCode: 'INVALID_NUTRITION_CONTEXT', lastFailureReason: 'INVALID_MEAL_TARGET_SNAPSHOT' });
    expect(f.provider.generateMealAlternative).not.toHaveBeenCalled(); expect(f.provider.reviewPlan).not.toHaveBeenCalled();
  });

  it.each(['profile', 'physical', 'workout'] as const)('preserves %s validation and deterministic diagnosis', async kind => {
    const f = await seed();
    if (kind === 'profile') await f.profileRef.update({ dietaryPattern: 'invalid' });
    if (kind === 'physical') await f.user.update({ 'profile.height': -1 });
    if (kind === 'workout') await f.user.collection('workoutProgramState').doc('active').set({ programId: 'missing' });
    const reason = { profile: 'INVALID_NUTRITION_PROFILE', physical: 'INVALID_PHYSICAL_CONTEXT', workout: 'INVALID_WORKOUT_CONTEXT' }[kind];
    await expect(requestNutritionMealAlternativeHandler(f.request, db, f.provider)).rejects.toThrow(reason);
    expect((await db.collection('nutritionAiOperations').doc(`${f.requestId}-budget`).get()).data())
      .toMatchObject({ aiCallCount: 0, lastFailureCode: 'INVALID_NUTRITION_CONTEXT', lastFailureReason: reason });
    expect(f.provider.generateMealAlternative).not.toHaveBeenCalled();
  });

  it('keeps permanent safety blocks before the creator call', async () => {
    const f = await seed(); await f.profileRef.update({ excludedAllergens: ['other'] });
    await expect(requestNutritionMealAlternativeHandler(f.request, db, f.provider)).rejects.toThrow('AI_DETERMINISTIC_SAFETY_BLOCKED');
    expect(f.provider.generateMealAlternative).not.toHaveBeenCalled();
    expect((await f.user.collection('nutritionMealAlternatives').doc(f.requestId).get()).exists).toBe(false);
  });
});
