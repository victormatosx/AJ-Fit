import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import { doc, getDoc, serverTimestamp, setDoc, Timestamp, writeBatch } from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest';

const PROJECT_ID = 'ajfit-rules-test';
const UID = 'email-verification-user';
const EMAIL = 'person@example.com';
// Valid adult answers keep these tests focused on email verification.
const BIRTH_DATE = Timestamp.fromDate(new Date('1990-01-01'));
let testEnv: RulesTestEnvironment;

function passwordDb(verified: boolean) {
  return testEnv.authenticatedContext(UID, {
    email: EMAIL,
    email_verified: verified,
    firebase: { identities: { email: [EMAIL] }, sign_in_provider: 'password' },
  }).firestore();
}

function userData() {
  return {
    profile: { name: 'Test User', email: EMAIL },
    preferences: { language: 'pt-BR', units: 'system', theme: 'dark' },
    subscription: {},
    metadata: {
      role: 'user',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      commercialGateResolvedAt: null,
    },
  };
}

beforeAll(async () => {
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { rules: readFileSync(resolve(__dirname, '../firestore.rules'), 'utf8') },
  });
});

afterAll(async () => testEnv.cleanup());
beforeEach(async () => testEnv.clearFirestore());

/**
 * A verificação de e-mail foi removida do produto: o app não tem mais tela,
 * fluxo nem envio de verificação, logo nenhuma conta de e-mail/senha chega a
 * ter a claim `email_verified`.
 *
 * Estes testes fixam a consequência: a claim deixou de influenciar o acesso, e
 * uma identidade de senha é tratada como qualquer dona da própria conta. O par
 * verificado/não verificado é mantido de propósito — se alguém reintroduzir a
 * exigência em `hasVerifiedEmailForPrivateAccess`, o primeiro caso falha.
 */
describe('acesso de identidade Email/Senha — independente de email_verified', () => {
  it('a claim email_verified não influencia o acesso do dono da conta', async () => {
    const db = passwordDb(false);
    const user = doc(db, 'users', UID);
    const questionnaire = doc(db, 'users', UID, 'questionnaires', 'initial');
    const batch = writeBatch(db);
    batch.set(user, userData());
    batch.set(questionnaire, { answers: { goal: 'health', birthDate: BIRTH_DATE }, version: 1, createdAt: serverTimestamp() });

    await assertSucceeds(batch.commit());
    await assertSucceeds(getDoc(user));
    await assertSucceeds(getDoc(questionnaire));
    // Antes negado por falta de verificação; agora liberado como para
    // qualquer dono.
    await assertSucceeds(setDoc(doc(db, 'users', UID, 'questionnaires', 'later'), {
      answers: { goal: 'strength', birthDate: BIRTH_DATE }, version: 1, createdAt: serverTimestamp(),
    }));
  });

  it('allows a verified owner to create a later questionnaire', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'users', UID), {
        profile: { name: 'Test User', email: EMAIL },
        preferences: { language: 'pt-BR', units: 'system', theme: 'dark' },
        subscription: {},
        metadata: { role: 'user', createdAt: new Date(), updatedAt: new Date() },
      });
    });
    await assertSucceeds(setDoc(doc(passwordDb(true), 'users', UID, 'questionnaires', 'later'), {
      answers: { goal: 'strength', birthDate: BIRTH_DATE }, version: 1, createdAt: serverTimestamp(),
    }));
  });
});
