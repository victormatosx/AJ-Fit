import { NativeModules, Platform, TurboModuleRegistry } from 'react-native';
import { GoogleAuthProvider } from 'firebase/auth';
import { GOOGLE_WEB_CLIENT_ID, GOOGLE_IOS_CLIENT_ID, assertGoogleConfig } from '../authConfig';
import { logWarn } from '../../lib/logger';
import { requireGoogleSigninModule, type GoogleSigninModule } from './googleSigninModule';
import {
  ProviderCredentialError,
  SocialAuthCancelledError,
  type ProviderResult,
} from './types';

/**
 * The Google Sign-In JS wrapper is loaded LAZILY, on first use, instead of
 * through a top-level static import. Reason: the library calls
 * `TurboModuleRegistry.getEnforcing('RNGoogleSignin')` during module
 * evaluation, which throws when the native module is absent (Expo Go, or a
 * development build created before the package was added). A static import
 * would crash the whole app at startup; the lazy load defers (and catches)
 * that so Google simply reports itself unavailable instead. See
 * `googleSigninModule.ts` for why it is a `require` and not an `import()`.
 *
 * The fix for actually USING Google is a fresh dev/EAS build:
 *   npx expo run:ios | run:android   (or `eas build --profile development`).
 */

let cached: GoogleSigninModule | null = null;
let configured = false;

/**
 * Probes for the native module WITHOUT triggering `getEnforcing` (which throws).
 * Works on both the new architecture (TurboModuleRegistry) and the old one
 * (NativeModules). When absent, we must never import the JS wrapper, because
 * its module-evaluation calls `getEnforcing` and crashes.
 */
function nativeModulePresent(): boolean {
  try {
    if (TurboModuleRegistry.get?.('RNGoogleSignin') != null) return true;
  } catch {
    // ignore and fall through to the legacy check
  }
  return NativeModules?.RNGoogleSignin != null;
}

async function loadGoogleSignin(): Promise<GoogleSigninModule | null> {
  if (cached) return cached;
  if (!nativeModulePresent()) {
    // avoid the getEnforcing crash entirely
    logWarn('auth', 'google_signin_unavailable', { reason: 'native_module_missing' });
    return null;
  }
  try {
    cached = requireGoogleSigninModule();
    return cached;
  } catch (error) {
    // Never cached: the next call tries again. The reason is logged because
    // this used to surface only as a generic "Google indisponível".
    logWarn('auth', 'google_signin_unavailable', { reason: 'module_load_failed', error });
    return null;
  }
}

let configurePromise: Promise<void> | null = null;

/**
 * Awaits the native `configure()` call itself rather than firing it and
 * moving on. `GoogleSignin.configure()` only guarantees `signIn()` (inside
 * the library) waits for it internally — `hasPlayServices()` on Android
 * does not, so a caller that invoked it directly after a bare `configure()`
 * could race the SDK's own configuration on a device's very first Google
 * sign-in attempt. Awaiting this promise before EITHER native call removes
 * that race on both platforms. Idempotent: a successful configuration is
 * cached for the process lifetime; a failed one is not, so the next attempt
 * retries instead of being stuck on a one-time failure.
 */
function ensureConfigured(g: GoogleSigninModule): Promise<void> {
  if (configurePromise) return configurePromise;
  assertGoogleConfig();
  type GoogleSigninConfig = Parameters<typeof g.GoogleSignin.configure>[0] & {
    iosClientId?: string;
  };
  const config: GoogleSigninConfig = {
    webClientId: GOOGLE_WEB_CLIENT_ID, // required so Firebase can verify the id token
  };
  if (Platform.OS === 'ios') {
    config.iosClientId = GOOGLE_IOS_CLIENT_ID;
  }
  configurePromise = Promise.resolve()
    .then(() => g.GoogleSignin.configure(config))
    .then(() => {
      configured = true;
    })
    .catch((error) => {
      configurePromise = null;
      throw error;
    });
  return configurePromise;
}

/** Whether the native Google module is present in the current binary. */
export async function isGoogleSigninAvailable(): Promise<boolean> {
  return (await loadGoogleSignin()) !== null;
}

/**
 * Opens the native Google sign-in sheet and returns a Firebase credential.
 * Throws `SocialAuthCancelledError` when the user cancels, or a clear error when
 * the native module is missing (needs a development build).
 */
export async function getGoogleCredential(): Promise<ProviderResult> {
  const g = await loadGoogleSignin();
  if (!g) {
    throw new ProviderCredentialError('providerUnavailable');
  }
  await ensureConfigured(g);
  try {
    if (Platform.OS === 'android') {
      await g.GoogleSignin.hasPlayServices({ showPlayServicesUpdateDialog: true });
    }
    const response = await g.GoogleSignin.signIn();

    if (!g.isSuccessResponse(response)) {
      throw new SocialAuthCancelledError(); // response.type === 'cancelled'
    }

    const { idToken, user } = response.data;
    if (!idToken) {
      throw new ProviderCredentialError('identityTokenMissing');
    }

    return {
      credential: GoogleAuthProvider.credential(idToken),
      displayName: user.name ?? null,
    };
  } catch (err) {
    if (err instanceof SocialAuthCancelledError) throw err;
    if (g.isErrorWithCode(err) && err.code === g.statusCodes.SIGN_IN_CANCELLED) {
      throw new SocialAuthCancelledError();
    }
    if (g.isErrorWithCode(err) && err.code === g.statusCodes.IN_PROGRESS) {
      throw new ProviderCredentialError('providerBusy');
    }
    if (
      g.isErrorWithCode(err) &&
      err.code === g.statusCodes.PLAY_SERVICES_NOT_AVAILABLE
    ) {
      throw new ProviderCredentialError('providerUnavailable');
    }
    throw err;
  }
}

/**
 * Fase 3 — account deletion provider revocation. Outcome-based (never
 * throws): callers (`src/services/accountDeletionProviderRevocation.ts`)
 * report this outcome to the backend rather than treat a failure as fatal
 * to the whole deletion — see `functions/src/accountDeletion/
 * providerRevocation/googleProviderRevocation.ts`'s doc comment for the
 * full architecture decision this implements.
 */
export type GoogleRevokeAccessOutcome = 'revoked' | 'unavailable' | 'failed';

/**
 * `revokeAccess()` is documented (this library's own GitHub issue history,
 * checked during Fase 3) to sometimes never resolve on iOS. A bare `await`
 * here would hang the whole account-deletion flow indefinitely; this
 * timeout guarantees a definite outcome regardless of the native side's
 * behavior. A `'failed'` outcome from a timeout is safe to retry — it does
 * not mean Google's grant is still live, only that this attempt could not
 * confirm it was revoked.
 */
const REVOKE_ACCESS_TIMEOUT_MS = 10_000;

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), timeoutMs);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/**
 * Revokes AJ Fit's OAuth grant on the user's Google account (distinct from
 * `signOut`, which only clears the local session — see the module doc
 * comment in `googleProviderRevocation.ts` for the full citation). Requires
 * an active Google SDK session on the device; the library has no silent
 * (non-interactive) re-establishment path in this codebase today, so if
 * `revokeAccess()` fails with no session available, this falls back to one
 * INTERACTIVE `getGoogleCredential()` sign-in (the same native sheet the
 * user already knows from login/reauth) before retrying revoke once. This
 * is deliberate, not a silent surprise: a user whose Fase 2 reauthentication
 * happened to use a different linked provider (password/Apple) would
 * otherwise never get a chance to re-establish the Google session
 * `revokeAccess()` needs.
 */
export async function revokeGoogleAccess(): Promise<GoogleRevokeAccessOutcome> {
  const g = await loadGoogleSignin();
  if (!g) return 'unavailable';
  await ensureConfigured(g);

  try {
    await withTimeout(g.GoogleSignin.revokeAccess(), REVOKE_ACCESS_TIMEOUT_MS);
    return 'revoked';
  } catch {
    // No active Google SDK session, a transient library error, or our own
    // timeout — all treated the same way here: try to establish a fresh
    // session once, then retry revoke exactly once.
  }

  try {
    await getGoogleCredential();
  } catch {
    return 'failed';
  }

  try {
    await withTimeout(g.GoogleSignin.revokeAccess(), REVOKE_ACCESS_TIMEOUT_MS);
    return 'revoked';
  } catch {
    return 'failed';
  }
}

const NATIVE_SIGN_OUT_TIMEOUT_MS = 5_000;

/**
 * Clears the native Google Sign-In SDK's own cached session on logout
 * (P2-1, docs/audits/google-auth-registration-connectivity-audit.md §7).
 * Distinct from `revokeGoogleAccess()`: this only forgets which account was
 * last used on THIS device so the next sign-in shows the account picker
 * instead of silently reusing the previous account — it never revokes the
 * OAuth grant the user gave AJ Fit (signing out of an app is not the same
 * as asking it to forget you). Best-effort and bounded: a failure or hang
 * here must never block the app's own logout, so it is swallowed and
 * timed out the same way `revokeGoogleAccess()` already protects against
 * this library's documented iOS hang.
 */
export async function signOutNativeGoogleSession(): Promise<void> {
  const g = await loadGoogleSignin();
  if (!g) return;
  try {
    await withTimeout(Promise.resolve(g.GoogleSignin.signOut()), NATIVE_SIGN_OUT_TIMEOUT_MS);
  } catch {
    // Never blocks or fails the app's own logout — see the doc comment above.
  }
}
