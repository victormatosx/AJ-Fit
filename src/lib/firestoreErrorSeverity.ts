/**
 * Classifies a Firestore (or Firestore-shaped) error as a DEFINITIVE
 * invalidation (access revoked, account no longer authorized) vs. a
 * TRANSIENT failure (network blip, momentary unavailability) — using the
 * error's own `.code`, never a blanket "any error is definitive" or "any
 * error is transient" rule.
 *
 * `permission-denied`/`unauthenticated` are the only codes Firestore uses
 * for "the server is telling us, with certainty, that this read is not and
 * will not be allowed" — every other code (`unavailable`,
 * `deadline-exceeded`, `cancelled`, `aborted`, `resource-exhausted`,
 * `internal`, `unknown`, ...) describes a condition that can clear up on
 * its own or on retry, so none of them justify discarding already-retained
 * content (`docs/audits/visual-integrity-foundation-hardening.md` §1).
 *
 * Duck-typed (`(error as { code?: string }).code`) rather than importing
 * `FirestoreError` — this is also called from a plain promise rejection
 * (`resolveNutritionPhysicalContext`), which may not throw a real
 * `FirestoreError` instance; duck-typing degrades safely to "not
 * definitive" when `.code` is absent, which is the correct conservative
 * default (never invalidate on a guess).
 */
export function isDefinitiveFirestoreError(error: unknown): boolean {
  const code = (error as { code?: unknown } | null | undefined)?.code;
  return code === 'permission-denied' || code === 'unauthenticated';
}
