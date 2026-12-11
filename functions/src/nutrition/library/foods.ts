import { Timestamp, type Firestore } from 'firebase-admin/firestore';
import { HttpsError, onCall, type CallableRequest } from 'firebase-functions/v2/https';
import { db as defaultDb } from '../../lib/firebaseAdmin';
import { requireAuth } from '../../lib/auth';
import type { NutritionRecipe, NutritionRecipeIngredient } from '../shared/types/nutrition';
import { assertLibraryWritesUnlocked } from './rolloutLock';

/**
 * Minha Biblioteca — exclusão de alimento personalizado (auditoria de
 * integridade referencial, 2026-12). `deleteCustomFoodV1` é o ÚNICO caminho
 * para excluir `users/{uid}/nutritionFoods/{id}` — `firestore.rules` nega
 * `delete` direto (`allow delete: if false`); criar/editar continuam
 * diretos no cliente (sem implicação de integridade cruzada).
 *
 * Sem contador: a dependência é recomputada sob demanda, dentro desta MESMA
 * transação, lendo as próprias receitas do usuário e verificando se alguma
 * referencia este alimento — a mesma pergunta que o antigo
 * `recipeReferenceCount` tentava responder com um valor cacheado e
 * mutável-por-qualquer-cliente, agora respondida sempre a partir da fonte
 * real (`ingredients`), sem nunca confiar em um valor pré-computado.
 */

const id = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_-]{1,120}$/.test(v);

// Defensive cap on how many of the user's own recipes a single deletion
// check reads — real usage (6-ingredient cap per recipe, one at a time via
// the UI) never approaches this. If ever hit, the check cannot be certain
// it saw every recipe, so it fails closed instead of risking a false "safe
// to delete".
const MAX_RECIPES_SCANNED = 1000;

export interface RecipeUsingFoodV1 { id: string; name: string }

export async function deleteCustomFoodV1Handler(request: CallableRequest, db: Firestore = defaultDb) {
  const uid = requireAuth(request);
  const raw = request.data as { foodId?: unknown };
  if (!id(raw?.foodId)) throw new HttpsError('invalid-argument', 'INVALID_FOOD_ID');
  const foodId = raw.foodId as string;
  const user = db.collection('users').doc(uid);
  const foodRef = user.collection('nutritionFoods').doc(foodId);
  const preferencesRef = user.collection('nutritionPreferences').doc('current');
  const recipesQuery = user.collection('nutritionRecipes').limit(MAX_RECIPES_SCANNED);
  return db.runTransaction(async (tx) => {
    await assertLibraryWritesUnlocked(tx, db);
    const [accountLock, account, food, preferences, recipes] = await Promise.all([
      tx.get(db.collection('accountDeletionLocks').doc(uid)), tx.get(user), tx.get(foodRef), tx.get(preferencesRef), tx.get(recipesQuery),
    ]);
    if (accountLock.exists || !account.exists) throw new HttpsError('failed-precondition', 'ACCOUNT_INACTIVE');
    // Idempotent: deleting an already-deleted/non-existent food is a no-op, never an error.
    if (!food.exists) return { status: 'deleted' as const };
    if (recipes.size >= MAX_RECIPES_SCANNED) throw new HttpsError('resource-exhausted', 'TOO_MANY_RECIPES_TO_VERIFY');
    const dependents: RecipeUsingFoodV1[] = recipes.docs
      .map((doc) => doc.data() as NutritionRecipe)
      .filter((recipe) => Array.isArray(recipe.ingredients)
        && (recipe.ingredients as NutritionRecipeIngredient[]).some((ingredient) => ingredient.foodId === foodId))
      .map((recipe) => ({ id: recipe.id, name: recipe.name }));
    if (dependents.length > 0) throw new HttpsError('failed-precondition', 'FOOD_IN_USE', { recipes: dependents });
    tx.delete(foodRef);
    if (preferences.exists) {
      const favoriteFoodIds = (preferences.get('favoriteFoodIds') as string[] | undefined) ?? [];
      if (favoriteFoodIds.includes(foodId)) {
        tx.update(preferencesRef, { favoriteFoodIds: favoriteFoodIds.filter((v) => v !== foodId), updatedAt: Timestamp.now() });
      }
    }
    return { status: 'deleted' as const };
  });
}

export const deleteCustomFoodV1 = onCall({ enforceAppCheck: true, timeoutSeconds: 30, maxInstances: 3 }, (request) => deleteCustomFoodV1Handler(request));
