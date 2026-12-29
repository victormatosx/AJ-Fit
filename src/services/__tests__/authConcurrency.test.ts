import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  auth: { currentUser: null as { uid: string } | null },
  createUser: vi.fn(),
  resetPassword: vi.fn(),
  signIn: vi.fn(),
  signOut: vi.fn(),
  updateProfile: vi.fn(),
  validatePassword: vi.fn(),
}));

vi.mock('firebase/auth', () => ({
  createUserWithEmailAndPassword: mocks.createUser,
  onAuthStateChanged: vi.fn(),
  sendPasswordResetEmail: mocks.resetPassword,
  signInWithEmailAndPassword: mocks.signIn,
  signOut: mocks.signOut,
  updateProfile: mocks.updateProfile,
  validatePassword: mocks.validatePassword,
}));

vi.mock('../../lib/firebase', () => ({ auth: mocks.auth }));
vi.mock('../../lib/secureAuthStorage', () => ({ clearSecureAuthSession: vi.fn() }));
vi.mock('../../lib/photoVaultKeyStorage', () => ({ deleteVaultKey: vi.fn() }));
vi.mock('../providers/google.native', () => ({
  signOutNativeGoogleSession: vi.fn().mockResolvedValue(undefined),
}));

import { resetPassword, signInWithEmail, signOutUser, signUpWithEmail } from '../auth';
import { bumpAuthEpoch } from '../../lib/authAttemptEpoch';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, reject, resolve };
}

describe('email authentication concurrency', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.updateProfile.mockResolvedValue(undefined);
    mocks.validatePassword.mockResolvedValue({ isValid: true });
  });

  afterEach(() => vi.restoreAllMocks());

  it('coalesces 20 pending logins into one Firebase sign-in', async () => {
    const pending = deferred<{ user: { uid: string } }>();
    mocks.signIn.mockReturnValueOnce(pending.promise);

    const calls = Array.from({ length: 20 }, () =>
      signInWithEmail('person@example.com', 'password'),
    );
    await Promise.resolve();

    expect(mocks.signIn).toHaveBeenCalledTimes(1);
    expect(mocks.auth.currentUser).toBeNull();
    pending.resolve({ user: { uid: 'user-1' } });
    await Promise.all(calls);

    mocks.signIn.mockResolvedValueOnce({ user: { uid: 'user-1' } });
    await signInWithEmail('person@example.com', 'password');
    expect(mocks.signIn).toHaveBeenCalledTimes(2);
  });

  it('coalesces 20 pending signups into one Firebase creation and profile update', async () => {
    const pending = deferred<{ user: { uid: string } }>();
    mocks.createUser.mockReturnValueOnce(pending.promise);

    const calls = Array.from({ length: 20 }, () =>
      signUpWithEmail('person@example.com', 'Valid-Passphrase1', 'Person'),
    );
    await vi.waitFor(() => expect(mocks.createUser).toHaveBeenCalledTimes(1));
    pending.resolve({ user: { uid: 'user-1' } });
    await Promise.all(calls);

    expect(mocks.updateProfile).toHaveBeenCalledTimes(1);
  });

  it('rejects a 7-character signup password before account creation', async () => {
    await expect(
      signUpWithEmail('person@example.com', 'a'.repeat(7), 'Person'),
    ).rejects.toMatchObject({ code: 'passwordTooShort' });
    expect(mocks.createUser).not.toHaveBeenCalled();
  });

  it('rejects an 8-character signup password missing composition rules before account creation', async () => {
    await expect(
      signUpWithEmail('person@example.com', 'a'.repeat(8), 'Person'),
    ).rejects.toMatchObject({ code: 'passwordMissingUppercase' });
    expect(mocks.createUser).not.toHaveBeenCalled();
  });

  it('allows an 8-character signup password meeting every composition rule to reach Firebase', async () => {
    mocks.createUser.mockResolvedValueOnce({ user: { uid: 'user-8' } });

    await expect(
      signUpWithEmail('person@example.com', 'Abcdef1!', 'Person'),
    ).resolves.toMatchObject({ uid: 'user-8' });
    expect(mocks.createUser).toHaveBeenCalledWith(
      expect.anything(),
      'person@example.com',
      'Abcdef1!',
    );
  });

  it('coalesces 20 pending password resets into one Firebase email request', async () => {
    const pending = deferred<void>();
    mocks.resetPassword.mockReturnValueOnce(pending.promise);

    const calls = Array.from({ length: 20 }, () => resetPassword('person@example.com'));
    await Promise.resolve();

    expect(mocks.resetPassword).toHaveBeenCalledTimes(1);
    pending.resolve();
    await Promise.all(calls);

    mocks.resetPassword.mockResolvedValueOnce(undefined);
    await resetPassword('person@example.com');
    expect(mocks.resetPassword).toHaveBeenCalledTimes(2);
  });

  it('keeps an unknown-email reset externally successful for legacy SDK behavior', async () => {
    mocks.resetPassword.mockRejectedValueOnce({ code: 'auth/user-not-found' });

    await expect(resetPassword('absent@example.com')).resolves.toBeUndefined();
    expect(mocks.resetPassword).toHaveBeenCalledTimes(1);
  });

  it.each([
    'auth/invalid-email',
    'auth/network-request-failed',
    'auth/too-many-requests',
  ])('preserves actionable reset failure %s', async (code) => {
    mocks.resetPassword.mockRejectedValueOnce({ code });

    await expect(resetPassword('person@example.com')).rejects.toMatchObject({ code });
  });

  it('keeps signup failure explicit without claiming that an account exists', async () => {
    mocks.createUser.mockRejectedValueOnce({ code: 'auth/email-already-in-use' });

    await expect(
      signUpWithEmail('person@example.com', 'Valid-Passphrase1', 'Person'),
    ).rejects.toMatchObject({
      code: 'auth/email-already-in-use',
      message:
        'Não foi possível criar a conta com este e-mail. Tente entrar ou use outro endereço.',
    });
  });

  it('releases the login flight after an error', async () => {
    mocks.signIn
      .mockRejectedValueOnce({ code: 'auth/invalid-credential' })
      .mockResolvedValueOnce({ user: { uid: 'user-1' } });

    await expect(signInWithEmail('person@example.com', 'bad')).rejects.toMatchObject({
      code: 'auth/invalid-credential',
    });
    await expect(signInWithEmail('person@example.com', 'good')).resolves.toMatchObject({
      uid: 'user-1',
    });

    expect(mocks.signIn).toHaveBeenCalledTimes(2);
  });

  it('shares throttling across 20 callers, performs no retry, and later recovers', async () => {
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const pending = deferred<{ user: { uid: string } }>();
    mocks.signIn.mockReturnValueOnce(pending.promise);

    const calls = Array.from({ length: 20 }, () =>
      signInWithEmail('person@example.com', 'attempted-password'),
    );
    await Promise.resolve();
    expect(mocks.signIn).toHaveBeenCalledTimes(1);

    pending.reject({ code: 'auth/too-many-requests' });
    const outcomes = await Promise.allSettled(calls);
    expect(outcomes).toHaveLength(20);
    for (const outcome of outcomes) {
      expect(outcome.status).toBe('rejected');
      if (outcome.status === 'rejected') {
        expect(outcome.reason).toMatchObject({
          code: 'auth/too-many-requests',
          message:
            'Muitas tentativas realizadas. Aguarde um momento antes de tentar novamente.',
        });
      }
    }
    expect(mocks.signIn).toHaveBeenCalledTimes(1);
    expect(mocks.auth.currentUser).toBeNull();
    expect(errorLog).not.toHaveBeenCalled();

    mocks.signIn.mockResolvedValueOnce({ user: { uid: 'user-after-throttle' } });
    await expect(
      signInWithEmail('person@example.com', 'later-password'),
    ).resolves.toMatchObject({ uid: 'user-after-throttle' });
    expect(mocks.signIn).toHaveBeenCalledTimes(2);
  });

  it('releases signup and reset flights after errors', async () => {
    mocks.createUser
      .mockRejectedValueOnce({ code: 'auth/network-request-failed' })
      .mockResolvedValueOnce({ user: { uid: 'user-1' } });
    mocks.resetPassword
      .mockRejectedValueOnce({ code: 'auth/network-request-failed' })
      .mockResolvedValueOnce(undefined);

    await expect(
      signUpWithEmail('person@example.com', 'Valid-Passphrase1', 'Person'),
    ).rejects.toMatchObject({ code: 'auth/network-request-failed' });
    await expect(
      signUpWithEmail('person@example.com', 'Valid-Passphrase1', 'Person'),
    ).resolves.toMatchObject({ uid: 'user-1' });

    await expect(resetPassword('person@example.com')).rejects.toMatchObject({
      code: 'auth/network-request-failed',
    });
    await expect(resetPassword('person@example.com')).resolves.toBeUndefined();

    expect(mocks.createUser).toHaveBeenCalledTimes(2);
    expect(mocks.resetPassword).toHaveBeenCalledTimes(2);
  });

  it('coalesces 20 pending logouts into one Firebase sign-out', async () => {
    const pending = deferred<void>();
    mocks.signOut.mockReturnValueOnce(pending.promise);

    const calls = Array.from({ length: 20 }, () => signOutUser());
    await Promise.resolve();

    expect(mocks.signOut).toHaveBeenCalledTimes(1);
    pending.resolve();
    await Promise.all(calls);

    mocks.signOut.mockResolvedValueOnce(undefined);
    await signOutUser();
    expect(mocks.signOut).toHaveBeenCalledTimes(2);
  });

  it('a lost-response login that actually succeeded (auth.currentUser already settled) resolves instead of declaring definitive failure (P2-2)', async () => {
    const settledUser = { uid: 'settled-by-the-time-catch-runs' };
    mocks.signIn.mockImplementationOnce(async () => {
      mocks.auth.currentUser = settledUser;
      throw { code: 'auth/network-request-failed' };
    });

    await expect(signInWithEmail('person@example.com', 'password')).resolves.toBe(settledUser);
  });

  it('a lost-response signup that actually succeeded still updates the display name and resolves', async () => {
    const settledUser = { uid: 'settled-signup-uid' };
    mocks.createUser.mockImplementationOnce(async () => {
      mocks.auth.currentUser = settledUser;
      throw { code: 'auth/network-request-failed' };
    });

    await expect(
      signUpWithEmail('person@example.com', 'Valid-Passphrase1', 'Person'),
    ).resolves.toBe(settledUser);
    expect(mocks.updateProfile).toHaveBeenCalledWith(settledUser, { displayName: 'Person' });
  });

  it('a genuinely failed login (auth.currentUser never changes) still surfaces the recoverable connection error, with the new honest message', async () => {
    mocks.signIn.mockRejectedValueOnce({ code: 'auth/network-request-failed' });

    await expect(signInWithEmail('person@example.com', 'password')).rejects.toMatchObject({
      code: 'auth/network-request-failed',
      message: 'Não foi possível concluir a conexão. Tente novamente.',
    });
  });

  it('signs a session back out and rejects with AuthAttemptSupersededError when a logout/newer attempt invalidates a login that otherwise just succeeded (P1-2)', async () => {
    mocks.signIn.mockResolvedValueOnce({ user: { uid: 'now-stale' } });
    const staleEpoch = bumpAuthEpoch();
    bumpAuthEpoch(); // simulates an explicit logout or a newer attempt starting first

    await expect(
      signInWithEmail('person@example.com', 'password', staleEpoch),
    ).rejects.toMatchObject({ name: 'AuthAttemptSupersededError' });
    expect(mocks.signOut).toHaveBeenCalledTimes(1);
  });
});
