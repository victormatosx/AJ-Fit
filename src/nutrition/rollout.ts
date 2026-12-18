import { doc, getDoc as navSdkGetDoc, onSnapshot as navSdkOnSnapshot } from 'firebase/firestore';
import { instrumentFirestoreRead, instrumentFirestoreSnapshot } from '../lib/navigationPerfFirestore';
import { db } from '../lib/firebase';
import { isValidNutritionRolloutConfig, NUTRITION_ROLLOUT_FAIL_SAFE_CONFIG,
  type NutritionRolloutConfig } from './rolloutCore';

const getDoc = instrumentFirestoreRead('nutrition-rollout', undefined, navSdkGetDoc);
const onSnapshot = instrumentFirestoreSnapshot('nutrition-rollout', undefined, navSdkOnSnapshot);

export * from './rolloutCore';

/** Keeps gates current after an offline cold start, using Firestore's reconnecting listener. */
export function subscribeToNutritionRolloutConfig(onConfig: (config: NutritionRolloutConfig) => void) {
  return onSnapshot(doc(db, 'nutritionRolloutConfig', 'active'), (snapshot) => {
    const data: unknown = snapshot.data();
    onConfig(isValidNutritionRolloutConfig(data) ? data : NUTRITION_ROLLOUT_FAIL_SAFE_CONFIG);
  }, () => onConfig(NUTRITION_ROLLOUT_FAIL_SAFE_CONFIG));
}

export async function loadNutritionRolloutConfig(): Promise<NutritionRolloutConfig> {
  try {
    const snapshot = await getDoc(doc(db, 'nutritionRolloutConfig', 'active'));
    const data: unknown = snapshot.data();
    return isValidNutritionRolloutConfig(data) ? data : NUTRITION_ROLLOUT_FAIL_SAFE_CONFIG;
  } catch {
    return NUTRITION_ROLLOUT_FAIL_SAFE_CONFIG;
  }
}

export async function loadOnboardingAutomaticGenerationFlag(): Promise<unknown> {
  try { return (await getDoc(doc(db, 'nutritionRolloutConfig', 'onboardingAutomatic'))).data(); }
  catch { return null; }
}
