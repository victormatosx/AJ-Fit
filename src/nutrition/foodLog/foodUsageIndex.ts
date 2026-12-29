import AsyncStorage from '@react-native-async-storage/async-storage';
import { todayLocalDate } from '../ui/localDate';
import { logDebug } from '../../lib/logger';
import { FOOD_LOG_SOURCE_TYPES } from '../../types/nutrition';
import type { FoodLogSourceType, NutritionFoodNutritionValues, NutritionLoggedFoodSource } from '../../types/nutrition';

/**
 * Local-only (AsyncStorage) index of confirmed diary usage per food, used to
 * derive frecency (frequency + recency) for a future personalized search
 * ranking — `docs/audits/food-search-personalization-complementary-audit.md`
 * §2/§9/§10. Deliberately an EVENT LOG (one record per confirmed diary
 * item), not a persisted aggregate counter: frequency/recency are always
 * DERIVED from `events` (see `rankFoodsByFrecency`), never stored
 * independently, so a correction (a late replay, a confirmed deletion, a
 * stale revision) can only ever replay cleanly from the log — an aggregate
 * counter has no record of what it summed, so it cannot be corrected, only
 * reset.
 *
 * No nutrition values are stored here — `foodId` is a pointer back to the
 * catalog/custom-food/recipe the usage belongs to, never a cached snapshot.
 * A future consumer that wants to OFFER this food as a suggestion must
 * re-resolve it through the existing catalog/search services, the same way
 * `FoodSearchScreen`'s `selectSuggestion` already re-reads a food before
 * logging it again (round-trip evidence, never a frozen local copy).
 */

export const FOOD_USAGE_WINDOW_DAYS = 90;
export const FOOD_USAGE_HALF_LIFE_DAYS = 14;
export const FOOD_USAGE_MAX_EVENTS = 5000;
/**
 * Defensive bound, not part of the approved product spec — guard against
 * unbounded local growth regardless of event count.
 *
 * Etapa 7 (F-03, final audit finding): a pure count-FIFO bound (Etapa 5's
 * 1,000 -> 5,000 change) only dilutes the resurrection race by a constant
 * factor — it never eliminates it, and "raise the number again" was
 * explicitly rejected by the audit as an insufficient fix. The structural
 * improvement here is the EVICTION POLICY, not the number: tombstones are
 * now evicted by priority (`tombstonePriority` below) — a tombstone whose
 * underlying event has aged out of the 90-day scoring window is evicted
 * BEFORE any in-window or unknown-date one, regardless of insertion order.
 * This ties capacity to the window that actually matters (frecency already
 * scores zero for anything older, tombstoned or not — Etapa 5's own
 * reasoning), so the 5,000 slots are no longer wasted on protecting
 * deletions that could never resurrect anything consequential. The
 * remaining, irreducible risk — more than 5,000 DISTINCT *in-window*
 * deletions happening before a stale replay of one of them arrives — is
 * documented with its real bound (not a probability estimate) in
 * `docs/audits/food-search-personalization-final-refinements.md` §5: at
 * most ~`DIARY_MAX_ITEMS_PER_DAY` tombstones can be produced by a single
 * reconciliation call, so this requires either an implausible single-session
 * burst or the SAME uid accumulating that many in-window deletions across
 * the whole 90-day history before the one stale replay lands — and even
 * then, the very next reconciliation of the affected diary day removes the
 * resurrected record again (see `reconcileFoodUsageForCompleteDay`'s own
 * doc comment and the "reconciliation-authoritative backstop" test in
 * `foodUsageIndexTombstoneEviction.test.ts`).
 */
const FOOD_USAGE_MAX_TOMBSTONES = 5000;
/**
 * Etapa 7 (F-04) — bound on distinct `food_log_catalog` foods this uid has
 * ever selected through search/suggestions, kept deliberately smaller than
 * `FOOD_USAGE_MAX_EVENTS`/`FOOD_USAGE_MAX_TOMBSTONES`: unlike those, this
 * dictionary is scanned in full on every keystroke-triggered search
 * (`personalizedSearchProvider.ts`'s historical-candidate matching), so its
 * size has a direct, per-keystroke performance cost — see the benchmark in
 * `personalizedSearchProvider.benchmark.test.ts`. A realistic user's set of
 * DISTINCT broad-catalog foods they've ever searched for is far below this.
 */
const FOOD_USAGE_MAX_METADATA = 500;
const FOOD_USAGE_MAX_SERIALIZED_BYTES = 1_500_000;

/** `plan_snapshot` is deliberately excluded — it has no stable `foodId` to aggregate by (round-brief "Diet-quality-v3"; complementary audit §7). */
export const FOOD_USAGE_ELIGIBLE_SOURCES = ['catalog_food', 'custom_food', 'recipe', 'food_log_catalog'] as const;
export type FoodUsageEligibleSource = (typeof FOOD_USAGE_ELIGIBLE_SOURCES)[number];

export function isFoodUsageEligibleSource(source: NutritionLoggedFoodSource | string): source is FoodUsageEligibleSource {
  return (FOOD_USAGE_ELIGIBLE_SOURCES as readonly string[]).includes(source);
}

/**
 * One confirmed diary item. `itemId` is the sole deduplication identity
 * (stable across edit/move — `mutate.ts` preserves it, only `revision`
 * changes) — frequency is "how many distinct `itemId`s", never "how many
 * times a write resolved", so a retried/replayed confirmation of the SAME
 * item can never inflate it. `localDate` is the diary day the item belongs
 * to (the day the user said they ate it — possibly backdated), never
 * `loggedAt`/`activityLocalDate` (the day the WRITE resolved — see
 * `NutritionDiaryItemCommon.activityLocalDate`'s own doc comment: logging
 * today into yesterday's diary still credits today for the streak, but it
 * must still age as a 1-day-old consumption here).
 */
export interface FoodUsageEventRecord {
  itemId: string;
  foodId: string;
  source: FoodUsageEligibleSource;
  localDate: string;
  /** Last known item revision (0 for legacy/pre-revision items) — guards a stale/out-of-order write from regressing a newer one; never used for scoring. */
  revision: number;
}

/** Legacy on-disk shape (Etapa 3/5) — kept exactly as-is, never produced by new writes, only read during the lazy v1->v2 upgrade in `loadFromStorage`. `parseFoodUsageIndex` below still validates exactly this shape, unchanged, for its own direct unit tests. */
export interface FoodUsageIndexV1 {
  schemaVersion: 1;
  uid: string;
  updatedAt: number;
  events: FoodUsageEventRecord[];
  /**
   * Bounded FIFO of `itemId`s known to have been deleted — prevents a late
   * replay of a stale "add" (delayed network response, stale cache read)
   * from resurrecting a record this index already confirmed gone. Eviction
   * is FIFO, not time-based: the risk window this guards against is a
   * delayed in-flight response, not a months-old one, so dropping the
   * oldest tombstone first when the bound is hit is an accepted,
   * documented trade-off (see the implementation report).
   */
  tombstones: string[];
}

/**
 * Etapa 7 (F-03) — pre-provenance on-disk shape (schemaVersion 2). Kept
 * exactly as-is, never produced by new writes — only read during the lazy
 * v2->v3 upgrade in `loadFromStorage`. `localDate` is the deleted event's
 * OWN diary day when known, `null` when the removal targeted an `itemId`
 * never recorded locally. `removedAt` is a plain local wall-clock reading,
 * used only as an eviction tie-break.
 */
export interface FoodUsageTombstoneRecordV2 {
  itemId: string;
  localDate: string | null;
  removedAt: number;
}

/**
 * Etapa 9 (reconciliation-fix) — distinguishes WHY a tombstone exists, the
 * missing piece that let a transient, causally-stale (but
 * `fromCache:false`/`hasPendingWrites:false` — i.e. "authoritative" per
 * Firestore's own metadata) empty reconciliation permanently destroy a
 * confirmed registration (see
 * `docs/audits/food-search-personalization-reconciliation-fix.md` for the
 * full incident analysis):
 *
 *  - `'confirmed_removal'` — created by `recordFoodUsageRemoved`, itself
 *    only ever called after the BACKEND confirmed an explicit delete
 *    mutation. Strong evidence — absolute: nothing in this module ever
 *    overrides a `confirmed_removal` tombstone, exactly as before this
 *    change (replays and reconciliation alike stay blocked).
 *  - `'reconciliation_absence'` — created by `reconcileFoodUsageForCompleteDay`'s
 *    own destructive step, inferring deletion purely from an item's
 *    ABSENCE in a complete-but-not-provably-current snapshot. Weaker,
 *    ambiguous evidence — "completo" never implies "atual" (§8 of the
 *    round brief). Overridable ONLY by a LATER reconciliation call that
 *    affirmatively re-includes the item (`upsertEvent`'s
 *    `allowOverrideReconciliationTombstone` option) — never by a plain
 *    confirmed-mutation replay, which still can't override ANY tombstone
 *    (preserves the pre-existing stale-ADD-replay protection exactly).
 *    This is what makes the bug self-healing: the very next authoritative
 *    reconciliation that sees the item again (which the incident's own
 *    logs show happening repeatedly) now restores it automatically,
 *    instead of being silently blocked forever.
 */
export type FoodUsageTombstoneSource = 'confirmed_removal' | 'reconciliation_absence';

export interface FoodUsageTombstoneRecord {
  itemId: string;
  localDate: string | null;
  removedAt: number;
  source: FoodUsageTombstoneSource;
}

/**
 * Etapa 7 (F-04) — compact, per-`foodId` metadata for a `food_log_catalog`
 * (broad TACO/OFF/FatSecret catalog) food this uid has selected through
 * search/suggestions at least once, letting a HISTORICAL food outside the
 * 40-item static catalog and outside the current remote candidate pool
 * still be offered as a search/suggestion candidate (see
 * `personalizedSearchProvider.ts`/`personalizedSuggestions`' consumption).
 * Never stores more than what was genuinely observed — no field here is
 * ever fabricated; `mergeMetadata` only ever fills a field that is still
 * unknown, never overwrites a known one with a blank. Deliberately NOT
 * treated as authoritative for a diary write or even for display before
 * confirmation — any candidate built from this record is always flagged
 * for the F-01 selection-time revalidation (`needsRevalidationIds`).
 */
export interface FoodUsageMetadataRecord {
  foodId: string;
  name: string;
  /** Last known per-100g values — informational/display-only, same non-authoritative role `NutritionLoggedFoodItem.snapshotPer100g` already plays for diary history (`recent.ts`'s `buildFoodLogSuggestions`). Never used to resolve a diary write. */
  nutritionPer100g?: NutritionFoodNutritionValues;
  aliases?: string[];
  /** Only known once this `foodId` has been resolved through a real `FoodLogEntry` (search selection) — reconciliation alone (diary snapshot only) can never supply this. */
  sourceType?: FoodLogSourceType;
  sourceId?: string;
  sourceName?: string;
  brandName?: string;
  category?: string;
  updatedAt: number;
}

/** Pre-provenance on-disk shape (schemaVersion 2) — kept only for migration; `tombstones` here have no `source`. */
export interface FoodUsageIndexV2 {
  schemaVersion: 2;
  uid: string;
  updatedAt: number;
  events: FoodUsageEventRecord[];
  tombstones: FoodUsageTombstoneRecordV2[];
  metadataByFoodId: Record<string, FoodUsageMetadataRecord>;
}

/** Current (Etapa 9) on-disk/in-memory shape — adds tombstone provenance (`FoodUsageTombstoneRecord.source`). */
export interface FoodUsageIndexV3 {
  schemaVersion: 3;
  uid: string;
  updatedAt: number;
  events: FoodUsageEventRecord[];
  tombstones: FoodUsageTombstoneRecord[];
  metadataByFoodId: Record<string, FoodUsageMetadataRecord>;
}

// The storage key intentionally keeps its original "v1" segment — it is an
// opaque namespace string, decoupled from the JSON payload's own
// `schemaVersion` field. Changing it would orphan every existing user's
// index (new key, old data invisible) for zero benefit; the payload's
// `schemaVersion` is what actually governs parsing/migration below.
const keyFor = (uid: string): string => `ajfit:food-usage-index:v1:${uid}`;

function emptyIndex(uid: string): FoodUsageIndexV3 {
  return { schemaVersion: 3, uid, updatedAt: 0, events: [], tombstones: [], metadataByFoodId: {} };
}

/** Etapa 7 — lazy v1->v2 upgrade: preserves every event and re-expresses every tombstone with the richest honest data available (the legacy record's own `updatedAt` as a one-time `removedAt` hint, never fabricated as "now"). No metadata existed in v1, so `metadataByFoodId` starts empty and is reconstructed progressively (F-04 §3.3) as foods are naturally re-selected/reconciled going forward. */
function upgradeV1ToV2(v1: FoodUsageIndexV1): FoodUsageIndexV2 {
  const removedAtHint = v1.updatedAt > 0 ? v1.updatedAt : Date.now();
  return {
    schemaVersion: 2, uid: v1.uid, updatedAt: v1.updatedAt,
    events: v1.events,
    tombstones: v1.tombstones.map((itemId) => ({ itemId, localDate: null, removedAt: removedAtHint })),
    metadataByFoodId: {},
  };
}

/**
 * Etapa 9 (reconciliation-fix, §11 recovery) — lazy v2->v3 upgrade. Every
 * pre-existing tombstone is re-expressed with
 * `source: 'reconciliation_absence'` — the CONSERVATIVE, recovery-enabling
 * choice, not an assumption that they're all "wrong": v2 never recorded
 * provenance, so there is genuinely no way to tell a legitimate
 * confirmed-removal apart from a reconciliation's own (possibly buggy)
 * absence-inference. Classifying all of them as the WEAKER, overridable
 * category means any history wrongly erased by the exact bug this etapa
 * fixes self-heals the next time the affected day is naturally
 * reconciled — without requiring the user to delete/reinstall/re-log
 * anything (the explicit §11 requirement). The accepted trade-off: a v2
 * tombstone that really WAS a legitimate confirmed removal is now, in
 * principle, overridable by a future stale snapshot showing the item
 * present again — the exact same residual risk already documented and
 * accepted for ANY tombstone before this change (Etapa 7's own tombstone
 * report), not a new regression this upgrade introduces.
 */
function upgradeV2ToV3(v2: FoodUsageIndexV2): FoodUsageIndexV3 {
  return {
    schemaVersion: 3, uid: v2.uid, updatedAt: v2.updatedAt, events: v2.events,
    tombstones: v2.tombstones.map((t) => ({ ...t, source: 'reconciliation_absence' as const })),
    metadataByFoodId: v2.metadataByFoodId,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function hasExactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const actual = Object.keys(value);
  return actual.length === expected.length && actual.every((key) => expected.includes(key));
}
function isLocalDateString(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return parsed.getUTCFullYear() === year && parsed.getUTCMonth() === month - 1 && parsed.getUTCDate() === day;
}
function isBoundedIdString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 200;
}
function isEligibleSourceValue(value: unknown): value is FoodUsageEligibleSource {
  return typeof value === 'string' && isFoodUsageEligibleSource(value);
}
function isEventRecord(value: unknown): value is FoodUsageEventRecord {
  if (!isRecord(value) || !hasExactKeys(value, ['itemId', 'foodId', 'source', 'localDate', 'revision'])) return false;
  return isBoundedIdString(value.itemId) && isBoundedIdString(value.foodId) && isEligibleSourceValue(value.source)
    && isLocalDateString(value.localDate) && Number.isInteger(value.revision) && (value.revision as number) >= 0;
}

/** Exported for direct unit testing of the validation contract — mirrors `parseHomePresentationSnapshot`'s shape (`src/lib/homePresentationSnapshot.ts`). */
export function parseFoodUsageIndex(raw: string, uid: string): FoodUsageIndexV1 | null {
  try {
    const value: unknown = JSON.parse(raw);
    if (!isRecord(value) || !hasExactKeys(value, ['schemaVersion', 'uid', 'updatedAt', 'events', 'tombstones'])
      || value.schemaVersion !== 1 || value.uid !== uid
      || typeof value.updatedAt !== 'number' || !Number.isFinite(value.updatedAt)
      || value.updatedAt < 0 || value.updatedAt > Date.now() + 60_000
      || !Array.isArray(value.events) || value.events.length > FOOD_USAGE_MAX_EVENTS
      || !value.events.every(isEventRecord)
      || new Set((value.events as FoodUsageEventRecord[]).map((event) => event.itemId)).size !== value.events.length
      || !Array.isArray(value.tombstones) || value.tombstones.length > FOOD_USAGE_MAX_TOMBSTONES
      || !value.tombstones.every(isBoundedIdString)) return null;
    return value as unknown as FoodUsageIndexV1;
  } catch { return null; }
}

function isTombstoneRecordV2(value: unknown): value is FoodUsageTombstoneRecordV2 {
  if (!isRecord(value) || !hasExactKeys(value, ['itemId', 'localDate', 'removedAt'])) return false;
  return isBoundedIdString(value.itemId)
    && (value.localDate === null || isLocalDateString(value.localDate))
    && typeof value.removedAt === 'number' && Number.isFinite(value.removedAt) && value.removedAt >= 0;
}
const TOMBSTONE_SOURCES: readonly FoodUsageTombstoneSource[] = ['confirmed_removal', 'reconciliation_absence'];
function isTombstoneRecordV3(value: unknown): value is FoodUsageTombstoneRecord {
  if (!isRecord(value) || !hasExactKeys(value, ['itemId', 'localDate', 'removedAt', 'source'])) return false;
  return isBoundedIdString(value.itemId)
    && (value.localDate === null || isLocalDateString(value.localDate))
    && typeof value.removedAt === 'number' && Number.isFinite(value.removedAt) && value.removedAt >= 0
    && typeof value.source === 'string' && TOMBSTONE_SOURCES.includes(value.source as FoodUsageTombstoneSource);
}
function isBoundedOptionalString(value: unknown, maxLength = 200): boolean {
  return value === undefined || (typeof value === 'string' && value.length > 0 && value.length <= maxLength);
}
function isNutritionValues(value: unknown): value is NutritionFoodNutritionValues {
  if (!isRecord(value)) return false;
  const { kcal, proteinG, carbsG, fatG, fiberG } = value;
  return [kcal, proteinG, carbsG, fatG].every((n) => typeof n === 'number' && Number.isFinite(n) && n >= 0)
    && (fiberG === undefined || fiberG === null || (typeof fiberG === 'number' && Number.isFinite(fiberG) && fiberG >= 0));
}
function isMetadataRecord(foodId: string, value: unknown): value is FoodUsageMetadataRecord {
  if (!isRecord(value)) return false;
  const allowedKeys = ['foodId', 'name', 'nutritionPer100g', 'aliases', 'sourceType', 'sourceId', 'sourceName', 'brandName', 'category', 'updatedAt'];
  if (!Object.keys(value).every((key) => allowedKeys.includes(key))) return false;
  if (value.foodId !== foodId || !isBoundedIdString(value.name)) return false;
  if (value.nutritionPer100g !== undefined && !isNutritionValues(value.nutritionPer100g)) return false;
  if (value.aliases !== undefined && (!Array.isArray(value.aliases) || !value.aliases.every((a) => isBoundedIdString(a)))) return false;
  if (value.sourceType !== undefined && !FOOD_LOG_SOURCE_TYPES.includes(value.sourceType as never)) return false;
  if (!isBoundedOptionalString(value.sourceId) || !isBoundedOptionalString(value.sourceName)
    || !isBoundedOptionalString(value.brandName) || !isBoundedOptionalString(value.category, 64)) return false;
  return typeof value.updatedAt === 'number' && Number.isFinite(value.updatedAt) && value.updatedAt >= 0;
}

/** Etapa 7 (F-03/F-04) — validates the pre-provenance (v2) on-disk shape — only used by the v2->v3 migration now. `parseFoodUsageIndex` above is untouched and keeps validating the legacy v1 shape for its own tests. */
export function parseFoodUsageIndexV2(raw: string, uid: string): FoodUsageIndexV2 | null {
  try {
    const value: unknown = JSON.parse(raw);
    if (!isRecord(value) || !hasExactKeys(value, ['schemaVersion', 'uid', 'updatedAt', 'events', 'tombstones', 'metadataByFoodId'])
      || value.schemaVersion !== 2 || value.uid !== uid
      || typeof value.updatedAt !== 'number' || !Number.isFinite(value.updatedAt)
      || value.updatedAt < 0 || value.updatedAt > Date.now() + 60_000
      || !Array.isArray(value.events) || value.events.length > FOOD_USAGE_MAX_EVENTS
      || !value.events.every(isEventRecord)
      || new Set((value.events as FoodUsageEventRecord[]).map((event) => event.itemId)).size !== value.events.length
      || !Array.isArray(value.tombstones) || value.tombstones.length > FOOD_USAGE_MAX_TOMBSTONES
      || !value.tombstones.every(isTombstoneRecordV2)
      || !isRecord(value.metadataByFoodId)
      || Object.keys(value.metadataByFoodId).length > FOOD_USAGE_MAX_METADATA
      || !Object.entries(value.metadataByFoodId).every(([foodId, record]) => isBoundedIdString(foodId) && isMetadataRecord(foodId, record)))
      return null;
    return value as unknown as FoodUsageIndexV2;
  } catch { return null; }
}

/** Etapa 9 (reconciliation-fix) — validates the current (v3) on-disk shape, with tombstone provenance. `loadFromStorage` tries this first, then falls back to v2 (+upgrade), then v1 (+upgrade, +upgrade). */
export function parseFoodUsageIndexV3(raw: string, uid: string): FoodUsageIndexV3 | null {
  try {
    const value: unknown = JSON.parse(raw);
    if (!isRecord(value) || !hasExactKeys(value, ['schemaVersion', 'uid', 'updatedAt', 'events', 'tombstones', 'metadataByFoodId'])
      || value.schemaVersion !== 3 || value.uid !== uid
      || typeof value.updatedAt !== 'number' || !Number.isFinite(value.updatedAt)
      || value.updatedAt < 0 || value.updatedAt > Date.now() + 60_000
      || !Array.isArray(value.events) || value.events.length > FOOD_USAGE_MAX_EVENTS
      || !value.events.every(isEventRecord)
      || new Set((value.events as FoodUsageEventRecord[]).map((event) => event.itemId)).size !== value.events.length
      || !Array.isArray(value.tombstones) || value.tombstones.length > FOOD_USAGE_MAX_TOMBSTONES
      || !value.tombstones.every(isTombstoneRecordV3)
      || !isRecord(value.metadataByFoodId)
      || Object.keys(value.metadataByFoodId).length > FOOD_USAGE_MAX_METADATA
      || !Object.entries(value.metadataByFoodId).every(([foodId, record]) => isBoundedIdString(foodId) && isMetadataRecord(foodId, record)))
      return null;
    return value as unknown as FoodUsageIndexV3;
  } catch { return null; }
}

// ---------------------------------------------------------------------------
// In-memory state — per-uid cache, serial write queue, permanent block list.
// ---------------------------------------------------------------------------

const cacheByUid = new Map<string, FoodUsageIndexV3>();
const pendingByUid = new Map<string, Promise<void>>();
/** Permanently blocked uids (account deletion only) — a logout never adds to this; see module doc + implementation report §9. */
const blockedUids = new Set<string>();

/**
 * Etapa 9 (reconciliation-fix, §9 causal protection) — ephemeral, per-uid
 * "grace strikes" for an itemId whose add/edit was JUST confirmed by
 * `recordFoodUsageConfirmed`, protecting it against a reconciliation call
 * that hasn't yet independently corroborated it either way. NOT persisted
 * (lives only as long as the process — a fresh app start has no memory of
 * it, which is fine: the item is either genuinely still there, in which
 * case the NEXT natural reconciliation of that day will see it again with
 * no grace needed, or it was genuinely deleted through another device
 * meanwhile, in which case a reconciliation correctly removing it is the
 * desired outcome). This is deliberately a COUNT-based bound, not a time
 * window — the round brief explicitly rejects an arbitrary few-seconds
 * timer as the primary mechanism, since a stale snapshot can arrive after
 * any fixed delay. `PENDING_CONFIRMATION_GRACE_STRIKES` bounds how many
 * CONSECUTIVE reconciliation calls for that exact item may conclude
 * "absent" before the conclusion is accepted — chosen to safely exceed the
 * 2 consecutive stale empty reconciliations actually observed in the
 * incident's own logs, with a documented residual risk (§8 below) for a
 * pathological sequence of MORE than this many consecutive stale calls.
 */
export const PENDING_CONFIRMATION_GRACE_STRIKES = 3;
const pendingConfirmationStrikesByUid = new Map<string, Map<string, number>>();

function markPendingConfirmation(uid: string, itemId: string): void {
  const strikes = pendingConfirmationStrikesByUid.get(uid) ?? new Map<string, number>();
  strikes.set(itemId, PENDING_CONFIRMATION_GRACE_STRIKES);
  pendingConfirmationStrikesByUid.set(uid, strikes);
}
/** Called once an itemId's true state has been independently corroborated — either a confirmed removal (immediate, no grace needed) or an authoritative reconciliation that affirmatively saw it present. */
function clearPendingConfirmation(uid: string, itemId: string): void {
  pendingConfirmationStrikesByUid.get(uid)?.delete(itemId);
}
/** Returns `true` (and consumes one strike) when this item should be PROTECTED from this particular destructive conclusion; `false` (no strikes left, or never marked) when the removal may proceed normally. */
function consumePendingConfirmationStrike(uid: string, itemId: string): boolean {
  const strikes = pendingConfirmationStrikesByUid.get(uid);
  const remaining = strikes?.get(itemId);
  if (remaining === undefined || remaining <= 0) return false;
  strikes!.set(itemId, remaining - 1);
  return true;
}

// ---------------------------------------------------------------------------
// Etapa 8 (runtime-failure audit, Opção B) — local, in-memory, per-uid
// change notification. Fixes the confirmed root cause documented in
// `docs/audits/food-search-personalization-runtime-failure-audit.md`: a
// UI component that stays mounted and visible across an entire usage
// session (e.g. `RegisterMealScreen`'s embedded `FoodSearchScreen`) never
// re-reads this index, because its refresh effect depended exclusively on
// a `visible` prop TRANSITION that never happens in that flow. Listeners
// now learn about a REAL change the moment it lands, regardless of any
// screen's visibility — never a Firebase listener, never a new remote
// call, purely an in-process observer list keyed by uid (so one account's
// listeners can never see another account's notifications — the same
// isolation guarantee every other per-uid structure in this file already
// has).
// ---------------------------------------------------------------------------

type FoodUsageIndexListener = (version: number) => void;
const listenersByUid = new Map<string, Set<FoodUsageIndexListener>>();
/** Monotonic per-uid counter — bumped exactly once per REAL mutation (never on a no-op write), so a listener can cheaply detect "did I already process this version" without comparing object identity/content. Reset only implicitly: a fresh uid starts at 0 the first time it's queried. */
const indexVersionByUid = new Map<string, number>();

/**
 * Subscribe to this uid's index changing (a confirmed registration, a
 * removal, a metadata capture, or a passive reconciliation that actually
 * modified something — see `mutate()` below, the single choke point every
 * one of those funnels through). The listener fires AFTER the in-memory
 * cache (and the best-effort AsyncStorage persistence attempt) have
 * already completed for that change — never before, so a listener that
 * immediately calls `getFoodUsageIndexSnapshot(uid)` always observes the
 * fresh value, with no race. Returns an unsubscribe function; always call
 * it on cleanup (component unmount or uid change) to avoid leaking a
 * listener for an account the caller no longer cares about.
 */
export function subscribeToFoodUsageIndexChanges(uid: string, listener: FoodUsageIndexListener): () => void {
  if (!uid) return () => undefined;
  const set = listenersByUid.get(uid) ?? new Set<FoodUsageIndexListener>();
  set.add(listener);
  listenersByUid.set(uid, set);
  return () => {
    const current = listenersByUid.get(uid);
    if (!current) return;
    current.delete(listener);
    if (current.size === 0) listenersByUid.delete(uid);
  };
}

/** Read-only, for diagnostics/tests — never part of the correctness contract itself (a listener reacting to `subscribeToFoodUsageIndexChanges` is what matters; this is just a convenient, race-free way to assert "did a notification already happen" without timing-based waits). */
export function getFoodUsageIndexVersion(uid: string): number {
  return indexVersionByUid.get(uid) ?? 0;
}

function notifyFoodUsageIndexChanged(uid: string): number {
  const version = (indexVersionByUid.get(uid) ?? 0) + 1;
  indexVersionByUid.set(uid, version);
  const listeners = listenersByUid.get(uid);
  logDebug('food-usage-index', 'notify', { uid, version, listenerCount: listeners?.size ?? 0 });
  if (!listeners || listeners.size === 0) return version;
  for (const listener of listeners) {
    // One listener's own error must never break another listener, and
    // must never bubble into the mutation pipeline that triggered this —
    // notification is best-effort observability, not a correctness path.
    try { listener(version); } catch { /* */ }
  }
  return version;
}

function enqueue(uid: string, operation: () => Promise<void>): Promise<void> {
  const previous = pendingByUid.get(uid) ?? Promise.resolve();
  const pending = previous.catch(() => undefined).then(operation).catch(() => undefined);
  pendingByUid.set(uid, pending);
  void pending.finally(() => {
    if (pendingByUid.get(uid) === pending) pendingByUid.delete(uid);
  });
  return pending;
}

async function loadFromStorage(uid: string): Promise<FoodUsageIndexV3> {
  try {
    const raw = await AsyncStorage.getItem(keyFor(uid));
    if (raw === null) { logDebug('food-usage-index', 'hydration: no persisted data (new or never-written account)', { uid }); return emptyIndex(uid); }
    const v3 = parseFoodUsageIndexV3(raw, uid);
    if (v3) {
      logDebug('food-usage-index', 'hydration: v3 payload loaded', {
        uid, events: v3.events.length, tombstones: v3.tombstones.length, metadata: Object.keys(v3.metadataByFoodId).length,
      });
      return v3;
    }
    const v2 = parseFoodUsageIndexV2(raw, uid);
    if (v2) {
      logDebug('food-usage-index', 'hydration: v2 payload migrated to v3 (tombstone provenance defaulted to reconciliation_absence — see upgradeV2ToV3)', {
        uid, events: v2.events.length, tombstones: v2.tombstones.length,
      });
      return upgradeV2ToV3(v2);
    }
    const v1 = parseFoodUsageIndex(raw, uid);
    if (v1) {
      logDebug('food-usage-index', 'hydration: legacy v1 payload migrated to v3', { uid, events: v1.events.length, tombstones: v1.tombstones.length });
      return upgradeV2ToV3(upgradeV1ToV2(v1));
    }
    logDebug('food-usage-index', 'hydration: persisted payload failed validation (corrupt or unknown shape) — starting empty', { uid });
    return emptyIndex(uid);
  } catch (error) {
    logDebug('food-usage-index', 'hydration: AsyncStorage.getItem threw — starting empty', { uid, errorClass: error instanceof Error ? error.constructor.name : typeof error });
    return emptyIndex(uid);
  }
}

async function getOrLoad(uid: string): Promise<FoodUsageIndexV3> {
  const cached = cacheByUid.get(uid);
  if (cached) return cached;
  const loaded = await loadFromStorage(uid);
  if (!cacheByUid.has(uid)) cacheByUid.set(uid, loaded);
  return cacheByUid.get(uid) ?? loaded;
}

function pruneEvents(events: FoodUsageEventRecord[]): FoodUsageEventRecord[] {
  if (events.length <= FOOD_USAGE_MAX_EVENTS) return events;
  // Deterministic: most-recent `localDate` first, `itemId` as a stable tie-break — never depends on insertion order.
  return [...events]
    .sort((a, b) => b.localDate.localeCompare(a.localDate) || a.itemId.localeCompare(b.itemId))
    .slice(0, FOOD_USAGE_MAX_EVENTS);
}

/**
 * Etapa 7 (F-03) — `0` when the tombstoned event has aged past the 90-day
 * scoring window (or the window relative to `today` can't be determined at
 * all for a future-dated one — treated as "still relevant", never evicted
 * early), `1` otherwise (still in-window, or date unknown). Eviction always
 * drops every `0`-priority tombstone before touching any `1`. A future-dated
 * deletion (`ageInDays < 0`) hasn't started scoring yet, so it is NOT
 * out-of-window either — it is still "relevant", same as an in-window one.
 */
/**
 * Etapa 9 (reconciliation-fix) — extended to 3 bands: out-of-window (any
 * provenance) is still always evicted first (the frecency reasoning is
 * unchanged — a tombstone that can't score anyway is never worth
 * protecting); within the in-window/unknown-date band, `reconciliation_absence`
 * (weaker, ambiguous evidence) is evicted before `confirmed_removal`
 * (strong, backend-confirmed evidence) — the same "weaker evidence yields
 * first" principle `upsertEvent`'s override logic already applies to
 * OVERRIDING, now also applied to EVICTION.
 */
function tombstonePriority(tombstone: FoodUsageTombstoneRecord, today: string): number {
  const outOfWindow = tombstone.localDate !== null && daysBetweenLocalDates(tombstone.localDate, today) > FOOD_USAGE_WINDOW_DAYS;
  if (outOfWindow) return 0;
  return tombstone.source === 'reconciliation_absence' ? 1 : 2;
}

/**
 * Etapa 7 (F-03) — replaces Etapa 5's pure-FIFO eviction; Etapa 9 extends
 * it to 3 priority bands (see `tombstonePriority`). When over the bound,
 * evicts every priority-0 tombstone before any priority-1, and every
 * priority-1 before any priority-2 — falling back to oldest-first within
 * the same band only once lower bands are exhausted. This ties the
 * 5,000-slot budget to the window AND the evidence strength that actually
 * matter (see the constants' own doc comments) instead of spending
 * capacity on protecting deletions that could never resurrect anything
 * consequential, or on protecting weak/ambiguous evidence over strong
 * evidence.
 *
 * Deliberately O(n) (a single partition pass + array slices), NOT a sort —
 * every tombstone is appended in `removedAt` order and never reordered
 * in-place, so "earlier in the array" already means "older" within each
 * priority band; no comparator needs to run. An earlier version of this
 * function sorted the whole array on every call once over the bound, which
 * is O(n log n) PER insertion — for a sustained removal burst (exactly the
 * tombstone-eviction test scenarios this function exists to protect
 * against) that is O(n² log n) overall and measurably exhausts the test
 * runner's heap. The partition approach below is the same asymptotic cost
 * Etapa 5's plain FIFO slice already had.
 */
function addTombstone(tombstones: readonly FoodUsageTombstoneRecord[], incoming: FoodUsageTombstoneRecord): FoodUsageTombstoneRecord[] {
  const withoutExisting = tombstones.filter((t) => t.itemId !== incoming.itemId);
  const next = [...withoutExisting, incoming];
  if (next.length <= FOOD_USAGE_MAX_TOMBSTONES) return next;
  const today = todayLocalDate(new Date());
  const byPriority: FoodUsageTombstoneRecord[][] = [[], [], []];
  for (const t of next) byPriority[tombstonePriority(t, today)].push(t);
  let excess = next.length - FOOD_USAGE_MAX_TOMBSTONES;
  const kept: FoodUsageTombstoneRecord[] = [];
  for (const bucket of byPriority) {
    if (excess >= bucket.length) { excess -= bucket.length; continue; }
    kept.push(...bucket.slice(excess));
    excess = 0;
  }
  return kept;
}

/**
 * Idempotent upsert keyed by `itemId`. A `confirmed_removal` tombstone is
 * NEVER resurrected by ANY caller (a stale/delayed "add" arriving after a
 * confirmed removal is ignored, same as before this etapa); incoming
 * revision older than the one already stored is ignored too (a stale
 * snapshot must never regress a newer confirmed edit) — see the
 * implementation report's "replay and revision" matrix for every case this
 * guards against.
 *
 * Etapa 9 (reconciliation-fix) — `options.allowOverrideReconciliationTombstone`
 * (set ONLY by `reconcileFoodUsageForCompleteDay`'s own add step, NEVER by
 * `recordFoodUsageConfirmed`) lets a FRESH, authoritative reconciliation
 * that affirmatively re-includes an item override a `reconciliation_absence`
 * tombstone — the self-healing half of the fix: the exact item a prior,
 * causally-stale reconciliation wrongly concluded was absent gets restored
 * the next time an authoritative reconciliation sees it again. A plain
 * confirmed-mutation replay (network retry of an "add") still can never
 * override ANY tombstone, of either provenance — that protection against a
 * stale ADD replay is completely unchanged.
 */
function upsertEvent(
  index: FoodUsageIndexV3, incoming: FoodUsageEventRecord, options: { allowOverrideReconciliationTombstone?: boolean } = {},
): FoodUsageIndexV3 {
  const tombstone = index.tombstones.find((t) => t.itemId === incoming.itemId);
  if (tombstone) {
    if (!options.allowOverrideReconciliationTombstone || tombstone.source !== 'reconciliation_absence') return index;
    const tombstones = index.tombstones.filter((t) => t.itemId !== incoming.itemId);
    return { ...index, updatedAt: Date.now(), events: pruneEvents([...index.events, incoming]), tombstones };
  }
  const existingIndex = index.events.findIndex((event) => event.itemId === incoming.itemId);
  if (existingIndex === -1) {
    return { ...index, updatedAt: Date.now(), events: pruneEvents([...index.events, incoming]) };
  }
  const existing = index.events[existingIndex];
  if (incoming.revision < existing.revision) return index;
  if (existing.foodId === incoming.foodId && existing.source === incoming.source
    && existing.localDate === incoming.localDate && existing.revision === incoming.revision) return index;
  const events = [...index.events];
  events[existingIndex] = { ...existing, ...incoming };
  return { ...index, updatedAt: Date.now(), events };
}

/**
 * Idempotent removal. `existing` (when the item was actually known locally)
 * supplies the real `localDate` the new tombstone is classified by — an
 * unknown/already-removed `itemId` (F-06: still protected, no-op fast exit
 * only when it was ALREADY tombstoned, never skipped silently otherwise)
 * produces a `localDate: null` tombstone instead of being dropped, since a
 * delayed confirmation for that same id can still arrive later.
 *
 * Etapa 9 — `source` distinguishes an EXPLICIT, backend-confirmed deletion
 * (`'confirmed_removal'`, from `recordFoodUsageRemoved`) from an INFERRED
 * one (`'reconciliation_absence'`, from `reconcileFoodUsageForCompleteDay`'s
 * own destructive step) — see `FoodUsageTombstoneSource`'s own doc comment
 * for why this distinction is the crux of the fix.
 */
function removeEventByItemId(index: FoodUsageIndexV3, itemId: string, source: FoodUsageTombstoneSource): FoodUsageIndexV3 {
  const existing = index.events.find((event) => event.itemId === itemId);
  const alreadyTombstoned = index.tombstones.some((t) => t.itemId === itemId);
  if (!existing && alreadyTombstoned) return index;
  const events = index.events.filter((event) => event.itemId !== itemId);
  const tombstones = addTombstone(index.tombstones, { itemId, localDate: existing?.localDate ?? null, removedAt: Date.now(), source });
  return { ...index, updatedAt: Date.now(), events, tombstones };
}

/** Etapa 7 (F-04) — only ever fills a field still unknown; never overwrites a known field with a blank/undefined one, and never regresses `name` to empty. Returns the SAME map reference when nothing would actually change, so callers can skip a pointless write (mirrors `upsertEvent`'s own no-op contract). */
function mergeMetadata(
  current: Record<string, FoodUsageMetadataRecord>, input: FoodUsageMetadataInput,
): Record<string, FoodUsageMetadataRecord> {
  const existing = current[input.foodId];
  const name = input.name || existing?.name;
  if (!name) return current;
  const merged: FoodUsageMetadataRecord = {
    foodId: input.foodId,
    name,
    nutritionPer100g: input.nutritionPer100g ?? existing?.nutritionPer100g,
    aliases: (input.aliases && input.aliases.length > 0) ? [...input.aliases] : existing?.aliases,
    sourceType: input.sourceType ?? existing?.sourceType,
    sourceId: input.sourceId ?? existing?.sourceId,
    sourceName: input.sourceName ?? existing?.sourceName,
    brandName: input.brandName ?? existing?.brandName,
    category: input.category ?? existing?.category,
    updatedAt: Date.now(),
  };
  if (existing && existing.name === merged.name && existing.sourceType === merged.sourceType
    && existing.sourceId === merged.sourceId && existing.sourceName === merged.sourceName
    && existing.brandName === merged.brandName && existing.category === merged.category
    && JSON.stringify(existing.nutritionPer100g) === JSON.stringify(merged.nutritionPer100g)
    && JSON.stringify(existing.aliases) === JSON.stringify(merged.aliases)) return current;
  return { ...current, [input.foodId]: merged };
}

/** Etapa 7 (F-04 §3.4) — bounded eviction preferring to drop metadata for a `foodId` with no currently-active event first (it can no longer contribute a historical candidate anyway), then oldest-`updatedAt` within the same activity band. */
function pruneMetadata(metadataByFoodId: Record<string, FoodUsageMetadataRecord>, activeFoodIds: ReadonlySet<string>): Record<string, FoodUsageMetadataRecord> {
  const entries = Object.entries(metadataByFoodId);
  if (entries.length <= FOOD_USAGE_MAX_METADATA) return metadataByFoodId;
  const sorted = entries.sort(([idA, a], [idB, b]) => {
    const activeDiff = (activeFoodIds.has(idA) ? 1 : 0) - (activeFoodIds.has(idB) ? 1 : 0);
    return activeDiff !== 0 ? activeDiff : a.updatedAt - b.updatedAt;
  });
  return Object.fromEntries(sorted.slice(sorted.length - FOOD_USAGE_MAX_METADATA));
}

/** Defensive backstop below the platform's own AsyncStorage ceiling — only ever engages on pathological input (e.g. unexpectedly long ids/many metadata records), never in normal operation at the documented caps. Sheds metadata first (least safety-critical — a historical search candidate disappearing is a personalization regression, not a data-integrity one), then falls back to the original events-trim strategy. */
function enforceSerializedBudget(index: FoodUsageIndexV3): FoodUsageIndexV3 {
  let next = index;
  for (let guard = 0; guard < 20 && JSON.stringify(next).length > FOOD_USAGE_MAX_SERIALIZED_BYTES; guard += 1) {
    const metadataEntries = Object.entries(next.metadataByFoodId);
    if (metadataEntries.length > 0) {
      const sorted = metadataEntries.sort(([, a], [, b]) => a.updatedAt - b.updatedAt);
      next = { ...next, metadataByFoodId: Object.fromEntries(sorted.slice(Math.ceil(sorted.length * 0.1))) };
      continue;
    }
    if (next.events.length === 0) break;
    const sorted = [...next.events].sort((a, b) => b.localDate.localeCompare(a.localDate) || a.itemId.localeCompare(b.itemId));
    next = { ...next, events: sorted.slice(0, Math.floor(sorted.length * 0.9)) };
  }
  return next;
}

/**
 * Serial per-uid read-modify-write — the single choke point every mutation
 * funnels through, so two concurrent calls for the same uid can never race
 * on the same read. Also the single choke point for change notification
 * (`notifyFoodUsageIndexChanged`, Etapa 8): every caller that wants to
 * react to "this uid's index genuinely changed" — confirmed registration,
 * removal, metadata capture, reconciliation — funnels through here, so a
 * SINGLE notify call covers all of them, fired only on a REAL change
 * (`mutated !== current`), after both the in-memory cache and the
 * best-effort persistence attempt have already completed.
 */
async function mutate(uid: string, mutator: (current: FoodUsageIndexV3) => FoodUsageIndexV3): Promise<void> {
  await enqueue(uid, async () => {
    if (blockedUids.has(uid)) return;
    const current = await getOrLoad(uid);
    const versionBefore = getFoodUsageIndexVersion(uid);
    const mutated = mutator(current);
    if (mutated === current) return;
    const next = enforceSerializedBudget(mutated);
    if (blockedUids.has(uid)) return;
    cacheByUid.set(uid, next);
    let persisted = true;
    try { await AsyncStorage.setItem(keyFor(uid), JSON.stringify(next)); } catch { persisted = false; /* best-effort; in-memory cache already reflects the mutation */ }
    // Notified regardless of whether the AsyncStorage write itself
    // succeeded — the in-memory cache (what every reader actually
    // consults within this process) is already authoritative at this
    // point either way; a listener reacting now never sees stale data.
    const version = notifyFoodUsageIndexChanged(uid);
    logDebug('food-usage-index', 'index mutated', {
      uid, versionBefore, version, persisted, events: next.events.length, tombstones: next.tombstones.length, metadata: Object.keys(next.metadataByFoodId).length,
    });
  });
}

// ---------------------------------------------------------------------------
// Public API — Fonte A (confirmed mutations) + Fonte B (passive reconciliation)
// ---------------------------------------------------------------------------

export interface ConfirmedFoodUsageEvent {
  itemId: string;
  foodId: string;
  source: NutritionLoggedFoodSource;
  localDate: string;
  revision?: number;
}

/**
 * Called after a diary mutation has been CONFIRMED (the backend returned a
 * result, `replayed` true or false — both are accepted; see the
 * implementation report's "replay" section for why the flag is not the
 * correctness mechanism). Never throws; a local-storage failure never
 * surfaces to the caller, and callers are expected to invoke this
 * fire-and-forget (`void recordFoodUsageConfirmed(...)`), never awaited as
 * part of the food-logging action itself.
 */
export async function recordFoodUsageConfirmed(uid: string, event: ConfirmedFoodUsageEvent): Promise<void> {
  try {
    logDebug('food-usage-index', 'recordFoodUsageConfirmed called', { uid, foodId: event.foodId, source: event.source, eligible: isFoodUsageEligibleSource(event.source) });
    if (!uid || !event.itemId || !event.foodId || !isFoodUsageEligibleSource(event.source) || !isLocalDateString(event.localDate)) return;
    // Narrowed locals captured before the closure below — narrowing a
    // parameter's PROPERTY (`event.source`) does not survive into a nested
    // function in TS's control-flow analysis, only a plain `const` does.
    const { itemId, foodId, source, localDate } = event;
    const revision = Number.isInteger(event.revision) && (event.revision as number) >= 0 ? (event.revision as number) : 0;
    await mutate(uid, (current) => upsertEvent(current, { itemId, foodId, source, localDate, revision }));
    // Etapa 9 (reconciliation-fix, §9) — this item was just confirmed by
    // THIS device; protect it against a reconciliation call whose
    // underlying read might be causally stale relative to this very
    // confirmation (see `pendingConfirmationStrikesByUid`'s own doc
    // comment for the full reasoning and its documented bound).
    markPendingConfirmation(uid, itemId);
  } catch { /* local-index failures must never affect diary logging */ }
}

/** Called after a diary removal has been CONFIRMED. Idempotent: removing an unknown or already-removed `itemId` is a no-op. */
export async function recordFoodUsageRemoved(uid: string, itemId: string): Promise<void> {
  try {
    if (!uid || !itemId) return;
    logDebug('food-usage-index', 'recordFoodUsageRemoved called', { uid, itemId });
    await mutate(uid, (current) => removeEventByItemId(current, itemId, 'confirmed_removal'));
    // An explicit, backend-confirmed deletion is immediate and absolute —
    // no grace period applies to it, and none is needed going forward.
    clearPendingConfirmation(uid, itemId);
  } catch { /* */ }
}

export interface ReconcilableDiaryItem {
  id: string;
  source: NutritionLoggedFoodSource;
  foodId?: string;
  revision?: number;
  /** Etapa 7 (F-04) — the diary item's own frozen `snapshot.name`, when the caller already has it (every current caller does — see `nutritionDiary.ts`). Used ONLY to seed/enrich `metadataByFoodId`'s `name` field for `food_log_catalog`-sourced items; never affects event upsert/removal. */
  name?: string;
}

/**
 * Etapa 7 (F-04) — input for `recordFoodUsageMetadata`. Every field besides
 * `foodId`/`name` is optional because callers supply exactly what they
 * genuinely observed at that moment — `mergeMetadata` fills gaps
 * progressively across calls, never fabricates a missing one.
 */
export interface FoodUsageMetadataInput {
  foodId: string;
  name: string;
  nutritionPer100g?: NutritionFoodNutritionValues;
  aliases?: readonly string[];
  sourceType?: FoodLogSourceType;
  sourceId?: string;
  sourceName?: string;
  brandName?: string;
  category?: string;
}

/**
 * Etapa 7 (F-04) — records/enriches a `food_log_catalog` food's metadata
 * from data the caller ALREADY resolved for its own purposes (a fresh
 * `FoodLogEntry` at search-selection time — zero new reads). Only ever
 * fills fields still unknown (`mergeMetadata`); never authoritative for a
 * diary write, and any candidate built from this record is always flagged
 * for F-01 selection-time revalidation. Never throws — same fire-and-forget
 * contract as `recordFoodUsageConfirmed`.
 */
export async function recordFoodUsageMetadata(uid: string, input: FoodUsageMetadataInput): Promise<void> {
  try {
    if (!uid || !input.foodId || !input.name) return;
    logDebug('food-usage-index', 'recordFoodUsageMetadata called', { uid, foodId: input.foodId, sourceType: input.sourceType });
    await mutate(uid, (current) => {
      const merged = mergeMetadata(current.metadataByFoodId, input);
      if (merged === current.metadataByFoodId) return current;
      const activeFoodIds = new Set(current.events.map((event) => event.foodId));
      return { ...current, updatedAt: Date.now(), metadataByFoodId: pruneMetadata(merged, activeFoodIds) };
    });
  } catch { /* local-index failures must never affect diary logging */ }
}

let reconciliationCallSeq = 0;

/**
 * Fonte B — passive reconciliation from diary data the app already loaded
 * for its own purposes (never a dedicated read/listener for this index).
 *
 * MUST only be called with a COMPLETE day scope: every meal slot and every
 * item already resolved for `localDate`, never a partial/paginated/optimistic
 * view. Given that guarantee, any indexed event for `localDate` whose
 * `itemId` is absent from `items` is PROVISIONALLY treated as
 * confirmed-deleted — but "o dia está completo" never implies "o snapshot
 * é causalmente atual em relação a uma mutação confirmada por ESTE
 * dispositivo" (Etapa 9, reconciliation-fix §8). Two complementary
 * safeguards now sit between "absent from this scope" and an actual
 * destructive removal:
 *
 *  1. `consumePendingConfirmationStrike` — an item this device JUST
 *     confirmed (within the last `PENDING_CONFIRMATION_GRACE_STRIKES`
 *     reconciliation calls for it) is PROTECTED: the removal is skipped,
 *     no tombstone is created, and the item simply waits for a later
 *     reconciliation to corroborate it one way or the other.
 *  2. If no grace remains (or the item was never freshly confirmed by
 *     THIS device, e.g. normal steady-state usage), the removal proceeds
 *     as before, but the resulting tombstone is tagged
 *     `source: 'reconciliation_absence'` — WEAKER evidence than an
 *     explicit `recordFoodUsageRemoved` call, and therefore overridable
 *     (`upsertEvent`'s `allowOverrideReconciliationTombstone`) by a LATER
 *     reconciliation that affirmatively sees the item again. This is the
 *     self-healing backstop for any race #1 doesn't fully absorb.
 *
 * In this codebase, the completeness contract is satisfied by:
 *  - `subscribeToDiaryDay`'s `emit()` (withholds every call until the day
 *    doc AND every meal's item listener has delivered at least once);
 *  - `loadDiaryDay` (one-shot equivalent of the same read);
 *  - `subscribeToDiaryWeek`'s per-day `loadDayMeals` result (also a full
 *    day's meals/items, just via one-shot reads instead of a live listener).
 *
 * Nothing else in this codebase may call this function with destructive
 * intent — a partial feed must use `recordFoodUsageConfirmed` only.
 */
export async function reconcileFoodUsageForCompleteDay(
  uid: string, localDate: string, items: readonly ReconcilableDiaryItem[], origin?: string,
): Promise<void> {
  try {
    if (!uid || !isLocalDateString(localDate)) return;
    const eligible = items.filter((item): item is ReconcilableDiaryItem & { foodId: string } =>
      isFoodUsageEligibleSource(item.source) && typeof item.foodId === 'string' && item.foodId.length > 0);
    const reconciliationId = `r${(reconciliationCallSeq += 1)}`;
    logDebug('food-usage-index', 'reconcileFoodUsageForCompleteDay called', {
      uid, reconciliationId, origin: origin ?? 'unspecified', localDate, itemCount: items.length, eligibleCount: eligible.length,
    });
    const currentIds = new Set(eligible.map((item) => item.id));
    await mutate(uid, (current) => {
      let next = current;
      let added = 0;
      let restored = 0;
      for (const item of eligible) {
        const hadReconciliationTombstone = next.tombstones.some((t) => t.itemId === item.id && t.source === 'reconciliation_absence');
        const before = next;
        next = upsertEvent(next, {
          itemId: item.id,
          foodId: item.foodId,
          source: item.source as FoodUsageEligibleSource,
          localDate,
          revision: Number.isInteger(item.revision) && (item.revision as number) >= 0 ? (item.revision as number) : 0,
        }, { allowOverrideReconciliationTombstone: true });
        if (next !== before) {
          if (hadReconciliationTombstone) {
            restored += 1;
            logDebug('food-usage-index', 'reconciliation_restored_valid_item', { uid, reconciliationId, itemId: item.id, foodId: item.foodId, localDate });
          } else if (!before.events.some((e) => e.itemId === item.id)) {
            added += 1;
          }
        }
        // Seen by an authoritative, complete-day reconciliation — fully
        // corroborated now, regardless of whether anything changed above
        // (e.g. it was already present and unchanged).
        clearPendingConfirmation(uid, item.id);
        // F-04 §3.2 fonte 1: the diary snapshot can only ever supply `name`
        // (never `sourceType`/aliases/brand) — enough to seed a dictionary
        // entry, never enough on its own to promote it to a search
        // candidate (`toHistoricalSearchCandidate` requires `sourceType`).
        if (item.source === 'food_log_catalog' && item.name) {
          const merged = mergeMetadata(next.metadataByFoodId, { foodId: item.foodId, name: item.name });
          if (merged !== next.metadataByFoodId) {
            const activeFoodIds = new Set(next.events.map((event) => event.foodId));
            next = { ...next, metadataByFoodId: pruneMetadata(merged, activeFoodIds) };
          }
        }
      }
      const toRemoveCandidates = next.events.filter((event) => event.localDate === localDate && !currentIds.has(event.itemId));
      let removed = 0;
      let protectedCount = 0;
      for (const event of toRemoveCandidates) {
        if (consumePendingConfirmationStrike(uid, event.itemId)) {
          protectedCount += 1;
          logDebug('food-usage-index', 'reconciliation_protected_confirmed_item', {
            uid, reconciliationId, itemId: event.itemId, foodId: event.foodId, localDate,
            reason: 'recently confirmed by this device; not yet independently corroborated by a reconciliation',
          });
          continue;
        }
        next = removeEventByItemId(next, event.itemId, 'reconciliation_absence');
        removed += 1;
        logDebug('food-usage-index', 'reconciliation_applied_authoritative_removal', { uid, reconciliationId, itemId: event.itemId, foodId: event.foodId, localDate });
      }
      logDebug('food-usage-index', 'reconciliation_decision_summary', {
        uid, reconciliationId, origin: origin ?? 'unspecified', localDate, added, restored, removed, protectedCount,
      });
      return next;
    });
  } catch { /* */ }
}

/** Read-only snapshot for ranking/consumption — never queries AsyncStorage when already cached for this uid in the current process. */
export async function getFoodUsageIndexSnapshot(uid: string): Promise<FoodUsageIndexV3 | null> {
  try {
    if (!uid || blockedUids.has(uid)) return null;
    return await getOrLoad(uid);
  } catch { return null; }
}

/** Logout: drop the in-memory mirror only. The persisted index for this uid is deliberately left untouched — see implementation report §9 ("não siga a recomendação do relatório complementar de apagar todo o aprendizado no logout comum"). */
export function clearFoodUsageIndexMemory(uid: string): void {
  cacheByUid.delete(uid);
}

/** Account deletion: permanently wipe and block this uid. Any write already in flight for it (enqueued before this call) will see the block and no-op instead of resurrecting the data. */
export async function removeFoodUsageIndex(uid: string): Promise<void> {
  blockedUids.add(uid);
  cacheByUid.delete(uid);
  pendingByUid.delete(uid);
  pendingConfirmationStrikesByUid.delete(uid);
  try { await AsyncStorage.removeItem(keyFor(uid)); } catch { /* best-effort */ }
  // A listener still registered for this (now-deleted) uid must learn the
  // index is gone, same as any other real change — see `notifyFoodUsageIndexChanged`'s
  // own doc comment. Harmless no-op when nothing is subscribed (the common case).
  notifyFoodUsageIndexChanged(uid);
}

// ---------------------------------------------------------------------------
// Pure frecency — no storage, no I/O, fully deterministic given `now`.
// ---------------------------------------------------------------------------

/** Calendar-day difference `to - from`, both as local `YYYY-MM-DD` strings — anchored on UTC noon-free `Date.UTC` so no timezone/DST can shift the count; this is pure calendar arithmetic, never an instant difference. */
export function daysBetweenLocalDates(from: string, to: string): number {
  const [fromYear, fromMonth, fromDay] = from.split('-').map(Number);
  const [toYear, toMonth, toDay] = to.split('-').map(Number);
  const fromUtc = Date.UTC(fromYear, fromMonth - 1, fromDay);
  const toUtc = Date.UTC(toYear, toMonth - 1, toDay);
  return Math.round((toUtc - fromUtc) / 86_400_000);
}

export interface FrecencyEventLike { localDate: string }

/**
 * `score = sum(2 ** (-ageInDays / halfLifeDays))` over eligible events only
 * (`0 <= ageInDays <= windowDays`) — a future-dated event (`ageInDays < 0`)
 * contributes nothing until its date arrives; one older than the window
 * contributes nothing at all. `now` is always caller-injected for
 * determinism (never `Date.now()`/`new Date()` internally).
 */
export function computeFoodFrecencyScore(
  events: readonly FrecencyEventLike[],
  params: { now: Date; windowDays?: number; halfLifeDays?: number },
): number {
  const windowDays = params.windowDays ?? FOOD_USAGE_WINDOW_DAYS;
  const halfLifeDays = params.halfLifeDays ?? FOOD_USAGE_HALF_LIFE_DAYS;
  const today = todayLocalDate(params.now);
  let score = 0;
  for (const event of events) {
    const ageInDays = daysBetweenLocalDates(event.localDate, today);
    if (ageInDays < 0 || ageInDays > windowDays) continue;
    score += 2 ** (-ageInDays / halfLifeDays);
  }
  return score;
}

export interface FoodFrecencyRanking {
  foodId: string;
  score: number;
  lastUsedLocalDate: string;
  usageCount: number;
}

/**
 * Groups the index's events by `foodId` and scores each — only events within
 * the window and not future-dated contribute to the score, the last-used
 * date, or the usage count (a food with zero eligible events is omitted
 * entirely, never ranked at score 0). Deterministic tie-break, in order:
 * score desc, last-used date desc, usage count desc, `foodId` asc — no
 * intermediate rounding anywhere in the comparison.
 */
export function rankFoodsByFrecency(
  index: { events: readonly FoodUsageEventRecord[] } | null | undefined,
  params: { now: Date; windowDays?: number; halfLifeDays?: number },
): FoodFrecencyRanking[] {
  if (!index || index.events.length === 0) return [];
  const windowDays = params.windowDays ?? FOOD_USAGE_WINDOW_DAYS;
  const halfLifeDays = params.halfLifeDays ?? FOOD_USAGE_HALF_LIFE_DAYS;
  const today = todayLocalDate(params.now);
  const byFood = new Map<string, string[]>();
  for (const event of index.events) {
    const ageInDays = daysBetweenLocalDates(event.localDate, today);
    if (ageInDays < 0 || ageInDays > windowDays) continue;
    const localDates = byFood.get(event.foodId) ?? [];
    localDates.push(event.localDate);
    byFood.set(event.foodId, localDates);
  }
  const rankings: FoodFrecencyRanking[] = [];
  for (const [foodId, localDates] of byFood) {
    const score = computeFoodFrecencyScore(localDates.map((localDate) => ({ localDate })), { now: params.now, windowDays, halfLifeDays });
    const lastUsedLocalDate = localDates.reduce((max, date) => (date > max ? date : max));
    rankings.push({ foodId, score, lastUsedLocalDate, usageCount: localDates.length });
  }
  rankings.sort((a, b) =>
    (b.score - a.score)
    || b.lastUsedLocalDate.localeCompare(a.lastUsedLocalDate)
    || (b.usageCount - a.usageCount)
    || a.foodId.localeCompare(b.foodId));
  return rankings;
}
