import {
  onAuthStateChanged,
  signInWithCredential,
  signInWithEmailAndPassword,
  linkWithCredential,
  fetchSignInMethodsForEmail,
  getAdditionalUserInfo,
  updateProfile,
  type AuthCredential,
  type User,
} from 'firebase/auth';

import { auth } from '../lib/firebase';
import { logAuthError, signOutUser, toAuthError } from './auth';
import { getGoogleCredential, isGoogleSigninAvailable } from './providers/google';
import { getAppleCredential, isAppleAuthAvailable } from './providers/apple';
import { SocialAuthCancelledError, AuthAttemptSupersededError, type ProviderResult } from './providers/types';
import { createSingleFlight } from '../lib/singleFlight';
import { logInfo, logWarn } from '../lib/logger';
import { currentAuthEpoch, isCurrentAuthEpoch } from '../lib/authAttemptEpoch';

/**
 * Provider-agnostic social authentication. Screens call `signInWithProvider`
 * with a provider key — there is no Google/Apple branching in the UI. All
 * providers funnel through the same Firebase `signInWithCredential` path, the
 * same first-login provisioning, and the same account-linking handling.
 */

export type SocialProvider = 'google' | 'apple';

export type SocialSignInResult = {
  user: User;
  /** Firebase's authoritative classification for this credential sign-in. */
  isNewUser: boolean;
};

export { SocialAuthCancelledError, AuthAttemptSupersededError, isAppleAuthAvailable, isGoogleSigninAvailable };

/** Firebase providerId ↔ friendly label used across the app. */
export const PROVIDER_LABELS: Record<string, string> = {
  'password': 'E-mail/Senha',
  'google.com': 'Google',
  'apple.com': 'Apple',
};

const PROVIDER_ID: Record<SocialProvider, string> = {
  google: 'google.com',
  apple: 'apple.com',
};

/** Registry: the ONLY place that knows which acquirer belongs to a provider. */
const acquireCredential: Record<SocialProvider, () => Promise<ProviderResult>> = {
  google: getGoogleCredential,
  apple: getAppleCredential,
};

/**
 * Raised when the incoming social credential belongs to an email that already
 * has an account with a different sign-in method. The UI uses this to guide the
 * user through linking (same UID, no duplicate account).
 */
export class AccountLinkingRequiredError extends Error {
  email: string;
  /** Existing sign-in methods for the email (e.g. ['password'], ['google.com']). */
  methods: string[];
  /** The provider the user just tried to use. */
  attempted: SocialProvider;

  constructor(email: string, methods: string[], attempted: SocialProvider) {
    super('account-exists-with-different-credential');
    this.name = 'AccountLinkingRequiredError';
    this.email = email;
    this.methods = methods;
    this.attempted = attempted;
  }
}

// The credential that failed with account-exists — held until linking completes.
let pendingCredential: AuthCredential | null = null;

// Google, Apple and account-linking all mutate the same Firebase Auth identity
// and share process-memory linking state. One common flight prevents two native
// provider sheets or two competing identity transitions from running together.
const socialIdentityFlight = createSingleFlight<SocialSignInResult | User>();

async function applyDisplayName(user: User, displayName?: string | null) {
  if (!user.displayName && displayName?.trim()) {
    await updateProfile(user, { displayName: displayName.trim() });
  }
}

function errorCode(err: unknown): string {
  return typeof err === 'object' && err !== null && 'code' in err
    ? String((err as { code: unknown }).code)
    : '';
}

/**
 * Bounded window this module keeps the CALLER waiting, after
 * `signInWithCredential` rejects with `auth/network-request-failed`, before
 * releasing the UI with a recoverable "could not confirm, try again" result.
 * This is a UI-responsiveness bound only — it is NOT treated as proof that
 * authentication failed on Firebase's servers. Real incidents (docs/audits/
 * google-auth-registration-connectivity-audit.md) show the identity
 * exchange can succeed server-side — Firebase creates/authenticates the
 * account and mints tokens — while the HTTP response carrying that outcome
 * back to this exact call is what gets lost; `auth.currentUser`/
 * `onAuthStateChanged` are Firebase's own live, authoritative view of
 * whether a session actually exists, entirely independent of whether THIS
 * promise resolved. Chosen as a perceived-responsiveness bound (long enough
 * that a normal, connected exchange basically never hits it; short enough
 * that the UI does not look stuck), not as a verdict on connectivity.
 */
const UI_RECONCILE_WINDOW_MS = 6000;

/**
 * Bounded EXTENSION past `UI_RECONCILE_WINDOW_MS`, measured from the same
 * start, during which this module keeps listening in the background after
 * releasing the UI. A confirmation that lands in this window still reaches
 * `onLateConfirmation` instead of being silently dropped — root-cause fix
 * for leaving Firebase authenticated with no corresponding app state (P1-2).
 * Bounded, not infinite: cleanup always runs at this point regardless of
 * outcome, so a dead connection can never keep a listener alive forever.
 */
const BACKGROUND_RECONCILE_WINDOW_MS = 20_000;

type ReconciliationOutcome =
  | { kind: 'confirmed'; user: User }
  | { kind: 'indeterminate' }
  | { kind: 'superseded' };

/**
 * Camada A (2026-09-24 orphaned-Google-account audit, hardened by the
 * connectivity audit above) — after a real `auth/network-request-failed`
 * from `signInWithCredential`, never assume outright that no authentication
 * occurred: Firebase's client SDK may still be finishing internal token
 * persistence, or may already have completed it before this exact call's
 * response was lost. `auth.currentUser` is Firebase's own authoritative
 * state, checked fresh here — never a UID captured before the failed await.
 *
 * Three distinct outcomes, never collapsed into a boolean:
 * - `confirmed`: a NEW session (different uid than before this attempt)
 *   appeared while this epoch is still current.
 * - `superseded`: a session appeared, but the epoch changed first (a newer
 *   attempt started, or the user logged out) — never applied.
 * - `indeterminate`: nothing confirmed within the UI window. The caller
 *   gets a recoverable error so the UI can free itself; this function keeps
 *   listening, bounded, for `onLateConfirmation`.
 */
function reconcileAfterNetworkFailure(
  uidBeforeAttempt: string | null,
  epoch: number,
  onLateConfirmation?: (user: User) => void,
): Promise<ReconciliationOutcome> {
  if (auth.currentUser && auth.currentUser.uid !== uidBeforeAttempt) {
    return Promise.resolve(
      isCurrentAuthEpoch(epoch)
        ? { kind: 'confirmed', user: auth.currentUser }
        : { kind: 'superseded' },
    );
  }

  return new Promise<ReconciliationOutcome>((resolve) => {
    let uiSettled = false;
    let cleanedUp = false;

    function cleanup() {
      if (cleanedUp) return;
      cleanedUp = true;
      clearTimeout(uiTimer);
      clearTimeout(backgroundTimer);
      unsubscribe();
    }

    function settleUi(outcome: ReconciliationOutcome) {
      if (uiSettled) return;
      uiSettled = true;
      resolve(outcome);
    }

    function handleUser(nextUser: User | null) {
      if (!nextUser || nextUser.uid === uidBeforeAttempt) return;
      if (!isCurrentAuthEpoch(epoch)) {
        cleanup();
        settleUi({ kind: 'superseded' });
        return;
      }
      if (!uiSettled) {
        cleanup();
        settleUi({ kind: 'confirmed', user: nextUser });
        return;
      }
      // Arrived after the UI was already released with `indeterminate` —
      // the promise this function returns has already settled, so this can
      // only reach the app through the caller-supplied callback.
      cleanup();
      onLateConfirmation?.(nextUser);
    }

    const unsubscribe = onAuthStateChanged(auth, handleUser);
    const uiTimer = setTimeout(() => settleUi({ kind: 'indeterminate' }), UI_RECONCILE_WINDOW_MS);
    const backgroundTimer = setTimeout(cleanup, BACKGROUND_RECONCILE_WINDOW_MS);
  });
}

/**
 * Signs in with a social provider. On success returns the Firebase user.
 * Throws `SocialAuthCancelledError` on cancel, `AuthAttemptSupersededError`
 * when a newer attempt or a logout invalidated this one (handle silently,
 * like cancellation), or `AccountLinkingRequiredError` when the email
 * already exists under another provider.
 *
 * `epoch` (from `src/lib/authAttemptEpoch.ts`) must be captured by the
 * caller BEFORE calling this — it is what lets a late, Firebase-confirmed
 * session recognize it has been superseded by a subsequent attempt or an
 * explicit logout, instead of applying itself regardless.
 * `onLateConfirmation`, when provided, is invoked if the network-failure
 * reconciliation below confirms a session only AFTER this function has
 * already rejected with the recoverable "could not confirm" error — the
 * caller (`AuthContext`) uses it to keep its own state consistent with a
 * delayed success instead of leaving it stale.
 */
export function signInWithProvider(
  provider: SocialProvider,
  epoch: number = currentAuthEpoch(),
  onLateConfirmation?: (user: User) => void,
): Promise<SocialSignInResult> {
  return socialIdentityFlight.run(
    () => performSignInWithProvider(provider, epoch, onLateConfirmation),
  ) as Promise<SocialSignInResult>;
}

async function performSignInWithProvider(
  provider: SocialProvider,
  epoch: number,
  onLateConfirmation?: (user: User) => void,
): Promise<SocialSignInResult> {
  let result: ProviderResult;
  try {
    result = await acquireCredential[provider]();
  } catch (err) {
    if (err instanceof SocialAuthCancelledError) throw err;
    logAuthError(`${provider}:credential`, err);
    throw toAuthError(err);
  }

  // Baseline only — a guard to avoid ever misattributing a session that was
  // ALREADY there before this attempt to the reconciliation below. Never
  // used as the identity anything gets written under.
  const uidBeforeAttempt = auth.currentUser?.uid ?? null;

  try {
    const userCredential = await signInWithCredential(auth, result.credential);
    const { user } = userCredential;
    if (!isCurrentAuthEpoch(epoch)) {
      // The exchange succeeded, but a newer attempt or an explicit logout
      // already invalidated this one while it was in flight — never leave
      // a session the app has already moved past dangling in Firebase.
      logWarn('social-auth', 'sign_in_superseded_after_exchange', { provider });
      await signOutUser().catch(() => undefined);
      throw new AuthAttemptSupersededError();
    }
    try {
      await applyDisplayName(user, result.displayName);
    } catch (displayNameError) {
      // A cosmetic profile update must not hide the UserCredential metadata
      // needed to classify and, when required, roll back a new identity.
      logAuthError(`${provider}:display-name`, displayNameError);
    }
    return {
      user,
      isNewUser: getAdditionalUserInfo(userCredential)?.isNewUser === true,
    };
  } catch (err) {
    if (err instanceof AuthAttemptSupersededError) throw err;
    if (errorCode(err) === 'auth/account-exists-with-different-credential') {
      pendingCredential = result.credential;
      const email =
        (typeof err === 'object' && err !== null && 'customData' in err
          ? (err as { customData?: { email?: string } }).customData?.email
          : '') ?? '';
      const methods = email ? await fetchSignInMethodsForEmail(auth, email) : [];
      throw new AccountLinkingRequiredError(email, methods, provider);
    }
    if (errorCode(err) === 'auth/network-request-failed') {
      logInfo('social-auth', 'network_reconciliation_started', { provider });
      const reconciliation = await reconcileAfterNetworkFailure(
        uidBeforeAttempt,
        epoch,
        (lateUser) => {
          logInfo('social-auth', 'network_reconciliation_late_confirmation', { provider });
          onLateConfirmation?.(lateUser);
        },
      );
      if (reconciliation.kind === 'confirmed') {
        try {
          await applyDisplayName(reconciliation.user, result.displayName);
        } catch (displayNameError) {
          logAuthError(`${provider}:display-name`, displayNameError);
        }
        logInfo('social-auth', 'network_reconciliation_outcome', { provider, outcome: 'confirmed' });
        // Firebase's own `isNewUser` classification is unavailable here (no
        // `UserCredential` — the promise that would have carried it never
        // resolved). `isNewUser: false` is the SAFE default: it forces the
        // caller's own `getUserProfile` check rather than assuming "brand
        // new", so an account created by an EARLIER lost-response attempt is
        // still correctly recognized as needing provisioning, and
        // `rollbackIncompleteSocialIdentity` never deletes a real,
        // recoverable identity if eligibility fails downstream.
        return { user: reconciliation.user, isNewUser: false };
      }
      if (reconciliation.kind === 'superseded') {
        logInfo('social-auth', 'network_reconciliation_outcome', { provider, outcome: 'superseded' });
        throw new AuthAttemptSupersededError();
      }
      logWarn('social-auth', 'network_reconciliation_outcome', { provider, outcome: 'indeterminate' });
    }
    logAuthError(`${provider}:firebase-sign-in`, err);
    throw toAuthError(err);
  }
}

/**
 * Completes a pending link by re-authenticating with the existing email/password
 * account and attaching the pending social credential to the SAME user.
 */
export function completeLinkingWithPassword(
  email: string,
  password: string,
  epoch: number = currentAuthEpoch(),
): Promise<User> {
  return socialIdentityFlight.run(
    () => performLinkingWithPassword(email, password, epoch),
  ) as Promise<User>;
}

async function assertNotSuperseded(epoch: number, scope: string): Promise<void> {
  if (isCurrentAuthEpoch(epoch)) return;
  logWarn('social-auth', 'link_superseded_after_exchange', { scope });
  await signOutUser().catch(() => undefined);
  throw new AuthAttemptSupersededError();
}

async function performLinkingWithPassword(
  email: string,
  password: string,
  epoch: number,
): Promise<User> {
  try {
    const { user } = await signInWithEmailAndPassword(auth, email.trim(), password);
    if (pendingCredential) {
      const { user: linkedUser } = await linkWithCredential(user, pendingCredential);
      pendingCredential = null;
      await assertNotSuperseded(epoch, 'link:password');
      return linkedUser;
    }
    await assertNotSuperseded(epoch, 'link:password');
    return user;
  } catch (err) {
    if (err instanceof AuthAttemptSupersededError) throw err;
    logAuthError('link:password', err);
    throw toAuthError(err);
  }
}

/**
 * Completes a pending link by re-authenticating with another social provider
 * (the one that owns the email) and attaching the pending credential.
 */
export function completeLinkingWithProvider(
  provider: SocialProvider,
  epoch: number = currentAuthEpoch(),
): Promise<User> {
  return socialIdentityFlight.run(
    () => performLinkingWithProvider(provider, epoch),
  ) as Promise<User>;
}

async function performLinkingWithProvider(
  provider: SocialProvider,
  epoch: number,
): Promise<User> {
  let result: ProviderResult;
  try {
    result = await acquireCredential[provider]();
  } catch (err) {
    if (err instanceof SocialAuthCancelledError) throw err;
    logAuthError(`link:${provider}:credential`, err);
    throw toAuthError(err);
  }
  try {
    const { user } = await signInWithCredential(auth, result.credential);
    await applyDisplayName(user, result.displayName);
    if (pendingCredential) {
      const { user: linkedUser } = await linkWithCredential(user, pendingCredential);
      pendingCredential = null;
      await assertNotSuperseded(epoch, `link:${provider}`);
      return linkedUser;
    }
    await assertNotSuperseded(epoch, `link:${provider}`);
    return user;
  } catch (err) {
    if (err instanceof AuthAttemptSupersededError) throw err;
    logAuthError(`link:${provider}:firebase-sign-in`, err);
    throw toAuthError(err);
  }
}

/** Clears process-memory linking state when the flow is abandoned. */
export function clearPendingSocialAuthState(): void {
  pendingCredential = null;
}

/** Maps a methods list to the social provider key (for OAuth→OAuth linking). */
export function socialProviderFromMethods(
  methods: string[],
): SocialProvider | null {
  if (methods.includes(PROVIDER_ID.google)) return 'google';
  if (methods.includes(PROVIDER_ID.apple)) return 'apple';
  return null;
}

/** Linked providerIds for a user, e.g. ['password','google.com']. */
export function getLinkedProviders(user: User): string[] {
  return user.providerData.map((p) => p.providerId);
}
