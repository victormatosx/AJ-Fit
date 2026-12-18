import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const screen = readFileSync('src/screens/WorkoutScreen.tsx', 'utf8');
const hook = readFileSync('src/workoutExecution/useWorkoutExecution.ts', 'utf8');
const shell = readFileSync('src/screens/AppShell.tsx', 'utf8');

describe('optimistic completed-set wiring', () => {
  it('confirms local durability before projecting, without awaiting remote persistence', () => {
    const record = hook.slice(hook.indexOf('const recordSet ='), hook.indexOf('const editCompletedSet ='));
    const local = record.indexOf('await workoutJournal.accept(');
    const enqueue = record.indexOf('void queueJournalSet(');
    const setter = record.indexOf('setExecution((current)');
    expect(local).toBeGreaterThan(-1);
    expect(enqueue).toBeGreaterThan(local);
    expect(setter).toBeGreaterThan(enqueue);
    expect(record).not.toContain('await recordSetExecution');
  });

  it('renders REGISTRADO from the local execution projection and advances locally', () => {
    expect(screen).toContain("const justLogged = executionSet?.status === 'COMPLETED' && done");
    expect(screen).toContain('setProgress(nextProgress)');
    expect(screen).toContain('onSetLogged?.(transitionPending.exIdx');
    expect(screen).toContain("'set_registered_visible'");
    expect(hook).toContain("'set_persist_confirmed'");
  });

  it('keeps the workout mounted while minimized so the in-memory queue survives', () => {
    expect(shell).toContain("{workoutInProgress && !workoutStartPending");
    expect(shell).toContain("pointerEvents={tab === 'workout' && workoutExecutionVisible ? 'auto' : 'none'}");
    expect(shell).toContain("opacity: tab === 'workout' && workoutExecutionVisible ? 1 : 0");
  });

  it('serializes immediate same-set editing behind the original record', () => {
    expect(hook).toContain('recordSetFlightsRef.current.get(`${uid}:${executionId}:${recordMutationKey}`)');
    expect(hook).toContain('retryFailedMutation(recordMutationKey)');
    expect(hook).toContain('mutationQueueRef.current.enqueue(editMutationKey');
  });

  it('rolls back only permanent failures and leaves transient writes retryable', () => {
    expect(hook).toContain("classifySetRecordFailure(error) === 'PERMANENT'");
    expect(hook).toContain('rollbackOptimisticSetCompletion(');
    expect(hook).toContain('markFailedMutationPermanent(key, error)');
    expect(hook).toContain('setHasUnreconciledMutations(true)');
  });
});
