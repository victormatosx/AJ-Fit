import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const authContext = readFileSync(
  new URL('../../state/AuthContext.tsx', import.meta.url),
  'utf8',
);
const authScreen = readFileSync(
  new URL('../../screens/AuthScreen.tsx', import.meta.url),
  'utf8',
);

describe('AuthContext concurrency wiring', () => {
  it('guards every identity-ESTABLISHING workflow through the coordinator, by kind — never through logout\'s own flight (P1-1 fix)', () => {
    expect(authContext.match(/identityCoordinator\.run\(/g)).toHaveLength(5);
    expect(authContext).toMatch(
      /signUp: \(email, password, name, answers, legalAccepted, prepared\) =>\s+identityCoordinator\.run\('signUp',/,
    );
    expect(authContext).toContain(
      "signIn: (email, password) => identityCoordinator.run('signIn',",
    );
    expect(authContext).toMatch(
      /signInWithProvider: \(provider, answers, name, legalAccepted, prepared\) =>\s+identityCoordinator\.run\('signInWithProvider',/,
    );
    expect(authContext).toMatch(
      /completeLinkingWithPassword: \(email, password, answers, name, legalAccepted\) =>\s+identityCoordinator\.run\('linkWithPassword',/,
    );
    expect(authContext).toMatch(
      /completeLinkingWithProvider: \(provider, answers, name, legalAccepted\) =>\s+identityCoordinator\.run\('linkWithProvider',/,
    );
    // logout must NEVER go through the same coordinator as the operations
    // above — that sharing is exactly the P1-1 bug (a pending logout's
    // resolved promise silently answering a concurrent sign-in attempt).
    const logoutStart = authContext.lastIndexOf("logout: () =>");
    const logout = authContext.slice(
      logoutStart,
      authContext.indexOf('refreshProfile:', logoutStart),
    );
    expect(logout).toContain('logoutFlight.run(async () =>');
    expect(logout).not.toContain('identityCoordinator');
    expect(logout.indexOf('await cleanupRestSessionArtifacts()')).toBeLessThan(
      logout.indexOf('await signOutUser()'),
    );
  });

  it('bumps the shared auth epoch synchronously at the start of every identity-mutating operation (P1-2 guard)', () => {
    for (const kind of ['signUp', 'signIn', 'signInWithProvider', 'linkWithPassword', 'linkWithProvider']) {
      const start = authContext.indexOf(`identityCoordinator.run('${kind}',`);
      expect(start).toBeGreaterThan(-1);
      const body = authContext.slice(start, start + 400);
      if (kind === 'linkWithPassword' || kind === 'linkWithProvider') continue; // linking threads the epoch into the service call directly, asserted below
      expect(body).toContain('bumpAuthEpoch()');
    }
    // Linking still captures and threads an epoch, even though the bump
    // line itself is identical in shape to the others.
    expect(authContext).toMatch(/completeLinkingWithPassword:[\s\S]{0,200}bumpAuthEpoch\(\)/);
    expect(authContext).toMatch(/completeLinkingWithProvider:[\s\S]{0,200}bumpAuthEpoch\(\)/);
  });

  it('keeps reset independent of both the coordinator and the logout flight', () => {
    expect(authContext).toContain(
      'reset: (email) => resetOperationFlight.run(() => resetPassword(email))',
    );
  });

  it("skips the auth-state listener's own load while an identity-establishing operation owns this uid (Phase 1, Part A — signup flicker fix)", () => {
    const listenerBody = authContext.slice(
      authContext.indexOf('subscribeToAuthState(async (nextUser)'),
      authContext.indexOf('return unsubscribe;'),
    );
    const guardIndex = listenerBody.indexOf('identityCoordinator.isRunning()');
    const loadCallIndex = listenerBody.indexOf('loadUserState(nextUser.uid)');
    expect(guardIndex).toBeGreaterThan(-1);
    expect(loadCallIndex).toBeGreaterThan(-1);
    // The guard must be checked BEFORE the listener's own load, not after.
    expect(guardIndex).toBeLessThan(loadCallIndex);
  });

  it('also closes the pre-render gap synchronously across AuthScreen handlers', () => {
    expect(authScreen).toContain('const operationLock = useRef(false)');
    expect(authScreen.match(/operationLock\.current = true/g)).toHaveLength(4);
    expect(authScreen.match(/operationLock\.current = false/g)).toHaveLength(4);
    expect(authScreen.match(/operationLock\.current \|\| busy/g)).toHaveLength(4);
  });

  // Phase 3.1: a delayed Firestore response for a UID that already logged
  // out must never reach committed state, the presentation cache state, or
  // disk. That guard lives here (generation counter), not in
  // profilePresentationCache.ts — see profilePresentationCache.test.ts for
  // what the primitive itself guarantees (disk-level UID isolation).
  it('discards a superseded generation before it can commit state or write the presentation cache', () => {
    const start = authContext.indexOf('const loadUserState = useCallback');
    const end = authContext.indexOf('\n  }, []);', start);
    const loadUserState = authContext.slice(start, end);

    const supersededCheckIndex = loadUserState.indexOf('if (superseded) {');
    const dispatchSucceededIndex = loadUserState.indexOf("type: 'load-succeeded'");
    const setCachedPresentationIndex = loadUserState.indexOf('setCachedPresentation({');
    const writeCacheIndex = loadUserState.indexOf('writeProfilePresentationCache(uid, nextProfile');

    expect(supersededCheckIndex).toBeGreaterThan(-1);
    expect(dispatchSucceededIndex).toBeGreaterThan(-1);
    expect(setCachedPresentationIndex).toBeGreaterThan(-1);
    expect(writeCacheIndex).toBeGreaterThan(-1);

    // The superseded check must return before any of these run for a stale
    // generation — otherwise a late response from a logged-out UID could
    // commit its profile/questionnaire or overwrite the cache after another
    // UID has already logged in.
    expect(supersededCheckIndex).toBeLessThan(dispatchSucceededIndex);
    expect(supersededCheckIndex).toBeLessThan(setCachedPresentationIndex);
    expect(supersededCheckIndex).toBeLessThan(writeCacheIndex);
  });

  it('bumps the generation counter AND the shared auth epoch synchronously on logout, before any await can let a stale response through', () => {
    const logoutStart = authContext.lastIndexOf("logout: () =>");
    const logout = authContext.slice(
      logoutStart,
      authContext.indexOf('refreshProfile:', logoutStart),
    );
    const bumpEpochIndex = logout.indexOf('bumpAuthEpoch()');
    const clearUserStateIndex = logout.indexOf('clearUserState()');
    const firstAwaitIndex = logout.indexOf('await ');
    expect(bumpEpochIndex).toBeGreaterThan(-1);
    expect(clearUserStateIndex).toBeGreaterThan(-1);
    expect(firstAwaitIndex).toBeGreaterThan(-1);
    expect(bumpEpochIndex).toBeLessThan(firstAwaitIndex);
    expect(clearUserStateIndex).toBeLessThan(firstAwaitIndex);

    const clearUserStateBody = authContext.slice(
      authContext.indexOf('const clearUserState = useCallback'),
      authContext.indexOf('}, []);', authContext.indexOf('const clearUserState = useCallback')),
    );
    expect(clearUserStateBody).toContain('generationRef.current += 1');
  });

  it('never resurrects a session once superseded, and never rolls back a confirmed provisioning (P1-2 fix)', () => {
    expect(authContext).toContain('provisioningConfirmed = true');
    expect(authContext).toMatch(/if \(!isCurrentAuthEpoch\(myEpoch\)\)[\s\S]{0,200}AuthAttemptSupersededError/);
    expect(authContext).toContain(
      "if (err instanceof RegistrationEligibilityError || !provisioningConfirmed) {",
    );
    expect(authContext).toContain('await rollbackUnprovisionedIdentity(');
    // The old deleteUser-based rollback stays removed — see the function's
    // own doc comment for why it was deliberately not reintroduced here.
    expect(authContext).not.toContain('discardNewSocialIdentity');
  });
});
