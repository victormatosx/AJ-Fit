import { currentPrescriptionMetadata } from './prescriptionEngine/workoutPrescription/prescriptionMetadata';
import { createHash } from 'node:crypto';

import { FieldValue, Timestamp, type DocumentData, type DocumentSnapshot, type Firestore, type Transaction } from 'firebase-admin/firestore';
import { HttpsError, type CallableRequest } from 'firebase-functions/v2/https';

import { db as defaultDb } from '../lib/firebaseAdmin';
import { requireAuth } from '../lib/auth';
import { detectMissedSessionGap, resolveWorkoutSchedule } from './scheduleEngine/resolver';
import { repositionedSessionIndexes } from './scheduleEngine/reposition';
import type { ScheduleAuthorityContext } from './finalizationAuthority';
import { buildScheduleAuthorityContext, prescribedExecutionCounts } from './finalizationAuthority';
import type { FinalWorkoutPlan, QuestionnaireAnswers } from './prescriptionEngine/workoutPrescription/types';
import { EXERCISES_SEED } from './prescriptionEngine/data/exercisesSeedData';
import { CANONICAL_ACTIVITIES } from './prescriptionEngine/workoutPrescription/canonicalActivities';
import type { CatalogExercise } from './prescriptionEngine/workoutPrescription/exerciseCatalog';
import { equipmentContextFor, unrestrictedEquipmentContext } from './prescriptionEngine/workoutPrescription/equipment';
import { buildRecentSlotHistory, evolveCycle } from './prescriptionEngine/prescriptionEvolution/cycleEvolution';
import { PRESCRIPTION_EVOLUTION_CONFIG } from './prescriptionEngine/prescriptionEvolution/config';
import { countEarnedIntermediateCycles } from './prescriptionEngine/progressionEngineV2/earnedCycles';
import { PROGRESSION_V2_CONFIG, resolveProgressionV2Config } from './prescriptionEngine/progressionEngineV2/config';
import { computeCycleProgression } from './prescriptionEngine/progressionEngineV2/cycleProgression';
import { loadCycleProgressionWindow } from './cycleProgressionWindow';
import { computeMotivationalRenewalWindow } from './prescriptionEngine/workoutLifecycle/motivationalRenewalWindow';
import type { TrainingCycle, CurrentTrainingLevel } from './prescriptionEngine/workoutLifecycle/types';
import type { PrescriptionGenerationVersion } from './prescriptionEngine/workoutPrescription/generationVersion';
import {
  generateAuthoritativePlan,
  resolveAuthoritativeGenerationVersionForNewLifecycle,
  authoritativeGenerationVersionForActiveProgram,
} from './authoritativePrescription';
import { isOperationBlockedByCircuitBreaker, loadWorkoutLifecycleCircuitBreakerConfig } from './circuitBreaker';
import { progressionPolicyModeFor, resolveWorkoutLifecycleQaMode } from './qaPolicy';
import { logWarn } from '../lib/logger';
import { validateMaterializedExecutionSubstitutions } from './exerciseSubstitution';
import { buildPrescriptionInputSnapshot } from './prescriptionEngine/workoutLifecycle/prescriptionInputs';
import { WORKOUT_LIFECYCLE_SCHEMA_VERSION } from './prescriptionEngine/workoutLifecycle/types';
import { readExecutionReplacementGuard } from './executionReplacement';

export const WORKOUT_LIFECYCLE_AUTHORITY_GRANT_ID = 'current';

const CANONICAL_ACTIVITY_IDS = new Set(CANONICAL_ACTIVITIES.map((activity) => activity.id));

const OPERATIONS = [
  'INITIALIZE', 'MIGRATE', 'RECOVER', 'EARN', 'PREPARE', 'DEFER',
  'ACTIVATE', 'ADAPT', 'FINISH_EXECUTION', 'COMPLETE_SCHEDULE', 'RESOLVE_MISSED_SESSION',
  'REPOSITION_SCHEDULE_CURSOR',
] as const;
type AuthorityOperation = typeof OPERATIONS[number];

export interface AuthorityRequest {
  operation: AuthorityOperation;
  sourceProgramInstanceId?: string;
  sourceCycleId?: string;
  sourcePrescriptionInputSnapshotId?: string;
  targetProgramInstanceId?: string;
  targetCycleId?: string;
  targetContentIdentity?: string;
  targetPrescriptionIdentity?: string;
  targetTrainingLevel?: string;
  targetCycleNumber?: number;
  questionnaireId?: string;
  questionnaireVersion?: number;
  targetProgramSource?: string;
  targetTemplateVersion?: number;
  targetTemplateSourceVersion?: string;
  targetTemplateContentHash?: string;
  pendingEvolutionId?: string;
  eventId?: string;
  eventType?: string;
  idempotencyKey?: string;
  executionId?: string;
  scheduledLocalDate?: string;
  sessionIndex?: number;
  decision?: 'CONTINUE_SEQUENCE' | 'FOLLOW_SCHEDULE';
  expectedMissedSessionIndex?: number;
  expectedCalendarSessionIndex?: number;
  expectedMissedScheduledDate?: string;
  targetSessionIndex?: number;
  expectedCurrentNextSessionIndex?: number;
  targetPlan?: Record<string, unknown>;
  targetPrescriptionInputSnapshot?: Record<string, unknown>;
  updatedFields?: Record<string, unknown>;
  earnedFact?: Record<string, unknown>;
}

interface LifecycleState {
  currentTrainingLevel: string;
  currentCycleId: string;
  currentCycleNumber: number;
  activeProgramInstanceId: string;
  activeContentIdentity: string;
  activePrescriptionIdentity: string;
}

function plainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function boundedId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_.:-]{1,160}$/.test(value);
}

function parseRequest(value: unknown): AuthorityRequest {
  if (!plainObject(value) || !OPERATIONS.includes(value.operation as AuthorityOperation)) {
    throw new HttpsError('invalid-argument', 'invalid_lifecycle_authority_operation');
  }
  if (JSON.stringify(value).length > 900_000) {
    throw new HttpsError('invalid-argument', 'lifecycle_authority_request_too_large');
  }
  return value as unknown as AuthorityRequest;
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (plainObject(value)) {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function stableHash(value: unknown): string {
  return createHash('sha256').update(canonical(value)).digest('hex');
}

function snapshotIdFor(source: string, inputs: Record<string, unknown>): string {
  let hash = 0x811c9dc5;
  const identity = canonical({ schemaVersion: 1, source, inputs });
  for (let index = 0; index < identity.length; index += 1) {
    hash ^= identity.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return `pis_${(hash >>> 0).toString(16).padStart(8, '0')}`;
}

function lifecycleStableHash(value: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/**
 * Root-cause fix (docs/workout-lifecycle/v2/qa/ — confirmed via a real
 * device): a React Native/Hermes Firestore client can deserialize
 * `plan.versions`, a Firestore map field, with a different (but
 * content-identical) key order than this Cloud Function's own read of the
 * same document — silently changing a plain `JSON.stringify`'s output and
 * therefore the hash, even though `lifecycleStableHash`/FNV-1a itself is
 * fully ECMAScript-spec-deterministic. Uses the EXISTING `canonical()`
 * helper (already defined above and already used by this file's own
 * plan-comparison checks) instead of raw `JSON.stringify`, so a value's
 * position in the object literal below is the only thing that can affect
 * the hash — never incidental key insertion order from any SDK/engine.
 * Mirrored exactly by the client's `contentIdentityPreimage`
 * (`src/services/workoutPrograms.ts`).
 */
export function canonicalContentIdentity(input: {
  questionnaireId: string;
  questionnaireVersion: number;
  plan: FinalWorkoutPlan;
  templateMetadata: { version: number; contentHash: string };
}): string {
  const identity = canonical({
    questionnaireId: input.questionnaireId,
    questionnaireVersion: input.questionnaireVersion,
    prescriptionId: input.plan.planId,
    templateId: input.plan.templateId,
    templateVersion: input.templateMetadata.version,
    templateContentHash: input.templateMetadata.contentHash,
    versions: input.plan.versions,
    adaptationStage: input.plan.adaptationStage ?? null,
  });
  return `wpg_${lifecycleStableHash(identity)}`;
}

function lifecycleEventId(type: string, idempotencyKey: string): string {
  return `wle_${lifecycleStableHash(`${type}:${idempotencyKey}`)}`;
}

function currentLevelInput(level: string): string {
  if (level === 'BEGINNER') return 'beginner';
  if (level === 'INTERMEDIATE') return 'intermediate';
  if (level === 'ADVANCED') return 'advanced';
  throw new HttpsError('failed-precondition', 'invalid_authoritative_training_level');
}

/**
 * Weekly training-day bounds per lifecycle level, server side: 2-3 for
 * BEGINNER, 2-6 for everyone else, 7 for nobody. Mirrors
 * `BEGINNER_MAX_WEEKLY_DAYS`/`STANDARD_MAX_WEEKLY_DAYS`/`MIN_WEEKLY_DAYS` and
 * `maxWeeklyDaysForTrainingLevel` in src/onboarding/weeklyDayAllowance.ts —
 * restated rather than imported because this file is not part of the mirrored
 * prescription-engine tree; `weeklyDayCeilingParity.test.ts` fails if the two
 * ever disagree.
 */
export const BEGINNER_MAX_WEEKLY_DAYS_SERVER = 3;
export const STANDARD_MAX_WEEKLY_DAYS_SERVER = 6;
export const MIN_WEEKLY_DAYS_SERVER = 2;

export function maxWeeklyDaysForTrainingLevelServer(level: CurrentTrainingLevel): number {
  return level === 'BEGINNER' ? BEGINNER_MAX_WEEKLY_DAYS_SERVER : STANDARD_MAX_WEEKLY_DAYS_SERVER;
}

/**
 * Rejects an ADAPT whose resulting availability falls outside what the
 * account's current level allows. Reads `days`/`trainingDays` off the inputs
 * the SERVER itself derived, never off `request.updatedFields`, so a client
 * that reshapes the schedule without declaring `days` is covered too. Both
 * bounds are enforced: the floor keeps a 0/1-day schedule from being sealed,
 * the ceiling keeps availability and prescribed frequency from diverging.
 */
function assertWeeklyDaysWithinLevelCeiling(
  expectedInputs: Record<string, unknown>,
  currentTrainingLevel: CurrentTrainingLevel,
): void {
  const days = expectedInputs.days;
  if (!Number.isInteger(days)) return;
  const trainingDays = expectedInputs.trainingDays;
  const flexible = expectedInputs.scheduleMode === 'flexible';
  // A flexible schedule legitimately carries no weekdays; only a fixed one
  // has a count to bound here.
  const scheduledCount = Array.isArray(trainingDays) ? trainingDays.length : 0;
  const ceiling = maxWeeklyDaysForTrainingLevelServer(currentTrainingLevel);
  const floor = MIN_WEEKLY_DAYS_SERVER;
  const outOfBounds = (days as number) > ceiling
    || (days as number) < floor
    || scheduledCount > ceiling
    || (!flexible && scheduledCount < floor);
  if (outOfBounds) {
    throw new HttpsError('invalid-argument', 'weekly_days_outside_level_bounds', {
      level: currentTrainingLevel, floor, ceiling, days, scheduledCount,
    });
  }
}

function assertSource(request: AuthorityRequest, state: LifecycleState): void {
  if (
    (request.sourceProgramInstanceId != null && request.sourceProgramInstanceId !== state.activeProgramInstanceId)
    || (request.sourceCycleId != null && request.sourceCycleId !== state.currentCycleId)
  ) throw new HttpsError('aborted', 'stale_lifecycle_authority_base');
}

async function activeBundle(uid: string, firestore: Firestore): Promise<{
  state: LifecycleState;
  instance: DocumentData;
  cycle: DocumentData;
  program: DocumentData;
}> {
  const root = firestore.collection('users').doc(uid);
  const stateSnapshot = await root.collection('workoutLifecycleState').doc('current').get();
  if (!stateSnapshot.exists) throw new HttpsError('failed-precondition', 'workout_lifecycle_not_initialized');
  const state = stateSnapshot.data() as LifecycleState;
  const [instanceSnapshot, cycleSnapshot, programSnapshot] = await Promise.all([
    root.collection('programInstances').doc(state.activeProgramInstanceId).get(),
    root.collection('trainingCycles').doc(state.currentCycleId).get(),
    root.collection('workoutPrograms').doc(state.activeContentIdentity).get(),
  ]);
  if (!instanceSnapshot.exists || !cycleSnapshot.exists || !programSnapshot.exists) {
    throw new HttpsError('failed-precondition', 'workout_lifecycle_referent_missing');
  }
  return {
    state,
    instance: instanceSnapshot.data()!,
    cycle: cycleSnapshot.data()!,
    program: programSnapshot.data()!,
  };
}

function localDate(value: Date, timezone: string): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(value);
  const item = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${item.year}-${item.month}-${item.day}`;
}

function addDays(date: string, amount: number): string {
  const [year, month, day] = date.split('-').map(Number);
  const value = new Date(Date.UTC(year, month - 1, day + amount));
  return value.toISOString().slice(0, 10);
}

/**
 * Realistic offline-sync slack (docs/workout-lifecycle/v2/decisions/
 * ADR-016_BACKEND_AUTHORITATIVE_PRESCRIPTION.md §Backdating): a session
 * finished while offline can legitimately sync a few days late. Anything
 * older than this is treated as fabricated adherence, not delayed sync.
 */
const SCHEDULE_BACKDATING_GRACE_DAYS = 3;

function assertNotBackdated(scheduledLocalDate: string, timezone: string, now: Date): void {
  const today = localDate(now, timezone);
  if (scheduledLocalDate > today || addDays(scheduledLocalDate, SCHEDULE_BACKDATING_GRACE_DAYS) < today) {
    throw new HttpsError('permission-denied', 'schedule_completion_date_out_of_grace_window');
  }
}

async function loadScheduleAuthorityContext(
  uid: string,
  bundle: Awaited<ReturnType<typeof activeBundle>>,
  firestore: Firestore,
): Promise<ScheduleAuthorityContext> {
  const root = firestore.collection('users').doc(uid);
  const [scheduleConfigSnapshot, stateSnapshot] = await Promise.all([
    root.collection('workoutProgramState').doc('scheduleConfig').get(),
    root.collection('workoutPrograms').doc(bundle.state.activeContentIdentity)
      .collection('scheduleState').doc(bundle.state.activeProgramInstanceId).get(),
  ]);
  return buildScheduleAuthorityContext({
    scheduleConfigData: scheduleConfigSnapshot.data() ?? {},
    stateData: stateSnapshot.exists ? stateSnapshot.data()! : null,
    instance: bundle.instance,
    program: bundle.program,
  });
}

// Exported for tests only (docs/workout-lifecycle/v2/qa/) — lets QA_TRANSITION
// test coverage use this function's own real output as the oracle for what
// the EARN handler should accept, instead of hand-computing activeDays/
// adherence numbers. Not imported by any non-test module.
async function authoritativeEarnedFactWithCycleHistory(
  uid: string,
  firestore: Firestore,
  now: Date,
  cycleHistory: 'BOUNDED' | 'FULL_SCAN_ORACLE',
): Promise<Record<string, unknown>> {
  const { state, instance, program } = await activeBundle(uid, firestore);
  const root = firestore.collection('users').doc(uid);
  const [qaMode, scheduleConfigSnapshot, cyclesSnapshot] = await Promise.all([
    resolveWorkoutLifecycleQaMode(uid, firestore),
    root.collection('workoutProgramState').doc('scheduleConfig').get(),
    cycleHistory === 'FULL_SCAN_ORACLE'
      ? root.collection('trainingCycles').get()
      : state.currentTrainingLevel === 'INTERMEDIATE'
      ? root.collection('trainingCycles')
        .where('level', '==', 'INTERMEDIATE')
        .orderBy('cycleNumber', 'desc')
        .limit(PROGRESSION_V2_CONFIG.intermediateCyclesForPromotion)
        .get()
      : Promise.resolve(null),
  ]);
  const config = resolveProgressionV2Config(progressionPolicyModeFor(qaMode));
  const scheduleConfig = scheduleConfigSnapshot.data() ?? {};
  // Same calendar authority as every other reader (docs §Agenda
  // configurável). Only the TIMEZONE is read from it here: recommended
  // weekdays stopped being an input to progression — see
  // `computeCycleProgression` — so `scheduleMode`/`trainingDays` can no
  // longer change an adherence figure or an inactivity pause.
  const scheduleAuthority = buildScheduleAuthorityContext({
    scheduleConfigData: scheduleConfig,
    stateData: null,
    instance,
    program,
  });
  const timezone = scheduleAuthority.config.timezone;
  const today = localDate(now, timezone);
  // The progression window is the whole TrainingCycle, not the active
  // ProgramInstance: an ADAPT supersedes one instance and activates another
  // inside the same cycle, and reading only the active one is what used to
  // reset Active Time and adherence after a frequency change.
  const cycleWindow = await loadCycleProgressionWindow({
    reader: {
      root,
      readDoc: (ref) => ref.get(),
      readQuery: (query) => query.get(),
    },
    currentCycleId: state.currentCycleId,
    activeProgramInstanceId: state.activeProgramInstanceId,
    activeContentIdentity: state.activeContentIdentity,
    activeInstance: instance,
    activeProgram: program,
    timezone,
  });
  if (cycleWindow.status === 'TOO_LARGE') {
    throw new HttpsError('failed-precondition', 'progression_cycle_history_too_large');
  }
  if (cycleWindow.status === 'HISTORY_LIMIT') {
    throw new HttpsError('failed-precondition', 'progression_cycle_history_limit');
  }
  if (cycleWindow.status === 'UNAVAILABLE') {
    throw new HttpsError('failed-precondition', 'progression_cycle_window_unavailable');
  }
  const executions = cycleWindow.executions;
  // P0 integrity fix (2026-09, docs/workout-lifecycle/): parity with the
  // client resolver (`src/progressionEngineV2/resolver.ts`'s
  // `hasInProgressExecution` check) — an IN_PROGRESS execution always blocks
  // a progression decision (docs §9/§42), and that rule must not depend
  // solely on the client honoring it. Without this, a modified/old client
  // (or a client racing a real IN_PROGRESS session) could call EARN directly
  // and the backend would authorize a decision the client itself would have
  // refused to compute.
  //
  // Scoped to the ACTIVE instance even though the counting window is now the
  // whole cycle: only a session of the active program can actually be
  // running, and superseding an instance (ADAPT, evolution) does not
  // terminalize its executions. A cycle-wide check would let one stale
  // IN_PROGRESS document on a superseded instance block progression forever.
  if (executions.some((item) =>
    item.status === 'IN_PROGRESS' && item.programInstanceId === state.activeProgramInstanceId)) {
    throw new HttpsError('failed-precondition', 'progression_blocked_by_in_progress_execution');
  }
  // THE rule, imported from the module the client reads (synced by
  // scripts/syncPrescriptionEngineToFunctions.cjs): distinct local days
  // trained over the weekly goal in force that week, across every instance of
  // the cycle. Nothing is reimplemented here, so the displayed adherence and
  // the EARN decision cannot drift apart, and no percentage sent by a client
  // is ever consulted.
  const progression = computeCycleProgression({
    windows: cycleWindow.windows,
    todayLocalDate: today,
    executions: executions as unknown as Parameters<typeof computeCycleProgression>[0]['executions'],
    scheduleEvents: cycleWindow.scheduleEvents as unknown as Parameters<typeof computeCycleProgression>[0]['scheduleEvents'],
  }, config);
  if (!progression) throw new HttpsError('failed-precondition', 'progression_cycle_window_unavailable');
  const activeDays = progression.activeTime.activeDays;
  const fulfilledCount = progression.validSessionCount;
  // The SAME shared integer function the client's displayed figure comes from
  // (`progressionEngineV2/adherence.ts`, synced): one rounding mode, no float
  // division, so the authority and the client can never differ by a basis
  // point — which is what used to reject a legitimate EARN as forged.
  const ratioBp = progression.adherenceAtEarnBp;
  const quality = ratioBp >= config.adherenceHighThresholdBp ? 'HIGH'
    : ratioBp >= config.adherenceEarnedThresholdBp ? 'GOOD' : 'BELOW_TARGET';
  const minDays = state.currentTrainingLevel === 'BEGINNER'
    ? config.beginnerMinimumActiveDays : config.intermediateAdvancedMinimumActiveDays;
  // QA_TRANSITION's entire purpose (docs/workout-lifecycle/v2/qa/): replace
  // ONLY the eligibility decision — never activeDays, never adherence, never
  // the type/toLevel branching below, which still runs unmodified off the
  // account's REAL currentTrainingLevel/earned-cycle history. Every other
  // gate (70%/85% quality bands, the 4-cycle rule, canonical prescription
  // generation downstream in PREPARE) is completely untouched.
  const earned = qaMode === 'QA_TRANSITION'
    ? true
    : activeDays >= minDays && ratioBp >= config.adherenceEarnedThresholdBp;
  let type: string | null = null;
  let toLevel = state.currentTrainingLevel;
  if (earned && state.currentTrainingLevel === 'BEGINNER') { type = 'LEVEL_PROMOTION'; toLevel = 'INTERMEDIATE'; }
  else if (earned && state.currentTrainingLevel === 'INTERMEDIATE') {
    // Phase 10D (docs/workout-lifecycle/v2/architecture/
    // 22_POST_PHASE_10C_FINAL_ADVERSARIAL_AUDIT.md P2 finding): use the exact
    // same shared rule the client's local mirror uses — a hand-reimplemented
    // inline check previously diverged from it (missing the legacy pre-8A
    // fallback inference), under-counting real earned cycles for those users.
    const earnedIntermediate = countEarnedIntermediateCycles(
      (cyclesSnapshot?.docs ?? []).map((item) => item.data() as unknown as Pick<TrainingCycle<unknown>,
        'level' | 'status' | 'progressionReason' | 'cycleNumber' | 'completionReason'>));
    if (earnedIntermediate + 1 >= config.intermediateCyclesForPromotion) { type = 'LEVEL_PROMOTION'; toLevel = 'ADVANCED'; }
    else type = 'CYCLE_EVOLUTION';
  } else if (earned && state.currentTrainingLevel === 'ADVANCED') type = 'CYCLE_EVOLUTION';
  else if (!earned && activeDays >= minDays + config.motivationalRenewalExtensionDays && ratioBp < config.adherenceEarnedThresholdBp) {
    const renewal = await computeMotivationalRenewalWindow({
      cycleId: state.currentCycleId,
      activeProgramInstanceId: state.activeProgramInstanceId,
      instances: cycleWindow.instances,
      progression: {
        windows: cycleWindow.windows, todayLocalDate: today,
        executions: executions as unknown as Parameters<typeof computeCycleProgression>[0]['executions'],
        scheduleEvents: cycleWindow.scheduleEvents as unknown as Parameters<typeof computeCycleProgression>[0]['scheduleEvents'],
      },
      readEvent: async eventId => (await root.collection('workoutLifecycleEvents').doc(eventId).get()).data(),
    }, config);
    if (!renewal || (renewal.activeTime.activeDays >= minDays + config.motivationalRenewalExtensionDays
      && renewal.adherenceAtEarnBp < config.adherenceEarnedThresholdBp)) type = 'MOTIVATIONAL_RENEWAL';
  }
  if (!type) throw new HttpsError('failed-precondition', 'progression_not_eligible');
  return {
    type,
    fromLevel: state.currentTrainingLevel,
    toLevel,
    quality,
    sessionsCompletedAtEarn: fulfilledCount,
    adherenceAtEarnBp: ratioBp,
    // Ephemeral marker, never persisted verbatim to the domain ledger
    // (`persistEarnedFact`'s Firestore write picks an explicit 6-field
    // payload — see src/services/workoutLifecycleApplication.ts — so this
    // never needs a Rules change). Only used here, in the EARN grant, and
    // in trusted telemetry, so a QA_TRANSITION-forced transition is never
    // mistaken for a real earned one downstream.
    ...(qaMode === 'QA_TRANSITION' ? { qaForced: true, triggerSource: 'QA_TRANSITION' } : {}),
  };
}

export async function authoritativeEarnedFact(uid: string, firestore: Firestore, now: Date): Promise<Record<string, unknown>> {
  return authoritativeEarnedFactWithCycleHistory(uid, firestore, now, 'BOUNDED');
}

/** Test-only reference preserving the pre-Phase-2 history read for structural equivalence assertions. */
export async function authoritativeEarnedFactFullScanOracleForTest(
  uid: string,
  firestore: Firestore,
  now: Date,
): Promise<Record<string, unknown>> {
  return authoritativeEarnedFactWithCycleHistory(uid, firestore, now, 'FULL_SCAN_ORACLE');
}

function assertSnapshot(request: AuthorityRequest, bundle: Awaited<ReturnType<typeof activeBundle>>): Record<string, unknown> {
  const target = request.targetPrescriptionInputSnapshot;
  if (!plainObject(target) || !plainObject(target.inputs) || target.schemaVersion !== 1) {
    throw new HttpsError('invalid-argument', 'invalid_target_prescription_input_snapshot');
  }
  const sourceInputs = bundle.instance.prescriptionInputSnapshot?.inputs;
  if (!plainObject(sourceInputs)) throw new HttpsError('failed-precondition', 'source_prescription_inputs_missing');
  let expectedInputs: Record<string, unknown>;
  let source: string;
  if (request.operation === 'ADAPT') {
    if (!plainObject(request.updatedFields) || 'level' in request.updatedFields) {
      throw new HttpsError('invalid-argument', 'adaptation_cannot_change_level');
    }
    expectedInputs = { ...sourceInputs, ...request.updatedFields, level: currentLevelInput(bundle.state.currentTrainingLevel) };
    source = 'PROGRAM_ADAPTATION';
  } else {
    const pendingLevel = request.earnedFact?.toLevel;
    expectedInputs = { ...sourceInputs, level: currentLevelInput(typeof pendingLevel === 'string' ? pendingLevel : bundle.state.currentTrainingLevel) };
    source = request.earnedFact?.type === 'LEVEL_PROMOTION' ? 'LEVEL_PROMOTION'
      : request.earnedFact?.type === 'MOTIVATIONAL_RENEWAL' ? 'MOTIVATIONAL_RENEWAL' : 'CYCLE_EVOLUTION';
  }
  if (canonical(target.inputs) !== canonical(expectedInputs) || target.source !== source
    || target.snapshotId !== snapshotIdFor(source, expectedInputs)) {
    throw new HttpsError('permission-denied', 'target_prescription_inputs_not_authoritative');
  }
  return expectedInputs;
}

async function assertPlanSafe(request: AuthorityRequest, firestore: Firestore): Promise<void> {
  const plan = request.targetPlan;
  const snapshot = request.targetPrescriptionInputSnapshot;
  if (!plainObject(plan) || !Array.isArray(plan.sessions) || plan.sessions.length < 1 || plan.sessions.length > 7
    || !plainObject(snapshot) || !plainObject(snapshot.inputs)) {
    throw new HttpsError('invalid-argument', 'invalid_authority_plan');
  }
  const exerciseSlots = plan.sessions.flatMap((session) => plainObject(session) && Array.isArray(session.exercises)
    ? session.exercises
    : [null]);
  const exerciseIds = exerciseSlots.map((exercise) => plainObject(exercise) ? exercise.exerciseId : null);
  if (exerciseIds.length === 0 || exerciseIds.length > 100 || exerciseIds.some((id) => !boundedId(id))) {
    throw new HttpsError('invalid-argument', 'invalid_authority_plan_exercises');
  }
  // Defense in depth against a structurally-plausible but semantically
  // impossible prescription (e.g. 1,000,000 sets) reaching Admin SDK sealing
  // — bounds alone are not the primary safety mechanism (backend
  // recomputation/verification is), but no plan may be sealed outside them
  // regardless of how it was produced (docs/workout-lifecycle/v2/decisions/
  // ADR-016_BACKEND_AUTHORITATIVE_PRESCRIPTION.md).
  for (const exercise of exerciseSlots) {
    if (!plainObject(exercise)) throw new HttpsError('invalid-argument', 'invalid_authority_plan_exercise_shape');
    const sets = exercise.sets;
    if (sets !== undefined && (typeof sets !== 'number' || !Number.isInteger(sets) || sets < 1 || sets > 10)) {
      throw new HttpsError('invalid-argument', 'invalid_authority_plan_exercise_sets');
    }
    const reps = exercise.reps;
    if (reps !== undefined && (typeof reps !== 'string' || reps.length === 0 || reps.length > 20)) {
      throw new HttpsError('invalid-argument', 'invalid_authority_plan_exercise_reps');
    }
    const restSeconds = exercise.restSeconds;
    if (restSeconds !== undefined
      && (typeof restSeconds !== 'number' || !Number.isInteger(restSeconds) || restSeconds < 0 || restSeconds > 600)) {
      throw new HttpsError('invalid-argument', 'invalid_authority_plan_exercise_rest');
    }
    const cycles = exercise.cycles;
    if (cycles !== undefined
      && (typeof cycles !== 'number' || !Number.isInteger(cycles) || cycles < 1 || cycles > 100)) {
      throw new HttpsError('invalid-argument', 'invalid_authority_plan_exercise_cycles');
    }
  }
  const resistanceExerciseIds = exerciseIds.filter(
    (id): id is string => typeof id === 'string' && !CANONICAL_ACTIVITY_IDS.has(id),
  );
  const documents = await firestore.getAll(...resistanceExerciseIds.map((id) => firestore.collection('exercises').doc(id)));
  for (const document of documents) {
    const exercise = document.data();
    if (!document.exists || exercise?.status !== 'active') throw new HttpsError('permission-denied', 'inactive_or_unknown_exercise');

  }
}

/**
 * The single point where the backend becomes prescription-authoritative
 * (docs/workout-lifecycle/v2/decisions/ADR-016_BACKEND_AUTHORITATIVE_PRESCRIPTION.md):
 * runs the same deterministic engine the client runs, against authoritative
 * inputs and the same live Firestore/local catalogs the client reads —
 * never against anything the client submitted. The client's own
 * `targetPlan` is not read here at all; whatever this returns is what gets
 * sealed, regardless of what the client sent.
 *
 * Fase 11 (backend cutover) — `version`/`currentTrainingLevel` are now
 * required, CALLER-resolved parameters (never decided inside this
 * function): `generateAuthoritativePlan` (`authoritativePrescription.ts`)
 * is the one place that turns them into an actual engine call, routing to
 * either the v2 or v1.27 pipeline (`generatePrescription.ts`, the same
 * file synced to the client). Every call site below resolves `version`
 * itself from authoritative metadata (never client input) — see each
 * call's own comment for which source.
 */
async function generateCanonicalPlan(
  answers: QuestionnaireAnswers,
  firestore: Firestore,
  version: PrescriptionGenerationVersion,
  currentTrainingLevel: CurrentTrainingLevel,
): Promise<{ plan: FinalWorkoutPlan; templateMetadata: { version: number; sourceVersion: string; contentHash: string } }> {
  return generateAuthoritativePlan(answers, currentTrainingLevel, version, firestore);
}

/**
 * Mirrors `src/services/prescriptionEvolution.ts`'s `loadRecentPrescriptionSessions`:
 * walks the ProgramInstance `previousProgramInstanceId` chain backward from the
 * currently active instance, up to the anti-ping-pong window, collecting each
 * prior sealed program's sessions (docs §96/§97 — never inferred from counts).
 */
async function loadRecentPrescriptionSessions(
  uid: string,
  firestore: Firestore,
  startingInstance: DocumentData,
): Promise<FinalWorkoutPlan['sessions'][]> {
  const root = firestore.collection('users').doc(uid);
  const history: FinalWorkoutPlan['sessions'][] = [];
  let cursor: string | null = typeof startingInstance.previousProgramInstanceId === 'string'
    ? startingInstance.previousProgramInstanceId : null;
  while (cursor && history.length < PRESCRIPTION_EVOLUTION_CONFIG.antiPingPongWindow) {
    const instanceSnapshot = await root.collection('programInstances').doc(cursor).get();
    if (!instanceSnapshot.exists) break;
    const instance = instanceSnapshot.data()!;
    if (typeof instance.contentIdentity === 'string') {
      const programSnapshot = await root.collection('workoutPrograms').doc(instance.contentIdentity).get();
      const sessions = programSnapshot.data()?.sessions;
      if (Array.isArray(sessions)) history.push(sessions);
    }
    cursor = typeof instance.previousProgramInstanceId === 'string' ? instance.previousProgramInstanceId : null;
  }
  return history;
}

/**
 * CYCLE_EVOLUTION / MOTIVATIONAL_RENEWAL canonical generation — mirrors
 * `src/services/prescriptionEvolution.ts`'s shared conservative transformer.
 * Unlike `generateCanonicalPlan` (full engine, used for INITIALIZE/MIGRATE/
 * ADAPT/LEVEL_PROMOTION), this never re-selects a template or changes split/
 * frequency/session identity — it starts from the CURRENT sealed sessions
 * and substitutes only a bounded ratio of exercise slots for safe,
 * structurally-equivalent variants (docs prescription/02-05, ADR-008).
 */
async function generateCanonicalCycleEvolution(
  uid: string,
  answers: QuestionnaireAnswers,
  bundle: Awaited<ReturnType<typeof activeBundle>>,
  firestore: Firestore,
): Promise<{ plan: FinalWorkoutPlan; templateMetadata: { version: number; sourceVersion: string; contentHash: string } }> {
  const catalog = new Map<string, CatalogExercise>(EXERCISES_SEED.map((exercise) => [exercise.id, exercise]));
  // The rule is decided by the active program's own authoritative version
  // (`templateSourceVersion`, server-read Firestore data), never by the
  // client-submitted `answers.equipment`: v1.27 programs never factor a home
  // equipment inventory into cycle evolution either, matching INITIALIZE/
  // ADAPT/PREPARE — see docs/workout-modifiers equipment audit.
  const equipmentContext = authoritativeGenerationVersionForActiveProgram(bundle.program.templateSourceVersion) === 'v1.27'
    ? unrestrictedEquipmentContext(bundle.program.environment)
    : equipmentContextFor(answers, bundle.program.environment);
  const priorSessions = await loadRecentPrescriptionSessions(uid, firestore, bundle.instance);
  const targetCycleIdentity = `${bundle.state.currentCycleId}:${bundle.state.activeProgramInstanceId}`;
  const result = evolveCycle({
    sessions: bundle.program.sessions,
    targetCycleIdentity,
    equipmentContext,
    catalog,
    recentSlotHistory: buildRecentSlotHistory(priorSessions),
  });
  const planId = `wpe_${stableHash(canonical({ basePlanId: bundle.program.planId, targetCycleIdentity, sessions: result.sessions }))}`;
  const plan: FinalWorkoutPlan = {
    planId,
    templateId: bundle.program.templateId,
    requestedDays: bundle.program.requestedDays,
    prescribedStructuredDays: bundle.program.prescribedStructuredDays,
    prescribedTrainingFrequency: bundle.program.prescribedTrainingFrequency,
    scheduleMode: bundle.program.scheduleMode === 'flexible' ? 'flexible' : 'fixed',
    availability: bundle.program.availability,
    weeklySchedule: bundle.program.weeklySchedule,
    population: bundle.program.population,
    environment: bundle.program.environment,
    goalFamily: bundle.program.goalFamily,
    split: bundle.program.split,
    adaptationStage: bundle.program.adaptationStage,
    sessions: result.sessions,
    ...currentPrescriptionMetadata(bundle.program as FinalWorkoutPlan),
  };
  return {
    plan: JSON.parse(JSON.stringify(plan)) as FinalWorkoutPlan,
    templateMetadata: {
      version: bundle.program.templateVersion,
      sourceVersion: bundle.program.templateSourceVersion,
      contentHash: bundle.program.templateContentHash,
    },
  };
}

// Fase 2.9 — `currentTrainingLevel` is a load-bearing business-rule field
// (EARN eligibility gating, LEVEL_PROMOTION/CYCLE_EVOLUTION classification,
// future ADAPT/PREPARE prescription inputs, evolution notifications — never
// cosmetic), so for INITIALIZE/MIGRATE (first-ever lifecycle bootstrap, no
// prior state to reconcile against) it must be derived from the SAME
// authoritative questionnaire document `validateRequest` already loads
// (`answers`), never from the client-submitted
// `targetPrescriptionInputSnapshot` — the client's own snapshot is never
// re-validated against the questionnaire for this field the way `limits`/
// `specialConditions`/the screening fields explicitly are above. Mirrors
// the client's own `startingLevelFromQuestionnaire` (src/workoutLifecycle/
// domain.ts) mapping, including the legacy/alias values real onboarding
// answers actually use (e.g. `never_or_starting`) — the previous
// `levelFromSnapshot` only accepted the three canonical strings and would
// have rejected a genuine first-time user's real answer.
function levelFromAnswers(answers: Record<string, unknown>): string {
  const level = answers.level;
  if (level === 'never_or_starting' || level === 'beginner' || level === 'beg') return 'BEGINNER';
  // `intermediate_experienced` is a questionnaire-only refinement of
  // `intermediate` for user self-identification; treated identically here.
  if (level === 'intermediate' || level === 'intermediate_experienced' || level === 'int') return 'INTERMEDIATE';
  if (level === 'advanced' || level === 'adv' || level === 'elite') return 'ADVANCED';
  throw new HttpsError('invalid-argument', 'questionnaire_level_invalid');
}

async function sealTargetProgram(
  uid: string,
  request: AuthorityRequest,
  firestore: Firestore,
  atomic?: { transaction: Transaction; existing: DocumentSnapshot },
): Promise<void> {
  if (!boundedId(request.targetContentIdentity) || !plainObject(request.targetPlan)
    || !boundedId(request.targetPrescriptionIdentity) || !boundedId(request.questionnaireId)
    || !Number.isInteger(request.questionnaireVersion)
    || typeof request.targetProgramSource !== 'string'
    || !Number.isInteger(request.targetTemplateVersion)
    || typeof request.targetTemplateSourceVersion !== 'string'
    || typeof request.targetTemplateContentHash !== 'string') {
    throw new HttpsError('invalid-argument', 'target_program_seal_metadata_missing');
  }
  const reference = firestore.collection('users').doc(uid).collection('workoutPrograms').doc(request.targetContentIdentity);
  const seal = async (transaction: Transaction, snapshot?: DocumentSnapshot) => {
    const existing = snapshot ?? await transaction.get(reference);
    if (existing.exists) {
      const data = existing.data()!;
      const samePlan = Object.keys(request.targetPlan!).every((key) =>
        canonical(data[key]) === canonical(request.targetPlan![key]));
      if (!samePlan || data.prescriptionId !== request.targetPrescriptionIdentity
        || data.questionnaireId !== request.questionnaireId
        || data.questionnaireVersion !== request.questionnaireVersion) {
        throw new HttpsError('permission-denied', 'target_content_identity_already_bound_to_different_plan');
      }
      return;
    }
    const now = FieldValue.serverTimestamp();
    transaction.set(reference, {
      ...request.targetPlan,
      programId: request.targetContentIdentity,
      prescriptionId: request.targetPrescriptionIdentity,
      status: 'active',
      source: request.targetProgramSource,
      templateVersion: request.targetTemplateVersion,
      templateSourceVersion: request.targetTemplateSourceVersion,
      templateContentHash: request.targetTemplateContentHash,
      questionnaireId: request.questionnaireId,
      questionnaireVersion: request.questionnaireVersion as number,
      createdAt: now,
      activatedAt: now,
      updatedAt: now,
    });
  };
  if (atomic) await seal(atomic.transaction, atomic.existing);
  else await firestore.runTransaction(seal);
}

// Ignore client-computed plans/target ids: they are intent-only and may differ
// across builds. Bind a replay to the original questionnaire/snapshot/baseline.
function migrationRequestIdentity(request: AuthorityRequest): string {
  return stableHash({
    questionnaireId: request.questionnaireId,
    questionnaireVersion: request.questionnaireVersion,
    baselineContentIdentity: request.targetContentIdentity ?? null,
    snapshot: request.targetPrescriptionInputSnapshot,
  });
}

function matchesCompletedMigration(
  uid: string,
  request: AuthorityRequest,
  state: DocumentData | undefined,
  active: DocumentData | undefined,
  receipt: DocumentData | undefined,
): boolean {
  return state?.initializationOrigin === 'V1_MIGRATION_BASELINE'
    && receipt?.operation === 'MIGRATE' && receipt.uid === uid
    && boundedId(receipt.targetContentIdentity) && boundedId(receipt.targetPrescriptionIdentity)
    && boundedId(receipt.targetProgramInstanceId) && boundedId(receipt.targetCycleId)
    && receipt.migrationRequestIdentity === migrationRequestIdentity(request)
    && state.activeContentIdentity === receipt.targetContentIdentity
    && state.activePrescriptionIdentity === receipt.targetPrescriptionIdentity
    && state.activeProgramInstanceId === receipt.targetProgramInstanceId
    && state.currentCycleId === receipt.targetCycleId
    && active?.programId === receipt.targetContentIdentity
    && active?.programInstanceId === receipt.targetProgramInstanceId;
}

/**
 * Same grant + canonical protocol as legacy clients, but all administrative
 * MIGRATE writes commit together. Also used by the emulator client fixture so
 * it exercises this writer rather than a second implementation of migration.
 * `validated` is server-derived by validateRequest, never a callable payload.
 */
export async function persistLegacyMigration(
  uid: string,
  request: AuthorityRequest,
  validated: Record<string, unknown>,
  firestore: Firestore,
): Promise<{ grantId: typeof WORKOUT_LIFECYCLE_AUTHORITY_GRANT_ID; expiresAtMs: number; canonical: AuthorityCanonicalContent }> {
  const merged = { ...request, ...validated } as AuthorityRequest;
  const root = firestore.collection('users').doc(uid);
  const lifecycleRef = root.collection('workoutLifecycleState').doc('current');
  const activeRef = root.collection('workoutProgramState').doc('active');
  const grantRef = root.collection('workoutLifecycleAuthorityGrants').doc(WORKOUT_LIFECYCLE_AUTHORITY_GRANT_ID);
  const committed = await firestore.runTransaction<DocumentData>(async (transaction) => {
    const [state, active, priorGrant, deletionLock] = await Promise.all([
      transaction.get(lifecycleRef), transaction.get(activeRef), transaction.get(grantRef),
      transaction.get(firestore.collection('accountDeletionLocks').doc(uid)),
    ]);
    const now = Timestamp.now();
    const grant: DocumentData = {
      ...merged, uid, requestHash: stableHash(request),
      migrationRequestIdentity: migrationRequestIdentity(request),
      issuedAt: now, expiresAt: Timestamp.fromMillis(now.toMillis() + 60_000),
      schemaVersion: 1, createdAt: FieldValue.serverTimestamp(),
    };
    if (deletionLock.exists) throw new HttpsError('permission-denied', 'account_deletion_in_progress');
    if (state.exists) {
      if (!matchesCompletedMigration(uid, request, state.data(), active.data(), priorGrant.data())) {
        throw new HttpsError('aborted', 'lifecycle_already_initialized');
      }
      const receipt = priorGrant.data()!;
      if (receipt.expiresAt instanceof Timestamp && receipt.expiresAt.toMillis() > now.toMillis()) return receipt;
      // Expiration limits grant consumption, not replay of a committed migration.
      const refreshed: DocumentData = { ...receipt, issuedAt: now, expiresAt: grant.expiresAt };
      transaction.set(grantRef, refreshed);
      return refreshed;
    }
    const baselineId = validated.baselineContentIdentity;
    if (!boundedId(baselineId) || active.data()?.programId !== baselineId) {
      throw new HttpsError('aborted', 'legacy_baseline_changed');
    }
    const sourceRef = root.collection('workoutPrograms').doc(baselineId);
    const targetRef = root.collection('workoutPrograms').doc(merged.targetContentIdentity!);
    const [source, target, questionnaire] = await Promise.all([
      transaction.get(sourceRef),
      baselineId === merged.targetContentIdentity ? Promise.resolve(null) : transaction.get(targetRef),
      transaction.get(root.collection('questionnaires').doc(merged.questionnaireId!)),
    ]);
    if (!source.exists || source.data()?.prescriptionId !== validated.baselinePrescriptionIdentity) {
      throw new HttpsError('aborted', 'legacy_baseline_changed');
    }
    if (!questionnaire.exists || stableHash(questionnaire.data()) !== validated.migrationQuestionnaireHash) {
      throw new HttpsError('aborted', 'migration_questionnaire_changed');
    }
    // All reads precede the first write. A later failure rolls the seal back too.
    await sealTargetProgram(uid, merged, firestore, { transaction, existing: target ?? source });
    const committedAt = FieldValue.serverTimestamp();
    const changed = baselineId !== merged.targetContentIdentity;
    const activatedAt = !changed && source.data()?.activatedAt instanceof Timestamp
      ? source.data()!.activatedAt : committedAt;
    if (changed) transaction.update(sourceRef, { status: 'superseded', updatedAt: committedAt });
    if (target?.exists && target.data()?.status !== 'active') {
      transaction.update(targetRef, { status: 'active', activatedAt, updatedAt: committedAt });
    }
    transaction.create(root.collection('programInstances').doc(merged.targetProgramInstanceId!), {
      programInstanceId: merged.targetProgramInstanceId, cycleId: merged.targetCycleId,
      contentIdentity: merged.targetContentIdentity, prescriptionIdentity: merged.targetPrescriptionIdentity,
      questionnaireId: merged.questionnaireId, prescriptionInputSnapshot: merged.targetPrescriptionInputSnapshot,
      activatedAt, supersededAt: null, previousProgramInstanceId: null,
      activationReason: 'V1_MIGRATION_BASELINE', schemaVersion: WORKOUT_LIFECYCLE_SCHEMA_VERSION,
      createdAt: committedAt, updatedAt: committedAt,
    });
    transaction.create(root.collection('trainingCycles').doc(merged.targetCycleId!), {
      cycleId: merged.targetCycleId, level: merged.targetTrainingLevel, cycleNumber: 1, status: 'ACTIVE',
      origin: 'V1_MIGRATION_BASELINE', programInstanceId: merged.targetProgramInstanceId,
      previousProgramInstanceId: null, startedAt: activatedAt, eligibleAt: null, completedAt: null,
      completionReason: null, progressionReason: 'V1_MIGRATION_BASELINE_NO_PRIOR_HISTORY_INFERRED',
      schemaVersion: WORKOUT_LIFECYCLE_SCHEMA_VERSION, createdAt: committedAt, updatedAt: committedAt,
    });
    transaction.set(lifecycleRef, {
      startingLevel: merged.targetTrainingLevel, currentTrainingLevel: merged.targetTrainingLevel,
      currentCycleId: merged.targetCycleId, currentCycleNumber: 1,
      activeProgramInstanceId: merged.targetProgramInstanceId, activeContentIdentity: merged.targetContentIdentity,
      activePrescriptionIdentity: merged.targetPrescriptionIdentity, initializationOrigin: 'V1_MIGRATION_BASELINE',
      historyCompleteFrom: committedAt, schemaVersion: WORKOUT_LIFECYCLE_SCHEMA_VERSION, createdAt: committedAt, updatedAt: committedAt,
    });
    transaction.create(root.collection('workoutLifecycleEvents').doc(merged.eventId!), {
      eventId: merged.eventId, type: 'PROGRAM_STARTED', occurredAt: committedAt,
      cycleId: merged.targetCycleId, programInstanceId: merged.targetProgramInstanceId,
      idempotencyKey: merged.idempotencyKey,
      payload: { source: 'V1_MIGRATION_BASELINE', baselineContentIdentity: baselineId,
        baselinePrescriptionIdentity: validated.baselinePrescriptionIdentity },
      schemaVersion: WORKOUT_LIFECYCLE_SCHEMA_VERSION,
    });
    transaction.set(activeRef, {
      programId: merged.targetContentIdentity, programInstanceId: merged.targetProgramInstanceId, updatedAt: committedAt,
    });
    transaction.set(grantRef, grant);
    return grant;
  });
  return {
    grantId: WORKOUT_LIFECYCLE_AUTHORITY_GRANT_ID,
    expiresAtMs: (committed.expiresAt as Timestamp).toMillis(),
    canonical: {
      targetPlan: committed.targetPlan as FinalWorkoutPlan,
      targetContentIdentity: committed.targetContentIdentity as string,
      targetPrescriptionIdentity: committed.targetPrescriptionIdentity as string,
      targetTemplateVersion: committed.targetTemplateVersion as number,
      targetTemplateSourceVersion: committed.targetTemplateSourceVersion as string,
      targetTemplateContentHash: committed.targetTemplateContentHash as string,
    },
  };
}

async function validateFinishExecution(
  uid: string,
  request: AuthorityRequest,
  firestore: Firestore,
): Promise<Record<string, unknown>> {
  if (!boundedId(request.executionId)) throw new HttpsError('invalid-argument', 'invalid_execution_id');
  const root = firestore.collection('users').doc(uid);
  const executionSnapshot = await root.collection('workoutExecutions').doc(request.executionId).get();
  const execution = executionSnapshot.data();
  if (!executionSnapshot.exists || execution?.status !== 'IN_PROGRESS'
    || !boundedId(execution?.programInstanceId)) {
    throw new HttpsError('failed-precondition', 'execution_not_finishable');
  }

  // Bind finish authority to the immutable ProgramInstance carried by this
  // execution, not to whichever program happens to be active later. An
  // adaptation/evolution racing a long workout may supersede the active
  // pointer, but it must not make already-started evidence impossible to
  // terminalize against its own prescription snapshot.
  const instanceSnapshot = await root.collection('programInstances').doc(execution.programInstanceId).get();
  const instance = instanceSnapshot.data();
  const executionProgramId = boundedId(execution.programId) ? execution.programId : instance?.contentIdentity;
  if (!boundedId(executionProgramId)) {
    throw new HttpsError('failed-precondition', 'execution_prescription_referent_missing');
  }
  const programSnapshot = await root.collection('workoutPrograms').doc(executionProgramId).get();
  const program = programSnapshot.data();
  if (!instanceSnapshot.exists || !programSnapshot.exists
    || instance?.contentIdentity !== executionProgramId) {
    throw new HttpsError('failed-precondition', 'execution_prescription_referent_missing');
  }
  const session = Number.isInteger(execution.sessionIndex) && Array.isArray(program?.sessions)
    ? program.sessions[execution.sessionIndex]
    : null;
  if (!session || prescribedExecutionCounts(execution, session, execution.programInstanceId) === null) {
    const actual = Array.isArray(execution.exercises)
      ? execution.exercises.map((record: DocumentData) => ({
        exerciseIndex: record?.exerciseIndex ?? null,
        prescribedExerciseId: record?.prescribedExerciseId ?? record?.exerciseId ?? null,
        exerciseId: record?.exerciseId ?? null,
        setCount: Array.isArray(record?.sets) ? record.sets.length : null,
      })) : null;
    const expected = Array.isArray(session?.exercises)
      ? session.exercises.map((record: DocumentData, exerciseIndex: number) => ({
        exerciseIndex,
        exerciseId: record?.exerciseId ?? null,
        setCount: Number.isInteger(record?.sets) ? record.sets : 1,
      })) : null;
    logWarn('workoutLifecycle.authorize', 'execution_does_not_match_authoritative_prescription', {
      executionId: request.executionId,
      programInstanceId: execution.programInstanceId,
      sessionIndex: execution.sessionIndex ?? null,
      expected: expected?.map((item: unknown) => canonical(item)) ?? null,
      actual: actual?.map((item: unknown) => canonical(item)) ?? null,
    });
    throw new HttpsError(
      'permission-denied',
      'execution_does_not_match_authoritative_prescription',
      { reason: 'execution_does_not_match_authoritative_prescription' },
    );
  }
  const substitution = await validateMaterializedExecutionSubstitutions(uid, execution, firestore);
  if (!substitution.valid) {
    logWarn('workoutLifecycle.authorize', 'execution_substitution_not_authoritative', {
      executionId: request.executionId,
      programInstanceId: execution.programInstanceId,
      sessionIndex: execution.sessionIndex,
      reason: substitution.reason,
      exerciseIndex: substitution.exerciseIndex,
      prescribedExerciseId: substitution.prescribedExerciseId,
      exerciseId: substitution.exerciseId,
    });
    throw new HttpsError(
      'permission-denied',
      'execution_substitution_not_authoritative',
      { reason: substitution.reason },
    );
  }
  return { sourceProgramInstanceId: execution.programInstanceId };
}

// Fase 2.8 — exported so `installActiveWorkoutProgram.ts` can reuse the
// EXACT same INITIALIZE validation/canonical-generation logic (authoritative
// questionnaire load, canonical plan generation via `generateCanonicalPlan`,
// `assertPlanSafe`, deterministic identity derivation) instead of
// reimplementing any of it. This function performs no writes of its own —
// it is pure validation + reads + a deterministic-identity computation — so
// exporting it introduces no new side effect and changes nothing about its
// existing caller (`authorizeWorkoutLifecycleMutationHandler`) below.
export async function validateRequest(uid: string, request: AuthorityRequest, firestore: Firestore): Promise<Record<string, unknown>> {
  if (request.operation === 'INITIALIZE' || request.operation === 'MIGRATE') {
    if (!boundedId(request.targetProgramInstanceId) || !boundedId(request.targetCycleId)
      || !boundedId(request.questionnaireId) || !plainObject(request.targetPrescriptionInputSnapshot)) {
      throw new HttpsError('invalid-argument', 'missing_authority_targets');
    }
    const state = await firestore.collection('users').doc(uid).collection('workoutLifecycleState').doc('current').get();
    if (state.exists) {
      if (request.operation === 'MIGRATE') {
        const root = firestore.collection('users').doc(uid);
        const [receipt, active] = await Promise.all([
          root.collection('workoutLifecycleAuthorityGrants').doc(WORKOUT_LIFECYCLE_AUTHORITY_GRANT_ID).get(),
          root.collection('workoutProgramState').doc('active').get(),
        ]);
        if (matchesCompletedMigration(uid, request, state.data(), active.data(), receipt.data())) return receipt.data()!;
      }
      throw new HttpsError('aborted', 'lifecycle_already_initialized');
    }
    const target = request.targetPrescriptionInputSnapshot;
    if (!plainObject(target.inputs) || target.source !== 'QUESTIONNAIRE_BASELINE'
      || target.snapshotId !== snapshotIdFor('QUESTIONNAIRE_BASELINE', target.inputs)) {
      throw new HttpsError('permission-denied', 'initial_snapshot_not_authoritative');
    }
    const questionnaire = await firestore.collection('users').doc(uid).collection('questionnaires').doc(request.questionnaireId).get();
    const answers = questionnaire.data()?.answers;
    if (!questionnaire.exists || !plainObject(answers)) throw new HttpsError('failed-precondition', 'questionnaire_missing');
    for (const key of ['specialConditions', 'pregnancyScreening', 'postpartumScreening', 'functionalScreening',
      'lipedemaScreening', 'dizzinessScreening', 'postSurgicalScreening', 'medicalRestrictionScreening']) {
      if (canonical(target.inputs[key]) !== canonical(answers[key])) {
        throw new HttpsError('permission-denied', 'initial_safety_inputs_do_not_match_questionnaire');
      }
    }
    const expectedEventType = 'PROGRAM_STARTED';
    const carriesEvent = request.eventId != null || request.eventType != null || request.idempotencyKey != null;
    if (carriesEvent && (!request.idempotencyKey || request.eventType !== expectedEventType
      || request.eventId !== lifecycleEventId(expectedEventType, request.idempotencyKey))) {
      throw new HttpsError('permission-denied', 'initial_event_identity_not_deterministic');
    }
    // The client's own `targetPlan`/`targetPrescriptionIdentity` are never
    // read as content authority — the backend generates the canonical plan
    // itself from the same authoritative questionnaire answers, using the
    // same deterministic engine and the same live catalogs the client uses.
    //
    // Fase 11 §3/§4 — INITIALIZE (brand-new lifecycle, nothing to preserve
    // yet) uses the central default. MIGRATE bootstraps a lifecycle from a
    // pre-lifecycle v1.3/v2.0-era baseline program — inherently a legacy
    // concept that predates v1.27's existence — and always stays v2,
    // regardless of the central default, so a migration can never itself
    // produce a v1.27 plan.
    const version: PrescriptionGenerationVersion = request.operation === 'MIGRATE'
      ? 'v2'
      : resolveAuthoritativeGenerationVersionForNewLifecycle();
    const currentTrainingLevel = levelFromAnswers(answers) as CurrentTrainingLevel;
    const { plan, templateMetadata } = await generateCanonicalPlan(
      answers as unknown as QuestionnaireAnswers, firestore, version, currentTrainingLevel,
    );
    await assertPlanSafe({ ...request, targetPlan: plan as unknown as Record<string, unknown> }, firestore);
    const activeState = await firestore.collection('users').doc(uid).collection('workoutProgramState').doc('active').get();
    const baselineContentIdentity = activeState.data()?.programId;
    const baselineProgram = request.operation === 'MIGRATE' && typeof baselineContentIdentity === 'string'
      ? await firestore.collection('users').doc(uid).collection('workoutPrograms').doc(baselineContentIdentity).get()
      : null;
    if (request.operation === 'MIGRATE' && (!baselineProgram?.exists
      || typeof baselineProgram.data()?.prescriptionId !== 'string')) {
      throw new HttpsError('failed-precondition', 'legacy_baseline_program_missing');
    }
    const targetContentIdentity = canonicalContentIdentity({
      questionnaireId: request.questionnaireId,
      questionnaireVersion: request.questionnaireVersion as number,
      plan,
      templateMetadata,
    });
    const canonicalOperationKey = request.idempotencyKey?.startsWith('activation:')
      ? request.idempotencyKey
      : `${request.operation === 'MIGRATE' ? 'v1-baseline' : 'v2-initial'}:${targetContentIdentity}`;
    return {
      targetTrainingLevel: levelFromAnswers(answers),
      targetCycleNumber: 1,
      targetPlan: plan,
      targetContentIdentity,
      targetPrescriptionIdentity: plan.planId,
      targetProgramInstanceId: `wpi_${lifecycleStableHash(canonicalOperationKey)}`,
      targetCycleId: `cyc_${lifecycleStableHash(canonicalOperationKey)}`,
      idempotencyKey: canonicalOperationKey,
      eventId: `wle_${lifecycleStableHash(`PROGRAM_STARTED:${canonicalOperationKey}`)}`,
      targetTemplateVersion: templateMetadata.version,
      targetTemplateSourceVersion: templateMetadata.sourceVersion,
      targetTemplateContentHash: templateMetadata.contentHash,
      ...(request.operation === 'MIGRATE' && typeof baselineContentIdentity === 'string'
        ? {
          migrationQuestionnaireHash: stableHash(questionnaire.data()),
          targetPrescriptionInputSnapshot: buildPrescriptionInputSnapshot({
            answers: answers as unknown as QuestionnaireAnswers,
            currentTrainingLevel, source: 'QUESTIONNAIRE_BASELINE',
          }),
          baselineProgramInstanceId: `wpi_${lifecycleStableHash(`v1-baseline:${baselineContentIdentity}`)}`,
          baselineContentIdentity,
          baselinePrescriptionIdentity: baselineProgram!.data()!.prescriptionId,
        }
        : {}),
    };
  }
  if (request.operation === 'RECOVER') {
    // RECOVER is identity/state reconciliation ONLY — it must never carry
    // semantic authority over prescription content (docs/workout-lifecycle/
    // v2/decisions/ADR-016_BACKEND_AUTHORITATIVE_PRESCRIPTION.md). It never
    // runs the canonical engine and never seals new content. A caller that
    // needs to install NEW prescription content must use
    // INITIALIZE/MIGRATE/ADAPT/PREPARE instead, which run the canonical
    // engine and derive their own identities — there is no "safe-but-wrong"
    // content path here, so a `targetPlan` on a RECOVER request is rejected
    // outright rather than bounds-checked and passed through. Every
    // identity field returned below is independently re-derived from
    // already-authoritative persisted state — never taken from the client,
    // even when the client's own value happens to be correct.
    if (request.targetPlan != null) {
      throw new HttpsError('permission-denied', 'recover_does_not_install_content');
    }
    const root = firestore.collection('users').doc(uid);
    const stateSnapshot = await root.collection('workoutLifecycleState').doc('current').get();
    if (stateSnapshot.exists) {
      const state = stateSnapshot.data() as LifecycleState;
      if ((request.sourceProgramInstanceId && request.sourceProgramInstanceId !== state.activeProgramInstanceId)
        || (request.sourceCycleId && request.sourceCycleId !== state.currentCycleId)) {
        throw new HttpsError('aborted', 'recovery_target_changed');
      }
      const carriesTargets = request.targetProgramInstanceId != null || request.targetCycleId != null;
      if (carriesTargets && (request.targetProgramInstanceId !== state.activeProgramInstanceId
        || request.targetCycleId !== state.currentCycleId)) {
        throw new HttpsError('aborted', 'recovery_target_changed');
      }
      if (request.pendingEvolutionId) {
        const pending = await root.collection('pendingEvolutions').doc('current').get();
        if (!pending.exists || pending.data()?.pendingEvolutionId !== request.pendingEvolutionId) {
          throw new HttpsError('aborted', 'recovery_pending_changed');
        }
      }
      return {
        sourceProgramInstanceId: state.activeProgramInstanceId,
        sourceCycleId: state.currentCycleId,
        targetProgramInstanceId: state.activeProgramInstanceId,
        targetCycleId: state.currentCycleId,
        targetContentIdentity: state.activeContentIdentity,
        targetPrescriptionIdentity: state.activePrescriptionIdentity,
        targetTrainingLevel: state.currentTrainingLevel,
        targetCycleNumber: state.currentCycleNumber,
      };
    }
    const [cycles, instances] = await Promise.all([
      root.collection('trainingCycles').where('status', '==', 'ACTIVE').get(),
      root.collection('programInstances').where('supersededAt', '==', null).get(),
    ]);
    const pairs = cycles.docs.flatMap((cycle) => instances.docs
      .filter((instance) => instance.id === cycle.data().programInstanceId && instance.data().cycleId === cycle.id)
      .map((instance) => ({ cycle, instance })));
    if (pairs.length !== 1 || request.targetCycleId !== pairs[0].cycle.id
      || request.targetProgramInstanceId !== pairs[0].instance.id) {
      throw new HttpsError('failed-precondition', 'recovery_not_unambiguous');
    }
    return {
      targetProgramInstanceId: pairs[0].instance.id,
      targetCycleId: pairs[0].cycle.id,
      targetContentIdentity: pairs[0].instance.data().contentIdentity,
      targetPrescriptionIdentity: pairs[0].instance.data().prescriptionIdentity,
      targetTrainingLevel: pairs[0].cycle.data().level,
      targetCycleNumber: pairs[0].cycle.data().cycleNumber,
    };
  }
  if (request.operation === 'FINISH_EXECUTION') {
    return validateFinishExecution(uid, request, firestore);
  }
  const bundle = await activeBundle(uid, firestore);
  assertSource(request, bundle.state);
  const authoritativeBase = {
    sourceProgramInstanceId: bundle.state.activeProgramInstanceId,
    sourceCycleId: bundle.state.currentCycleId,
  };
  const persistedSnapshotId = bundle.instance.prescriptionInputSnapshot?.snapshotId
    ?? `legacy:${bundle.state.activeProgramInstanceId}`;
  if (request.sourcePrescriptionInputSnapshotId && request.sourcePrescriptionInputSnapshotId !== persistedSnapshotId) {
    throw new HttpsError('aborted', 'stale_prescription_inputs');
  }
  if (request.operation === 'EARN') {
    // The server RECOMPUTES the whole fact from authoritative documents only:
    // the cycle's ProgramInstances, their sealed prescriptions, the real
    // executions and the COMPLETED schedule ledger. `authoritativeEarnedFact`
    // throws `progression_not_eligible` when no transition is earned, so a
    // request can never create merit on its own.
    const authoritative = await authoritativeEarnedFact(uid, firestore, new Date());
    // A submitted `earnedFact` is a CLAIM about which transition the caller
    // believes it earned — never evidence. Only the SEMANTIC IDENTITY is
    // checked, because that is what determines the event type, the
    // idempotency key and the event id that Firestore Rules bind the
    // persisted ledger entry to. The COUNTERS and the ADHERENCE the caller
    // sent are deliberately ignored and never compared: requiring them to
    // match byte-for-byte is what made two app builds with different (but
    // both honest) local arithmetic mutually exclusive, rejecting legitimate
    // evolutions as forged. The grant below carries the SERVER's numbers, and
    // `firestore.rules` already refuses any ledger payload that disagrees
    // with the grant — so the authoritative figures are the only ones that
    // can ever be persisted, whatever the caller asked for.
    if (request.earnedFact !== undefined) {
      if (!plainObject(request.earnedFact)) {
        throw new HttpsError('invalid-argument', 'invalid_earned_fact');
      }
      for (const field of ['type', 'fromLevel', 'toLevel'] as const) {
        const claimed = request.earnedFact[field];
        if (claimed !== undefined && claimed !== authoritative[field]) {
          // A caller asking for a DIFFERENT transition than the one actually
          // earned is refused outright — this is not version skew, it is a
          // request for something the account has not earned.
          throw new HttpsError('permission-denied', 'earned_fact_transition_mismatch');
        }
      }
    }
    const expectedEventType = authoritative.type === 'MOTIVATIONAL_RENEWAL'
      ? 'MOTIVATIONAL_RENEWAL_OFFERED' : 'EVOLUTION_EARNED';
    const expectedKey = `evolution:${bundle.state.activeProgramInstanceId}:${authoritative.type}`;
    const expectedEventId = lifecycleEventId(expectedEventType, expectedKey);
    // Identity stays strictly validated when the caller supplies it (older
    // builds derive it locally). A caller that supplies none gets the
    // server's — which is what makes the ledger identity server-authored for
    // every build that no longer guesses the transition type up front.
    if ((request.eventType !== undefined && request.eventType !== expectedEventType)
      || (request.idempotencyKey !== undefined && request.idempotencyKey !== expectedKey)
      || (request.eventId !== undefined && request.eventId !== expectedEventId)) {
      throw new HttpsError('permission-denied', 'forged_earned_event_identity');
    }
    return {
      ...authoritativeBase,
      authoritativeEarnedFact: authoritative,
      eventType: expectedEventType,
      idempotencyKey: expectedKey,
      eventId: expectedEventId,
    };
  }
  let contentCanonical: { plan: FinalWorkoutPlan; templateMetadata: { version: number; sourceVersion: string; contentHash: string } } | null = null;
  let preparedInputs: Record<string, unknown> | null = null;
  if (request.operation === 'PREPARE' || request.operation === 'ADAPT') {
    const expectedInputs = assertSnapshot(request, bundle);
    if (request.operation === 'ADAPT') {
      // The client's `updatedFields` are intent (which allowed fields
      // changed); the backend derives the resulting authoritative answers
      // itself (already done by `assertSnapshot`) and regenerates the
      // canonical plan from them — the client's own `targetPlan` is never
      // read as content authority (docs/workout-lifecycle/v2/decisions/
      // ADR-016_BACKEND_AUTHORITATIVE_PRESCRIPTION.md).
      //
      // Fase 11 §4 — ADAPT never changes level or library version; both are
      // read straight from the CURRENT authoritative program/lifecycle
      // state (`bundle`, server-read), never re-derived or defaulted.
      //
      // Per-level weekly ceiling — THE authority for the rule the
      // questionnaire and the agenda sheet both present
      // (src/onboarding/weeklyDayAllowance.ts; parity asserted by
      // src/onboarding/__tests__/weeklyDayCeilingParity.test.ts). Keyed on
      // the server-read `currentTrainingLevel`, so neither a stale
      // questionnaire answer nor a modified client can widen it, and a
      // promotion lifts it with nothing to migrate. Checked BEFORE
      // generation: an availability this level cannot honour must never
      // reach the engine or get sealed.
      assertWeeklyDaysWithinLevelCeiling(expectedInputs, bundle.state.currentTrainingLevel as CurrentTrainingLevel);
      contentCanonical = await generateCanonicalPlan(
        expectedInputs as unknown as QuestionnaireAnswers,
        firestore,
        authoritativeGenerationVersionForActiveProgram(bundle.program.templateSourceVersion),
        bundle.state.currentTrainingLevel as CurrentTrainingLevel,
      );
      await assertPlanSafe({ ...request, targetPlan: contentCanonical.plan as unknown as Record<string, unknown> }, firestore);
    } else {
      // PREPARE's canonical generation depends on which evolution type was
      // actually earned (LEVEL_PROMOTION vs CYCLE_EVOLUTION/RENEWAL), which
      // isn't proven authoritative until the persisted-earned-fact check
      // below runs — deferred there instead of trusting `request.earnedFact`
      // this early.
      preparedInputs = expectedInputs;
    }
  }
  if (request.operation === 'ADAPT' && (request.targetTrainingLevel !== bundle.state.currentTrainingLevel
    || request.targetCycleNumber !== bundle.state.currentCycleNumber)) {
    throw new HttpsError('permission-denied', 'adaptation_cannot_change_cycle_semantics');
  }
  // A v1.27 ADAPT is a server-side activation, not a grant-only preflight.
  // Reject older/incomplete requests before sealing any content.
  if (request.operation === 'ADAPT'
    && contentCanonical?.plan.versions.templateLibrary === '1.27.0'
    && request.eventType !== 'PROGRAM_ADAPTED') {
    throw new HttpsError('invalid-argument', 'adaptation_event_type_required');
  }
  const expectedEventTypes: Partial<Record<AuthorityOperation, string[]>> = {
    DEFER: ['EVOLUTION_DEFERRED'],
    ACTIVATE: ['EVOLUTION_ACTIVATED', 'LEVEL_PROMOTED', 'MOTIVATIONAL_RENEWAL_ACTIVATED'],
    ADAPT: ['PROGRAM_ADAPTED'],
    INITIALIZE: ['PROGRAM_STARTED'],
    MIGRATE: ['PROGRAM_STARTED'],
    RECOVER: ['PROGRAM_STARTED'],
  };
  if (request.eventType && !expectedEventTypes[request.operation]?.includes(request.eventType)) {
    throw new HttpsError('permission-denied', 'event_type_not_authorized_for_operation');
  }
  if (request.eventType && request.idempotencyKey
    && request.eventId !== lifecycleEventId(request.eventType, request.idempotencyKey)) {
    throw new HttpsError('permission-denied', 'event_identity_not_deterministic');
  }
  const pendingSnapshot = await firestore.collection('users').doc(uid).collection('pendingEvolutions').doc('current').get();
  if (request.operation === 'PREPARE') {
    if (!plainObject(request.earnedFact) || typeof request.earnedFact.type !== 'string') {
      throw new HttpsError('invalid-argument', 'earned_fact_required_for_prepare');
    }
    const earnedKey = `evolution:${bundle.state.activeProgramInstanceId}:${request.earnedFact.type}`;
    const earnedType = request.earnedFact.type === 'MOTIVATIONAL_RENEWAL'
      ? 'MOTIVATIONAL_RENEWAL_OFFERED' : 'EVOLUTION_EARNED';
    const earnedEvent = await firestore.collection('users').doc(uid).collection('workoutLifecycleEvents')
      .doc(lifecycleEventId(earnedType, earnedKey)).get();
    if (!earnedEvent.exists || earnedEvent.data()?.idempotencyKey !== earnedKey
      || canonical(earnedEvent.data()?.payload) !== canonical({
        evolutionType: request.earnedFact.type,
        quality: request.earnedFact.quality,
        fromLevel: request.earnedFact.fromLevel,
        toLevel: request.earnedFact.toLevel,
        sessionsCompletedAtEarn: request.earnedFact.sessionsCompletedAtEarn,
        adherenceAtEarnBp: request.earnedFact.adherenceAtEarnBp,
      })) {
      throw new HttpsError('permission-denied', 'prepare_requires_persisted_earned_fact');
    }
    // Only now is `request.earnedFact.type` proven authoritative — safe to
    // pick and run the corresponding canonical generation path. The
    // client's own `targetPlan` is never read as content authority.
    //
    // Fase 11 §4 — LEVEL_PROMOTION changes the training LEVEL, never the
    // template LIBRARY VERSION: the promoted plan stays on the SAME
    // library the current program already uses (`bundle.program.
    // templateSourceVersion`, authoritative) — a v1.27 BEGINNER promoted to
    // INTERMEDIATE gets a v1.27 regular-family plan, never a v2 one.
    // CYCLE_EVOLUTION/MOTIVATIONAL_RENEWAL (`generateCanonicalCycleEvolution`)
    // never re-selects a template or recomputes `versions` at all — it
    // already reuses `bundle.program.versions`/`templateVersion`/
    // `templateSourceVersion`/`templateContentHash` verbatim, so it
    // preserves the active program's version by construction, with no
    // change needed here.
    contentCanonical = request.earnedFact.type === 'LEVEL_PROMOTION'
      ? await generateCanonicalPlan(
          preparedInputs as unknown as QuestionnaireAnswers,
          firestore,
          authoritativeGenerationVersionForActiveProgram(bundle.program.templateSourceVersion),
          request.earnedFact.toLevel as CurrentTrainingLevel,
        )
      : await generateCanonicalCycleEvolution(uid, preparedInputs as unknown as QuestionnaireAnswers, bundle, firestore);
    await assertPlanSafe({ ...request, targetPlan: contentCanonical.plan as unknown as Record<string, unknown> }, firestore);
  }
  if (request.operation === 'DEFER' || request.operation === 'ACTIVATE') {
    if (!pendingSnapshot.exists || pendingSnapshot.data()?.pendingEvolutionId !== request.pendingEvolutionId) {
      throw new HttpsError('aborted', 'stale_pending_evolution');
    }
  }
  if (request.operation === 'ACTIVATE') {
    const pending = pendingSnapshot.data()!;
    const expectedEventType = pending.type === 'LEVEL_PROMOTION' ? 'LEVEL_PROMOTED'
      : pending.type === 'MOTIVATIONAL_RENEWAL' ? 'MOTIVATIONAL_RENEWAL_ACTIVATED' : 'EVOLUTION_ACTIVATED';
    // Diagnostic only: each entry mirrors one clause of the OR-chain below so
    // a `permission-denied` can be attributed to the exact clause that
    // tripped it. Never fold this into the throw condition itself — the
    // authorization result must stay byte-for-byte identical to the single
    // combined boolean.
    const activationMismatches: Array<[string, boolean]> = [
      ['targetProgramInstanceId', request.targetProgramInstanceId !== pending.targetProgramInstanceId],
      ['targetContentIdentity', request.targetContentIdentity !== pending.targetContentIdentity],
      ['targetPrescriptionIdentity', request.targetPrescriptionIdentity !== pending.targetPrescriptionIdentity],
      ['targetPlan', canonical(request.targetPlan) !== canonical(pending.plan)],
      ['targetPrescriptionInputSnapshot',
        canonical(request.targetPrescriptionInputSnapshot) !== canonical(pending.targetPrescriptionInputSnapshot)],
      ['eventType', request.eventType !== expectedEventType],
    ];
    if (activationMismatches.some(([, mismatched]) => mismatched)) {
      logWarn('workoutLifecycle.authorize', 'activation_does_not_match_authoritative_pending', {
        mismatchFields: activationMismatches.filter(([, mismatched]) => mismatched).map(([field]) => field).join(','),
        requestTargetProgramInstanceIdHash: stableHash(request.targetProgramInstanceId ?? null),
        pendingTargetProgramInstanceIdHash: stableHash(pending.targetProgramInstanceId ?? null),
        requestTargetContentIdentityHash: stableHash(request.targetContentIdentity ?? null),
        pendingTargetContentIdentityHash: stableHash(pending.targetContentIdentity ?? null),
        requestTargetPrescriptionIdentityHash: stableHash(request.targetPrescriptionIdentity ?? null),
        pendingTargetPrescriptionIdentityHash: stableHash(pending.targetPrescriptionIdentity ?? null),
        requestTargetPlanFingerprint: stableHash(request.targetPlan ?? null),
        pendingTargetPlanFingerprint: stableHash(pending.plan ?? null),
        requestPrescriptionInputSnapshotFingerprint: stableHash(request.targetPrescriptionInputSnapshot ?? null),
        pendingPrescriptionInputSnapshotFingerprint: stableHash(pending.targetPrescriptionInputSnapshot ?? null),
        requestEventType: request.eventType ?? null,
        expectedEventType,
      });
      throw new HttpsError('permission-denied', 'activation_does_not_match_authoritative_pending');
    }
    const expectedLevel = pending.toLevel;
    const expectedCycleNumber = pending.type === 'LEVEL_PROMOTION'
      ? 1
      : pending.type === 'CYCLE_EVOLUTION'
        ? bundle.state.currentCycleNumber + 1
        : bundle.state.currentCycleNumber;
    if (request.targetTrainingLevel !== expectedLevel || request.targetCycleNumber !== expectedCycleNumber) {
      logWarn('workoutLifecycle.authorize', 'activation_cycle_semantics_not_authoritative', {
        mismatchFields: [
          request.targetTrainingLevel !== expectedLevel ? 'targetTrainingLevel' : null,
          request.targetCycleNumber !== expectedCycleNumber ? 'targetCycleNumber' : null,
        ].filter((field): field is string => field !== null).join(','),
        requestTargetTrainingLevel: request.targetTrainingLevel ?? null,
        expectedTrainingLevel: expectedLevel ?? null,
        requestTargetCycleNumber: request.targetCycleNumber ?? null,
        expectedCycleNumber: expectedCycleNumber ?? null,
      });
      throw new HttpsError('permission-denied', 'activation_cycle_semantics_not_authoritative');
    }
    await assertPlanSafe(request, firestore);
  }
  let scheduleAuthorityFields: Record<string, unknown> = {};
  if (request.operation === 'COMPLETE_SCHEDULE') {
    if (request.sessionIndex == null || !request.scheduledLocalDate) throw new HttpsError('invalid-argument', 'invalid_schedule_completion');
    const context = await loadScheduleAuthorityContext(uid, bundle, firestore);
    if (context.sessionCount <= 0
      || ((context.config.scheduleMode ?? 'fixed') === 'fixed' && context.config.trainingDays.length === 0)) {
      throw new HttpsError('failed-precondition', 'schedule_not_configured');
    }
    assertNotBackdated(request.scheduledLocalDate, context.config.timezone, new Date());
    // The schedule — not the execution — decides which session was expected
    // (docs/workout-lifecycle/v2/decisions/ADR-016_BACKEND_AUTHORITATIVE_PRESCRIPTION.md
    // §Scheduled Opportunity Integrity). Re-derived from the authoritative,
    // grant-protected rotation cursor via the exact same resolver the client
    // uses — never from `request.sessionIndex` alone, and never from
    // whatever the execution itself claims.
    const resolution = resolveWorkoutSchedule({
      hasActiveProgram: true,
      sessionCount: context.sessionCount,
      scheduleMode: context.config.scheduleMode ?? 'fixed',
      config: context.config,
      state: context.state,
      activatedAtLocalDate: context.activatedAtLocalDate,
      todayLocalDate: request.scheduledLocalDate,
    });
    if (resolution.status !== 'SESSION_READY' || resolution.sessionIndex !== request.sessionIndex) {
      throw new HttpsError('permission-denied', 'schedule_completion_session_not_expected');
    }
    const executions = await firestore.collection('users').doc(uid).collection('workoutExecutions')
      .where('programInstanceId', '==', bundle.state.activeProgramInstanceId).get();
    const matching = executions.docs.some((item) => item.data().sessionIndex === request.sessionIndex
      && item.data().scheduledLocalDate === request.scheduledLocalDate
      && ['COMPLETED', 'PARTIALLY_COMPLETED'].includes(item.data().status));
    if (!matching) throw new HttpsError('failed-precondition', 'schedule_completion_requires_finished_execution');
    scheduleAuthorityFields = {
      targetNextSessionIndex: (request.sessionIndex + 1) % context.sessionCount,
      targetCursorDate: request.scheduledLocalDate,
    };
  }
  if (request.operation === 'RESOLVE_MISSED_SESSION') {
    if (request.decision !== 'CONTINUE_SEQUENCE' && request.decision !== 'FOLLOW_SCHEDULE') {
      throw new HttpsError('invalid-argument', 'invalid_miss_resolution_decision');
    }
    if (!request.scheduledLocalDate) throw new HttpsError('invalid-argument', 'invalid_miss_resolution_date');
    if (
      !Number.isInteger(request.expectedMissedSessionIndex)
      || !Number.isInteger(request.expectedCalendarSessionIndex)
      || typeof request.expectedMissedScheduledDate !== 'string'
    ) {
      throw new HttpsError('invalid-argument', 'missing_missed_session_decision_identity');
    }
    const context = await loadScheduleAuthorityContext(uid, bundle, firestore);
    if ((context.config.scheduleMode ?? 'fixed') === 'flexible') {
      throw new HttpsError('failed-precondition', 'missed_session_not_applicable');
    }
    if (context.sessionCount <= 0 || context.config.trainingDays.length === 0) {
      throw new HttpsError('failed-precondition', 'schedule_not_configured');
    }
    assertNotBackdated(request.scheduledLocalDate, context.config.timezone, new Date());
    // Never trust the stored `pendingMissDecision` payload's own values —
    // recompute the real gap independently from the authoritative cursor so
    // a forged pending-decision document can't smuggle a favorable target.
    const gap = detectMissedSessionGap({
      hasActiveProgram: true,
      sessionCount: context.sessionCount,
      config: context.config,
      state: context.state ? { ...context.state, pendingMissDecision: null } : null,
      activatedAtLocalDate: context.activatedAtLocalDate,
      todayLocalDate: request.scheduledLocalDate,
    });
    if (!gap) throw new HttpsError('failed-precondition', 'no_pending_missed_session_decision');
    if (
      gap.missedSessionIndex !== request.expectedMissedSessionIndex
      || gap.calendarSessionIndex !== request.expectedCalendarSessionIndex
      || gap.missedScheduledDate !== request.expectedMissedScheduledDate
    ) {
      throw new HttpsError('aborted', 'stale_missed_session_decision');
    }
    const targetScheduleEvents: Array<{ type: string; sessionIndex: number; scheduledDate: string }> = [
      { type: 'MISS_RESOLVED', sessionIndex: gap.missedSessionIndex, scheduledDate: gap.missedScheduledDate },
    ];
    let targetNextSessionIndex = gap.missedSessionIndex;
    let targetCursorDate = context.state?.cursorDate ?? context.activatedAtLocalDate;
    if (request.decision === 'FOLLOW_SCHEDULE') {
      let index = gap.missedSessionIndex;
      while (index !== gap.calendarSessionIndex) {
        targetScheduleEvents.push({ type: 'SKIPPED', sessionIndex: index, scheduledDate: request.scheduledLocalDate });
        index = (index + 1) % context.sessionCount;
      }
      targetNextSessionIndex = gap.calendarSessionIndex;
      targetCursorDate = addDays(request.scheduledLocalDate, -1);
    }
    scheduleAuthorityFields = { targetNextSessionIndex, targetCursorDate, targetScheduleEvents };
  }
  if (request.operation === 'REPOSITION_SCHEDULE_CURSOR') {
    // User manually chose a different session from the current division to
    // become the new sequence anchor (docs §Escolha manual de treino). This
    // is never a one-off/ad-hoc session — the cursor itself moves, exactly
    // like `FOLLOW_SCHEDULE` already does for a missed-session gap, just
    // without ever recording `SKIPPED` (see `REPOSITIONED` below).
    if (!Number.isInteger(request.targetSessionIndex) || (request.targetSessionIndex as number) < 0) {
      throw new HttpsError('invalid-argument', 'invalid_reposition_target_session_index', { reason: 'invalid_reposition_target_session_index' });
    }
    if (!Number.isInteger(request.expectedCurrentNextSessionIndex)
      || (request.expectedCurrentNextSessionIndex as number) < 0) {
      throw new HttpsError('invalid-argument', 'missing_reposition_current_session_index', { reason: 'missing_reposition_current_session_index' });
    }
    if (!request.scheduledLocalDate) {
      throw new HttpsError('invalid-argument', 'invalid_reposition_date', { reason: 'invalid_reposition_date' });
    }
    const context = await loadScheduleAuthorityContext(uid, bundle, firestore);
    if (context.sessionCount <= 0) {
      throw new HttpsError('failed-precondition', 'schedule_not_configured');
    }
    const targetSessionIndex = request.targetSessionIndex as number;
    if (targetSessionIndex >= context.sessionCount) {
      throw new HttpsError('invalid-argument', 'reposition_target_session_index_out_of_range', { reason: 'reposition_target_session_index_out_of_range' });
    }
    if ((request.expectedCurrentNextSessionIndex as number) >= context.sessionCount) {
      throw new HttpsError('invalid-argument', 'reposition_current_session_index_out_of_range', { reason: 'reposition_current_session_index_out_of_range' });
    }
    assertNotBackdated(request.scheduledLocalDate, context.config.timezone, new Date());
    // Block IN_PROGRESS execution — the exact same rule EARN already
    // enforces (`authoritativeEarnedFactWithCycleHistory`): a manual
    // reposition must never race or corrupt a session actively being
    // recorded.
    const executionsSnapshot = await firestore.collection('users').doc(uid).collection('workoutExecutions')
      .where('programInstanceId', '==', bundle.state.activeProgramInstanceId).get();
    if (executionsSnapshot.docs.some((item) => item.data().status === 'IN_PROGRESS')) {
      throw new HttpsError('failed-precondition', 'reposition_blocked_by_in_progress_execution');
    }
    // Same-day repetition (starting a session that was already finished
    // today, under this same sessionIndex) stays out of scope for manual
    // reposition — `occurrence` expansion is a `flexible`-only mechanism and
    // is deliberately not extended here (docs §Mesmo treino duas vezes).
    const alreadyCompletedToday = executionsSnapshot.docs.some((item) => {
      const data = item.data();
      return data.sessionIndex === targetSessionIndex
        && data.scheduledLocalDate === request.scheduledLocalDate
        && ['COMPLETED', 'PARTIALLY_COMPLETED'].includes(data.status);
    });
    if (alreadyCompletedToday) {
      throw new HttpsError('failed-precondition', 'reposition_target_already_completed_today');
    }
    // Never trust the client's own idea of "where the rotation currently is"
    // — recompute it from the authoritative cursor via the exact same
    // resolver every other schedule mutation uses, and reject a stale
    // request instead of silently repositioning from a cursor the user never
    // actually saw.
    const resolution = resolveWorkoutSchedule({
      hasActiveProgram: true,
      sessionCount: context.sessionCount,
      scheduleMode: context.config.scheduleMode ?? 'fixed',
      config: context.config,
      state: context.state,
      activatedAtLocalDate: context.activatedAtLocalDate,
      todayLocalDate: request.scheduledLocalDate,
    });
    const currentEffectiveSessionIndex = resolution.status === 'SESSION_READY'
      ? resolution.sessionIndex
      : resolution.status === 'MISSED_SESSION_DECISION_REQUIRED'
        ? resolution.missedSessionIndex
        : (resolution.status === 'REST_DAY' || resolution.status === 'ACTIVE_RECOVERY_DAY' || resolution.status === 'TODAY_COMPLETED')
          ? resolution.nextSessionIndex
          : null;
    if (currentEffectiveSessionIndex === null) {
      throw new HttpsError('failed-precondition', 'schedule_not_configured');
    }
    if (currentEffectiveSessionIndex !== request.expectedCurrentNextSessionIndex) {
      throw new HttpsError('aborted', 'stale_schedule_cursor');
    }
    // One REPOSITIONED event per session the rotation walks past to reach
    // the chosen target — never SKIPPED, so adherence/streak (which only
    // ever counts COMPLETED ledger entries, see `authoritativeEarnedFactWithCycleHistory`)
    // is entirely unaffected by a deliberate manual reorder.
    const targetScheduleEvents = repositionedSessionIndexes(
      currentEffectiveSessionIndex,
      targetSessionIndex,
      context.sessionCount,
    ).map((sessionIndex) => ({
      type: 'REPOSITIONED', sessionIndex, scheduledDate: request.scheduledLocalDate as string,
    }));
    const scheduleMode = context.config.scheduleMode ?? 'fixed';
    // Same "day before" convention `FOLLOW_SCHEDULE` already uses: `cursorDate`
    // means "every trainingDay up to and including this date is already
    // accounted for," so setting it to today itself would make the very next
    // read treat today's own opportunity as already consumed and collapse to
    // REST_DAY instead of offering the just-chosen session. `flexible` never
    // reads `cursorDate` to decide readiness, so today is a safe, semantically
    // coherent value there (it only matters again if the user later switches
    // back to `fixed`).
    const targetCursorDate = scheduleMode === 'flexible' ? request.scheduledLocalDate : addDays(request.scheduledLocalDate, -1);
    scheduleAuthorityFields = { targetNextSessionIndex: targetSessionIndex, targetCursorDate, targetScheduleEvents };
  }
  const canonicalTargetContentIdentity = contentCanonical
    ? canonicalContentIdentity({
      questionnaireId: String(bundle.program.questionnaireId),
      questionnaireVersion: Number(bundle.program.questionnaireVersion),
      plan: contentCanonical.plan,
      templateMetadata: contentCanonical.templateMetadata,
    })
    : null;
  const canonicalAdaptOperationKey = request.operation === 'ADAPT'
    && canonicalTargetContentIdentity
    && !request.idempotencyKey?.startsWith('activation:')
    ? `content:${bundle.state.activeProgramInstanceId}:${canonicalTargetContentIdentity}`
    : request.idempotencyKey;
  return {
    ...authoritativeBase,
    ...scheduleAuthorityFields,
    ...(request.operation === 'ADAPT' || request.operation === 'ACTIVATE'
      ? {
        targetTrainingLevel: request.targetTrainingLevel,
        targetCycleNumber: request.targetCycleNumber,
      }
      : {}),
    ...(contentCanonical
      ? {
        targetPlan: contentCanonical.plan,
        targetContentIdentity: canonicalTargetContentIdentity,
        targetPrescriptionIdentity: contentCanonical.plan.planId,
        targetTemplateVersion: contentCanonical.templateMetadata.version,
        targetTemplateSourceVersion: contentCanonical.templateMetadata.sourceVersion,
        targetTemplateContentHash: contentCanonical.templateMetadata.contentHash,
      }
      : {}),
    ...(request.operation === 'ADAPT' && canonicalAdaptOperationKey
      ? {
        targetProgramInstanceId: `wpi_${lifecycleStableHash(canonicalAdaptOperationKey)}`,
        targetCycleId: bundle.state.currentCycleId,
        idempotencyKey: canonicalAdaptOperationKey,
        eventId: `wle_${lifecycleStableHash(`PROGRAM_ADAPTED:${canonicalAdaptOperationKey}`)}`,
      }
      : {}),
  };
}

export interface AuthorityCanonicalContent {
  targetPlan: FinalWorkoutPlan;
  targetContentIdentity: string;
  targetPrescriptionIdentity: string;
  targetTemplateVersion: number;
  targetTemplateSourceVersion: string;
  targetTemplateContentHash: string;
}

/**
 * Fase 16 (ADAPT/ACTIVATE v1.27 cutover) — the ADAPT/ACTIVATE counterpart to
 * `initializeWorkoutProgramV127Handler`'s INITIALIZE fix. Both operations
 * formerly sealed `workoutPrograms/{contentIdentity}` via Admin SDK
 * before the lifecycle transaction. This function now seals that content
 * within the SAME transaction — the remaining original gap was the CLIENT's
 * subsequent
 * `saveAndActivateWorkoutProgram` transaction, which still wrote
 * `programInstances`/`trainingCycles`/`workoutLifecycleState`/
 * `workoutLifecycleEvents`/`workoutProgramState` (and re-validated the now-
 * sealed `workoutPrograms` doc via `allow update`) through client-side
 * Firestore Rules — the exact same per-request expression ceiling that
 * broke INITIALIZE for a real v1.27 document. This performs that same
 * "existing lifecycle, install new active content" transition entirely via
 * Admin SDK, mirroring `saveAndActivateWorkoutProgram`'s own
 * `shouldCreateInstance` branch (`src/services/workoutPrograms.ts`) field
 * for field — ONLY for v1.27 target content; v2 is completely untouched
 * (still grant + client transaction, exactly as before).
 *
 * Every field this reads off `merged` was ALREADY the authoritative value
 * the client-side transaction would have used (validated by `validateRequest`
 * above for ADAPT, or cross-checked byte-for-byte against the sealed
 * `pendingEvolutions/current` document for ACTIVATE) — nothing here
 * re-derives or loosens any check; it only moves WHO performs the write.
 */
async function persistLifecycleActivationV127(
  uid: string,
  firestore: Firestore,
  merged: AuthorityRequest,
  pendingData: DocumentData | null,
): Promise<void> {
  const userRoot = firestore.collection('users').doc(uid);
  const targetProgramInstanceId = merged.targetProgramInstanceId as string;
  const targetCycleId = merged.targetCycleId as string;
  const targetContentIdentity = merged.targetContentIdentity as string;
  const targetPrescriptionIdentity = merged.targetPrescriptionIdentity as string;
  const sourceProgramInstanceId = merged.sourceProgramInstanceId as string;
  const sourceCycleId = merged.sourceCycleId as string;
  const prescriptionInputSnapshot = merged.targetPrescriptionInputSnapshot;
  // True exactly when the client requested a `nextCycle` (ADAPT never does —
  // "adaptation never starts a new TrainingCycle", `workoutLifecycleApplication.ts`'s
  // own comment; ACTIVATE does for LEVEL_PROMOTION/CYCLE_EVOLUTION, not for
  // MOTIVATIONAL_RENEWAL) — mirrors `saveAndActivateWorkoutProgram`'s own
  // `cycleId: input.nextCycle ? cycleIdForOperation(...) : currentCycleId`
  // derivation exactly, just read back from the already-computed target
  // instead of re-deciding it.
  const isNewCycle = targetCycleId !== sourceCycleId;
  const eventType = merged.eventType as string;
  const eventId = merged.eventId as string;
  // Byte-for-byte the same ternary `saveAndActivateWorkoutProgram` already
  // uses for `activationReason` (src/services/workoutPrograms.ts) — not a
  // new policy decision, just relocated.
  const activationReason = isNewCycle
    ? 'EVOLUTION_ACTIVATION'
    : merged.targetProgramSource === 'program_adaptation'
      ? 'PROGRAM_ADAPTATION'
      : merged.targetProgramSource === 'automatic_progression'
        ? 'V1_AUTOMATIC_PROGRESSION'
        : merged.targetProgramSource === 'manual_regeneration'
          ? 'MANUAL_REGENERATION'
          : 'AUTOMATIC_RECONCILIATION';
  const progressionReason = pendingData?.type === 'LEVEL_PROMOTION'
    ? 'EARNED_LEVEL_PROMOTION'
    : pendingData?.type === 'CYCLE_EVOLUTION'
      ? 'EARNED_CYCLE_EVOLUTION'
      : 'EARNED_EVOLUTION';

  const lifecycleRef = userRoot.collection('workoutLifecycleState').doc('current');
  const instanceRef = userRoot.collection('programInstances').doc(targetProgramInstanceId);
  const cycleRef = userRoot.collection('trainingCycles').doc(targetCycleId);
  const eventRef = userRoot.collection('workoutLifecycleEvents').doc(eventId);
  const stateRef = userRoot.collection('workoutProgramState').doc('active');
  const currentInstanceRef = userRoot.collection('programInstances').doc(sourceProgramInstanceId);
  const currentCycleRef = userRoot.collection('trainingCycles').doc(sourceCycleId);
  const pendingRef = userRoot.collection('pendingEvolutions').doc('current');
  const targetProgramRef = userRoot.collection('workoutPrograms').doc(targetContentIdentity);
  const scheduleConfigRef = userRoot.collection('workoutProgramState').doc('scheduleConfig');
  const frequencyChanged = merged.operation === 'ADAPT' && Number.isInteger(merged.updatedFields?.days);

  await firestore.runTransaction(async (transaction) => {
    const [lifecycleSnapshot, instanceSnapshot, targetProgramSnapshot, configSnapshot, activationPendingSnapshot] = await Promise.all([
      transaction.get(lifecycleRef), transaction.get(instanceRef), transaction.get(targetProgramRef),
      frequencyChanged ? transaction.get(scheduleConfigRef) : Promise.resolve(null),
      merged.operation === 'ACTIVATE' && pendingData?.type === 'MOTIVATIONAL_RENEWAL'
        ? transaction.get(pendingRef) : Promise.resolve(null),
    ]);
    if (instanceSnapshot.exists) {
      // Idempotent retry (double tap / redelivered call) — this exact
      // transition was already persisted; no second write.
      return;
    }
    if (merged.operation === 'ACTIVATE' && pendingData?.type === 'MOTIVATIONAL_RENEWAL'
      && (!activationPendingSnapshot?.exists
        || activationPendingSnapshot.data()?.pendingEvolutionId !== pendingData?.pendingEvolutionId)) {
      throw new HttpsError('aborted', 'stale_pending_evolution');
    }
    const lifecycleData = lifecycleSnapshot.data();
    if (!lifecycleData || lifecycleData.activeProgramInstanceId !== sourceProgramInstanceId) {
      throw new HttpsError('aborted', 'workout_lifecycle_v127_transition_source_changed');
    }
    if (!boundedId(merged.targetContentIdentity) || !plainObject(merged.targetPlan)
      || !boundedId(merged.targetPrescriptionIdentity) || !boundedId(merged.questionnaireId)
      || !Number.isInteger(merged.questionnaireVersion)
      || typeof merged.targetProgramSource !== 'string'
      || !Number.isInteger(merged.targetTemplateVersion)
      || typeof merged.targetTemplateSourceVersion !== 'string'
      || typeof merged.targetTemplateContentHash !== 'string') {
      throw new HttpsError('invalid-argument', 'target_program_seal_metadata_missing');
    }
    if (targetProgramSnapshot.exists) {
      const data = targetProgramSnapshot.data()!;
      const samePlan = Object.keys(merged.targetPlan).every((key) =>
        canonical(data[key]) === canonical(merged.targetPlan![key]));
      if (!samePlan || data.prescriptionId !== targetPrescriptionIdentity
        || data.questionnaireId !== merged.questionnaireId
        || data.questionnaireVersion !== merged.questionnaireVersion) {
        throw new HttpsError('permission-denied', 'target_content_identity_already_bound_to_different_plan');
      }
    }
    if (frequencyChanged) {
      const inputs = merged.targetPrescriptionInputSnapshot?.inputs;
      const mode = plainObject(inputs) && inputs.scheduleMode === 'flexible' ? 'flexible' : 'fixed';
      const days = plainObject(inputs) && inputs.scheduleMode === 'flexible' && inputs.trainingDays == null
        ? [] : plainObject(inputs) ? inputs.trainingDays : null;
      const count = plainObject(inputs) ? inputs.days : null;
      const validDays = Array.isArray(days) && days.every((day) =>
        typeof day === 'string' && ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'].includes(day))
        && new Set(days).size === days.length;
      if (!Number.isInteger(count) || !validDays
        || (mode === 'fixed' && (days.length !== count || count < 2 || count > 7))
        || (mode === 'flexible' && days.length !== 0)
        || merged.targetPlan.prescribedTrainingFrequency !== count) {
        throw new HttpsError('invalid-argument', 'adaptation_frequency_schedule_inconsistent');
      }
    }
    const executionGuard = await readExecutionReplacementGuard(transaction, userRoot, sourceProgramInstanceId);
    const now = FieldValue.serverTimestamp();
    if (executionGuard.staleMutex) transaction.delete(executionGuard.staleMutex);
    // The target content and all lifecycle pointers commit together. An
    // already-sealed orphan from an earlier failed attempt is safely reused.
    if (!targetProgramSnapshot.exists) {
      transaction.set(targetProgramRef, {
        ...merged.targetPlan,
        programId: targetContentIdentity,
        prescriptionId: targetPrescriptionIdentity,
        status: 'active',
        source: merged.targetProgramSource,
        templateVersion: merged.targetTemplateVersion,
        templateSourceVersion: merged.targetTemplateSourceVersion,
        templateContentHash: merged.targetTemplateContentHash,
        questionnaireId: merged.questionnaireId,
        questionnaireVersion: merged.questionnaireVersion,
        createdAt: now, activatedAt: now, updatedAt: now,
      });
    } else if (targetProgramSnapshot.data()?.status !== 'active') {
      transaction.update(targetProgramRef, { status: 'active', updatedAt: now });
    }
    if (frequencyChanged) {
      const inputs = merged.targetPrescriptionInputSnapshot!.inputs as Record<string, unknown>;
      const existingTimezone = configSnapshot?.data()?.timezone;
      transaction.set(scheduleConfigRef, {
        scheduleMode: inputs.scheduleMode === 'flexible' ? 'flexible' : 'fixed',
        trainingDays: inputs.scheduleMode === 'flexible' ? [] : inputs.trainingDays,
        timezone: typeof existingTimezone === 'string' && existingTimezone.length > 0 ? existingTimezone : 'UTC',
        scheduleVersion: 1,
        updatedAt: now,
      });
    }
    // Mirrors `saveAndActivateWorkoutProgram`'s own `status: 'superseded'`
    // write on the previously-active `workoutPrograms` doc — Admin SDK, so
    // (unlike the client's own equivalent write) this is never subject to
    // Firestore Rules' per-request expression ceiling regardless of that
    // document's real size.
    if (typeof lifecycleData.activeContentIdentity === 'string' && lifecycleData.activeContentIdentity !== targetContentIdentity) {
      transaction.update(userRoot.collection('workoutPrograms').doc(lifecycleData.activeContentIdentity), {
        status: 'superseded', updatedAt: now,
      });
    }
    transaction.update(currentInstanceRef, { supersededAt: now, updatedAt: now });
    transaction.set(instanceRef, {
      programInstanceId: targetProgramInstanceId,
      cycleId: targetCycleId,
      contentIdentity: targetContentIdentity,
      prescriptionIdentity: targetPrescriptionIdentity,
      questionnaireId: merged.questionnaireId,
      prescriptionInputSnapshot,
      activatedAt: now,
      supersededAt: null,
      previousProgramInstanceId: sourceProgramInstanceId,
      activationReason,
      schemaVersion: WORKOUT_LIFECYCLE_SCHEMA_VERSION,
      createdAt: now,
      updatedAt: now,
    });
    if (isNewCycle) {
      transaction.update(currentCycleRef, {
        status: 'COMPLETED', completedAt: now,
        ...(pendingData?.type === 'LEVEL_PROMOTION' || pendingData?.type === 'CYCLE_EVOLUTION'
          ? { completionReason: 'EARNED_EVOLUTION' } : {}),
        updatedAt: now,
      });
      transaction.set(cycleRef, {
        cycleId: targetCycleId,
        level: merged.targetTrainingLevel,
        cycleNumber: merged.targetCycleNumber,
        status: 'ACTIVE',
        origin: 'V2_NATIVE',
        programInstanceId: targetProgramInstanceId,
        previousProgramInstanceId: sourceProgramInstanceId,
        startedAt: now,
        eligibleAt: null,
        completedAt: null,
        completionReason: null,
        progressionReason,
        schemaVersion: WORKOUT_LIFECYCLE_SCHEMA_VERSION,
        createdAt: now,
        updatedAt: now,
      });
    } else {
      transaction.update(currentCycleRef, {
        programInstanceId: targetProgramInstanceId,
        previousProgramInstanceId: sourceProgramInstanceId,
        updatedAt: now,
      });
    }
    transaction.set(eventRef, {
      eventId,
      type: eventType,
      occurredAt: now,
      cycleId: targetCycleId,
      programInstanceId: targetProgramInstanceId,
      idempotencyKey: merged.idempotencyKey,
      payload: {
        source: merged.targetProgramSource ?? null,
        ...(pendingData?.type ? { evolutionType: pendingData.type } : {}),
      },
      schemaVersion: WORKOUT_LIFECYCLE_SCHEMA_VERSION,
    });
    transaction.set(stateRef, {
      programId: targetContentIdentity, programInstanceId: targetProgramInstanceId, updatedAt: now,
    });
    transaction.update(lifecycleRef, {
      activeProgramInstanceId: targetProgramInstanceId,
      activeContentIdentity: targetContentIdentity,
      activePrescriptionIdentity: targetPrescriptionIdentity,
      ...(isNewCycle
        ? {
          currentCycleId: targetCycleId,
          currentCycleNumber: merged.targetCycleNumber,
          currentTrainingLevel: merged.targetTrainingLevel,
        }
        : {}),
      updatedAt: now,
    });
    if (merged.operation === 'ACTIVATE' || merged.operation === 'ADAPT') {
      transaction.delete(pendingRef);
    }
  });
}

/**
 * Fase 17 (legacy INITIALIZE compatibility) — the brand-new-lifecycle
 * counterpart to `persistLifecycleActivationV127` above, shared by BOTH
 * `initializeWorkoutProgramV127Handler` (the dedicated v1.27 callable) AND
 * `authorizeWorkoutLifecycleMutationHandler`'s own INITIALIZE branch (the
 * legacy grant-based protocol — see that handler's own comment for why it
 * must keep working). Persists `programInstances`/`trainingCycles`/
 * `workoutLifecycleState`/`workoutLifecycleEvents`/`workoutProgramState`
 * via Admin SDK for a genuinely first-ever lifecycle. `sealTargetProgram`
 * (the `workoutPrograms/{contentIdentity}` write) is NOT part of this
 * function — both callers already run it separately, before this, exactly
 * as they did before this function existed.
 *
 * Idempotent/race-safe: if `workoutLifecycleState/current` already exists
 * with this exact target identity when the transaction actually commits
 * (a concurrent/redelivered call that landed first), this is a silent
 * no-op; any OTHER existing state aborts rather than silently overwriting
 * something else's lifecycle.
 */
async function persistNewLifecycleV127(
  uid: string,
  firestore: Firestore,
  input: {
    targetProgramInstanceId: string;
    targetCycleId: string;
    targetContentIdentity: string;
    targetPrescriptionIdentity: string;
    questionnaireId: string;
    prescriptionInputSnapshot: unknown;
    currentTrainingLevel: CurrentTrainingLevel;
    eventId: string;
    idempotencyKey: string;
    source: string;
  },
): Promise<void> {
  const userRoot = firestore.collection('users').doc(uid);
  const lifecycleRef = userRoot.collection('workoutLifecycleState').doc('current');
  const legacyStateRef = userRoot.collection('workoutProgramState').doc('active');

  await firestore.runTransaction(async (transaction) => {
    const [lifecycleSnapshot, legacyStateSnapshot] = await Promise.all([
      transaction.get(lifecycleRef), transaction.get(legacyStateRef),
    ]);
    if (lifecycleSnapshot.exists) {
      const lifecycleData = lifecycleSnapshot.data()!;
      if (lifecycleData.activeContentIdentity === input.targetContentIdentity
        && lifecycleData.activeProgramInstanceId === input.targetProgramInstanceId) {
        return;
      }
      throw new HttpsError('aborted', 'workout_lifecycle_v127_initialize_race_lost');
    }
    if (legacyStateSnapshot.exists) {
      throw new HttpsError('aborted', 'workout_lifecycle_v127_initialize_race_lost');
    }
    const now = FieldValue.serverTimestamp();
    transaction.set(userRoot.collection('programInstances').doc(input.targetProgramInstanceId), {
      programInstanceId: input.targetProgramInstanceId,
      cycleId: input.targetCycleId,
      contentIdentity: input.targetContentIdentity,
      prescriptionIdentity: input.targetPrescriptionIdentity,
      questionnaireId: input.questionnaireId,
      prescriptionInputSnapshot: input.prescriptionInputSnapshot,
      activatedAt: now,
      supersededAt: null,
      previousProgramInstanceId: null,
      activationReason: 'INITIAL_PROGRAM',
      schemaVersion: WORKOUT_LIFECYCLE_SCHEMA_VERSION,
      createdAt: now,
      updatedAt: now,
    });
    transaction.set(userRoot.collection('trainingCycles').doc(input.targetCycleId), {
      cycleId: input.targetCycleId,
      level: input.currentTrainingLevel,
      cycleNumber: 1,
      status: 'ACTIVE',
      origin: 'V2_NATIVE',
      programInstanceId: input.targetProgramInstanceId,
      previousProgramInstanceId: null,
      startedAt: now,
      eligibleAt: null,
      completedAt: null,
      completionReason: null,
      progressionReason: 'INITIAL_PRESCRIPTION',
      schemaVersion: WORKOUT_LIFECYCLE_SCHEMA_VERSION,
      createdAt: now,
      updatedAt: now,
    });
    transaction.set(lifecycleRef, {
      startingLevel: input.currentTrainingLevel,
      currentTrainingLevel: input.currentTrainingLevel,
      currentCycleId: input.targetCycleId,
      currentCycleNumber: 1,
      activeProgramInstanceId: input.targetProgramInstanceId,
      activeContentIdentity: input.targetContentIdentity,
      activePrescriptionIdentity: input.targetPrescriptionIdentity,
      initializationOrigin: 'V2_NATIVE',
      historyCompleteFrom: now,
      schemaVersion: WORKOUT_LIFECYCLE_SCHEMA_VERSION,
      createdAt: now,
      updatedAt: now,
    });
    transaction.set(userRoot.collection('workoutLifecycleEvents').doc(input.eventId), {
      eventId: input.eventId,
      type: 'PROGRAM_STARTED',
      occurredAt: now,
      cycleId: input.targetCycleId,
      programInstanceId: input.targetProgramInstanceId,
      idempotencyKey: input.idempotencyKey,
      payload: { source: input.source },
      schemaVersion: WORKOUT_LIFECYCLE_SCHEMA_VERSION,
    });
    transaction.set(legacyStateRef, {
      programId: input.targetContentIdentity,
      programInstanceId: input.targetProgramInstanceId,
      updatedAt: now,
    });
  });
}

export async function authorizeWorkoutLifecycleMutationHandler(
  request: CallableRequest,
  firestore: Firestore = defaultDb,
): Promise<{
  grantId?: typeof WORKOUT_LIFECYCLE_AUTHORITY_GRANT_ID;
  expiresAtMs?: number;
  /**
   * Present whenever the backend computed the canonical prescription itself
   * (INITIALIZE/MIGRATE/ADAPT/PREPARE — docs/workout-lifecycle/v2/decisions/
   * ADR-016_BACKEND_AUTHORITATIVE_PRESCRIPTION.md). In the common case this
   * is identical to whatever the client itself computed (same deterministic
   * engine, same catalogs), but it is still the sole persistence source for
   * callers that install newly generated content. It diverges from the live
   * exercise/template catalog changes between the client's read and this
   * call.
   */
  canonical?: AuthorityCanonicalContent;
  /**
   * EARN only — the earned evolution fact the server RECOMPUTED, plus the
   * ledger identity derived from it. The caller must persist exactly these:
   * `firestore.rules` binds the `workoutLifecycleEvents` payload and the
   * event id to the grant, so nothing else can be written. Returning them is
   * what lets a client stop deriving (and transporting) its own figures,
   * which is what used to make two honest app builds mutually exclusive.
   */
  earned?: {
    fact: Record<string, unknown>;
    eventId: string;
    eventType: string;
    idempotencyKey: string;
  };
  /**
   * Fase 16 — present exclusively for v1.27 ADAPT/ACTIVATE: the entire
   * lifecycle transition (see `persistLifecycleActivationV127` above) has
   * already been persisted via Admin SDK. No grant is issued in this case —
   * there is nothing left for the client to consume; `saveAndActivateWorkoutProgram`
   * (`src/services/workoutPrograms.ts`) checks this field and, when present,
   * skips its own Firestore transaction entirely and just re-reads the
   * result.
   */
  persisted?: { programId: string; programInstanceId: string };
}> {
  const uid = requireAuth(request);
  const data = parseRequest(request.data);
  // Phase 10E circuit breaker (docs/workout-lifecycle/v2/architecture/
  // 26_FINAL_INDEPENDENT_ADVERSARIAL_AUDIT_2.md §50): evaluated before any
  // validation/canonical-generation work, backend-enforced, unconditional —
  // an old or modified client cannot opt out of this check by not asking
  // for it. See `circuitBreaker.ts` for the operation-by-operation
  // justification of what stays allowed even while open.
  const circuitBreakerConfig = await loadWorkoutLifecycleCircuitBreakerConfig(firestore);
  if (isOperationBlockedByCircuitBreaker(data.operation, circuitBreakerConfig)) {
    throw new HttpsError('unavailable', 'workout_lifecycle_circuit_breaker_open');
  }
  const validated = await validateRequest(uid, data, firestore);
  if (data.operation === 'MIGRATE') {
    return persistLegacyMigration(uid, data, validated, firestore);
  }
  // `validated` carries the backend-computed canonical plan/identity for
  // INITIALIZE/MIGRATE/ADAPT/PREPARE (docs/workout-lifecycle/v2/decisions/
  // ADR-016_BACKEND_AUTHORITATIVE_PRESCRIPTION.md) — it must win over
  // whatever the client sent in `data`, both for sealing and for the grant.
  const merged = { ...data, ...validated } as AuthorityRequest;
  // Sealing is unconditional for every operation that installs prescription
  // content. v1.27 ADAPT/ACTIVATE seal in their activation transaction below
  // so a failed transition cannot leave a newly sealed orphan.
  const targetVersions = plainObject(merged.targetPlan) ? merged.targetPlan.versions : null;
  const serverSideV127Transition = (data.operation === 'ADAPT' || data.operation === 'ACTIVATE')
    && plainObject(targetVersions) && targetVersions.templateLibrary === '1.27.0';
  if (['INITIALIZE', 'MIGRATE', 'ACTIVATE', 'ADAPT'].includes(data.operation) && !serverSideV127Transition) {
    await sealTargetProgram(uid, merged, firestore);
  }
  // Fase 16 — v1.27 ADAPT/ACTIVATE: perform the FULL lifecycle transition
  // server-side (see `persistLifecycleActivationV127`'s own doc comment)
  // instead of issuing a grant for the client to consume. v2 (and MIGRATE/
  // RECOVER/PREPARE/DEFER/EARN/etc., all versions) are entirely unaffected —
  // this branch is only ever reached for ADAPT/ACTIVATE with v1.27 target
  // content.
  if (data.operation === 'ADAPT' || data.operation === 'ACTIVATE') {
    if (serverSideV127Transition) {
      const pendingData = data.operation === 'ACTIVATE'
        ? (await firestore.collection('users').doc(uid).collection('pendingEvolutions').doc('current').get()).data() ?? null
        : null;
      await persistLifecycleActivationV127(uid, firestore, merged, pendingData);
      return {
        persisted: {
          programId: merged.targetContentIdentity as string,
          programInstanceId: merged.targetProgramInstanceId as string,
        },
      };
    }
  }
  // Fase 17 — legacy INITIALIZE compatibility. Clients that predate the
  // dedicated `initializeWorkoutProgramV127` callable (docs/workout-
  // lifecycle — every app build shipped before this cutover) only ever
  // know this ONE callable and, for a brand-new account, still send
  // `{ operation: 'INITIALIZE' }` here — expecting the SAME grant +
  // `canonical.targetPlan` response shape this handler has always
  // returned (`src/services/workoutPrograms.ts`'s `saveAndActivateWorkoutProgram`
  // calls `requireWorkoutLifecycleCanonical`, which THROWS if `canonical`
  // is missing, and separately requires `grantId`/`expiresAtMs` — so,
  // unlike ADAPT/ACTIVATE above, this can NEVER switch to the `{persisted}`
  // shape; an old client has no code path that understands it). Since the
  // central default now resolves new lifecycles to v1.27
  // (`resolveAuthoritativeGenerationVersionForNewLifecycle`), that legacy
  // client would otherwise receive a REAL v1.27 `canonical.targetPlan` and
  // attempt to persist it itself via `saveAndActivateWorkoutProgram`'s own
  // Firestore transaction — exactly the write Firestore Rules now reject
  // for v1.27 (`firestore.rules`'s `workoutPrograms` `allow create`/
  // `allow update` guards).
  //
  // The fix: persist the ENTIRE lifecycle via Admin SDK right here — same
  // `persistNewLifecycleV127` helper `initializeWorkoutProgramV127Handler`
  // uses — using the EXACT deterministic ids `merged` already carries
  // (`validateRequest`'s INITIALIZE branch, byte-for-byte the same
  // `wpi_${lifecycleStableHash(...)}`/`cyc_${...}` scheme the client
  // independently recomputes). The grant + canonical response below is
  // then returned COMPLETELY UNCHANGED. When the old client's own
  // transaction runs, it re-reads fresh state, finds `workoutLifecycleState/
  // current.activeContentIdentity` already equal to the `programId` it
  // overrides itself to (`canonical.targetContentIdentity`,
  // `workoutPrograms.ts`'s own `programId = canonical.targetContentIdentity`),
  // so `shouldCreateInstance` evaluates false and the branch that would
  // `transaction.set`/`transaction.update` `workoutPrograms` is never
  // taken — the client's transaction reduces to a harmless idempotent
  // re-confirmation of `workoutProgramState/active`, which Rules have
  // always allowed regardless of version. v2 INITIALIZE, MIGRATE, and
  // every other operation are untouched — this only ever fires for
  // `operation === 'INITIALIZE'` with v1.27 target content.
  if (data.operation === 'INITIALIZE') {
    const targetVersions = plainObject(merged.targetPlan) ? merged.targetPlan.versions : null;
    if (plainObject(targetVersions) && targetVersions.templateLibrary === '1.27.0') {
      await persistNewLifecycleV127(uid, firestore, {
        targetProgramInstanceId: merged.targetProgramInstanceId as string,
        targetCycleId: merged.targetCycleId as string,
        targetContentIdentity: merged.targetContentIdentity as string,
        targetPrescriptionIdentity: merged.targetPrescriptionIdentity as string,
        questionnaireId: merged.questionnaireId as string,
        prescriptionInputSnapshot: merged.targetPrescriptionInputSnapshot,
        currentTrainingLevel: merged.targetTrainingLevel as CurrentTrainingLevel,
        eventId: merged.eventId as string,
        idempotencyKey: merged.idempotencyKey as string,
        source: merged.targetProgramSource as string,
      });
    }
  }
  const now = Timestamp.now();
  let expiresAt = Timestamp.fromMillis(now.toMillis() + 60_000);
  const grant: Record<string, unknown> = {
    ...merged,
    uid,
    requestHash: stableHash(data),
    issuedAt: now,
    expiresAt,
    schemaVersion: 1,
    createdAt: FieldValue.serverTimestamp(),
  };
  const grantRoot = firestore.collection('users').doc(uid);
  const grantRef = grantRoot.collection('workoutLifecycleAuthorityGrants').doc(WORKOUT_LIFECYCLE_AUTHORITY_GRANT_ID);
  if (data.operation === 'ADAPT' || data.operation === 'ACTIVATE') {
    // Existing grant doubles as a short-lived reservation for old clients:
    // no new API/schema is required of them. Start/restart Rules reject while
    // it is live; replacement Rules require its consumption and no mutex.
    expiresAt = await firestore.runTransaction(async transaction => {
      const state = await transaction.get(grantRoot.collection('workoutLifecycleState').doc('current'));
      if (state.data()?.activeProgramInstanceId !== merged.sourceProgramInstanceId) {
        throw new HttpsError('aborted', 'stale_lifecycle_authority_base');
      }
      const guard = await readExecutionReplacementGuard(transaction, grantRoot, String(merged.sourceProgramInstanceId));
      if (guard.staleMutex) transaction.delete(guard.staleMutex);
      const issuedAt = Timestamp.now();
      const freshExpiresAt = Timestamp.fromMillis(issuedAt.toMillis() + 60_000);
      transaction.set(grantRef, { ...grant, issuedAt, expiresAt: freshExpiresAt });
      return freshExpiresAt;
    });
  } else {
    await grantRef.set(grant);
  }
  const canonicalContent: AuthorityCanonicalContent | undefined = plainObject(validated.targetPlan)
    ? {
      targetPlan: validated.targetPlan as unknown as FinalWorkoutPlan,
      targetContentIdentity: validated.targetContentIdentity as string,
      targetPrescriptionIdentity: validated.targetPrescriptionIdentity as string,
      targetTemplateVersion: validated.targetTemplateVersion as number,
      targetTemplateSourceVersion: validated.targetTemplateSourceVersion as string,
      targetTemplateContentHash: validated.targetTemplateContentHash as string,
    }
    : undefined;
  return {
    grantId: WORKOUT_LIFECYCLE_AUTHORITY_GRANT_ID,
    expiresAtMs: expiresAt.toMillis(),
    ...(canonicalContent ? { canonical: canonicalContent } : {}),
    // EARN only. The caller must persist THESE values: `firestore.rules`
    // binds the ledger payload and the event identity to the grant, so
    // anything else is rejected at the Rules layer. Returning them removes
    // the caller's need to guess the transition — and with it the entire
    // class of "two honest builds disagree by a basis point" rejections.
    ...(plainObject(grant.authoritativeEarnedFact)
      ? {
        earned: {
          fact: grant.authoritativeEarnedFact as Record<string, unknown>,
          eventId: grant.eventId as string,
          eventType: grant.eventType as string,
          idempotencyKey: grant.idempotencyKey as string,
        },
      }
      : {}),
  };
}


const INITIALIZE_V127_SOURCES = [
  'onboarding', 'manual_regeneration', 'automatic_progression',
  'automatic_reconciliation', 'evolution_activation', 'program_adaptation',
] as const;

export async function initializeWorkoutProgramV127Handler(
  request: CallableRequest,
  firestore: Firestore = defaultDb,
): Promise<{
  status: 'SUCCESS';
  programId: string;
  programInstanceId: string;
}> {
  const uid = requireAuth(request);
  const data = request.data;
  // `source` is optional and defaults to 'onboarding'. Validated against the
  // exact same `WorkoutProgramSource` enum `saveAndActivateWorkoutProgram`/
  // `isProgramSnapshot` already accept — this is purely an audit/analytics
  // label written onto the sealed `workoutPrograms` doc and the
  // `PROGRAM_STARTED` event's payload, never read by any authorization
  // decision, so accepting the same bounded set every other write path
  // already accepts is not a new trust surface. `saveAndActivateWorkoutProgram`'s
  // own operation resolution (never `source`-gated) is what decides whether
  // a call is genuinely a first-ever INITIALIZE in the first place — this
  // callable only needs the label to be well-formed.
  if (!plainObject(data) || !boundedId(data.questionnaireId) || !Number.isInteger(data.questionnaireVersion)
    || (data.source !== undefined
      && !INITIALIZE_V127_SOURCES.includes(data.source as typeof INITIALIZE_V127_SOURCES[number]))) {
    throw new HttpsError('invalid-argument', 'invalid_initialize_v127_request');
  }
  const questionnaireId = data.questionnaireId;
  const questionnaireVersion = data.questionnaireVersion as number;
  const source = (data.source as typeof INITIALIZE_V127_SOURCES[number] | undefined) ?? 'onboarding';

  const circuitBreakerConfig = await loadWorkoutLifecycleCircuitBreakerConfig(firestore);
  if (isOperationBlockedByCircuitBreaker('INITIALIZE', circuitBreakerConfig)) {
    throw new HttpsError('unavailable', 'workout_lifecycle_circuit_breaker_open');
  }

  // Central default resolves the generation version the exact same way
  // `validateRequest`'s own INITIALIZE branch does for a brand-new
  // lifecycle — never anything the client requests. If it is not v1.27
  // (e.g. the rollout default has been flipped back), this endpoint simply
  // does not apply; the caller falls back to the existing v2-capable flow.
  if (resolveAuthoritativeGenerationVersionForNewLifecycle() !== 'v1.27') {
    throw new HttpsError('failed-precondition', 'workout_lifecycle_v127_initialize_not_applicable');
  }

  const userRoot = firestore.collection('users').doc(uid);
  const questionnaireSnapshot = await userRoot.collection('questionnaires').doc(questionnaireId).get();
  const answers = questionnaireSnapshot.data()?.answers;
  if (!questionnaireSnapshot.exists || !plainObject(answers) || questionnaireSnapshot.data()?.version !== questionnaireVersion) {
    throw new HttpsError('failed-precondition', 'questionnaire_missing');
  }
  // Diet-quality-audit-session bug fix (2026-10-10): this used to duplicate
  // `levelFromAnswers`'s alias mapping inline and the duplicate drifted —
  // it never accepted `intermediate_experienced` (a completely normal quiz
  // answer, "Intermediário experiente"), so every brand-new account that
  // picked it failed INITIALIZE here with `starting_level_unknown`, which
  // surfaced to the user as Home's generic "Não foi possível preparar seu
  // treino". Delegating to the one already-correct mapping (line ~697)
  // makes this endpoint impossible to drift from it again.
  const currentTrainingLevel: CurrentTrainingLevel = (() => {
    try { return levelFromAnswers(answers) as CurrentTrainingLevel; }
    catch { throw new HttpsError('failed-precondition', 'starting_level_unknown'); }
  })();

  // Same Admin-SDK-write-safe `undefined`-stripping `generateAuthoritativePlan`
  // already applies to the plan itself (its own doc comment) — built
  // in-memory here (never round-tripped through JSON-over-the-wire like the
  // legacy client-supplied snapshot was), so any absent optional answer
  // surfaces as a literal `undefined`, which the Admin SDK rejects outright
  // on write.
  const prescriptionInputSnapshot = JSON.parse(JSON.stringify(buildPrescriptionInputSnapshot({
    answers: answers as unknown as Parameters<typeof buildPrescriptionInputSnapshot>[0]['answers'],
    currentTrainingLevel,
    source: 'QUESTIONNAIRE_BASELINE',
  }))) as ReturnType<typeof buildPrescriptionInputSnapshot>;

  const { plan, templateMetadata } = await generateCanonicalPlan(
    answers as unknown as QuestionnaireAnswers, firestore, 'v1.27', currentTrainingLevel,
  );
  const authorityRequestForSafety = {
    operation: 'INITIALIZE',
    targetPlan: plan as unknown as Record<string, unknown>,
    targetPrescriptionInputSnapshot: prescriptionInputSnapshot as unknown as Record<string, unknown>,
  } as AuthorityRequest;
  await assertPlanSafe(authorityRequestForSafety, firestore);

  const targetContentIdentity = canonicalContentIdentity({
    questionnaireId, questionnaireVersion, plan, templateMetadata,
  });
  const canonicalOperationKey = `v2-initial:${targetContentIdentity}`;
  const targetProgramInstanceId = `wpi_${lifecycleStableHash(canonicalOperationKey)}`;
  const targetCycleId = `cyc_${lifecycleStableHash(canonicalOperationKey)}`;
  const eventId = lifecycleEventId('PROGRAM_STARTED', canonicalOperationKey);

  const lifecycleRef = userRoot.collection('workoutLifecycleState').doc('current');
  const legacyStateRef = userRoot.collection('workoutProgramState').doc('active');
  const [lifecycleSnapshot, legacyStateSnapshot] = await Promise.all([
    lifecycleRef.get(), legacyStateRef.get(),
  ]);
  if (lifecycleSnapshot.exists) {
    const lifecycleData = lifecycleSnapshot.data()!;
    if (lifecycleData.activeContentIdentity === targetContentIdentity
      && lifecycleData.activeProgramInstanceId === targetProgramInstanceId) {
      // Idempotent retry (double tap / client timeout that actually
      // succeeded / re-delivered call): the exact same deterministic
      // content this call would produce is already the active program —
      // report success without writing anything a second time.
      return { status: 'SUCCESS', programId: targetContentIdentity, programInstanceId: targetProgramInstanceId };
    }
    // A DIFFERENT program is already active for this lifecycle — this is
    // not a genuine first INITIALIZE (most likely ADAPT/PREPARE/RECOVER
    // territory instead). Not an error the user needs to see: the caller
    // falls back to the existing grant-based flow, which already knows how
    // to handle every one of those cases correctly.
    throw new HttpsError('failed-precondition', 'workout_lifecycle_v127_initialize_not_applicable');
  }
  if (legacyStateSnapshot.exists) {
    // Pre-lifecycle V1 pointer present with no V2/v1.27 lifecycle yet — a
    // MIGRATE, which always stays v2 regardless of the central default
    // (see `resolveAuthoritativeGenerationVersionForNewLifecycle`'s own
    // doc comment). Not this endpoint's concern; fall back.
    throw new HttpsError('failed-precondition', 'workout_lifecycle_v127_initialize_not_applicable');
  }

  // Same idempotent Admin-SDK writer INITIALIZE/MIGRATE/ACTIVATE/ADAPT
  // already use via `authorizeWorkoutLifecycleMutationHandler` — reached
  // one step earlier here, with no grant in between.
  await sealTargetProgram(uid, {
    targetContentIdentity,
    targetPlan: plan as unknown as Record<string, unknown>,
    targetPrescriptionIdentity: plan.planId,
    questionnaireId,
    questionnaireVersion,
    targetProgramSource: source,
    targetTemplateVersion: templateMetadata.version,
    targetTemplateSourceVersion: templateMetadata.sourceVersion,
    targetTemplateContentHash: templateMetadata.contentHash,
  } as AuthorityRequest, firestore);

  await persistNewLifecycleV127(uid, firestore, {
    targetProgramInstanceId,
    targetCycleId,
    targetContentIdentity,
    targetPrescriptionIdentity: plan.planId,
    questionnaireId,
    prescriptionInputSnapshot,
    currentTrainingLevel,
    eventId,
    idempotencyKey: canonicalOperationKey,
    source,
  });

  return { status: 'SUCCESS', programId: targetContentIdentity, programInstanceId: targetProgramInstanceId };
}
