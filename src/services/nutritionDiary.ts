import { sendDiaryCommandResult, usesTransactionalDiary, type DiaryMutationResult } from './nutritionDiaryProtocol';
import { emitNutritionActivityRegistered } from '../nutrition/streakActivitySignal';
import {
  collection, doc, documentId, endAt, getDoc as navSdkGetDoc, getDocFromServer as navSdkGetDocFromServer, getDocs as navSdkGetDocs, onSnapshot as navSdkOnSnapshot, orderBy, query, runTransaction, serverTimestamp, startAt, Timestamp,
  type Unsubscribe,
} from 'firebase/firestore';
import { instrumentFirestoreRead, instrumentFirestoreSnapshot } from '../lib/navigationPerfFirestore';
import { logDebug } from '../lib/logger';
import { db } from '../lib/firebase';
import { nutrientsForGrams, rescaleLoggedNutrition, roundNutritionValues } from '../nutrition/catalog/math';
import { deviceTimeZone, todayLocalDate } from '../nutrition/ui/localDate';
import { emptyTotals, sumItemTotals } from '../nutrition/ui/diaryModel';
import { loadCatalogFood, loadCustomFood } from './nutritionFoods';
import { loadFoodLogEntry } from './foodLogCatalog';
import { loadNutritionRecipe, calculateStoredRecipeBreakdown } from './nutritionRecipes';
import {
  isFoodUsageEligibleSource, recordFoodUsageConfirmed, recordFoodUsageRemoved, reconcileFoodUsageForCompleteDay,
  type ReconcilableDiaryItem,
} from '../nutrition/foodLog/foodUsageIndex';
import type {
  NutritionCatalogLoggedFoodItem, NutritionDailyLog, NutritionFoodNutritionValues, NutritionLoggedFoodItem,
  NutritionLoggedFoodSource, NutritionLoggedMeal, NutritionMealSlot, NutritionTotals,
} from '../types/nutrition';

const getDoc = instrumentFirestoreRead('nutrition-diary', 'nutrition', navSdkGetDoc);
const getDocs = instrumentFirestoreRead('nutrition-diary', 'nutrition', navSdkGetDocs);
const getDocFromServer = instrumentFirestoreRead('nutrition-diary', 'nutrition', navSdkGetDocFromServer);
const onSnapshot = instrumentFirestoreSnapshot('nutrition-diary', 'nutrition', navSdkOnSnapshot);


export type NutritionDailyLogDoc = NutritionDailyLog<Timestamp>;
type LoggedItemDoc = NutritionLoggedFoodItem<Timestamp>;

/**
 * A day's meals live one-per-document (`meals/{slot}`), each meal's foods
 * one-per-document (`meals/{slot}/items/{itemId}`) — NOT as nested arrays
 * on the day doc. Six meals x six items each, revalidated in full on every
 * write, blew past Firestore Rules' 1000-expression-per-write budget when
 * the whole day was one document (round brief part 1 §6); splitting bounds
 * every write to one item (or one meal's aggregate), regardless of how much
 * else is logged that day. `loadDiaryDay`/`subscribeToDiaryDay` recompose
 * the same `NutritionDailyLogDoc` shape callers always had, so the rest of
 * the app (weekly summary, NutritionHome, diary UI) is unaffected.
 */
function dayRef(uid: string, localDate: string) { return doc(db, 'users', uid, 'nutritionDailyLogs', localDate); }
function mealsColl(uid: string, localDate: string) { return collection(db, 'users', uid, 'nutritionDailyLogs', localDate, 'meals'); }
function mealRef(uid: string, localDate: string, slot: NutritionMealSlot) { return doc(mealsColl(uid, localDate), slot); }
function itemsColl(uid: string, localDate: string, slot: NutritionMealSlot) {
  return collection(db, 'users', uid, 'nutritionDailyLogs', localDate, 'meals', slot, 'items');
}
function itemRef(uid: string, localDate: string, slot: NutritionMealSlot, itemId: string) {
  return doc(itemsColl(uid, localDate, slot), itemId);
}
function newItemId() { return doc(collection(db, 'users')).id; }

/** F-04 (Etapa 7) — carries the diary item's own frozen `snapshot.name` through to `reconcileFoodUsageForCompleteDay`, letting it seed/enrich `metadataByFoodId` for `food_log_catalog`-sourced items at zero extra read cost (the name is already part of the data this function received for its own purposes). */
function toReconcilable(item: LoggedItemDoc): ReconcilableDiaryItem & LoggedItemDoc {
  return { ...item, name: item.snapshot?.name };
}

/**
 * Etapa 7 (reconciliation passive-safety, final-audit §5) — "completo" is
 * not the same guarantee as "atual/autoritativo": a snapshot can be a
 * complete scope (every meal/item resolved) while still being served from
 * the SDK's local cache (`fromCache`) or reflecting an unconfirmed local
 * write (`hasPendingWrites`) — neither proves the absence of an item is a
 * genuine server-confirmed deletion rather than a read that simply hasn't
 * caught up yet. Reusing metadata already returned by every read/listener
 * below — no new query, no new listener, exactly the existing calls.
 */
function snapshotIsAuthoritative(snap: { metadata: { fromCache: boolean; hasPendingWrites: boolean } }): boolean {
  return !snap.metadata.fromCache && !snap.metadata.hasPendingWrites;
}

/**
 * Etapa 9 (reconciliation-fix) — dev-only diagnostic for exactly the gap
 * the incident analysis identified: `fromCache`/`hasPendingWrites` alone
 * answer "é autoritativo" (per Firestore's own metadata), never "é atual
 * em relação a uma mutação confirmada por este dispositivo". Logged at
 * the one place each call site already KNOWS these flags, right before
 * deciding whether to call `reconcileFoodUsageForCompleteDay` at all —
 * `reconcileFoodUsageForCompleteDay` itself never receives a call when
 * this logs a skip, so its own logs can't show the skip reason.
 */
function logReconciliationSkippedIfStale(
  origin: string, uid: string, localDate: string, authoritative: boolean, detail: Record<string, boolean>,
): void {
  if (authoritative) return;
  logDebug('food-usage-index', 'reconciliation_skipped_stale_snapshot', { uid, origin, localDate, ...detail });
}

async function loadMealItemsSnap(uid: string, localDate: string, slot: NutritionMealSlot) {
  return getDocs(itemsColl(uid, localDate, slot));
}
async function loadMealItems(uid: string, localDate: string, slot: NutritionMealSlot): Promise<LoggedItemDoc[]> {
  const snap = await loadMealItemsSnap(uid, localDate, slot);
  return snap.docs.map((item) => item.data() as LoggedItemDoc);
}

/**
 * Read order matters: revision BEFORE items. If another writer commits
 * between these two reads, the items query already reflects that writer's
 * result, but the revision captured here still predates it — so the
 * transaction below will see a mismatch and retry with a fresh read instead
 * of silently computing from a consistent-looking but incomplete items list.
 * Reading items first (then revision) can hide exactly this case: the
 * revision read after the fact would already match the new items, so the
 * transaction would wrongly treat a stale `oldItems` snapshot as current.
 */
async function loadMealRevision(uid: string, localDate: string, slot: NutritionMealSlot, fromServer = false): Promise<number> {
  const snap = await (fromServer ? getDocFromServer : getDoc)(mealRef(uid, localDate, slot));
  return snap.exists() ? ((snap.data() as { itemsRevision?: number }).itemsRevision ?? 0) : 0;
}
async function loadMealSnapshot(uid: string, localDate: string, slot: NutritionMealSlot): Promise<{ revision: number; items: LoggedItemDoc[] }> {
  const revision = await loadMealRevision(uid, localDate, slot);
  const items = await loadMealItems(uid, localDate, slot);
  return { revision, items };
}

/**
 * Thrown (and caught) only inside the retry loops below — never surfaced to
 * callers. Signals "the meal changed between our pre-transaction item read
 * and the transaction itself"; the loop re-reads and recomputes from
 * scratch rather than committing a write based on a stale item list.
 */
class DiaryConcurrentModificationError extends Error {
  constructor() { super('DIARY_CONCURRENT_MODIFICATION'); }
}
const MAX_DIARY_CONCURRENCY_RETRIES = 5;

async function loadDayMeals(uid: string, localDate: string): Promise<{ meals: NutritionLoggedMeal<Timestamp>[]; authoritative: boolean }> {
  const mealsSnap = await getDocs(mealsColl(uid, localDate));
  let authoritative = snapshotIsAuthoritative(mealsSnap);
  const meals = await Promise.all(mealsSnap.docs.map(async (mealDoc) => {
    const data = mealDoc.data() as { slot: NutritionMealSlot; totals: NutritionTotals; followedRecommendedOptionId?: string | null };
    const itemsSnap = await loadMealItemsSnap(uid, localDate, data.slot);
    if (!snapshotIsAuthoritative(itemsSnap)) authoritative = false;
    const items = itemsSnap.docs.map((item) => item.data() as LoggedItemDoc);
    return { slot: data.slot, items, totals: data.totals, followedRecommendedOptionId: data.followedRecommendedOptionId ?? null };
  }));
  return { meals: meals.filter((meal) => meal.items.length > 0), authoritative };
}

export async function loadDiaryDay(uid: string, localDate: string): Promise<NutritionDailyLogDoc | null> {
  const snap = await getDoc(dayRef(uid, localDate));
  const dayAuthoritative = snapshotIsAuthoritative(snap);
  if (!snap.exists()) {
    // Same "complete scope" case as `subscribeToDiaryDay`'s `!dayData`
    // branch below — destructive reconciliation is only safe once this
    // read is also confirmed authoritative (see `snapshotIsAuthoritative`'s
    // doc comment); a cache-only/pending read is skipped, never acted on
    // with a non-destructive fallback — section 5.2 of the final audit's
    // refinement brief: "ignore a atualização ambígua".
    logReconciliationSkippedIfStale('loadDiaryDay', uid, localDate, dayAuthoritative, { fromCache: snap.metadata.fromCache, hasPendingWrites: snap.metadata.hasPendingWrites });
    if (dayAuthoritative) void reconcileFoodUsageForCompleteDay(uid, localDate, [], 'loadDiaryDay').catch(() => undefined);
    return null;
  }
  const { meals, authoritative: mealsAuthoritative } = await loadDayMeals(uid, localDate);
  logReconciliationSkippedIfStale('loadDiaryDay', uid, localDate, dayAuthoritative && mealsAuthoritative, { dayAuthoritative, mealsAuthoritative });
  if (dayAuthoritative && mealsAuthoritative) {
    void reconcileFoodUsageForCompleteDay(uid, localDate, meals.flatMap((meal) => meal.items.map(toReconcilable)), 'loadDiaryDay').catch(() => undefined);
  }
  return { ...(snap.data() as Omit<NutritionDailyLogDoc, 'meals'>), meals };
}

/**
 * Live for the one focused day (bounded to <= 6 meals, each with its own
 * item listener) — multi-device edits to the day being actively viewed
 * reflect immediately. `subscribeToDiaryWeek` below deliberately does NOT
 * hold this many nested listeners for 7 days at once; see its own comment.
 */
export function subscribeToDiaryDay(
  uid: string, localDate: string, onDay: (day: NutritionDailyLogDoc | null) => void, onError?: (error: unknown) => void,
): Unsubscribe {
  let dayData: Omit<NutritionDailyLogDoc, 'meals'> | null = null;
  // The day doc and its meals subcollection are independent listeners with
  // no ordering guarantee between them. Without this flag, a meals snapshot
  // that resolves first would call `onDay` through the `!dayData` branch
  // below — reporting "no entries logged" (or an incomplete item list) even
  // though items already exist, then silently replacing that with the real
  // content once the day doc's own first snapshot lands a moment later.
  // Withholding every `onDay` call until the day doc has been heard from at
  // least once makes the first call ALWAYS the authoritative resolution —
  // callers (`NutritionShell`'s `todayDiary`/`diaryLoaded`) can treat "onDay
  // was called" as "this identity is loaded" with no separate race to guard.
  let dayReceived = false;
  // A THIRD instance of the same shape of race, one level up from
  // `mealItemsReceived`: `dayReceived` alone does not guarantee the meals
  // COLLECTION listener has delivered its own first snapshot yet. If the
  // day doc resolves (e.g. from cache, near-instant) before the meals
  // collection query completes (e.g. requires a server round-trip),
  // `mealMeta` is simply EMPTY at that moment — indistinguishable, without
  // this flag, from "this day genuinely has no meals". `emit()` would
  // otherwise report `meals: []` (a real meal's data momentarily reported
  // as zero/absent) until the meals-collection listener catches up.
  let mealsReceived = false;
  const mealMeta = new Map<string, { totals: NutritionTotals; followedRecommendedOptionId: string | null }>();
  const mealItems = new Map<string, LoggedItemDoc[]>();
  // A SECOND, deeper instance of the same race `dayReceived` guards against:
  // the meals-collection listener can resolve a slot (with real totals)
  // before THAT slot's own items sub-collection listener has delivered its
  // first snapshot. Without this set, `emit()` would read
  // `mealItems.get(slot) ?? []` as a genuine "0 items" for that slot —
  // `.filter((meal) => meal.items.length > 0)` then drops it from the
  // output entirely, so a meal that DOES have logged items is reported as
  // not-logged for one or more intermediate emits, then "pops in" once its
  // item listener catches up. Withholding `emit()` until every slot
  // currently in `mealMeta` has an entry here makes every ACTUAL `onDay`
  // call reflect the full, consistent picture — never a partial one.
  const mealItemsReceived = new Set<string>();
  const itemUnsubs = new Map<string, Unsubscribe>();
  // Etapa 7 (reconciliation passive-safety) — per-listener authority flags,
  // independent of the visual-emission gating above (`dayReceived`/
  // `mealsReceived`/`mealItemsReceived`, all UNCHANGED — the diary's visual
  // behavior never depends on these). `allAuthoritative()` is consulted
  // ONLY to decide whether this particular emit may also reconcile
  // destructively; `onDay(...)` itself fires exactly as before regardless.
  let dayAuthoritative = false;
  let mealsAuthoritative = false;
  const itemAuthoritativeBySlot = new Map<string, boolean>();
  function allAuthoritative(): boolean {
    if (!dayAuthoritative || !mealsAuthoritative) return false;
    for (const slot of mealMeta.keys()) {
      if (!itemAuthoritativeBySlot.get(slot)) return false;
    }
    return true;
  }

  function emit() {
    if (!dayReceived || !mealsReceived) return;
    if (!dayData) {
      onDay(null);
      // A day doc that never existed (or was emptied back to it) IS a
      // complete "zero items" scope for this date — but still only
      // authoritative, and therefore safe to reconcile destructively
      // (complementary audit §4/§10), once `dayAuthoritative` confirms this
      // particular read isn't cache-only/pending (final audit §5).
      logReconciliationSkippedIfStale('subscribeToDiaryDay', uid, localDate, dayAuthoritative, { dayAuthoritative });
      if (dayAuthoritative) void reconcileFoodUsageForCompleteDay(uid, localDate, [], 'subscribeToDiaryDay').catch(() => undefined);
      return;
    }
    for (const slot of mealMeta.keys()) {
      if (!mealItemsReceived.has(slot)) return;
    }
    const meals = [...mealMeta.entries()]
      .map(([slot, meta]) => ({ slot: slot as NutritionMealSlot, items: mealItems.get(slot) ?? [], ...meta }))
      .filter((meal) => meal.items.length > 0);
    onDay({ ...dayData, meals });
    // Reached only once every meal's item listener has delivered its own
    // first snapshot (the guards above) — this IS the full day, never a
    // partial view, but reconciliation stays gated on authority too: a
    // complete-but-cached-or-pending scope must not drive a destructive
    // removal (final audit §5 — "completude não é equivalente a
    // atualidade ou autoridade"). Etapa 9: even when authoritative, the
    // ADD/remove decision itself is now also protected inside
    // `reconcileFoodUsageForCompleteDay` against causal staleness — see
    // its own doc comment and
    // `docs/audits/food-search-personalization-reconciliation-fix.md`.
    const authoritative = allAuthoritative();
    logReconciliationSkippedIfStale('subscribeToDiaryDay', uid, localDate, authoritative, { dayAuthoritative, mealsAuthoritative });
    if (authoritative) {
      void reconcileFoodUsageForCompleteDay(uid, localDate, meals.flatMap((meal) => meal.items.map(toReconcilable)), 'subscribeToDiaryDay').catch(() => undefined);
    }
  }

  const unsubDay = onSnapshot(dayRef(uid, localDate), { includeMetadataChanges: true }, (snap) => {
    dayData = snap.exists() ? (snap.data() as Omit<NutritionDailyLogDoc, 'meals'>) : null;
    dayReceived = true;
    dayAuthoritative = snapshotIsAuthoritative(snap);
    emit();
  }, onError);

  const unsubMeals = onSnapshot(mealsColl(uid, localDate), { includeMetadataChanges: true }, (snap) => {
    mealsReceived = true;
    mealsAuthoritative = snapshotIsAuthoritative(snap);
    const seenSlots = new Set<string>();
    for (const mealDoc of snap.docs) {
      const slot = mealDoc.id;
      seenSlots.add(slot);
      const data = mealDoc.data() as { totals: NutritionTotals; followedRecommendedOptionId?: string | null };
      mealMeta.set(slot, { totals: data.totals, followedRecommendedOptionId: data.followedRecommendedOptionId ?? null });
      if (!itemUnsubs.has(slot)) {
        itemUnsubs.set(slot, onSnapshot(itemsColl(uid, localDate, slot as NutritionMealSlot), { includeMetadataChanges: true }, (itemsSnap) => {
          mealItems.set(slot, itemsSnap.docs.map((item) => item.data() as LoggedItemDoc));
          mealItemsReceived.add(slot);
          itemAuthoritativeBySlot.set(slot, snapshotIsAuthoritative(itemsSnap));
          emit();
        }, onError));
      }
    }
    for (const slot of [...itemUnsubs.keys()]) {
      if (!seenSlots.has(slot)) {
        itemUnsubs.get(slot)!();
        itemUnsubs.delete(slot);
        mealMeta.delete(slot);
        mealItems.delete(slot);
        // A slot that disappears and later reappears (same fixed enum
        // value, e.g. 'breakfast') must wait for its OWN fresh item
        // snapshot again before being considered ready — not be treated as
        // already-received from its previous occurrence.
        mealItemsReceived.delete(slot);
        itemAuthoritativeBySlot.delete(slot);
      }
    }
    emit();
  }, onError);

  return () => {
    unsubDay();
    unsubMeals();
    for (const unsub of itemUnsubs.values()) unsub();
  };
}

/**
 * One listener for the day-range query — stays live for the day docs'
 * aggregate totals — but re-fetches each changed day's meal/item detail
 * with one-shot reads rather than keeping up to 7 days x 6 meals of nested
 * listeners open at once (the live, deep-nested version is reserved for
 * the single focused day in `subscribeToDiaryDay` above).
 */
export function subscribeToDiaryWeek(
  uid: string, weekStartLocalDate: string, weekEndLocalDate: string,
  onDays: (days: NutritionDailyLogDoc[]) => void, onError?: (error: unknown) => void,
): Unsubscribe {
  let cancelled = false;
  const unsubscribe = onSnapshot(
    query(
      collection(db, 'users', uid, 'nutritionDailyLogs'),
      orderBy(documentId()),
      startAt(weekStartLocalDate),
      endAt(weekEndLocalDate),
    ),
    { includeMetadataChanges: true },
    (snapshot) => {
      const rangeAuthoritative = snapshotIsAuthoritative(snapshot);
      void Promise.all(snapshot.docs.map(async (dayDoc) => {
        const { meals, authoritative } = await loadDayMeals(uid, dayDoc.id);
        return { day: { ...(dayDoc.data() as Omit<NutritionDailyLogDoc, 'meals'>), meals }, authoritative: rangeAuthoritative && authoritative };
      })).then((resolved) => {
        if (cancelled) return;
        onDays(resolved.map((entry) => entry.day));
        // Each day here came from `loadDayMeals` — every meal slot and item
        // for that ONE day, same completeness guarantee as
        // `subscribeToDiaryDay`/`loadDiaryDay` (just via one-shot reads
        // instead of a live listener) — but, same as there, reconciliation
        // is gated on the combined day-range + meals + items authority
        // flag, one date at a time (final audit §5).
        for (const { day, authoritative } of resolved) {
          logReconciliationSkippedIfStale('subscribeToDiaryWeek', uid, day.localDate, authoritative, { rangeAuthoritative });
          if (authoritative) void reconcileFoodUsageForCompleteDay(uid, day.localDate, day.meals.flatMap((meal) => meal.items.map(toReconcilable)), 'subscribeToDiaryWeek').catch(() => undefined);
        }
      })
        .catch((error) => { if (!cancelled) onError?.(error); });
    },
    (error) => { if (!cancelled) onError?.(error); },
  );
  return () => { cancelled = true; unsubscribe(); };
}

/**
 * The ONLY source of nutrient values for a logged item — always re-read
 * from the live, authoritative document (global catalog food, the user's
 * own current custom food, or a fresh recipe recalculation), never from a
 * client-held number (round brief part 1 §3). Mirrors the same pattern
 * `calculateStoredRecipeBreakdown` already uses for Recipes
 * (`07_backend/firestore_schema.md` §6: Rules can't prove a derived sum,
 * shared trusted computation is the authority instead).
 */
export async function resolveAuthoritativeFoodNutrition(
  uid: string, source: NutritionLoggedFoodSource, foodId: string,
): Promise<{ name: string; nutritionPer100g: NutritionFoodNutritionValues }> {
  if (source === 'catalog_food') {
    const food = await loadCatalogFood(foodId);
    if (!food) throw new Error('DIARY_FOOD_NOT_FOUND');
    return { name: food.name, nutritionPer100g: food.nutritionPer100g };
  }
  if (source === 'custom_food') {
    const food = await loadCustomFood(uid, foodId);
    if (!food) throw new Error('DIARY_FOOD_NOT_FOUND');
    return { name: food.name, nutritionPer100g: food.nutritionPer100g };
  }
  if (source === 'food_log_catalog') {
    const food = await loadFoodLogEntry(foodId);
    if (!food) throw new Error('DIARY_FOOD_NOT_FOUND');
    return { name: food.name, nutritionPer100g: food.nutritionPer100g };
  }
  if (source === 'plan_snapshot') throw new Error('DIARY_SNAPSHOT_REQUIRES_REFERENCE');
  const recipe = await loadNutritionRecipe(uid, foodId);
  if (!recipe) throw new Error('DIARY_FOOD_NOT_FOUND');
  // `per100g` honors `finalWeightG` when the recipe has one — logging the
  // SAME recipe by grams must use the cooked weight, not the raw
  // ingredient sum, whenever the user told us they differ (water loss/gain
  // during preparation, round brief §5).
  const { per100g } = await calculateStoredRecipeBreakdown(uid, foodId);
  return { name: recipe.name, nutritionPer100g: per100g };
}

/** Used only to CREATE a new item — resolves the live, authoritative source. Editing an existing item's quantity must never call this; see `rescaleExistingItem` below. */
async function buildLoggedItem(
  uid: string, source: Exclude<NutritionLoggedFoodSource, 'plan_snapshot'>, foodId: string, grams: number, id?: string, loggedUnit?: string | null,
): Promise<LoggedItemDoc> {
  const { name, nutritionPer100g } = await resolveAuthoritativeFoodNutrition(uid, source, foodId);
  const rounded = roundNutritionValues(nutrientsForGrams(nutritionPer100g, grams));
  return {
    id: id ?? newItemId(), foodId, grams, source,
    snapshot: { name, kcal: rounded.kcal, proteinG: rounded.proteinG, carbsG: rounded.carbsG, fatG: rounded.fatG,
      ...(rounded.fiberG != null ? { fiberG: rounded.fiberG } : {}) },
    snapshotPer100g: { kcal: nutritionPer100g.kcal, proteinG: nutritionPer100g.proteinG, carbsG: nutritionPer100g.carbsG, fatG: nutritionPer100g.fatG,
      ...(nutritionPer100g.fiberG != null ? { fiberG: nutritionPer100g.fiberG } : {}) },
    loggedAt: Timestamp.now(),
    // Display/history only — the number above (`grams`) is always what the per-100g math actually
    // used; omitted entirely (never stored as 'g') so a plain-grams entry stays byte-identical to
    // every item written before this field existed.
    ...(loggedUnit ? { loggedUnit } : {}),
  };
}

/**
 * Used only to EDIT an existing item's quantity — rescales from the item's
 * OWN frozen `snapshot`/`snapshotPer100g`, never from `foodId`'s current
 * document. Pure and synchronous (no Firestore read), so it is safe to call
 * from inside `replaceMealItemsOnMeal`'s retry loop. A legacy item (logged
 * before `snapshotPer100g` existed) is upgraded in place: its basis is
 * derived once from the stored amount and persisted on the returned item,
 * so no separate migration is ever required.
 */
function rescaleExistingItem(existing: NutritionCatalogLoggedFoodItem<Timestamp>, grams: number): LoggedItemDoc {
  const { name, ...amount } = existing.snapshot;
  const { amount: rescaled, per100g } = rescaleLoggedNutrition({ amount, grams: existing.grams, per100g: existing.snapshotPer100g }, grams);
  return {
    ...existing, grams,
    snapshot: { name, kcal: rescaled.kcal, proteinG: rescaled.proteinG, carbsG: rescaled.carbsG, fatG: rescaled.fatG,
      ...(rescaled.fiberG != null ? { fiberG: rescaled.fiberG } : {}) },
    snapshotPer100g: { kcal: per100g.kcal, proteinG: per100g.proteinG, carbsG: per100g.carbsG, fatG: per100g.fatG,
      ...(per100g.fiberG != null ? { fiberG: per100g.fiberG } : {}) },
  };
}

function subtractTotals(a: NutritionTotals, b: NutritionTotals): NutritionTotals {
  return { kcal: a.kcal - b.kcal, proteinG: a.proteinG - b.proteinG, carbsG: a.carbsG - b.carbsG, fatG: a.fatG - b.fatG, fiberG: a.fiberG - b.fiberG };
}
function addTotals(a: NutritionTotals, b: NutritionTotals): NutritionTotals {
  return { kcal: a.kcal + b.kcal, proteinG: a.proteinG + b.proteinG, carbsG: a.carbsG + b.carbsG, fatG: a.fatG + b.fatG, fiberG: a.fiberG + b.fiberG };
}

/**
 * Replaces one meal's full item list (used by every write below — add,
 * edit-grams, remove and log-a-recommended-option are all "here is the
 * meal's new item set"). Firestore transactions can't run queries (only
 * get-by-reference), so the meal's current items are enumerated with a
 * one-shot query BEFORE the transaction — but that reintroduces a real race:
 * two overlapping calls (double-tap, two devices) can each compute their
 * own "old items + my change" from the same pre-transaction snapshot, and
 * whichever transaction commits last overwrites the meal's aggregate with a
 * total that silently drops the other call's item, even though both item
 * documents physically exist (round-brief-production-audit §4, P2-01).
 *
 * Guarded with `itemsRevision`, a counter on the meal doc bumped on every
 * write: the pre-transaction read also captures the revision it saw, and
 * the transaction re-reads the meal doc and aborts-and-retries (from a
 * fresh read, not a stale closure) if the revision no longer matches —
 * turning the silent lost update into a bounded retry loop. No cross-user
 * contention is possible (this only ever touches the caller's own diary),
 * so a handful of retries is enough; exhausting them bubbles up a real
 * error rather than ever committing on stale data.
 *
 * Always resets `followedRecommendedOptionId` to null unless the caller
 * passes one explicitly — any manual edit stops counting as "followed"
 * (round brief §7).
 */
async function replaceMealItemsOnMeal(
  uid: string, localDate: string, slot: NutritionMealSlot,
  computeNewItems: (oldItems: readonly LoggedItemDoc[]) => LoggedItemDoc[],
  followedRecommendedOptionId: string | null = null,
): Promise<void> {
  const ref = dayRef(uid, localDate);
  const meal = mealRef(uid, localDate, slot);
  for (let attempt = 0; attempt < MAX_DIARY_CONCURRENCY_RETRIES; attempt += 1) {
    const { revision: expectedRevision, items: oldItems } = await loadMealSnapshot(uid, localDate, slot);
    const newItems = computeNewItems(oldItems);
    const oldIds = new Set(oldItems.map((item) => item.id));
    const newIds = new Set(newItems.map((item) => item.id));
    const removedIds = [...oldIds].filter((id) => !newIds.has(id));
    const newTotals = sumItemTotals(newItems);
    try {
      await runTransaction(db, async (transaction) => {
        const [daySnap, mealSnap] = await Promise.all([transaction.get(ref), transaction.get(meal)]);
        const currentRevision = mealSnap.exists() ? ((mealSnap.data() as { itemsRevision?: number }).itemsRevision ?? 0) : 0;
        if (currentRevision !== expectedRevision) throw new DiaryConcurrentModificationError();
        const dayData = daySnap.exists() ? daySnap.data() as Omit<NutritionDailyLogDoc, 'meals'> : null;
        const oldMealTotals = mealSnap.exists() ? (mealSnap.data() as { totals: NutritionTotals }).totals : emptyTotals();
        const newDayTotals = addTotals(subtractTotals(dayData?.totals ?? emptyTotals(), oldMealTotals), newTotals);
        const newDayCount = (dayData?.loggedItemCount ?? 0) - oldItems.length + newItems.length;

        for (const id of removedIds) transaction.delete(itemRef(uid, localDate, slot, id));
        for (const item of newItems) transaction.set(itemRef(uid, localDate, slot, item.id), item);

        // Never delete the meal doc once it carries a revision — a raw delete has
        // no payload to check, so Rules cannot tell an informed clear-to-zero from
        // a stale client blindly deleting over a fresh concurrent write. Setting it
        // to an empty, still-revisioned doc instead keeps the optimistic-concurrency
        // chain alive and closes that gap (Rules deny delete once `itemsRevision`
        // is present; see firestore.rules). Already invisible in the UI either way
        // — `loadDayMeals`/`subscribeToDiaryDay` filter out meals with no items.
        transaction.set(meal, { slot, totals: newTotals, followedRecommendedOptionId, itemsRevision: currentRevision + 1 });

        if (dayData) {
          transaction.update(ref, { totals: newDayTotals, loggedItemCount: newDayCount, updatedAt: serverTimestamp() });
        } else {
          transaction.set(ref, {
            localDate, timezone: deviceTimeZone(), totals: newDayTotals, loggedItemCount: newDayCount,
            createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
          });
        }
      });
      return;
    } catch (error) {
      if (attempt < MAX_DIARY_CONCURRENCY_RETRIES - 1) {
        if (error instanceof DiaryConcurrentModificationError) continue;
        // A commit-time revision rejection can surface as permission-denied
        // before the SDK retries its callback. Never infer a conflict from
        // that code alone, or from a cached meal document.
        if (typeof error === 'object' && error !== null && 'code' in error
          && (error.code === 'permission-denied' || error.code === 'firestore/permission-denied')) {
          let currentRevision: number;
          try {
            currentRevision = await loadMealRevision(uid, localDate, slot, true);
          } catch {
            throw error;
          }
          if (Number.isSafeInteger(currentRevision) && currentRevision > expectedRevision) continue;
        }
      }
      throw error;
    }
  }
}

/**
 * Feeds the local food-usage index (`foodUsageIndex.ts`) from a CONFIRMED
 * `add`/`edit` outcome — called regardless of `replayed`. Idempotency is the
 * index's own job (keyed by `itemId`+`revision`), never this call site's —
 * see the implementation report's "replay and revision" section for why
 * skipping on `replayed: true` would be wrong (a confirmed-but-never-locally-
 * recorded item, replayed back after a dropped connection, must still be
 * incorporated).
 */
/**
 * F-08 (Etapa 7, final-audit finding) — this helper assumes the diary
 * mutation produced AT MOST ONE relevant item (`result.itemIds[0]`). That
 * premise holds for every caller today — `addDiaryFood`, `updateDiaryEntryGrams`,
 * `updateDiaryItemQuantity` — none of which ever sends `action: 'register_option'`,
 * the ONLY backend action that can return more than one `itemIds` entry
 * (confirmed by reading `functions/src/nutrition/diary/mutate.ts`: every
 * other action resolves exactly one item). The guard below enforces that
 * premise instead of merely documenting it: if a future caller ever reuses
 * this helper for a multi-item result, it now safely no-ops (recording
 * nothing, rather than silently guessing which of several items `context`
 * describes and mis-attributing it) until that caller is updated to report
 * each item individually.
 */
function recordConfirmedFoodUsage(
  uid: string, result: DiaryMutationResult, context: { source: NutritionLoggedFoodSource; foodId: string; localDate: string; revision: number },
): void {
  if (result.itemIds.length > 1) return;
  const itemId = result.itemIds[0];
  if (!itemId || !isFoodUsageEligibleSource(context.source)) return;
  void recordFoodUsageConfirmed(uid, {
    itemId, foodId: context.foodId, source: context.source, localDate: context.localDate, revision: context.revision,
  }).catch(() => undefined);
}

export async function addDiaryFood(
  uid: string, localDate: string, slot: NutritionMealSlot, source: NutritionLoggedFoodSource, foodId: string, grams: number,
  loggedUnit?: string | null,
): Promise<DiaryMutationResult> {
  if (source === 'plan_snapshot') throw new Error('DIARY_SNAPSHOT_REQUIRES_REFERENCE');
  if (await usesTransactionalDiary(uid)) {
    // The transactional backend command doesn't carry a display unit yet — out of scope for this
    // fix (it only ever runs for an account already enrolled by some OTHER flow; the legacy direct
    // write below is what every unenrolled account, including a freshly-registered one, actually
    // uses). Never silently drops data: there is nothing to drop, this path stays exactly as before.
    const result = await sendDiaryCommandResult(uid, { action: 'add', localDate, timezone: deviceTimeZone(), slot, source, foodId, quantity: grams });
    // Strictly after the write resolved, on BOTH paths: tells the daily
    // activity streak that a new inclusion happened, so the flame refreshes
    // without waiting for a foreground. Carries no state and never throws
    // into this path (see `streakActivitySignal`) — the authoritative fact is
    // always re-read from `streakNutritionDays`, never incremented locally.
    emitNutritionActivityRegistered();
    recordConfirmedFoodUsage(uid, result, { source, foodId, localDate, revision: 0 });
    return result;
  }
  const item = await buildLoggedItem(uid, source, foodId, grams, undefined, loggedUnit);
  await replaceMealItemsOnMeal(uid, localDate, slot, (oldItems) => [...oldItems, item]);
  emitNutritionActivityRegistered();
  const result: DiaryMutationResult = { status: 'recorded', itemIds: [item.id], replayed: false };
  recordConfirmedFoodUsage(uid, result, { source, foodId, localDate, revision: 0 });
  return result;
}

// Keep this client's edits to one entry in invocation order, including the
// asynchronous food lookup. Different entries and devices remain independent.
const diaryEntryEdits = new Map<string, Promise<DiaryMutationResult>>();

function entryEditIdentity(item: LoggedItemDoc): string {
  return JSON.stringify([
    item.source, item.foodId, item.grams, item.loggedAt.toMillis(), item.revision, item.activityLocalDate,
    Object.entries(item.snapshot).sort(([a], [b]) => a.localeCompare(b)),
  ]);
}

export async function updateDiaryEntryGrams(
  uid: string, localDate: string, slot: NutritionMealSlot, itemId: string, source: NutritionLoggedFoodSource,
  foodId: string, grams: number,
): Promise<DiaryMutationResult> {
  const key = JSON.stringify([uid, localDate, slot, itemId]);
  const previous = diaryEntryEdits.get(key) ?? Promise.resolve({ status: 'recorded', itemIds: [], replayed: false } as DiaryMutationResult);
  const edit = previous.catch(() => undefined).then(async (): Promise<DiaryMutationResult> => {
    if (await usesTransactionalDiary(uid)) {
      const snap = await getDoc(itemRef(uid, localDate, slot, itemId));
      if (!snap.exists()) throw new Error('DIARY_ITEM_NOT_FOUND');
      const expectedRevision = (snap.data().revision as number | undefined) ?? 0;
      const result = await sendDiaryCommandResult(uid, { action: 'edit', localDate, timezone: deviceTimeZone(), slot, itemId, quantity: grams, expectedRevision });
      if (source !== 'plan_snapshot') recordConfirmedFoodUsage(uid, result, { source, foodId, localDate, revision: expectedRevision + 1 });
      return result;
    }
    if (source === 'plan_snapshot') throw new Error('DIARY_PROTOCOL_REQUIRED');
    let originalIdentity: string | undefined;
    await replaceMealItemsOnMeal(uid, localDate, slot, (oldItems) => {
      const existing = oldItems.find((entry) => entry.id === itemId);
      if (!existing) throw new Error('DIARY_ITEM_NOT_FOUND');
      if (existing.source === 'plan_snapshot') throw new Error('DIARY_PROTOCOL_REQUIRED');
      const identity = entryEditIdentity(existing);
      if (existing.source !== source || existing.foodId !== foodId
        || (originalIdentity !== undefined && originalIdentity !== identity)) {
        throw new Error('DIARY_ITEM_CHANGED');
      }
      originalIdentity = identity;
      // Rescaled from `existing`'s OWN frozen basis — never re-resolves `foodId`'s
      // current document, so this can never retroactively change a past log and
      // never fails merely because the source was edited/deleted since (diary
      // integrity audit §1/§2/§5).
      const item = rescaleExistingItem(existing, grams);
      return oldItems.map((entry) => entry.id === itemId ? item : entry);
    });
    const result: DiaryMutationResult = { status: 'recorded', itemIds: [itemId], replayed: false };
    // Legacy items have no numeric `revision` of their own — `0` consistently,
    // never incremented, matching how `rescaleExistingItem` leaves the field.
    recordConfirmedFoodUsage(uid, result, { source, foodId, localDate, revision: 0 });
    return result;
  });
  diaryEntryEdits.set(key, edit);
  try {
    return await edit;
  } finally {
    if (diaryEntryEdits.get(key) === edit) diaryEntryEdits.delete(key);
  }
}

/**
 * Etapa 10 — dedup map for concurrent removal requests of the SAME item,
 * mirroring `diaryEntryEdits`'s key shape (`[uid, localDate, slot, itemId]`)
 * but sharing the exact same in-flight promise (not serializing a second,
 * recomputed call) — a delete is already idempotent by itself
 * (`replaceMealItemsOnMeal`'s filter is a no-op for an already-absent
 * item), so a second concurrent request for the same item never needs to
 * do its own work: it just awaits the first one's outcome. This is the
 * logical protection against a double-tap/concurrent-request race —
 * independent of whatever visual loading state a caller may or may not
 * render, so it holds even if a UI guard is ever bypassed or missing.
 * Covers BOTH the transactional and legacy paths uniformly (unlike
 * `sendDiaryCommandResult`'s own payload-keyed `flights` dedup, which only
 * applies once an account is enrolled in the transactional protocol).
 */
const diaryEntryRemovals = new Map<string, Promise<DiaryMutationResult>>();

export async function removeDiaryEntry(uid: string, localDate: string, slot: NutritionMealSlot, itemId: string): Promise<DiaryMutationResult> {
  const key = JSON.stringify([uid, localDate, slot, itemId]);
  const active = diaryEntryRemovals.get(key);
  if (active) return active;
  const removal = (async (): Promise<DiaryMutationResult> => {
    if (await usesTransactionalDiary(uid)) {
      const result = await sendDiaryCommandResult(uid, { action: 'remove', localDate, timezone: deviceTimeZone(), slot, itemId });
      void recordFoodUsageRemoved(uid, itemId).catch(() => undefined);
      return result;
    }
    await replaceMealItemsOnMeal(uid, localDate, slot, (oldItems) => oldItems.filter((item) => item.id !== itemId));
    void recordFoodUsageRemoved(uid, itemId).catch(() => undefined);
    return { status: 'recorded', itemIds: [itemId], replayed: false };
  })();
  diaryEntryRemovals.set(key, removal);
  try {
    return await removal;
  } finally {
    if (diaryEntryRemovals.get(key) === removal) diaryEntryRemovals.delete(key);
  }
}

/**
 * Touches two meals' item lists, both read via one-shot query before the
 * transaction — same stale-snapshot race as `replaceMealItemsOnMeal` above,
 * guarded the same way: capture each meal's `itemsRevision`, re-check both
 * inside the transaction, retry from a fresh read on mismatch.
 */
/**
 * Return value is captured/propagated (`DiaryMutationResult | null`, `null`
 * meaning "nothing to move") for a typed, uniform contract across all five
 * mutation functions — but deliberately NOT fed to the food-usage index: a
 * move changes neither the item's identity (`itemId` is preserved) nor its
 * diary day (`localDate`), so it carries no new frecency signal. Looking up
 * the item's `foodId`/`source` just to report a no-op would mean an extra
 * Firestore read with no benefit — not done.
 */
export async function moveDiaryEntry(
  uid: string, localDate: string, fromSlot: NutritionMealSlot, toSlot: NutritionMealSlot, itemId: string,
): Promise<DiaryMutationResult | null> {
  if (fromSlot === toSlot) return null;
  if (await usesTransactionalDiary(uid)) return sendDiaryCommandResult(uid, { action: 'move', localDate, timezone: deviceTimeZone(), slot: fromSlot, toSlot, itemId });
  const fromMeal = mealRef(uid, localDate, fromSlot);
  const toMeal = mealRef(uid, localDate, toSlot);
  for (let attempt = 0; attempt < MAX_DIARY_CONCURRENCY_RETRIES; attempt += 1) {
    const { revision: expectedFromRevision, items: fromItems } = await loadMealSnapshot(uid, localDate, fromSlot);
    const moved = fromItems.find((item) => item.id === itemId);
    if (!moved) return null;
    const { revision: expectedToRevision, items: toItems } = await loadMealSnapshot(uid, localDate, toSlot);
    const newFromItems = fromItems.filter((item) => item.id !== itemId);
    const newToItems = [...toItems, moved];
    const newFromTotals = sumItemTotals(newFromItems);
    const newToTotals = sumItemTotals(newToItems);
    try {
      // Total logged items/kcal for the day don't change on a move (the item
      // just moves between two meals), so the day-level aggregate is untouched.
      await runTransaction(db, async (transaction) => {
        const [fromSnap, toSnap] = await Promise.all([transaction.get(fromMeal), transaction.get(toMeal)]);
        const currentFromRevision = fromSnap.exists() ? ((fromSnap.data() as { itemsRevision?: number }).itemsRevision ?? 0) : 0;
        const currentToRevision = toSnap.exists() ? ((toSnap.data() as { itemsRevision?: number }).itemsRevision ?? 0) : 0;
        if (currentFromRevision !== expectedFromRevision || currentToRevision !== expectedToRevision) throw new DiaryConcurrentModificationError();
        transaction.delete(itemRef(uid, localDate, fromSlot, itemId));
        transaction.set(itemRef(uid, localDate, toSlot, itemId), moved);
        // Never delete `fromMeal` outright once revisioned — same reasoning as
        // `replaceMealItemsOnMeal` above; set it to an empty, still-revisioned
        // doc so Rules can keep denying a stale client's unguarded delete.
        transaction.set(fromMeal, { slot: fromSlot, totals: newFromTotals, followedRecommendedOptionId: null, itemsRevision: currentFromRevision + 1 });
        transaction.set(toMeal, { slot: toSlot, totals: newToTotals, followedRecommendedOptionId: null, itemsRevision: currentToRevision + 1 });
      });
      return { status: 'recorded', itemIds: [itemId], replayed: false };
    } catch (error) {
      if (error instanceof DiaryConcurrentModificationError && attempt < MAX_DIARY_CONCURRENCY_RETRIES - 1) continue;
      throw error;
    }
  }
  return null;
}

export async function updateDiaryItemQuantity(
  uid: string, localDate: string, slot: NutritionMealSlot, item: NutritionLoggedFoodItem, quantity: number,
): Promise<DiaryMutationResult> {
  if (item.source === 'plan_snapshot' || await usesTransactionalDiary(uid)) {
    const expectedRevision = item.revision ?? 0;
    const result = await sendDiaryCommandResult(uid, { action: 'edit', localDate, timezone: deviceTimeZone(), slot,
      itemId: item.id, quantity, expectedRevision });
    if (item.source !== 'plan_snapshot') {
      recordConfirmedFoodUsage(uid, result, { source: item.source, foodId: item.foodId, localDate, revision: expectedRevision + 1 });
    }
    return result;
  }
  return updateDiaryEntryGrams(uid, localDate, slot, item.id, item.source, item.foodId, quantity);
}

// Diet-quality-v3 (2026-10-10, "PLANO RECOMENDADO != CONSUMO REGISTRADO"):
// `logMealOption` used to persist a plan/alternative/favorite option's
// foods directly into the diary as if they were real catalog entries —
// removed entirely. A recommended option's items have no catalog id at
// all now (free-form AI estimates), so there is nothing left to resolve.
// Registering a recommended meal now opens `RegisterMealScreen` with the
// slot pre-selected and the option shown only as a text reference; the
// user searches/adds the REAL food they ate through the existing
// `addDiaryFood` path below, unchanged.
export { todayLocalDate };
