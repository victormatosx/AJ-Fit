import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const context = readFileSync('src/state/RestSessionContext.tsx', 'utf8');
const workout = readFileSync('src/screens/WorkoutScreen.tsx', 'utf8');
const appShell = readFileSync('src/screens/AppShell.tsx', 'utf8');
const facade = readFileSync('src/lib/restLiveActivity.ts', 'utf8');
const contract = readFileSync('src/types/restLiveActivity.ts', 'utf8');
const bridge = readFileSync('modules/ajfit-rest-activity/index.ts', 'utf8');

function codeOnly(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
}

describe('rest live presentation boundary', () => {
  it('keeps a small absolute presentation contract', () => {
    const stateContract = contract.slice(0, contract.indexOf('export type RestActivityEndReason'));
    for (const field of [
      'sessionId',
      'startedAt',
      'endsAt',
      'exerciseName',
      'setIndex',
      'totalSets',
      'phase',
      'nextAction',
      'nextSetIndex',
      'nextExerciseName',
    ]) expect(stateContract).toContain(field);
    for (const forbidden of [
      'remainingSeconds',
      'restLeft',
      'exerciseId',
      'templateId',
      'primary_goal',
      'premium',
    ]) expect(stateContract).not.toContain(forbidden);
  });

  it('uses optional module capability detection and no Platform inference', () => {
    expect(bridge).toContain("requireOptionalNativeModule<AJFitRestActivityNativeModule>('AJFitRestActivity')");
    expect(facade).toContain('nativeModule.getCapabilities()');
    expect(codeOnly(facade)).not.toContain('Platform.OS');
  });

  it('keeps the bridge optional while registering Apple and Android modules', () => {
    const config = readFileSync(
      'modules/ajfit-rest-activity/expo-module.config.json',
      'utf8',
    );
    expect(config).toContain('"platforms": ["apple", "android"]');
    expect(config).toContain('AJFitRestActivityModule');
    expect(config).toContain('com.ajfit.restactivity.AJFitRestActivityModule');
    expect(existsSync('modules/ajfit-rest-activity/ios')).toBe(true);
  });

  it('materializes the translated exercise name outside the temporal domain', () => {
    expect(workout).toContain('exerciseName: ex.name');
    expect(workout).toContain('workoutExercisesFromPlan(plan, i18n.language, sessionIndex)');
    expect(codeOnly(context)).not.toContain('EXERCISES');
    expect(workout).toContain('materializeRestNextAction({');
    expect(workout).toContain('resolve(exercises[order[1]], order[1]).name');
  });

  it('maps absolute time and converts the set index to one-based presentation', () => {
    expect(context).toContain('startedAt: rest.startedAt');
    expect(context).toContain('endsAt: rest.endsAt');
    expect(context).toContain('setIndex: rest.setIndex + 1');
    expect(context).toContain('phase: REST_ACTIVITY_PHASE.RESTING');
  });
});

describe('RestSessionContext live transition wiring', () => {
  it('updates the activity after creating the first absolute rest state', () => {
    const startBlock = context.slice(
      context.indexOf('const startRest ='),
      context.indexOf('const addSeconds ='),
    );
    expect(startBlock.indexOf('const rest = createRest({')).toBeLessThan(
      startBlock.indexOf('void restLiveActivity.update(activityState)'),
    );
    expect(startBlock).toContain('void persistRestSession(rest)');
  });

  it('starts at the persisted workout boundary with zero completed sets', () => {
    const beginBlock = context.slice(
      context.indexOf('const beginWorkoutSession ='),
      context.indexOf('const registerLiveActivity ='),
    );
    expect(beginBlock).toContain('projectWorkoutActiveActivityState');
    expect(beginBlock).toContain('void restLiveActivity.start(activityState)');
    expect(appShell).toContain('beginPersistedWorkoutSession(started, sessionIndex)');
    expect(appShell).toContain("set.status === 'PENDING'");
  });

  it('updates only after +seconds returns a new absolute endsAt', () => {
    const updateBlock = context.slice(
      context.indexOf('const addSeconds ='),
      context.indexOf('const reconcileExpiration ='),
    );
    expect(updateBlock).toContain('const rest = addRestSeconds(current.rest, seconds)');
    expect(updateBlock).toContain('const activityState = { ...currentActivityState.state, endsAt: rest.endsAt }');
    expect(updateBlock).toContain('void restLiveActivity.update(activityState)');
    expect(updateBlock).not.toContain('alert: true');
  });

  it('publishes a next action only after the domain claims expiry or cancellation', () => {
    const cancelBlock = context.slice(
      context.indexOf('const cancelRest ='),
      context.indexOf('const consumeExpiration ='),
    );
    const consumeBlock = context.slice(
      context.indexOf('const consumeExpiration ='),
      context.indexOf('const publishNextAction ='),
    );
    expect(cancelBlock).not.toContain('restLiveActivity.update');
    expect(consumeBlock).not.toContain('restLiveActivity.update');
    const expirationTransition = workout.slice(
      workout.indexOf("if (restStatus !== 'expired'"),
      workout.indexOf('const completeSet ='),
    );
    expect(expirationTransition.indexOf('consumeExpiration(rest.restId)')).toBeLessThan(
      expirationTransition.indexOf('consumedRestIdRef.current = rest.restId;'),
    );
    expect(expirationTransition).toContain('void advanceAfterRest();');
    const skipTransition = workout.slice(
      workout.indexOf('const skipRest ='),
      workout.indexOf('const skipExercise ='),
    );
    expect(skipTransition.indexOf('cancelRest(rest.restId)')).toBeLessThan(
      skipTransition.indexOf('consumedRestIdRef.current = rest.restId;'),
    );
    const advance = workout.slice(workout.indexOf('const advanceAfterRest ='), workout.indexOf('const completeSet ='));
    expect(advance.indexOf('await onSetLogged?.(')).toBeLessThan(advance.indexOf('publishNextAction(consumedRestIdRef.current)'));
  });

  it('alerts only an on-time deadline transition, never +15, skip or foreground reconciliation', () => {
    const publishBlock = context.slice(
      context.indexOf('const publishNextAction ='),
      context.indexOf('// A single absolute deadline'),
    );
    expect(publishBlock).toContain("expirationSourceRef.current === 'deadline'");
    expect(publishBlock).toContain('{ alert: shouldAlert }');
    expect(context).toContain('REST_DEADLINE_ALERT_GRACE_MS');
    expect(context).toContain(": 'delayed'");
    expect(context).toContain("reconcileExpiration(Date.now(), 'foreground')");
    const cancelBlock = context.slice(
      context.indexOf('const cancelRest ='),
      context.indexOf('const consumeExpiration ='),
    );
    expect(cancelBlock).toContain('expirationSourceRef.current = null');
  });

  it('ends a relevant logical surface once when the workout session ends', () => {
    const endBlock = context.slice(
      context.indexOf('const endWorkoutSession ='),
      context.indexOf('const startRest ='),
    );
    expect(endBlock).toContain('if (restActivitySessionStartedRef.current)');
    expect(endBlock).toContain("void restLiveActivity.end('workout_ended')");
    expect(endBlock).toContain('restActivitySessionStartedRef.current = false');
  });

  it('keeps completed cardio visible until the final workout CTA', () => {
    const completionBlock = appShell.slice(
      appShell.indexOf('const runWorkoutCompletion ='),
      appShell.indexOf('const retryWorkoutCompletion ='),
    );
    const finalCtaBlock = appShell.slice(
      appShell.indexOf('const finishWorkoutSession ='),
      appShell.indexOf('const discardWorkoutSession ='),
    );
    expect(completionBlock).toContain(
      "if (!hasCardioFinisher || mode === 'EARLY') endWorkoutSession()",
    );
    expect(completionBlock).not.toContain('if (hasCardioFinisher) endWorkoutSession()');
    expect(finalCtaBlock).toContain('endWorkoutSession()');
  });

  it('cleans storage and native orphans together on cold start', () => {
    expect(context).toContain("from '../services/restSessionCleanup'");
    expect(context).toContain('void cleanupRestSessionArtifacts()');
    expect(facade).toContain('function cleanup(): Promise<void>');
    expect(bridge).toContain('cleanup?(): void | Promise<void>');
  });

  it('never calls the facade from the one-second visual ticker', () => {
    const ticker = workout.slice(
      workout.indexOf('const tick = () => setRestNow(Date.now())'),
      workout.indexOf('const ovr ='),
    );
    expect(ticker).not.toContain('restLiveActivity');
    expect(ticker).not.toContain('.update(');
  });
});

describe('workout-active Live Activity re-sync (skip/occupied requeue)', () => {
  it('exposes syncWorkoutActivity and withholds it while a rest is running', () => {
    const syncBlock = context.slice(
      context.indexOf('const syncWorkoutActivity ='),
      context.indexOf('const endWorkoutSession ='),
    );
    expect(syncBlock).toContain("timerStateRef.current.status !== 'idle'");
    expect(syncBlock).toContain('projectWorkoutActiveActivityState');
    expect(syncBlock).toContain('void restLiveActivity.update(activityState)');
    // Re-syncing must never fabricate a second activity — only startRest and
    // beginWorkoutSession are allowed to call `.start`.
    expect(syncBlock).not.toContain('restLiveActivity.start');
  });

  it('skipExercise carries no Live Activity logic of its own — it only reorders the queue', () => {
    const skipExerciseBlock = workout.slice(
      workout.indexOf('const skipExercise ='),
      workout.indexOf('const jumpTo ='),
    );
    expect(skipExerciseBlock).toContain('setOrder((o) => [...o.slice(1), o[0]])');
    expect(skipExerciseBlock).not.toContain('restLiveActivity');
    expect(skipExerciseBlock).not.toContain('syncWorkoutActivity');
  });

  it('re-syncs from the same authoritative order/progress queue that renders the screen', () => {
    const queueBlock = workout.slice(
      workout.indexOf('const workoutActivityQueue ='),
      workout.indexOf('const workoutActivitySyncedOnceRef ='),
    );
    expect(queueBlock).toContain('order.map((i) =>');
    expect(queueBlock).toContain('settledSets: Math.min(progress[i] || 0, resolved.sets.length)');

    const effectBlock = workout.slice(
      workout.indexOf('const workoutActivitySyncedOnceRef ='),
      workout.indexOf('const lastWeight ='),
    );
    // Skips the first (mount) run — beginWorkoutSession already published
    // that exact state — then fires on every later order/progress change,
    // i.e. every skip and every settled set, regardless of cause.
    expect(effectBlock).toContain('workoutActivitySyncedOnceRef.current = true');
    expect(effectBlock).toContain('syncWorkoutActivity({');
    expect(effectBlock).toContain('exercises: workoutActivityQueue');
    expect(effectBlock).toContain('[workoutActivityQueue, workoutSessionId, workoutStartedAtMs]');
  });
});
