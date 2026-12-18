import { httpsCallable } from 'firebase/functions';
import {
  collection, doc, limit, onSnapshot as navSdkOnSnapshot, query, where,
  type Timestamp, type Unsubscribe,
} from 'firebase/firestore';
import { instrumentFirestoreSnapshot } from '../lib/navigationPerfFirestore';
import { db } from '../lib/firebase';
import { functions } from '../lib/firebaseFunctions';
import type { NutritionGenerationJob } from '../types/nutrition';
import { randomUUID } from 'expo-crypto';
import { errorCode, errorReason, logOperationalInfo as logInfo, logWarn } from '../lib/logger';

const onSnapshot = instrumentFirestoreSnapshot('nutrition-generation', 'nutrition', navSdkOnSnapshot);


const REQUEST_NUTRITION_PLAN_GENERATION_CALLABLE = 'requestNutritionPlanGeneration';

export interface RequestNutritionPlanGenerationResult { generationId: string }

/**
 * The ONLY client entry point into AI plan generation. Every safety/cooldown/
 * eligibility check happens server-side; a rejected call surfaces its
 * `HttpsError` message verbatim (e.g. `NUTRITION_GENERATION_DISABLED`,
 * `NUTRITION_GENERATION_COOLDOWN`, `ACCOUNT_INACTIVE`) for the caller to map
 * to UX copy — never re-implemented here.
 */
export async function requestNutritionPlanGeneration(
  requestId: string = randomUUID(),
): Promise<RequestNutritionPlanGenerationResult> {
  const callable = httpsCallable<{ requestId?: string } | undefined, RequestNutritionPlanGenerationResult>(
    functions, REQUEST_NUTRITION_PLAN_GENERATION_CALLABLE,
  );
  const started = Date.now();
  logInfo('nutrition.generation', 'request_started', { requestId, stage: 'backend' });
  try {
    const result = (await callable({ requestId })).data;
    logInfo('nutrition.generation', 'request_completed', { requestId, generationId: result.generationId,
      durationMs: Date.now() - started });
    return result;
  } catch (error) {
    logWarn('nutrition.generation', 'request_failed', { requestId, failureCode: errorCode(error),
      failureReason: errorReason(error), durationMs: Date.now() - started });
    throw error;
  }
}

export type NutritionGenerationJobDoc = NutritionGenerationJob<Timestamp> & { generationId: string };

/** Read-only listener for the job the user is waiting on — survives navigation/background. */
export function subscribeToNutritionGenerationJob(
  uid: string, generationId: string,
  onJob: (job: NutritionGenerationJobDoc | null) => void,
  onError?: (error: unknown) => void,
): Unsubscribe {
  return onSnapshot(
    doc(db, 'users', uid, 'nutritionGenerationJobs', generationId),
    (snapshot) => {
      const job = snapshot.exists() ? { ...(snapshot.data() as NutritionGenerationJob<Timestamp>), generationId } : null;
      logInfo('nutrition.generation', 'job_observed', { generationId, stage: job?.status ?? 'missing',
        failureCode: job?.errorCode });
      onJob(job);
    },
    (error) => {
      logWarn('nutrition.generation', 'job_observation_failed', { generationId, failureCode: errorCode(error) });
      onError?.(error);
    },
  );
}

const ACTIVE_JOB_STATUSES = ['queued', 'running', 'validating'] as const;

/** A stalled listener is recoverable; it never cancels or recreates the backend job. */
export function monitorNutritionGenerationJob(
  uid: string, generationId: string,
  onJob: (job: NutritionGenerationJobDoc | null) => void,
  onObservationFailed: (failed: boolean) => void,
): Unsubscribe {
  let timer: ReturnType<typeof setTimeout>;
  const arm = () => {
    clearTimeout(timer);
    timer = setTimeout(() => onObservationFailed(true), 12 * 60 * 1000);
  };
  onObservationFailed(false);
  arm();
  const stop = subscribeToNutritionGenerationJob(uid, generationId, (job) => {
    onObservationFailed(!job);
    clearTimeout(timer);
    if (job && ACTIVE_JOB_STATUSES.some((status) => status === job.status)) arm();
    onJob(job);
  }, () => { clearTimeout(timer); onObservationFailed(true); });
  return () => { clearTimeout(timer); stop(); };
}

/** Independent listeners may deliver the completed job before its atomically persisted plan. */
export function generationPlanIsReady(
  job: Pick<NutritionGenerationJobDoc, 'status' | 'planId'> | null,
  plan: { planId: string } | null,
): boolean {
  return job?.status === 'completed' && Boolean(plan && plan.planId === job.planId);
}

/**
 * Resumes tracking across navigation/app restarts (states_and_loading.md
 * §5): backend single-flight guarantees at most one job in these statuses
 * per user, so the first match is unambiguous. A single equality/`in`
 * filter needs no composite index, so this deliberately avoids `orderBy`.
 */
export function subscribeToActiveNutritionGenerationJob(
  uid: string,
  onJob: (job: NutritionGenerationJobDoc | null) => void,
  onError?: (error: unknown) => void,
): Unsubscribe {
  return onSnapshot(
    query(collection(db, 'users', uid, 'nutritionGenerationJobs'),
      where('status', 'in', [...ACTIVE_JOB_STATUSES]), limit(1)),
    (snapshot) => {
      const first = snapshot.docs[0];
      onJob(first ? { ...(first.data() as NutritionGenerationJob<Timestamp>), generationId: first.id } : null);
    },
    (error) => {
      logWarn('nutrition.generation', 'active_job_observation_failed', { failureCode: errorCode(error) });
      onError?.(error);
    },
  );
}

/** Automatic enrollment is checked once per account by the existing backend job transaction. */
export async function requestInitialNutritionPlanGeneration(): Promise<{ generationId: string; status?: 'skipped' | 'disabled' }> {
  return (await httpsCallable<{ intent: string }, { generationId: string; status?: 'skipped' | 'disabled' }>(
    functions, REQUEST_NUTRITION_PLAN_GENERATION_CALLABLE,
  )({ intent: 'initial_onboarding' })).data;
}
