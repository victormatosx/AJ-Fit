import { describe, expect, it, vi } from 'vitest';
import { HttpsError } from 'firebase-functions/v2/https';
import type { Firestore, Transaction } from 'firebase-admin/firestore';
import { assertLibraryWritesUnlocked } from '../rolloutLock';

/**
 * Etapa 10 (auditoria final) — unit tests PUROS (sem Firestore Emulator) do
 * kill switch, exatamente a pendência obrigatória "teste de falha de
 * leitura do kill switch": como o Emulador real não tem injeção de falha
 * de rede, a única forma confiável de provar o comportamento fail-closed
 * sob uma leitura que rejeita é mockar `Transaction.get` diretamente. Estes
 * testes rodam no job "functions" padrão (`npm run test`), sem precisar do
 * Emulador — sempre executados em CI, nunca gated por env var.
 *
 * Os cenários de "ausente"/"locked=true"/concorrência contra o Firestore
 * REAL continuam cobertos por `recipesAndFoods.integration.test.ts`
 * (NUTRITION_LIBRARY_INTEGRATION=1) — esta suíte complementa, não substitui.
 */

function fakeDb(): Firestore {
  const doc = { path: 'nutritionRolloutConfig/libraryIntegrityLock' };
  return { collection: () => ({ doc: () => doc }) } as unknown as Firestore;
}

function fakeSnap(exists: boolean, locked?: unknown) {
  return { exists, get: (field: string) => (field === 'locked' ? locked : undefined) };
}

function fakeTx(outcome: { snap?: ReturnType<typeof fakeSnap>; error?: unknown }): Transaction {
  const get = vi.fn(async () => {
    if (outcome.error) throw outcome.error;
    return outcome.snap;
  });
  return { get } as unknown as Transaction;
}

describe('assertLibraryWritesUnlocked — kill switch fail-closed (etapa 10)', () => {
  it('BLOQUEIA quando o documento de configuração está AUSENTE — nunca assume destravado por padrão', async () => {
    const tx = fakeTx({ snap: fakeSnap(false) });
    await expect(assertLibraryWritesUnlocked(tx, fakeDb()))
      .rejects.toMatchObject({ code: 'unavailable', message: 'NUTRITION_LIBRARY_WRITES_LOCKED' });
  });

  it('AUTORIZA somente quando o documento existe E locked === false (booleano)', async () => {
    const tx = fakeTx({ snap: fakeSnap(true, false) });
    await expect(assertLibraryWritesUnlocked(tx, fakeDb())).resolves.toBeUndefined();
  });

  it('BLOQUEIA quando locked === true', async () => {
    const tx = fakeTx({ snap: fakeSnap(true, true) });
    await expect(assertLibraryWritesUnlocked(tx, fakeDb())).rejects.toMatchObject({ code: 'unavailable' });
  });

  it.each([
    ['string "false"', 'false'],
    ['string "true"', 'true'],
    ['número 0', 0],
    ['número 1', 1],
    ['null', null],
    ['campo ausente (undefined)', undefined],
    ['objeto', {}],
  ])('BLOQUEIA configuração INVÁLIDA — locked = %s nunca é tratado como destravado', async (_label, lockedValue) => {
    const tx = fakeTx({ snap: fakeSnap(true, lockedValue) });
    await expect(assertLibraryWritesUnlocked(tx, fakeDb())).rejects.toMatchObject({ code: 'unavailable', message: 'NUTRITION_LIBRARY_WRITES_LOCKED' });
  });

  it('BLOQUEIA quando a LEITURA do documento falha (rede/indisponibilidade transitória) — pendência obrigatória da auditoria', async () => {
    const tx = fakeTx({ error: new Error('UNAVAILABLE: deadline exceeded') });
    await expect(assertLibraryWritesUnlocked(tx, fakeDb()))
      .rejects.toMatchObject({ code: 'unavailable', message: 'NUTRITION_LIBRARY_WRITES_LOCKED' });
  });

  it('nunca propaga o erro de leitura original — sempre o mesmo HttpsError("unavailable", ...) controlado, em qualquer caminho de falha', async () => {
    const tx = fakeTx({ error: new Error('some internal detail that should never reach the client') });
    await expect(assertLibraryWritesUnlocked(tx, fakeDb())).rejects.toBeInstanceOf(HttpsError);
    try {
      await assertLibraryWritesUnlocked(tx, fakeDb());
      expect.unreachable('expected assertLibraryWritesUnlocked to throw');
    } catch (error) {
      expect(error).toBeInstanceOf(HttpsError);
      expect((error as HttpsError).code).toBe('unavailable');
      expect((error as HttpsError).message).toBe('NUTRITION_LIBRARY_WRITES_LOCKED');
      expect((error as HttpsError).message).not.toContain('internal detail');
    }
  });

  it('lê o documento exatamente UMA vez por chamada — nenhuma leitura redundante', async () => {
    const tx = fakeTx({ snap: fakeSnap(true, false) });
    await assertLibraryWritesUnlocked(tx, fakeDb());
    expect(tx.get).toHaveBeenCalledTimes(1);
  });
});
