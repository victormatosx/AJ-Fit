import { createSingleFlight, type SingleFlight } from './singleFlight';

/**
 * Coordinates the identity-ESTABLISHING operations (everything except
 * logout) so that:
 *
 * 1. Two calls of the SAME kind (e.g. two Google sign-in taps) still
 *    coalesce into one in-flight promise — this is the one case where
 *    sharing a result is correct, because both callers are asking for the
 *    exact same outcome.
 * 2. Two calls of DIFFERENT kinds (e.g. `logout` and `signInWithProvider`,
 *    or `signUp` and `signIn`) never share a result. A different kind
 *    waits for whatever is currently running to settle, then runs its own
 *    operation independently — it is never resolved by someone else's
 *    outcome.
 *
 * Root cause this replaces (docs/audits/google-auth-registration-
 * connectivity-audit.md P1-1): `AuthContext.tsx` used to run `signUp`,
 * `signIn`, `signInWithProvider`, both linking operations, AND `logout`
 * through one shared `createSingleFlight` instance. Because that primitive
 * only knows "is something running", not "what", a `signInWithProvider`
 * call that arrived while a `logout` was still pending silently inherited
 * `logout`'s own resolved promise — it never actually ran, and the caller
 * saw a silent no-op success instead of a sign-in.
 *
 * `logout` intentionally does NOT go through this coordinator — see
 * `AuthContext.tsx`'s `logoutFlight`. Logout must keep working even while
 * an identity-establishing operation is in flight; this coordinator instead
 * exposes `waitForLogout` so identity-establishing operations wait for a
 * logout that is ALREADY pending before starting their own.
 */

export type IdentityOperationKind =
  | 'signUp'
  | 'signIn'
  | 'signInWithProvider'
  | 'linkWithPassword'
  | 'linkWithProvider';

export type IdentityOperationCoordinator = {
  run<T>(kind: IdentityOperationKind, operation: () => Promise<T>): Promise<T>;
  isRunning(): boolean;
  runningKind(): IdentityOperationKind | null;
};

export function createIdentityOperationCoordinator(
  /** Peeks at a pending logout without joining it — see `SingleFlight.current()`. */
  waitForLogout: () => Promise<unknown> | null,
): IdentityOperationCoordinator {
  let current: { kind: IdentityOperationKind; flight: SingleFlight<unknown> } | null = null;

  async function run<T>(kind: IdentityOperationKind, operation: () => Promise<T>): Promise<T> {
    // A logout already in flight is never joined or raced — this operation
    // simply waits for it to reach a safe, settled state first.
    const pendingLogout = waitForLogout();
    if (pendingLogout) await pendingLogout.catch(() => undefined);

    if (current && current.kind === kind) {
      // Same kind: a true duplicate request for the exact same outcome.
      return current.flight.run(operation) as Promise<T>;
    }

    if (current) {
      // Different kind: wait for it to settle, but never adopt its result.
      await current.flight.current()?.catch(() => undefined);
    }

    const flight = createSingleFlight<T>();
    current = { kind, flight: flight as SingleFlight<unknown> };
    try {
      return await flight.run(operation);
    } finally {
      if (current && current.flight === (flight as SingleFlight<unknown>)) current = null;
    }
  }

  return {
    run,
    isRunning() {
      return current !== null;
    },
    runningKind() {
      return current?.kind ?? null;
    },
  };
}
