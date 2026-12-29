import { describe, expect, it } from 'vitest';
import { createSingleFlight } from '../../lib/singleFlight';
import { createIdentityOperationCoordinator } from '../../lib/identityOperationCoordinator';
import { bumpAuthEpoch, isCurrentAuthEpoch } from '../../lib/authAttemptEpoch';

/**
 * Exercises the REAL coordination primitives `AuthContext.tsx` wires
 * together for logout vs. identity-establishing operations (P1-1) and the
 * post-credential-exchange supersede check (P1-2) — the same pieces
 * `authProvisioningRace.test.ts` already uses this pattern for (no React
 * renderer in this project; see that file's own doc comment). This is NOT
 * a structural/string-matching test — every assertion here depends on the
 * real `createSingleFlight`, `createIdentityOperationCoordinator`, and
 * `authAttemptEpoch` modules actually enforcing the ordering and discarding
 * superseded results.
 */
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

function makeHarness() {
  const logoutFlight = createSingleFlight<void>();
  const identityCoordinator = createIdentityOperationCoordinator(() => logoutFlight.current());
  let user: { uid: string } | null = null;
  const events: string[] = [];

  function logout(onSignedOut: () => Promise<void>) {
    return logoutFlight.run(async () => {
      bumpAuthEpoch();
      events.push('logout:start');
      user = null;
      await onSignedOut();
      events.push('logout:end');
    });
  }

  function signInWithProvider(uid: string, exchange: () => Promise<void>) {
    return identityCoordinator.run('signInWithProvider', async () => {
      const myEpoch = bumpAuthEpoch();
      events.push('signIn:start');
      await exchange(); // mirrors the real Firebase credential exchange
      if (!isCurrentAuthEpoch(myEpoch)) {
        events.push('signIn:superseded');
        return; // mirrors rollbackUnprovisionedIdentity — never sets `user`
      }
      user = { uid };
      events.push('signIn:applied');
    });
  }

  function signUp(uid: string) {
    return identityCoordinator.run('signUp', async () => {
      bumpAuthEpoch();
      events.push('signUp:start');
      user = { uid };
    });
  }

  return { logout, signInWithProvider, signUp, events, getUser: () => user, identityCoordinator, logoutFlight };
}

describe('AuthContext identity coordination (P1-1 / P1-2 real-module race coverage)', () => {
  it('a sign-in requested while logout is still pending WAITS for logout, then actually runs its own body (never inherits logout\'s result)', async () => {
    const h = makeHarness();
    const signOutGate = deferred<void>();

    const logoutPromise = h.logout(() => signOutGate.promise);
    const signInPromise = h.signInWithProvider('new-user', async () => undefined);

    await Promise.resolve();
    await Promise.resolve();
    // The sign-in must not have run yet — logout owns the coordinator's
    // logout-wait gate.
    expect(h.events).toEqual(['logout:start']);
    expect(h.getUser()).toBeNull();

    signOutGate.resolve();
    await logoutPromise;
    await signInPromise;

    expect(h.events).toEqual(['logout:start', 'logout:end', 'signIn:start', 'signIn:applied']);
    expect(h.getUser()).toEqual({ uid: 'new-user' });
  });

  it('logout keeps working even while a sign-in is already in flight, and the sign-in detects it was superseded once the exchange finishes', async () => {
    const h = makeHarness();
    const exchangeGate = deferred<void>();

    const signInPromise = h.signInWithProvider('about-to-be-superseded', () => exchangeGate.promise);
    await Promise.resolve();
    expect(h.events).toEqual(['signIn:start']);

    // Logout does NOT wait for the sign-in — it proceeds immediately.
    const logoutPromise = h.logout(async () => undefined);
    await logoutPromise;
    expect(h.events).toEqual(['signIn:start', 'logout:start', 'logout:end']);

    // The credential exchange NOW resolves — too late, the epoch moved on.
    exchangeGate.resolve();
    await signInPromise;

    expect(h.events).toEqual([
      'signIn:start', 'logout:start', 'logout:end', 'signIn:superseded',
    ]);
    // Never resurrected — the explicit logout wins.
    expect(h.getUser()).toBeNull();
  });

  it('two different kinds (signUp vs signIn) never share a result, even when requested back to back', async () => {
    const h = makeHarness();
    const signUpGate = deferred<void>();

    const slowSignUp = h.identityCoordinator.run('signUp', async () => {
      bumpAuthEpoch();
      h.events.push('signUp:start');
      await signUpGate.promise;
      h.events.push('signUp:end');
      return 'signup-result';
    });
    const signInPromise = h.identityCoordinator.run('signInWithProvider', async () => {
      bumpAuthEpoch();
      h.events.push('signIn:start');
      return 'signin-result';
    });

    await Promise.resolve();
    expect(h.events).toEqual(['signUp:start']);

    signUpGate.resolve();
    const [signUpResult, signInResult] = await Promise.all([slowSignUp, signInPromise]);

    expect(signUpResult).toBe('signup-result');
    expect(signInResult).toBe('signin-result'); // never inherited signUp's own result
    expect(h.events).toEqual(['signUp:start', 'signUp:end', 'signIn:start']);
  });
});
