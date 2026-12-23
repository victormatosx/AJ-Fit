/**
 * The single place that obtains the JS wrapper of the Google Sign-In native
 * library.
 *
 * It uses a synchronous, function-scoped `require` — NOT `import()`:
 *
 * - Evaluating the wrapper calls `TurboModuleRegistry.getEnforcing('RNGoogleSignin')`,
 *   which throws when the native module is absent (Expo Go, or a development
 *   build made before the package was added). Because the `require` runs only
 *   when the provider asks for it — after it probed that the native module is
 *   registered — the wrapper is never evaluated at startup and cannot crash it.
 * - In a development client the bundle is requested with `lazy=true`, and Expo
 *   then turns every `import()` into a separate chunk that is fetched from the
 *   Metro server at the moment it runs. A failed or slow fetch used to be
 *   swallowed and shown on the login screen as "Google indisponível", even
 *   though the native module was present. A `require` is part of the main
 *   bundle, so signing in with Google never depends on the dev server.
 *
 * Kept in its own file so tests can replace it (`vi.mock` does not intercept a
 * bare `require`).
 */
export type GoogleSigninModule = typeof import('@react-native-google-signin/google-signin');

export function requireGoogleSigninModule(): GoogleSigninModule {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- intentional, see above
  return require('@react-native-google-signin/google-signin') as GoogleSigninModule;
}
