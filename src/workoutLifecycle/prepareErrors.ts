import { errorCode, errorReason } from '../lib/logger';
import { workoutLifecycleErrorCategory } from './telemetry';

/** Only created after an authoritative read proves the preparation base or
 * single-use grant changed. Keep the original rejection for the caller. */
export class PrepareStateConflict extends Error {
  constructor(readonly cause: unknown) {
    super('WORKOUT_LIFECYCLE_PREPARE_CONCURRENT_WRITE');
    this.name = 'PrepareStateConflict';
  }
}

const STALE_REASONS = new Set([
  'WORKOUT_LIFECYCLE_STALE_PREPARE_BASE', 'WORKOUT_LIFECYCLE_STALE_PREPARE_INPUTS',
  'stale_lifecycle_authority_base', 'stale_prescription_inputs',
]);
const DIAGNOSTIC_REASONS = new Set([
  ...STALE_REASONS,
  'WORKOUT_LIFECYCLE_CANONICAL_IDENTITY_INVALID', 'WORKOUT_LIFECYCLE_PENDING_IDENTITY_INCONSISTENT',
  'WORKOUT_LIFECYCLE_CANONICAL_RESPONSE_INVALID', 'WORKOUT_LIFECYCLE_AUTHORITY_GRANT_INVALID',
  'WORKOUT_LIFECYCLE_NOT_INITIALIZED', 'PENDING_EVOLUTION_PERSIST_FAILED',
  'WORKOUT_LIFECYCLE_SOURCE_INSTANCE_MISSING',
  'WORKOUT_TEMPLATE_NOT_FOUND', 'workout_template_not_found',
  'prepare_requires_persisted_earned_fact', 'invalid_target_prescription_input_snapshot',
  'source_prescription_inputs_missing', 'target_prescription_inputs_not_authoritative',
  'workout_lifecycle_not_initialized', 'workout_lifecycle_referent_missing', 'inactive_or_unknown_exercise',
  'workout_lifecycle_circuit_breaker_open', 'weekly_days_outside_level_bounds',
]);

export function prepareErrorIsRetryable(error: unknown): boolean {
  if (error instanceof PrepareStateConflict) return true;
  const rawCode = errorCode(error);
  const code = rawCode?.replace(/^(functions|firestore)\//, '');
  const reason = errorReason(error);
  if (reason && DIAGNOSTIC_REASONS.has(reason) && !STALE_REASONS.has(reason)) return false;
  if (code === 'unavailable' || code === 'deadline-exceeded') return true;
  if (code === 'aborted') {
    // Callable ABORTED is semantic: only the backend's known stale-base
    // reasons qualify. Bare SDK transaction ABORTED is a transient conflict.
    return (reason !== undefined && STALE_REASONS.has(reason))
      || (rawCode !== 'functions/aborted' && reason === undefined);
  }
  return !code && reason !== undefined && STALE_REASONS.has(reason);
}

export function originalPrepareError(error: unknown): unknown {
  return error instanceof PrepareStateConflict ? error.cause : error;
}

/** Fixed semantic categories only; never emit arbitrary messages/details. */
export function prepareErrorCategory(error: unknown): string {
  const original = originalPrepareError(error);
  const reason = errorReason(original);
  if (reason && DIAGNOSTIC_REASONS.has(reason)) return reason.toUpperCase();
  if (original instanceof Error && original.message === 'WORKOUT_LIFECYCLE_CANONICAL_RESPONSE_MISSING:PREPARE') {
    return 'WORKOUT_LIFECYCLE_CANONICAL_RESPONSE_MISSING';
  }
  return workoutLifecycleErrorCategory(original);
}
