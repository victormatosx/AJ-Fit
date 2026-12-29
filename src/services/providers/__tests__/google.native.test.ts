import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ProviderCredentialError,
  SocialAuthCancelledError,
} from '../types';

const mocks = vi.hoisted(() => {
  const configure = vi.fn();
  const hasPlayServices = vi.fn();
  const revokeAccess = vi.fn();
  const signIn = vi.fn();
  const signOut = vi.fn();
  return {
    configure,
    firebaseCredential: vi.fn(),
    hasPlayServices,
    revokeAccess,
    signIn,
    signOut,
    logWarn: vi.fn(),
    requireModule: vi.fn(),
    // The installed library's surface, as the provider consumes it.
    googleLib: {
      GoogleSignin: { configure, hasPlayServices, revokeAccess, signIn, signOut },
      isErrorWithCode: (error: unknown) =>
        typeof error === 'object' && error !== null && 'code' in error,
      isSuccessResponse: (response: { type?: string }) => response.type === 'success',
      statusCodes: {
        SIGN_IN_CANCELLED: 'SIGN_IN_CANCELLED',
        IN_PROGRESS: 'IN_PROGRESS',
        PLAY_SERVICES_NOT_AVAILABLE: 'PLAY_SERVICES_NOT_AVAILABLE',
      },
    },
  };
});

vi.mock('react-native', () => ({
  NativeModules: { RNGoogleSignin: {} },
  Platform: { OS: 'android' },
  TurboModuleRegistry: { get: vi.fn(() => ({})) },
}));
vi.mock('firebase/auth', () => ({
  GoogleAuthProvider: { credential: mocks.firebaseCredential },
}));
vi.mock('../../authConfig', () => ({
  GOOGLE_WEB_CLIENT_ID: 'web.apps.googleusercontent.com',
  GOOGLE_IOS_CLIENT_ID: 'ios.apps.googleusercontent.com',
  assertGoogleConfig: vi.fn(),
}));
vi.mock('../../../lib/logger', () => ({ logWarn: mocks.logWarn }));
// The JS wrapper of the native library is obtained through this one seam.
vi.mock('../googleSigninModule', () => ({
  requireGoogleSigninModule: mocks.requireModule,
}));

import { getGoogleCredential, revokeGoogleAccess, signOutNativeGoogleSession } from '../google.native';

describe('Google credential acquisition', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireModule.mockReturnValue(mocks.googleLib);
    mocks.hasPlayServices.mockResolvedValue(true);
    mocks.firebaseCredential.mockImplementation((idToken) => ({ idToken }));
    mocks.signIn.mockResolvedValue({
      type: 'success',
      data: {
        idToken: 'fresh-google-id-token',
        user: { name: 'Google Person' },
      },
    });
    mocks.revokeAccess.mockResolvedValue(undefined);
    mocks.configure.mockReturnValue(undefined);
    mocks.signOut.mockResolvedValue(undefined);
  });

  it('reuses configured native sign-in and builds a fresh Firebase credential', async () => {
    await expect(getGoogleCredential()).resolves.toEqual({
      credential: { idToken: 'fresh-google-id-token' },
      displayName: 'Google Person',
    });
    expect(mocks.hasPlayServices).toHaveBeenCalledWith({
      showPlayServicesUpdateDialog: true,
    });
    expect(mocks.signIn).toHaveBeenCalledOnce();
    expect(mocks.firebaseCredential).toHaveBeenCalledWith(
      'fresh-google-id-token',
    );
  });

  it('(P3-1) awaits native configure() before Android\'s hasPlayServices() check, instead of firing both concurrently', async () => {
    // `configurePromise` is a module-level singleton (same as the old
    // `configured` boolean it replaces) — isolate with a fresh module
    // instance so this test observes the FIRST configure() call, not a
    // result cached by an earlier test in this file.
    vi.resetModules();
    const fresh = await import('../google.native');
    let resolveConfigure!: () => void;
    mocks.configure.mockReturnValueOnce(
      new Promise<void>((resolve) => { resolveConfigure = resolve; }),
    );

    const pending = fresh.getGoogleCredential();
    await Promise.resolve();
    await Promise.resolve();
    expect(mocks.hasPlayServices).not.toHaveBeenCalled();

    resolveConfigure();
    await pending;
    expect(mocks.hasPlayServices).toHaveBeenCalledWith({ showPlayServicesUpdateDialog: true });
  });

  it('(P3-1) retries configure() on the next attempt after a failure instead of caching it permanently', async () => {
    vi.resetModules();
    const fresh = await import('../google.native');
    mocks.configure.mockImplementationOnce(() => { throw new Error('configure failed'); });
    await expect(fresh.getGoogleCredential()).rejects.toThrow('configure failed');

    mocks.configure.mockReturnValueOnce(undefined);
    await expect(fresh.getGoogleCredential()).resolves.toMatchObject({
      credential: { idToken: 'fresh-google-id-token' },
    });
    expect(mocks.configure).toHaveBeenCalledTimes(2);
  });

  it('handles response and native-code cancellation without a Firebase call', async () => {
    mocks.signIn.mockResolvedValueOnce({ type: 'cancelled' });
    await expect(getGoogleCredential()).rejects.toBeInstanceOf(
      SocialAuthCancelledError,
    );

    mocks.signIn.mockRejectedValueOnce({ code: 'SIGN_IN_CANCELLED' });
    await expect(getGoogleCredential()).rejects.toBeInstanceOf(
      SocialAuthCancelledError,
    );
    expect(mocks.firebaseCredential).not.toHaveBeenCalled();
  });

  it.each([
    ['IN_PROGRESS', 'providerBusy'],
    ['PLAY_SERVICES_NOT_AVAILABLE', 'providerUnavailable'],
  ])('maps the installed library code %s to %s', async (code, issue) => {
    mocks.signIn.mockRejectedValueOnce({ code });
    await expect(getGoogleCredential()).rejects.toMatchObject({ issue });
    expect(mocks.firebaseCredential).not.toHaveBeenCalled();
  });

  it('rejects a successful response without an idToken', async () => {
    mocks.signIn.mockResolvedValueOnce({
      type: 'success',
      data: { idToken: null, user: { name: null } },
    });
    await expect(getGoogleCredential()).rejects.toEqual(
      new ProviderCredentialError('identityTokenMissing'),
    );
    expect(mocks.firebaseCredential).not.toHaveBeenCalled();
  });
});

describe('revokeGoogleAccess (Fase 3 — account deletion provider revocation)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireModule.mockReturnValue(mocks.googleLib);
    mocks.hasPlayServices.mockResolvedValue(true);
    mocks.firebaseCredential.mockImplementation((idToken) => ({ idToken }));
    mocks.signIn.mockResolvedValue({
      type: 'success',
      data: { idToken: 'fresh-google-id-token', user: { name: 'Google Person' } },
    });
  });

  it('resolves "revoked" when an active session revokes cleanly on the first try', async () => {
    mocks.revokeAccess.mockResolvedValueOnce(undefined);
    await expect(revokeGoogleAccess()).resolves.toBe('revoked');
    expect(mocks.revokeAccess).toHaveBeenCalledOnce();
    expect(mocks.signIn).not.toHaveBeenCalled(); // no fallback needed
  });

  it('falls back to an interactive sign-in once, then retries revoke, on "no session"', async () => {
    mocks.revokeAccess.mockRejectedValueOnce(new Error('no active session')).mockResolvedValueOnce(undefined);
    await expect(revokeGoogleAccess()).resolves.toBe('revoked');
    expect(mocks.signIn).toHaveBeenCalledOnce();
    expect(mocks.revokeAccess).toHaveBeenCalledTimes(2);
  });

  it('resolves "failed" when the fallback sign-in is cancelled', async () => {
    mocks.revokeAccess.mockRejectedValueOnce(new Error('no active session'));
    mocks.signIn.mockResolvedValueOnce({ type: 'cancelled' });
    await expect(revokeGoogleAccess()).resolves.toBe('failed');
    expect(mocks.revokeAccess).toHaveBeenCalledOnce(); // second call never happens
  });

  it('resolves "failed" (never throws) when revoke fails twice in a row', async () => {
    mocks.revokeAccess.mockRejectedValue(new Error('still broken'));
    await expect(revokeGoogleAccess()).resolves.toBe('failed');
  });

  it('resolves "unavailable" when the native module cannot be loaded at all', async () => {
    // Simulate the module-absent path the same way apple.native.test.ts's
    // sibling suite does not need to — google.native.ts's own loader guard
    // already returns null when TurboModuleRegistry has nothing registered.
    vi.doMock('react-native', () => ({
      NativeModules: {},
      Platform: { OS: 'android' },
      TurboModuleRegistry: { get: vi.fn(() => null) },
    }));
    vi.resetModules();
    const fresh = await import('../google.native');
    await expect(fresh.revokeGoogleAccess()).resolves.toBe('unavailable');
  });

  it('never throws — always resolves to a taxonomy value, so a UI never needs a try/catch for this', async () => {
    mocks.revokeAccess.mockRejectedValue({ weird: 'shape', not: 'an Error instance' });
    await expect(revokeGoogleAccess()).resolves.toBe('failed');
  });
});

describe('signOutNativeGoogleSession (P2-1 — logout must clear the native SDK\'s own cached session)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireModule.mockReturnValue(mocks.googleLib);
    mocks.signOut.mockResolvedValue(undefined);
  });

  it('calls the native GoogleSignin.signOut(), never revokeAccess()', async () => {
    await signOutNativeGoogleSession();
    expect(mocks.signOut).toHaveBeenCalledTimes(1);
    expect(mocks.revokeAccess).not.toHaveBeenCalled();
  });

  it('never throws when the native call fails — logout must never depend on this succeeding', async () => {
    mocks.signOut.mockRejectedValue(new Error('native signOut unavailable'));
    await expect(signOutNativeGoogleSession()).resolves.toBeUndefined();
  });

  it('is bounded — a hang in the native call does not block forever', async () => {
    vi.useFakeTimers();
    mocks.signOut.mockReturnValue(new Promise(() => {})); // never settles

    const pending = signOutNativeGoogleSession();
    await vi.advanceTimersByTimeAsync(5_000);
    await expect(pending).resolves.toBeUndefined();
    vi.useRealTimers();
  });

  it('is a no-op when the native module is not present in the binary', async () => {
    vi.doMock('react-native', () => ({
      NativeModules: {},
      Platform: { OS: 'ios' },
      TurboModuleRegistry: { get: vi.fn(() => null) },
    }));
    vi.resetModules();
    const fresh = await import('../google.native');
    await expect(fresh.signOutNativeGoogleSession()).resolves.toBeUndefined();
    expect(mocks.signOut).not.toHaveBeenCalled();
  });
});

describe('Google availability (the login screen decides "Google indisponível" from this)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.resetModules();
    // Earlier suites swap this mock; every test here starts from "registered".
    vi.doMock('react-native', () => ({
      NativeModules: { RNGoogleSignin: {} },
      Platform: { OS: 'android' },
      TurboModuleRegistry: { get: vi.fn(() => ({})) },
    }));
    mocks.requireModule.mockReturnValue(mocks.googleLib);
  });

  it('is available when the native module is registered and its JS wrapper loads', async () => {
    const fresh = await import('../google.native');
    await expect(fresh.isGoogleSigninAvailable()).resolves.toBe(true);
    expect(mocks.logWarn).not.toHaveBeenCalled();
  });

  it('reports the module as missing from the binary, with the reason logged, and never loads the wrapper', async () => {
    vi.doMock('react-native', () => ({
      NativeModules: {},
      Platform: { OS: 'ios' },
      TurboModuleRegistry: { get: vi.fn(() => null) },
    }));
    const fresh = await import('../google.native');
    await expect(fresh.isGoogleSigninAvailable()).resolves.toBe(false);
    expect(mocks.requireModule).not.toHaveBeenCalled();
    expect(mocks.logWarn).toHaveBeenCalledWith('auth', 'google_signin_unavailable',
      expect.objectContaining({ reason: 'native_module_missing' }));
  });

  it('logs WHY the wrapper failed to load, and a failure is never cached: the next check can succeed', async () => {
    const failure = new Error('could not load module');
    mocks.requireModule.mockImplementationOnce(() => { throw failure; });
    const fresh = await import('../google.native');

    await expect(fresh.isGoogleSigninAvailable()).resolves.toBe(false);
    expect(mocks.logWarn).toHaveBeenCalledWith('auth', 'google_signin_unavailable',
      expect.objectContaining({ reason: 'module_load_failed', error: failure }));

    await expect(fresh.isGoogleSigninAvailable()).resolves.toBe(true);
  });
});

describe('Google module loading never depends on the dev server', () => {
  // In a dev client the bundle is requested with `lazy=true`, and Expo then
  // turns every `import()` into a separate chunk fetched from Metro when it
  // runs. A failed fetch was swallowed into "Google indisponível" on the login
  // screen. The wrapper is therefore obtained with a synchronous `require`.
  const read = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8');

  it('has no dynamic import() of the Google Sign-In package', () => {
    const provider = read('../google.native.ts');
    const seam = read('../googleSigninModule.ts');
    // `typeof import('…')` is a type, erased at build time; only a runtime import() splits a chunk.
    const runtimeImport = /(?<!typeof\s)import\(\s*['"]@react-native-google-signin/;
    expect(provider).not.toMatch(runtimeImport);
    expect(seam).not.toMatch(runtimeImport);
  });

  it('obtains the wrapper only inside a function (evaluated on first use, never at startup)', () => {
    const provider = read('../google.native.ts');
    const seam = read('../googleSigninModule.ts');
    expect(seam).toMatch(/export function requireGoogleSigninModule\(\)[^{]*\{\s*(?:\/\/[^\n]*\s*)?return require\('@react-native-google-signin\/google-signin'\)/);
    expect(provider).not.toMatch(/^import .* from '@react-native-google-signin\/google-signin'/m);
  });
});
