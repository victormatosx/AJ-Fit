/**
 * Monotonic token invalidating in-flight auth reconciliation across modules
 * (`socialAuth.ts`, `auth.ts`, `AuthContext.tsx`).
 *
 * Root cause this exists to close (docs/audits/google-auth-registration-
 * connectivity-audit.md P1-2): a credential exchange can succeed on
 * Firebase's own servers after the local promise that started it has
 * already been abandoned (timed out, or the caller moved on — a new
 * attempt, an explicit logout). When that confirmation arrives late, it
 * must never apply itself to a session the app has already decided is no
 * longer the current one.
 *
 * Every identity-mutating entry point (sign up, sign in, social sign-in,
 * linking, logout) calls `bumpAuthEpoch()` as its very first synchronous
 * statement, before any `await`. Any pending reconciliation that captured
 * an earlier epoch compares it against `currentAuthEpoch()` before applying
 * a late result — a mismatch means a newer attempt or an explicit logout
 * has already happened, and the late result is discarded rather than
 * resurrecting a superseded identity.
 */

let epoch = 0;

export function currentAuthEpoch(): number {
  return epoch;
}

/**
 * Bump and return the new epoch. Call synchronously at the start of any
 * operation that starts or ends an identity (sign up, sign in, social
 * sign-in, linking, logout) — before the first `await` — so no reconciler
 * captured an epoch from before this call believes it is still current.
 */
export function bumpAuthEpoch(): number {
  epoch += 1;
  return epoch;
}

export function isCurrentAuthEpoch(capturedEpoch: number): boolean {
  return capturedEpoch === epoch;
}
