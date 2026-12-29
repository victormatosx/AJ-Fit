import {
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  sendPasswordResetEmail,
  signOut,
  onAuthStateChanged,
  updateProfile,
  type User,
} from 'firebase/auth';
import { auth } from '../lib/firebase';
import { clearSecureAuthSession } from '../lib/secureAuthStorage';
// Imported from the storage layer, not from services/photoVault: logout has
// no business pulling the callable-functions client into its module graph.
import { deleteVaultKey } from '../lib/photoVaultKeyStorage';
import { logError } from '../lib/logger';
import { createSingleFlight } from '../lib/singleFlight';
import {
  assertNewPasswordMeetsPolicy,
  PASSWORD_POLICY_MAX_LENGTH,
  PASSWORD_POLICY_MIN_LENGTH,
} from '../lib/passwordPolicy';
import {
  clearNotificationAccountPreferenceState,
  queueNotificationDeviceRelease,
} from './notificationAccountLifecycle';
// Direct import, not an account-lifecycle indirection: this module is a pure
// storage-layer wrapper (AsyncStorage only, like photoVaultKeyStorage above),
// not a feature service with its own heavy dependency graph — the indirection
// exists to keep auth.ts decoupled from push/notification-specific runtime
// deps, which doesn't apply here.
import { clearHealthIntegrationSessionState } from './healthIntegrationPreferences';
import { clearHealthIntegrationOnboardingStepSessionState } from './healthIntegrationOnboardingStep';
import { signOutNativeGoogleSession } from './providers/google';
import { AuthAttemptSupersededError } from './providers/types';
import { currentAuthEpoch, isCurrentAuthEpoch } from '../lib/authAttemptEpoch';

/**
 * Reusable, typed authentication service.
 *
 * Every function that talks to the auth provider rethrows a product-safe
 * `Error` plus its original code. Screens localize from the code and never
 * display the message directly.
 */

const ERROR_MESSAGES: Record<string, string> = {
  '10':
    'Não foi possível entrar com o Google agora. Tente novamente.',
  'auth/app-not-authorized':
    'Não foi possível entrar agora. Tente novamente.',
  'auth/email-already-in-use':
    'Não foi possível criar a conta com este e-mail. Tente entrar ou use outro endereço.',
  'auth/invalid-email': 'E-mail inválido.',
  'auth/invalid-api-key': 'Não foi possível concluir esta ação agora. Tente novamente.',
  'auth/missing-email': 'Informe seu e-mail.',
  'auth/weak-password':
    `Use uma senha com pelo menos ${PASSWORD_POLICY_MIN_LENGTH} caracteres, incluindo 1 letra maiúscula, 1 número e 1 caractere especial.`,
  'auth/password-does-not-meet-requirements':
    `Use uma senha com pelo menos ${PASSWORD_POLICY_MIN_LENGTH} caracteres, incluindo 1 letra maiúscula, 1 número e 1 caractere especial.`,
  passwordTooShort: `Use pelo menos ${PASSWORD_POLICY_MIN_LENGTH} caracteres.`,
  passwordTooLong: `Use no máximo ${PASSWORD_POLICY_MAX_LENGTH} caracteres.`,
  passwordMissingUppercase: 'Inclua pelo menos 1 letra maiúscula.',
  passwordMissingNumber: 'Inclua pelo menos 1 número.',
  passwordMissingSpecialChar: 'Inclua pelo menos 1 caractere especial.',
  passwordPolicyMismatch: 'A senha não atende à política de segurança.',
  'auth/missing-password': 'Informe sua senha.',
  'auth/user-not-found': 'E-mail ou senha incorretos.',
  'auth/wrong-password': 'E-mail ou senha incorretos.',
  'auth/invalid-credential':
    'E-mail ou senha incorretos.',
  'auth/user-disabled': 'E-mail ou senha incorretos.',
  'auth/too-many-requests':
    'Muitas tentativas realizadas. Aguarde um momento antes de tentar novamente.',
  // `auth/network-request-failed` does NOT prove the device is offline — it
  // is Firebase's generic code for "the HTTP round-trip to its own servers
  // failed", which also fires on a transient hiccup even while the identity
  // exchange succeeds server-side (see socialAuth.ts's reconciliation and
  // docs/audits/google-auth-registration-connectivity-audit.md). The
  // message is deliberately short, honest and recoverable instead of
  // asserting a specific cause it cannot actually confirm.
  'auth/network-request-failed': 'Não foi possível concluir a conexão. Tente novamente.',
  'auth/requires-recent-login': 'Sua sessão expirou. Entre novamente para continuar.',
  'auth/user-token-expired': 'Sua sessão expirou. Entre novamente para continuar.',
  'auth/invalid-user-token': 'Sua sessão expirou. Entre novamente para continuar.',
  'auth/no-current-user': 'Sua sessão expirou. Entre novamente para continuar.',
  'auth/password-provider-required':
    'A alteração de senha está disponível apenas para contas com e-mail e senha.',
  'auth/operation-not-allowed':
    'Este método de acesso não está disponível agora. Use outra opção para entrar.',
  // Social / account-linking:
  'auth/account-exists-with-different-credential':
    'Este e-mail já está cadastrado com outro método de login.',
  'auth/credential-already-in-use':
    'Esta conta já está vinculada a outro usuário.',
  'auth/provider-already-linked': 'Este provedor já está vinculado à sua conta.',
  // Firestore:
  'permission-denied':
    'Sua conta foi criada, mas o perfil não pôde ser concluído. Tente novamente.',
  'unavailable': 'O serviço está indisponível no momento. Tente novamente.',
};

// Service-level barriers protect callers that bypass AuthScreen. Each action
// has its own flight: resetting a password does not unnecessarily serialize a
// sign-in, while duplicate calls to the same critical Firebase operation share
// one Promise until it settles.
const signUpFlight = createSingleFlight<User>();
const signInFlight = createSingleFlight<User>();
const resetPasswordFlight = createSingleFlight<void>();
const signOutFlight = createSingleFlight<void>();

export function getErrorCode(err: unknown): string {
  return typeof err === 'object' && err !== null && 'code' in err
    ? String((err as { code: unknown }).code)
    : '';
}

export function logAuthError(scope: string, err: unknown): void {
  logError(`auth:${scope}`, err);
}

export function toAuthError(err: unknown): Error {
  const code = getErrorCode(err);
  const message =
    ERROR_MESSAGES[code] ??
    'Não foi possível concluir esta ação agora. Tente novamente.';
  const friendly = new Error(message);
  if (code) {
    (friendly as Error & { code?: string }).code = code;
  }
  return friendly;
}

const PRIVATE_SIGN_IN_ERROR_CODES = new Set([
  'auth/invalid-credential',
  'auth/user-not-found',
  'auth/wrong-password',
  'auth/user-disabled',
]);

/**
 * Keeps password sign-in failures externally indistinguishable. Identity
 * Platform already returns `INVALID_LOGIN_CREDENTIALS` with improved email
 * privacy enabled; the legacy codes remain here defensively for older SDK or
 * emulator behavior and are normalized to the current Firebase client code.
 */
export function toSignInError(err: unknown): Error {
  if (!PRIVATE_SIGN_IN_ERROR_CODES.has(getErrorCode(err))) return toAuthError(err);
  const friendly = new Error('E-mail ou senha incorretos.');
  (friendly as Error & { code?: string }).code = 'auth/invalid-credential';
  return friendly;
}

/**
 * P2-2 (docs/audits/google-auth-registration-connectivity-audit.md §7, "e-mail
 * e senha"): the same class of lost-response ambiguity `socialAuth.ts`
 * reconciles for social sign-in can hit `createUserWithEmailAndPassword`/
 * `signInWithEmailAndPassword` too — `auth/network-request-failed` can
 * reject the call while Firebase's own `auth.currentUser` already reflects
 * the real outcome by the time the `catch` runs. This covers exactly that
 * already-settled case (synchronous, no timers/listeners): if a brand-new
 * session appeared, use it instead of declaring a definitive failure.
 * Deliberately narrower than the social path's full bounded-listener
 * reconciliation — there is no equivalent native credential step here to
 * justify waiting further, and a genuinely still-pending exchange simply
 * surfaces the same recoverable, honest error as before.
 */
function currentUserIfJustSignedIn(uidBeforeAttempt: string | null): User | null {
  const candidate = auth.currentUser;
  return candidate && candidate.uid !== uidBeforeAttempt ? candidate : null;
}

export function signUpWithEmail(
  email: string,
  password: string,
  displayName?: string,
  epoch: number = currentAuthEpoch(),
): Promise<User> {
  return signUpFlight.run(async () => {
    const uidBeforeAttempt = auth.currentUser?.uid ?? null;
    let user: User;
    try {
      await assertNewPasswordMeetsPolicy(password);
      ({ user } = await createUserWithEmailAndPassword(
        auth,
        email.trim(),
        password,
      ));
    } catch (err) {
      if (getErrorCode(err) === 'auth/network-request-failed') {
        const settled = currentUserIfJustSignedIn(uidBeforeAttempt);
        if (settled) user = settled;
        else throw toAuthError(err);
      } else {
        throw toAuthError(err);
      }
    }
    if (!isCurrentAuthEpoch(epoch)) {
      // A logout or a newer attempt invalidated this one while Firebase was
      // still creating the account — never leave it dangling, and never let
      // this operation resurrect a session the app already moved past.
      await signOutUser().catch(() => undefined);
      throw new AuthAttemptSupersededError();
    }
    if (displayName?.trim()) {
      await updateProfile(user, { displayName: displayName.trim() }).catch((err) =>
        logError('auth:signup-display-name', err),
      );
    }
    return user;
  });
}

export function signInWithEmail(
  email: string,
  password: string,
  epoch: number = currentAuthEpoch(),
): Promise<User> {
  return signInFlight.run(async () => {
    const uidBeforeAttempt = auth.currentUser?.uid ?? null;
    let user: User;
    try {
      ({ user } = await signInWithEmailAndPassword(
        auth,
        email.trim(),
        password,
      ));
    } catch (err) {
      if (getErrorCode(err) === 'auth/network-request-failed') {
        const settled = currentUserIfJustSignedIn(uidBeforeAttempt);
        if (settled) user = settled;
        else throw toSignInError(err);
      } else {
        throw toSignInError(err);
      }
    }
    if (!isCurrentAuthEpoch(epoch)) {
      await signOutUser().catch(() => undefined);
      throw new AuthAttemptSupersededError();
    }
    return user;
  });
}

export function resetPassword(email: string): Promise<void> {
  return resetPasswordFlight.run(async () => {
    try {
      await sendPasswordResetEmail(auth, email.trim());
    } catch (err) {
      // Improved email privacy resolves reset requests for unknown addresses.
      // Preserve that same external contract defensively if an older SDK or
      // emulator still surfaces the legacy code.
      if (getErrorCode(err) === 'auth/user-not-found') return;
      throw toAuthError(err);
    }
  });
}

export function signOutUser(): Promise<void> {
  return signOutFlight.run(async () => {
    // Captured before signOut, which clears currentUser: the vault key is
    // namespaced per uid and cannot be removed without it.
    const uid = auth.currentUser?.uid;
    if (uid) {
      // Neither operation is allowed to delay Firebase Auth/RevenueCat
      // lifecycle. Device release is fenced server-side; preference cleanup
      // is identity-scoped and best-effort.
      void queueNotificationDeviceRelease(uid).catch((err) => {
        logError('auth:push-release', err, { uid });
      });
      void clearNotificationAccountPreferenceState(uid);
      // In-memory only — the persisted intent deliberately survives logout
      // so this uid finds its previous choice on its next sign-in (see
      // `healthIntegrationPreferences.ts`). Synchronous today (a plain
      // `Map.delete`), but still guarded like every other entry here so it
      // can never be the thing that blocks a logout.
      try {
        clearHealthIntegrationSessionState(uid);
      } catch (err) {
        logError('auth:health-integration-cleanup', err, { uid });
      }
      try {
        clearHealthIntegrationOnboardingStepSessionState(uid);
      } catch (err) {
        logError('auth:health-integration-onboarding-cleanup', err, { uid });
      }
    }

    try {
      await signOut(auth);
    } catch (err) {
      throw toAuthError(err);
    }
    // P2-1 (docs/audits/google-auth-registration-connectivity-audit.md §7):
    // Firebase's own signOut never touched the native Google SDK's cached
    // session, so a logout followed by "Continuar com Google" could silently
    // reuse the previous account instead of offering the picker. Bounded and
    // best-effort (see signOutNativeGoogleSession's own doc comment) — never
    // allowed to delay or fail this logout.
    await signOutNativeGoogleSession().catch(() => undefined);
    // Rotates out the encryption key so no encrypted session blob survives
    // logout, on top of Firebase's own persistence cleanup.
    await clearSecureAuthSession();

    // Logout ends the session explicitly, so the device should not keep the
    // photo vault key: it stays recoverable from the backend after a fresh
    // sign-in. Best effort — a storage failure must never block logout.
    if (uid) {
      try {
        await deleteVaultKey(uid);
      } catch {
        // Intentionally ignored: the user is already signed out.
      }
    }
  });
}

/**
 * Subscribes to auth state changes. Returns the unsubscribe function.
 */
export function subscribeToAuthState(
  callback: (user: User | null) => void,
): () => void {
  return onAuthStateChanged(auth, callback);
}
