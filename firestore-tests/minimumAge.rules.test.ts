import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { assertFails, assertSucceeds, initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { deleteField, doc, getDoc, serverTimestamp, setDoc, Timestamp, updateDoc, writeBatch } from 'firebase/firestore';

const rules = readFileSync(resolve(__dirname, '../firestore.rules'), 'utf8');
const UID = 'minimum-age-user';
const EMAIL = 'age@example.test';
const ADULT = Timestamp.fromDate(new Date('1990-06-15T03:00:00Z'));
let env: RulesTestEnvironment;

function owner(verified = true) {
  return env.authenticatedContext(UID, {
    email: EMAIL, email_verified: verified,
    firebase: { identities: { email: [EMAIL] }, sign_in_provider: 'password' },
  }).firestore();
}
function userData(profile: Record<string, unknown> = {}) {
  return {
    profile: { name: 'Age Test', email: EMAIL, ...profile },
    preferences: { language: 'pt-BR', units: 'system', theme: 'dark' },
    subscription: {},
    metadata: { role: 'user', createdAt: serverTimestamp(), updatedAt: serverTimestamp(), commercialGateResolvedAt: null },
  };
}
function questionnaire(answers: Record<string, unknown>) {
  return { answers: { goal: 'health', ...answers }, version: 1, createdAt: serverTimestamp() };
}
async function seedUser(profile: Record<string, unknown> = {}) {
  await env.withSecurityRulesDisabled(async (context) => {
    await setDoc(doc(context.firestore(), 'users', UID), userData(profile));
  });
}
function birthDate(years: number, dayOffset = 0) {
  const now = new Date();
  return Timestamp.fromDate(new Date(Date.UTC(now.getUTCFullYear() - years, now.getUTCMonth(), now.getUTCDate() + dayOffset)));
}

beforeAll(async () => {
  env = await initializeTestEnvironment({ projectId: 'ajfit-rules-test', firestore: { rules } });
});
afterAll(async () => env.cleanup());
beforeEach(async () => env.clearFirestore());

const liveCases = [
  { name: '17 years old', value: () => birthDate(17), allowed: false },
  { name: 'eighteenth birthday tomorrow', value: () => birthDate(18, 1), allowed: false },
  { name: 'eighteenth birthday today', value: () => birthDate(18), allowed: true },
  { name: 'eighteenth birthday yesterday', value: () => birthDate(18, -1), allowed: true },
  { name: 'adult', value: () => ADULT, allowed: true },
  { name: 'over 75 (minimum-age gate has no new maximum)', value: () => birthDate(90), allowed: true },
  // The former 18*365 cutoff admitted this 17-year-old despite leap days.
  { name: '6571 days old, not eighteen calendar years', value: () => Timestamp.fromMillis(Date.now() - 6571 * 86_400_000), allowed: false },
  { name: 'future date', value: () => birthDate(-1), allowed: false },
  { name: 'server timestamp as date of birth', value: () => serverTimestamp(), allowed: false },
  { name: 'null', value: () => null, allowed: false },
  { name: 'date string', value: () => '1990-06-15', allowed: false },
  { name: 'numeric milliseconds', value: () => ADULT.toMillis(), allowed: false },
  { name: 'map with fabricated age', value: () => ({ age: 25 }), allowed: false },
];

describe.each(liveCases)('server-time age boundary: $name', ({ value, allowed }) => {
  it('validates new profile dates in direct creates', async () => {
    const operation = setDoc(doc(owner(false), 'users', UID), userData({ birthDate: value() }));
    await (allowed ? assertSucceeds(operation) : assertFails(operation));
  });
  it('validates profile date changes, including merge writes', async () => {
    await seedUser({ birthDate: ADULT });
    const operation = setDoc(doc(owner(), 'users', UID), {
      profile: { birthDate: value() }, metadata: { updatedAt: serverTimestamp() },
    }, { merge: true });
    await (allowed ? assertSucceeds(operation) : assertFails(operation));
  });
  it('validates direct onboarding/reassessment questionnaire creates', async () => {
    await seedUser({ birthDate: ADULT });
    const operation = setDoc(doc(owner(), 'users', UID, 'questionnaires', 'q1'), questionnaire({ birthDate: value() }));
    await (allowed ? assertSucceeds(operation) : assertFails(operation));
  });
});

describe('registration, existing profiles and bypass attempts', () => {
  it('keeps registration before the questionnaire possible without birthDate', async () => {
    await assertSucceeds(setDoc(doc(owner(false), 'users', UID), userData()));
  });
  it('accepts an adult questionnaire in the initial unverified registration batch', async () => {
    const db = owner(false);
    const batch = writeBatch(db);
    batch.set(doc(db, 'users', UID), userData({ birthDate: ADULT }));
    batch.set(doc(db, 'users', UID, 'questionnaires', 'q1'), questionnaire({ birthDate: ADULT }));
    await assertSucceeds(batch.commit());
  });
  it.each([false, true])('rejects a minor questionnaire even with an adult profile (initial batch: %s)', async (initial) => {
    const db = owner(!initial);
    const batch = writeBatch(db);
    if (initial) batch.set(doc(db, 'users', UID), userData({ birthDate: ADULT }));
    else await seedUser({ birthDate: ADULT });
    batch.set(doc(db, 'users', UID, 'questionnaires', 'q1'), questionnaire({ birthDate: birthDate(17), age: 99 }));
    await assertFails(batch.commit());
    await assertFails(getDoc(doc(env.unauthenticatedContext().firestore(), 'users', UID)));
    if (initial) await env.withSecurityRulesDisabled(async (ctx) => {
      expect((await getDoc(doc(ctx.firestore(), 'users', UID))).exists()).toBe(false);
    });
  });
  it('rejects a minor profile paired with an adult questionnaire in one atomic batch', async () => {
    const db = owner(false);
    const batch = writeBatch(db);
    batch.set(doc(db, 'users', UID), userData({ birthDate: birthDate(17) }));
    batch.set(doc(db, 'users', UID, 'questionnaires', 'q1'), questionnaire({ birthDate: ADULT }));
    await assertFails(batch.commit());
  });
  it.each([{}, { age: 30 }, { birthdate: ADULT }, { profile: { birthDate: ADULT } }])(
    'rejects missing birthDate or age/alternate-field substitutes: %j', async (answers) => {
      await seedUser({ birthDate: ADULT });
      await assertFails(setDoc(doc(owner(), 'users', UID, 'questionnaires', 'q1'), questionnaire(answers)));
    },
  );
  it('does not use a client-supplied future createdAt to calculate age', async () => {
    await seedUser();
    await assertFails(setDoc(doc(owner(), 'users', UID, 'questionnaires', 'q1'), {
      ...questionnaire({ birthDate: birthDate(17) }), createdAt: birthDate(-40),
    }));
  });
  it('accepts an adult post-auth questionnaire when the profile has no birthDate yet', async () => {
    await seedUser();
    await assertSucceeds(setDoc(doc(owner(), 'users', UID, 'questionnaires', 'q1'), questionnaire({ birthDate: ADULT })));
  });
  it.each([{}, { birthDate: ADULT }, { birthDate: birthDate(17) }])(
    'preserves legitimate name/preferences/metadata updates without rewriting historical birthDate: %j', async (profile) => {
      await seedUser(profile);
      await assertSucceeds(updateDoc(doc(owner(), 'users', UID), {
        'profile.name': 'Updated Name', 'preferences.language': 'en', 'metadata.updatedAt': serverTimestamp(),
      }));
    },
  );
  it('allows correcting an existing historical underage date to an eligible date', async () => {
    await seedUser({ birthDate: birthDate(17) });
    await assertSucceeds(updateDoc(doc(owner(), 'users', UID), {
      'profile.birthDate': ADULT, 'metadata.updatedAt': serverTimestamp(),
    }));
  });
  it('preserves legacy flat-to-nested migration without changing the historical date', async () => {
    const historical = birthDate(17);
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'users', UID), { name: 'Age Test', email: EMAIL, role: 'user', birthDate: historical, createdAt: Timestamp.now() });
    });
    const before = await getDoc(doc(owner(), 'users', UID));
    const after = userData({ birthDate: historical });
    await assertSucceeds(setDoc(doc(owner(), 'users', UID), { ...after, metadata: { role: 'user', createdAt: before.get('createdAt'), updatedAt: serverTimestamp() } }));
  });
  it('does not allow a minor questionnaire after clearing optional profile birthDate', async () => {
    await seedUser({ birthDate: ADULT });
    await assertSucceeds(updateDoc(doc(owner(), 'users', UID), { 'profile.birthDate': deleteField(), 'metadata.updatedAt': serverTimestamp() }));
    await assertFails(setDoc(doc(owner(), 'users', UID, 'questionnaires', 'q1'), questionnaire({ birthDate: birthDate(17) })));
  });
  it('keeps historical questionnaires readable and immutable without retroactive age requirements', async () => {
    await seedUser();
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'users', UID, 'questionnaires', 'legacy'), questionnaire({ age: 30 }));
    });
    const ref = doc(owner(), 'users', UID, 'questionnaires', 'legacy');
    await assertSucceeds(getDoc(ref));
    await assertFails(updateDoc(ref, { 'answers.birthDate': ADULT }));
  });
});

// Exercise the exact production predicate at fixed dates; the emulator clock
// itself is not changed, and production request.time has no client override.
const predicate = rules.match(/    function minimumAgeBirthDateValid\(birthDate, at\) \{[\s\S]*?\n    \}/)?.[0];
it('keeps fixed-date cases bound to the production predicate', () => {
  expect(predicate).toBeDefined();
});
const calendarCases = [
  ['2008-02-29', '2026-02-28', false], ['2008-02-29', '2026-03-01', true],
  ['2000-02-29', '2018-02-28', false], ['2000-02-29', '2018-03-01', true],
  ['2006-02-28', '2024-02-28', true], ['2006-03-01', '2024-02-29', false],
  ['2006-03-01', '2024-03-01', true], ['2080-02-29', '2098-02-28', false],
  ['2080-02-29', '2098-03-01', true], ['2082-03-01', '2100-02-28', false],
  ['2082-03-01', '2100-03-01', true], ['2008-01-01', '2025-12-31', false],
  ['2008-01-01', '2026-01-01', true], ['2008-12-31', '2026-12-30', false],
  ['2008-12-31', '2026-12-31', true], ['2008-12-06', '2026-12-05', false],
  ['2008-12-05', '2026-12-05', true], ['2008-12-04', '2026-12-05', true],
] as const;

describe.skipIf(!predicate)('calendar boundaries of the production Rules predicate (UTC)', () => {
  let calendarEnv: RulesTestEnvironment;
  beforeAll(async () => {
    calendarEnv = await initializeTestEnvironment({
      projectId: 'ajfit-age-calendar-test',
      firestore: { rules: `rules_version = '2'; service cloud.firestore { match /databases/{database}/documents {
        ${predicate}
        match /cases/{id} { allow create: if minimumAgeBirthDateValid(request.resource.data.birthDate, request.resource.data.at); }
      } }` },
    });
    await calendarEnv.clearFirestore();
  });
  afterAll(async () => calendarEnv.cleanup());
  it.each(calendarCases)('birth %s at %s -> eligible %s', async (birth, at, allowed) => {
    const db = calendarEnv.authenticatedContext(UID).firestore();
    const operation = setDoc(doc(db, 'cases', `${birth}_${at}`), {
      birthDate: Timestamp.fromDate(new Date(`${birth}T23:59:59Z`)),
      at: Timestamp.fromDate(new Date(`${at}T00:00:00Z`)),
    });
    await (allowed ? assertSucceeds(operation) : assertFails(operation));
  });
  it('rejects a future date even when its month/day precedes the reference month/day', async () => {
    await assertFails(setDoc(doc(calendarEnv.authenticatedContext(UID).firestore(), 'cases', 'future'), {
      birthDate: Timestamp.fromDate(new Date('2030-01-01')), at: Timestamp.fromDate(new Date('2026-12-05')),
    }));
  });
});
