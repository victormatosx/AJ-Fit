import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { assertFails, assertSucceeds, initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { doc, getDoc, setDoc, serverTimestamp, Timestamp } from 'firebase/firestore';

vi.mock('../src/lib/firebase', () => ({ db: {} }));

/** Historical pre-pilot compatibility, NOT a claim about currently deployed
 * Rules. Frozen from 18c27fc98439c7722b979592494a0eb57cb92bf7:firestore.rules
 * (parent of the commit that introduced this pilot contract). Vendored so
 * shallow CI checkouts need neither remote refs nor production access.
 * Current authorization is tested by the dedicated current-contract suites.
 */
const HISTORICAL_RULES_SHA256 = '0d35a74e3403d28d466881e4380359457ea83ae34fb00cc93398a57c5d05a173';
const PUBLISHED = readFileSync(new URL('./fixtures/pre-lifecycle-pilot.firestore.rules', import.meta.url), 'utf8');
let env: RulesTestEnvironment;
const PILOT = 'eGchpV2PBdTc8sK8GScKCzLDCcr2';
const PROGRAM = 'prog1';
const INSTANCE = 'inst1';
const db = (uid: string) => env.authenticatedContext(uid).firestore();
const statePath = `users/${PILOT}/workoutPrograms/${PROGRAM}/scheduleState/${INSTANCE}`;

describe('the new client degrades to legacy under the historical pre-pilot Rules', () => {
  it('pins the historical Rules snapshot independently of moving Git refs', () => {
    expect(createHash('sha256').update(PUBLISHED).digest('hex')).toBe(HISTORICAL_RULES_SHA256);
  });

  beforeAll(async () => {
    env = await initializeTestEnvironment({
      projectId: 'ajfit-rules-test',
      firestore: { rules: PUBLISHED },
    });
  });
  afterAll(async () => env.cleanup());
  beforeEach(async () => {
    await env.clearFirestore();
    await env.withSecurityRulesDisabled(async (context) => {
      const f = context.firestore();
      await setDoc(doc(f, `users/${PILOT}`), { accountStatus: 'active' });
      await setDoc(doc(f, `users/${PILOT}/workoutLifecycleState/current`), { activeProgramInstanceId: INSTANCE });
      await setDoc(doc(f, `users/${PILOT}/programInstances/${INSTANCE}`), { contentIdentity: PROGRAM, supersededAt: null });
      await setDoc(doc(f, statePath), {
        programId: PROGRAM, programInstanceId: INSTANCE, nextSessionIndex: 0,
        cursorDate: '2026-10-18', lastCompletedAt: '2026-10-18', lastPerformedLocalDate: '2026-10-18',
        pendingMissDecision: null, updatedAt: Timestamp.now(),
      });
      // Even if enrolment were somehow seeded, the published Rules have no rule
      // for the collection at all.
      await setDoc(doc(f, `workoutPilotEnrollment/${PILOT}`), { enabled: true });
      await setDoc(doc(f, `users/${PILOT}/workoutDailyCompletions/2026-10-19`), { executionId: 'e1' });
    });
  });

  it('cannot read its pilot enrolment -> loadWorkoutPilotEnrollment resolves false', async () => {
    await assertFails(getDoc(doc(db(PILOT), `workoutPilotEnrollment/${PILOT}`)));
  });

  it('cannot read a daily-completion marker -> hasWorkoutDailyCompletion fails open', async () => {
    await assertFails(getDoc(doc(db(PILOT), `users/${PILOT}/workoutDailyCompletions/2026-10-19`)));
  });

  it('cannot write a suggestion -> selectSession is unreachable anyway', async () => {
    await assertFails(setDoc(doc(db(PILOT), statePath), {
      programId: PROGRAM, programInstanceId: INSTANCE,
      nextSessionIndex: 2, suggestedSessionIndex: 2, suggestionVersion: 1, lastSelectedSessionIndex: 0,
      cursorDate: '2026-10-18', lastCompletedAt: '2026-10-18', lastPerformedLocalDate: '2026-10-18',
      pendingMissDecision: null, updatedAt: serverTimestamp(),
    }));
  });

  it('CAN still read its own scheduleState -> the legacy resolver keeps working', async () => {
    await assertSucceeds(getDoc(doc(db(PILOT), statePath)));
  });
});
