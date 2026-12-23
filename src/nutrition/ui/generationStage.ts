import type { NutritionGenerationErrorCode, NutritionGenerationStatus } from '../../types/nutrition';

/**
 * Decides whether `NutritionShell` should show the "generating a diet"
 * screen — the single expression responsible for a real, confirmed defect
 * (`docs/audits/visual-integrity-foundation-hardening.md`, validação
 * manual pós-Etapa-2.2): a user who already had a settled plan saw the
 * generating screen flash on every cold start, because `generationId` was
 * blindly copied from the enrollment doc's `latestGenerationId` — a field
 * that is set the first time ANY generation ever runs and never cleared
 * afterward — and the old condition (`generationId != null && !job`)
 * treated "we haven't fetched this job's status yet" (UNKNOWN) as if it
 * were "a generation is in progress" (a specific, confirmed state). Once
 * `job` eventually resolved as `'completed'` and matched the already-loaded
 * plan, a hold-timer elsewhere cleared `generationId` and routed home — but
 * by then the generating screen had already flashed, every single time.
 *
 * Contract (explicit, not inferred from any one signal in isolation):
 * - `route === 'generating'` (the user just explicitly requested a first
 *   generation or a regeneration) is ALWAYS honored — a real action the
 *   user just took is the strongest possible evidence.
 * - `activeJob != null` is ALWAYS honored — `subscribeToActiveNutritionGenerationJob`
 *   is a live, server-side-filtered query for genuinely active statuses
 *   (`queued`/`running`/`validating`) only; finding one is real,
 *   unambiguous evidence of an in-progress generation, independent of
 *   whatever `generationId` happens to be set to.
 * - Otherwise, a `generationId` is only trusted as "something may be
 *   pending" when there is NO already-loaded plan to contradict it — the
 *   legitimate bridge for a brand-new account's first automatic generation
 *   (requested server-side during onboarding, before `activeJob`'s query
 *   has necessarily caught up yet). The instant a real `plan` exists,
 *   "unknown status for this id" no longer gets the benefit of the doubt —
 *   an existing plan is itself proof there is nothing left to wait for
 *   UNLESS `activeJob` says otherwise (handled by the clause above).
 *
 * Deliberately does NOT fetch or wait on the monitored `job`'s own status
 * to decide this — `job` (fetched via `monitorNutritionGenerationJob` for
 * whatever `generationId` happens to be set) is used only to RENDER detail
 * once already inside the generating screen (stage, failure copy), never to
 * decide whether to enter it. Waiting on it would reintroduce exactly the
 * "unknown treated as pending" conflation this function exists to remove.
 */
export function shouldShowNutritionGeneratingScreen(args: {
  routeIsGenerating: boolean;
  generationId: string | null;
  activeJob: { status: NutritionGenerationStatus } | null;
  plan: unknown | null;
}): boolean {
  if (args.routeIsGenerating) return true;
  if (args.activeJob != null) return true;
  return args.generationId != null && args.plan == null;
}

/**
 * Pure UX projection of a generation job's live state (`08_frontend/
 * states_and_loading.md` §4, `error_states.md` §1) — no backend concept
 * (provider, model, attempt count, JSON) ever leaks into these keys.
 */
export type GenerationStageKey = 'queued' | 'running' | 'validating' | 'completing';

export function generationStageKey(status: NutritionGenerationStatus): GenerationStageKey {
  if (status === 'completed') return 'completing';
  if (status === 'validating') return 'validating';
  if (status === 'running') return 'running';
  return 'queued';
}

/** `09_safety/nutrition_safety_rules.md` / `error_states.md` §3 — never offer a retry CTA for these. */
const NON_RETRYABLE_ERROR_CODES: readonly NutritionGenerationErrorCode[] = [
  'AI_SAFETY_VALIDATION_FAILED', 'AI_DETERMINISTIC_SAFETY_BLOCKED', 'FEATURE_DISABLED', 'ACCOUNT_INACTIVE',
];

export type GenerationFailureCopyKey =
  | 'disabled' | 'safetyBlocked' | 'accountInactive' | 'catalogUnavailable' | 'genericError'
  | 'reviewNotApproved' | 'reviewUnavailable' | 'attemptsExhausted';

/** Unknown codes from a newer backend remain generic and retryable.
 * No provider/reviewer refusal is interpreted as a clinical diagnosis.
 * Permanent safety blocks (unspecified allergy or revoked evidence) remain separate. */
export function generationFailureCopyKey(code: NutritionGenerationErrorCode | null | undefined): GenerationFailureCopyKey {
  if (code === 'AI_EVIDENCE_INSUFFICIENT' || code === 'AI_REVIEW_REJECTED' || code === 'AI_REVIEW_INSUFFICIENT_INFORMATION') return 'reviewNotApproved';
  if (code?.startsWith('AI_REVIEW_')) return 'reviewUnavailable';
  if (code === 'AI_RETRY_EXHAUSTED' || code === 'AI_COST_LIMIT_EXCEEDED') return 'attemptsExhausted';
  if (code === 'AI_CATALOG_RESOLUTION_FAILED') return 'catalogUnavailable';
  if (code === 'FEATURE_DISABLED') return 'disabled';
  if (code === 'AI_SAFETY_VALIDATION_FAILED' || code === 'AI_DETERMINISTIC_SAFETY_BLOCKED') return 'safetyBlocked';
  if (code === 'ACCOUNT_INACTIVE') return 'accountInactive';
  return 'genericError';
}

export function isGenerationRetryable(code: NutritionGenerationErrorCode | null | undefined): boolean {
  if (!code) return true;
  return !NON_RETRYABLE_ERROR_CODES.includes(code);
}

export type GenerationRequestErrorKey =
  'disabled' | 'cooldown' | 'accountInactive' | 'missingPhysicalContext' | 'genericError';

/**
 * Maps `requestNutritionPlanGeneration`'s `HttpsError.message` (thrown
 * before any job exists) to one of the same small, user-safe copy buckets
 * — distinct from `generationFailureCopyKey`, which maps a terminal job's
 * `errorCode` instead. Never surfaces the raw message.
 *
 * `INVALID_PHYSICAL_CONTEXT` used to fall into the generic bucket, which
 * tells the user to "try again in a moment" — misleading for the most
 * common real cause (a brand-new account with no `assessments` entry yet:
 * weight is read ONLY from the latest assessment, never from the
 * onboarding questionnaire, `07_backend/firestore_schema.md` §Peso) since
 * retrying alone can never succeed; the user needs to log a weigh-in
 * first. Same bucket for age/height/goal gaps — all require fixing data
 * outside this flow, not a retry.
 */
export function mapGenerationRequestError(error: unknown): GenerationRequestErrorKey {
  const message = error instanceof Error ? error.message : '';
  if (message === 'NUTRITION_GENERATION_DISABLED') return 'disabled';
  if (message === 'NUTRITION_GENERATION_COOLDOWN') return 'cooldown';
  if (message === 'ACCOUNT_INACTIVE') return 'accountInactive';
  if (message === 'INVALID_PHYSICAL_CONTEXT') return 'missingPhysicalContext';
  return 'genericError';
}

export function isGenerationRequestErrorRetryable(key: GenerationRequestErrorKey): boolean {
  return key !== 'disabled' && key !== 'accountInactive' && key !== 'missingPhysicalContext';
}
