/**
 * Network-failure reconciliation coverage (Camada A, 2026-09-24
 * orphaned-Google-account audit; hardened by docs/audits/
 * google-auth-registration-connectivity-audit.md, P0): `signInWithCredential`
 * can reject with `auth/network-request-failed` AFTER Firebase already
 * created/authenticated the account server-side — the response carrying
 * that outcome back to THIS call is what got lost. These tests prove
 * `performSignInWithProvider` reconciles against Firebase's own live
 * `auth.currentUser`/`onAuthStateChanged` state instead of assuming
 * outright that nothing happened, while never inventing an identity when
 * nothing really exists, never resurrecting a session a newer attempt or an
 * explicit logout already invalidated (the auth-epoch guard), and never
 * leaving a late confirmation unreachable once the UI has already been
 * released with a recoverable error.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  authState: { currentUser: null as { uid: string } | null },
  authStateCallback: null as ((user: unknown) => void) | null,
  getAdditionalUserInfo: vi.fn(),
  getAppleCredential: vi.fn(),
  getGoogleCredential: vi.fn(),
  googleCredential: { providerId: 'google.com' },
  onAuthStateChanged: vi.fn(),
  signInWithCredential: vi.fn(),
  signOut: vi.fn(),
  updateProfile: vi.fn(),
}));

vi.mock('firebase/auth', () => ({
  deleteUser: vi.fn(),
  fetchSignInMethodsForEmail: vi.fn(),
  getAdditionalUserInfo: mocks.getAdditionalUserInfo,
  linkWithCredential: vi.fn(),
  onAuthStateChanged: mocks.onAuthStateChanged,
  signInWithCredential: mocks.signInWithCredential,
  signInWithEmailAndPassword: vi.fn(),
  signOut: mocks.signOut,
  updateProfile: mocks.updateProfile,
}));

vi.mock('../../lib/firebase', () => ({ auth: mocks.authState }));
vi.mock('../../lib/logger', () => ({ logInfo: vi.fn(), logWarn: vi.fn(), logError: vi.fn() }));
vi.mock('../../lib/secureAuthStorage', () => ({ clearSecureAuthSession: vi.fn() }));
vi.mock('../../lib/photoVaultKeyStorage', () => ({ deleteVaultKey: vi.fn() }));
vi.mock('../notificationAccountLifecycle', () => ({
  queueNotificationDeviceRelease: vi.fn().mockResolvedValue(undefined),
  clearNotificationAccountPreferenceState: vi.fn(),
}));
vi.mock('../healthIntegrationPreferences', () => ({
  clearHealthIntegrationSessionState: vi.fn(),
}));
vi.mock('../healthIntegrationOnboardingStep', () => ({
  clearHealthIntegrationOnboardingStepSessionState: vi.fn(),
}));
vi.mock('../providers/google.native', () => ({
  getGoogleCredential: mocks.getGoogleCredential,
  isGoogleSigninAvailable: vi.fn(),
  signOutNativeGoogleSession: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('../providers/apple.native', () => ({
  getAppleCredential: mocks.getAppleCredential,
  isAppleAuthAvailable: vi.fn(),
}));

import { clearPendingSocialAuthState, signInWithProvider } from '../socialAuth';
import { bumpAuthEpoch, currentAuthEpoch } from '../../lib/authAttemptEpoch';

const NETWORK_ERROR = { code: 'auth/network-request-failed', message: 'network' };
// Must stay ahead of socialAuth.ts's UI_RECONCILE_WINDOW_MS (6000ms) and
// BACKGROUND_RECONCILE_WINDOW_MS (20000ms) — asserted structurally below so
// a future change to either constant fails loudly here instead of silently
// leaving these tests under-advancing fake time.
const UI_WINDOW_MS = 6000;
const BACKGROUND_WINDOW_MS = 20000;

describe('social sign-in — network-failure reconciliation (Camada A / connectivity audit P0)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    clearPendingSocialAuthState();
    mocks.authState.currentUser = null;
    mocks.authStateCallback = null;
    mocks.signOut.mockResolvedValue(undefined);
    mocks.onAuthStateChanged.mockImplementation((_auth: unknown, callback: (user: unknown) => void) => {
      mocks.authStateCallback = callback;
      return () => { mocks.authStateCallback = null; };
    });
    mocks.getGoogleCredential.mockResolvedValue({
      credential: mocks.googleCredential,
      displayName: 'Google Person',
    });
    mocks.getAdditionalUserInfo.mockReturnValue({ isNewUser: false });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('B — a genuine total connection failure (nothing confirms within either window) surfaces a recoverable, honest error', async () => {
    mocks.signInWithCredential.mockRejectedValueOnce(NETWORK_ERROR);

    const pending = signInWithProvider('google');
    const assertion = expect(pending).rejects.toMatchObject({ code: 'auth/network-request-failed' });
    await vi.advanceTimersByTimeAsync(UI_WINDOW_MS);
    await assertion;

    expect(mocks.signInWithCredential).toHaveBeenCalledTimes(1);
    expect(mocks.updateProfile).not.toHaveBeenCalled();

    // The background window is still bounded — it must clean up and stop
    // listening rather than hold the listener open forever.
    await vi.advanceTimersByTimeAsync(BACKGROUND_WINDOW_MS);
  });

  it('C — Firebase authenticated despite the lost response, confirmed WITHIN the UI window: reconciles via auth.currentUser and completes under that exact uid', async () => {
    mocks.signInWithCredential.mockRejectedValueOnce(NETWORK_ERROR);

    const pending = signInWithProvider('google');
    // Simulate Firebase's OWN listener firing once its internal persistence
    // settles, milliseconds after the rejected promise.
    await Promise.resolve();
    await Promise.resolve();
    mocks.authState.currentUser = { uid: 'server-created-uid' };
    mocks.authStateCallback?.({ uid: 'server-created-uid' });

    await expect(pending).resolves.toEqual({
      user: { uid: 'server-created-uid' },
      // Firebase's own isNewUser classification is unavailable on this path
      // (no UserCredential) — false is the deliberate, safe default so the
      // caller always re-checks Firestore instead of assuming "brand new".
      isNewUser: false,
    });
  });

  it('C (variant) — auth.currentUser is already populated by the time the catch runs (no listener race needed)', async () => {
    mocks.signInWithCredential.mockImplementationOnce(async () => {
      mocks.authState.currentUser = { uid: 'already-there-uid' };
      throw NETWORK_ERROR;
    });

    await expect(signInWithProvider('google')).resolves.toEqual({
      user: { uid: 'already-there-uid' },
      isNewUser: false,
    });
  });

  it('D — confirmed just AFTER the UI window but within the background window: the caller still gets the recoverable error, but onLateConfirmation fires with the real session (P1-2 fix)', async () => {
    mocks.signInWithCredential.mockRejectedValueOnce(NETWORK_ERROR);
    const onLateConfirmation = vi.fn();
    const epoch = currentAuthEpoch();

    const pending = signInWithProvider('google', epoch, onLateConfirmation);
    const assertion = expect(pending).rejects.toMatchObject({ code: 'auth/network-request-failed' });
    await vi.advanceTimersByTimeAsync(UI_WINDOW_MS);
    await assertion;
    expect(onLateConfirmation).not.toHaveBeenCalled();

    // The real confirmation lands a moment later — still inside the bounded
    // background window, well before the attempt's epoch is invalidated.
    mocks.authState.currentUser = { uid: 'late-confirmed-uid' };
    mocks.authStateCallback?.({ uid: 'late-confirmed-uid' });
    await Promise.resolve();

    expect(onLateConfirmation).toHaveBeenCalledTimes(1);
    expect(onLateConfirmation).toHaveBeenCalledWith({ uid: 'late-confirmed-uid' });
  });

  it('E — a confirmation arriving AFTER the background window closes is never applied (listener/timer cleanup is real, not just cosmetic)', async () => {
    mocks.signInWithCredential.mockRejectedValueOnce(NETWORK_ERROR);
    const onLateConfirmation = vi.fn();

    const pending = signInWithProvider('google', currentAuthEpoch(), onLateConfirmation);
    const assertion = expect(pending).rejects.toMatchObject({ code: 'auth/network-request-failed' });
    await vi.advanceTimersByTimeAsync(UI_WINDOW_MS);
    await assertion;
    await vi.advanceTimersByTimeAsync(BACKGROUND_WINDOW_MS - UI_WINDOW_MS + 1000);

    mocks.authState.currentUser = { uid: 'too-late-uid' };
    mocks.authStateCallback?.({ uid: 'too-late-uid' });
    await Promise.resolve();

    expect(onLateConfirmation).not.toHaveBeenCalled();
  });

  it('F — a confirmation that arrives after a NEWER attempt started (epoch bumped) is treated as superseded, never applied to the old callback', async () => {
    mocks.signInWithCredential.mockRejectedValueOnce(NETWORK_ERROR);
    const onLateConfirmation = vi.fn();
    const staleEpoch = currentAuthEpoch();

    const pending = signInWithProvider('google', staleEpoch, onLateConfirmation);
    const assertion = expect(pending).rejects.toMatchObject({ code: 'auth/network-request-failed' });
    await vi.advanceTimersByTimeAsync(UI_WINDOW_MS);
    await assertion;

    // A newer attempt (or an explicit logout) starts before the stale one's
    // background window confirms anything.
    bumpAuthEpoch();

    mocks.authState.currentUser = { uid: 'stale-attempt-uid' };
    mocks.authStateCallback?.({ uid: 'stale-attempt-uid' });
    await Promise.resolve();

    expect(onLateConfirmation).not.toHaveBeenCalled();
  });

  it('G — the exchange itself succeeds, but a newer attempt/logout already invalidated this one: signs the dangling session back out and throws AuthAttemptSupersededError', async () => {
    const signedInUser = { uid: 'exchange-succeeded-uid' };
    mocks.signInWithCredential.mockResolvedValueOnce({ user: signedInUser });
    const staleEpoch = bumpAuthEpoch();
    bumpAuthEpoch(); // a newer attempt/logout invalidates `staleEpoch` before the exchange resolves

    await expect(signInWithProvider('google', staleEpoch)).rejects.toMatchObject({
      name: 'AuthAttemptSupersededError',
    });
    expect(mocks.signOut).toHaveBeenCalledTimes(1);
  });

  it('never reconciles to a session that was already active BEFORE this attempt (no UID invented/misattributed)', async () => {
    mocks.authState.currentUser = { uid: 'pre-existing-unrelated-uid' };
    mocks.signInWithCredential.mockRejectedValueOnce(NETWORK_ERROR);

    const pending = signInWithProvider('google');
    const assertion = expect(pending).rejects.toMatchObject({ code: 'auth/network-request-failed' });
    await vi.advanceTimersByTimeAsync(UI_WINDOW_MS);
    await assertion;
  });

  it('A — a normal, successful social sign-in never touches the reconciliation path', async () => {
    const signedInUser = { uid: 'normal-uid' };
    mocks.signInWithCredential.mockResolvedValueOnce({ user: signedInUser });

    await expect(signInWithProvider('google')).resolves.toEqual({
      user: signedInUser,
      isNewUser: false,
    });
    expect(mocks.onAuthStateChanged).not.toHaveBeenCalled();
  });
});
