import { describe, expect, it, vi } from 'vitest';
import { createIdentityOperationCoordinator } from '../identityOperationCoordinator';
import { createSingleFlight } from '../singleFlight';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}

describe('identityOperationCoordinator (P1-1 fix)', () => {
  it('coalesces two calls of the SAME kind into one execution, sharing the result', async () => {
    const coordinator = createIdentityOperationCoordinator(() => null);
    const operation = vi.fn(async () => 'result');

    const [a, b] = await Promise.all([
      coordinator.run('signIn', operation),
      coordinator.run('signIn', operation),
    ]);

    expect(operation).toHaveBeenCalledTimes(1);
    expect(a).toBe('result');
    expect(b).toBe('result');
  });

  it('NEVER lets a different kind inherit the running kind\'s result — the root cause this replaces', async () => {
    const coordinator = createIdentityOperationCoordinator(() => null);
    const logout = deferred<void>();
    const signUp = vi.fn(async () => 'signed-up');

    const logoutPromise = coordinator.run('signIn', () => logout.promise);
    // A DIFFERENT kind requested while `signIn` is still pending.
    const signUpPromise = coordinator.run('signUp', signUp);

    expect(coordinator.isRunning()).toBe(true);
    logout.resolve();
    await logoutPromise;

    // `signUp` must actually run and return its OWN result — never the
    // logout-shaped `signIn` operation's resolved value.
    await expect(signUpPromise).resolves.toBe('signed-up');
    expect(signUp).toHaveBeenCalledTimes(1);
  });

  it('serializes different kinds — the second never starts until the first settles', async () => {
    const coordinator = createIdentityOperationCoordinator(() => null);
    const first = deferred<void>();
    const order: string[] = [];

    const firstPromise = coordinator.run('signUp', async () => {
      order.push('signUp-start');
      await first.promise;
      order.push('signUp-end');
    });
    const secondPromise = coordinator.run('signInWithProvider', async () => {
      order.push('signInWithProvider-start');
    });

    await Promise.resolve();
    expect(order).toEqual(['signUp-start']);

    first.resolve();
    await Promise.all([firstPromise, secondPromise]);
    expect(order).toEqual(['signUp-start', 'signUp-end', 'signInWithProvider-start']);
  });

  it('releases after an error so a different kind can run next, without inheriting the failure', async () => {
    const coordinator = createIdentityOperationCoordinator(() => null);
    const failure = new Error('signup failed');

    await expect(coordinator.run('signUp', async () => { throw failure; })).rejects.toBe(failure);
    await expect(coordinator.run('signIn', async () => 'ok')).resolves.toBe('ok');
    expect(coordinator.isRunning()).toBe(false);
  });

  it('waits for a pending logout before starting, but never adopts logout\'s own result (the P1-1 scenario end to end)', async () => {
    const logoutFlight = createSingleFlight<void>();
    const coordinator = createIdentityOperationCoordinator(() => logoutFlight.current());
    const logoutGate = deferred<void>();
    const order: string[] = [];

    const logoutPromise = logoutFlight.run(async () => {
      order.push('logout-start');
      await logoutGate.promise;
      order.push('logout-end');
    });

    const signInPromise = coordinator.run('signInWithProvider', async () => {
      order.push('signIn-start');
      return 'real-sign-in-result';
    });

    await Promise.resolve();
    await Promise.resolve();
    // The sign-in must not have started yet — logout is still pending.
    expect(order).toEqual(['logout-start']);

    logoutGate.resolve();
    await logoutPromise;
    await expect(signInPromise).resolves.toBe('real-sign-in-result');
    expect(order).toEqual(['logout-start', 'logout-end', 'signIn-start']);
  });

  it('runningKind reports which kind currently owns the coordinator', async () => {
    const coordinator = createIdentityOperationCoordinator(() => null);
    const gate = deferred<void>();
    expect(coordinator.runningKind()).toBeNull();

    const pending = coordinator.run('linkWithPassword', () => gate.promise);
    expect(coordinator.runningKind()).toBe('linkWithPassword');

    gate.resolve();
    await pending;
    expect(coordinator.runningKind()).toBeNull();
  });
});
