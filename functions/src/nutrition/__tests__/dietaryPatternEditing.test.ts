import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { Timestamp } from 'firebase-admin/firestore';
import { db } from '../../lib/firebaseAdmin';
import { DIETARY_PATTERNS, type DietaryPattern, type NutritionProfile } from '../shared/types/nutrition';
import { normalizeFoodRecord } from '../shared/nutrition/catalog/normalize';
import { foodRestrictionViolation } from '../generation/restrictions';
import { restrictionFailure } from '../catalogLinking/resolver';
import type { CatalogCandidate } from '../catalogLinking/search';
import { loadGenerationContext } from '../generation/context';
import type { RawAiFoodItem } from '../generation/domain';

function profile(dietaryPattern: DietaryPattern): NutritionProfile<Timestamp> {
  return { questionnaireVersion: 1, updatedAt: Timestamp.now(), progressionPace: 'moderate',
    nonTrainingActivityLevel: 'active', mealSlots: ['breakfast', 'lunch'], dietaryPattern,
    preferredFoodIds: ['rice'], usualFoodIds: ['beans'], excludedFoodIds: ['peanut_food'],
    excludedAllergens: ['milk', 'peanut'], excludedSubstances: ['lactose', 'gluten'],
    supplements: ['creatine'], pregnant: false, breastfeeding: false, varietyPreference: 'indifferent' };
}
const nutrients = { kcal: 100, proteinG: 10, carbsG: 10, fatG: 2, fiberG: 0 };
function food(name: string, origin: RawAiFoodItem['ingredients'][number]['origin']): RawAiFoodItem {
  return { name, quantity: 100, unit: 'g', preparationNote: '', ingredients: [{ name, origin }], allergens: [], estimatedNutrition: nutrients };
}
const meat = food('Frango grelhado', 'terrestrial_animal');
const milk = food('Leite integral', 'dairy');
const fish = food('Peixe assado', 'fish');
const emptyNames = { preferred: [], usual: [], excluded: [] };

// Real deterministic safety filters, without a provider or AI calls.
describe.each(DIETARY_PATTERNS)('independent restrictions under %s', (pattern) => {
  it.each([
    { item: meat, allowed: pattern === 'omnivore' },
    { item: milk, allowed: pattern !== 'vegan' },
    { item: fish, allowed: pattern === 'omnivore' || pattern === 'pescatarian' },
  ])('applies only the current pattern to $item.name (allowed: $allowed)', ({ item, allowed }) => {
    const result = foodRestrictionViolation(item, [], { dietaryPattern: pattern, excludedFoodNames: [] });
    expect(result).toBe(allowed ? null : 'incompatible_dietary_pattern');
  });
  it('keeps explicit milk allergy even when the pattern permits dairy', () => {
    expect(foodRestrictionViolation(milk, ['milk'], { dietaryPattern: pattern, excludedFoodNames: [] })).toBe('unsafe_allergen');
  });
  it('keeps explicit food exclusions independently of pattern', () => {
    expect(foodRestrictionViolation(meat, [], { dietaryPattern: pattern, excludedFoodNames: ['Frango'] })).toBe('excluded_food');
  });
  it.each([
    { substance: 'lactose' as const, name: 'Leite integral' },
    { substance: 'gluten' as const, name: 'Farinha de trigo' },
  ])('keeps explicit $substance intolerance in catalog resolution', ({ substance, name }) => {
    const candidate: CatalogCandidate = { collection: 'nutritionFoods', food: normalizeFoodRecord({
      source: { type: 'taco', sourceId: `explicit-${substance}`, sourceName: 'TACO' },
      name, category: 'cereal', nutritionPer100g: nutrients, generationStatus: 'pending_review',
    }, 'test-v1') as CatalogCandidate['food'] };
    expect(restrictionFailure(candidate, { ...profile(pattern), excludedAllergens: [], excludedSubstances: [substance] }, emptyNames)).toBe('restriction');
  });
});

const transitions = DIETARY_PATTERNS.flatMap((from) => DIETARY_PATTERNS.map((to) => ({ from, to })));
describe.skipIf(!process.env.FIRESTORE_EMULATOR_HOST)('saved profile -> next-generation context (Firestore Emulator)', () => {
  it.each(transitions)('$from -> $to loads the latest pattern without altering the active plan or explicit restrictions', async ({ from, to }) => {
    const uid = `pattern-${randomUUID()}`;
    const user = db.collection('users').doc(uid);
    const previous = profile(from);
    await user.set({ profile: { birthDate: Timestamp.fromDate(new Date('1990-01-01')), height: 180 } });
    await user.collection('questionnaires').doc('q1').set({ createdAt: Timestamp.now(), answers: { sex: 'm', goal: 'health', height: 180, weight: 80, days: 3 } });
    const profileRef = user.collection('nutritionProfile').doc('current');
    await profileRef.set(previous);
    const planRef = user.collection('nutritionPlans').doc('existing');
    const active = { status: 'active', meals: [{ slot: 'lunch', name: 'Existing meal' }], profileSnapshot: { dietaryPattern: from } };
    await planRef.set(active);
    try {
      await profileRef.update({ dietaryPattern: to, updatedAt: Timestamp.now() });
      const context = await loadGenerationContext(db, uid);
      expect(context.profile.dietaryPattern).toBe(to);
      expect(context.input.nutritionProfile.dietaryPattern).toBe(to);
      for (const field of ['excludedAllergens', 'excludedSubstances', 'excludedFoodIds', 'preferredFoodIds', 'usualFoodIds'] as const) {
        expect(context.profile[field]).toEqual(previous[field]);
      }
      expect((await planRef.get()).data()).toEqual(active);
      expect(foodRestrictionViolation(meat, context.profile.excludedAllergens ?? [], {
        dietaryPattern: context.profile.dietaryPattern, excludedFoodNames: ['Amendoim'],
      })).toBe(to === 'omnivore' ? null : 'incompatible_dietary_pattern');
    } finally {
      await Promise.all([planRef.delete(), profileRef.delete(), user.collection('questionnaires').doc('q1').delete()]);
      await user.delete();
    }
  });
});
