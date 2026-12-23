/**
 * Wraps a subscribe function so any callback that fires AFTER this specific
 * invocation's cleanup has run is silently ignored — closing a race the
 * subscription's own `unsubscribe()` return value cannot close by itself.
 *
 * Firestore's listener (un)registration is dispatched through one
 * serialized internal async queue, so calling `unsubscribe()` only ENQUEUES
 * removal — it does not synchronously guarantee no further callback fires.
 * If an effect's identity (e.g. `${uid}:${date}`) repeats across two
 * DISTINCT invocations in a fast A -> B -> A sequence (same uid, no
 * component remount — e.g. the diary modal's prev/next-day buttons, or a
 * timezone rollover), the FIRST "A" invocation's still-in-flight callback
 * can fire after the THIRD "A" invocation has already started, with an
 * identity string indistinguishable from the current one. An owner-key
 * comparison alone cannot tell the two apart, since it compares by VALUE.
 *
 * `cancelled` here is a per-INVOCATION closure flag instead — it can never
 * collide across two distinct `cancellableSubscribe` calls, even when
 * their derived string key does (`docs/audits/
 * visual-integrity-foundation-hardening.md` §27 / `visual-integrity-
 * global-adoption.md`, Etapa 3 foundation-pendency #3, generalized in
 * Etapa 3.1 to close the same gap for `weeklyLogs`).
 *
 * Extracted here (rather than hand-rolled inline, as it originally was in
 * three places in `NutritionShell.tsx`) so this exact mechanism has one
 * real behavioral test suite, with controlled callbacks — no Firestore or
 * React runtime needed.
 */
export function cancellableSubscribe<TData>(
  subscribe: (onData: (data: TData) => void, onError: (error: unknown) => void) => () => void,
  onData: (data: TData) => void,
  onError: (error: unknown) => void,
): () => void {
  let cancelled = false;
  const unsubscribe = subscribe(
    (data) => { if (!cancelled) onData(data); },
    (error) => { if (!cancelled) onError(error); },
  );
  return () => { cancelled = true; unsubscribe(); };
}
