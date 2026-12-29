/**
 * Etapa 9 (reconciliation-fix) — testes de regressão para a correção da
 * reconciliação causalmente obsoleta, cobrindo os Grupos B (ordem causal),
 * C (exclusões legítimas, item novo: ausência ambígua nunca definitiva) e
 * D (recuperação) do round brief. Complementa, sem substituir:
 *
 *  - `foodUsageIndexReconciliationRace.test.ts` — reprodução exata do
 *    incidente real (Grupo A).
 *  - `foodUsageIndex.test.ts` — idempotência/replay/tombstones básicos já
 *    cobertos (Grupo C, itens 18-20).
 *  - `foodUsageIndexTombstoneEviction.test.ts` — política de eviction por
 *    prioridade/janela (inalterada nesta etapa, só estendida a 3 bandas).
 *  - `nutritionDiaryFoodUsageIndexIntegration.test.ts` — integração real
 *    com `nutritionDiary.ts`, incluindo troca de conta/persistência
 *    (Grupo F).
 *
 * Usa os módulos reais (`foodUsageIndex.ts`) diretamente — nenhuma
 * reimplementação de lógica, só o AsyncStorage é mockado.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const storage = new Map<string, string>();
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: vi.fn(async (key: string) => storage.get(key) ?? null),
    setItem: vi.fn(async (key: string, value: string) => { storage.set(key, value); }),
    removeItem: vi.fn(async (key: string) => { storage.delete(key); }),
  },
}));

// eslint-disable-next-line import/first
import {
  clearFoodUsageIndexMemory, getFoodUsageIndexSnapshot, PENDING_CONFIRMATION_GRACE_STRIKES, rankFoodsByFrecency,
  recordFoodUsageConfirmed, recordFoodUsageMetadata, recordFoodUsageRemoved, reconcileFoodUsageForCompleteDay,
} from '../foodUsageIndex';
// eslint-disable-next-line import/first
import { todayLocalDate } from '../../ui/localDate';

beforeEach(() => storage.clear());

const TODAY = todayLocalDate(new Date());
const KEY = (uid: string) => `ajfit:food-usage-index:v1:${uid}`;

describe('Grupo B — ordem causal (reconciliação iniciada antes/concluída depois de uma mutação confirmada)', () => {
  it('8/9. um carregamento "iniciado antes" (simulado por uma reconciliação vazia chegando DEPOIS de uma confirmação) nunca reverte a confirmação mais recente', async () => {
    const uid = 'causal-8-9';
    await recordFoodUsageConfirmed(uid, { itemId: 'i1', foodId: 'f1', source: 'catalog_food', localDate: TODAY, revision: 0 });
    // A reconciliação "atrasada" chega com um estado anterior à confirmação (vazio).
    await reconcileFoodUsageForCompleteDay(uid, TODAY, []);
    const snapshot = await getFoodUsageIndexSnapshot(uid);
    expect(snapshot?.events.map((e) => e.itemId)).toEqual(['i1']); // protegido (grace strike)
  });

  it('10. um snapshot completo, porém obsoleto, repetido várias vezes, nunca remove definitivamente dentro do número de tentativas de graça', async () => {
    const uid = 'causal-10';
    await recordFoodUsageConfirmed(uid, { itemId: 'i1', foodId: 'f1', source: 'catalog_food', localDate: TODAY, revision: 0 });
    for (let i = 0; i < PENDING_CONFIRMATION_GRACE_STRIKES; i += 1) {
      await reconcileFoodUsageForCompleteDay(uid, TODAY, []);
    }
    expect((await getFoodUsageIndexSnapshot(uid))?.events.map((e) => e.itemId)).toEqual(['i1']);
  });

  it('11. escritas pendentes nunca chegam a este módulo como reconciliação — guard já aplicado em nutritionDiary.ts; aqui confirmamos que o módulo do índice em si não distingue a ORIGEM, apenas a elegibilidade/proteção dos itens recebidos', async () => {
    const uid = 'causal-11';
    // Reconciliação com itens (equivalente ao que `nutritionDiary.ts` só
    // enviaria quando autoritativo) sempre aplica normalmente aqui — a
    // responsabilidade de nunca encaminhar um snapshot com escritas
    // pendentes é do chamador (`snapshotIsAuthoritative`), não deste módulo.
    await reconcileFoodUsageForCompleteDay(uid, TODAY, [{ id: 'i1', foodId: 'f1', source: 'catalog_food', revision: 0 }]);
    expect((await getFoodUsageIndexSnapshot(uid))?.events.map((e) => e.itemId)).toEqual(['i1']);
  });

  it('13/14. reconciliação semanal concorrente com reconciliação diária, entregues fora de ordem, nunca perdem um evento confirmado recentemente', async () => {
    const uid = 'causal-13-14';
    await recordFoodUsageConfirmed(uid, { itemId: 'i1', foodId: 'f1', source: 'catalog_food', localDate: TODAY, revision: 0 });
    // Semanal (obsoleta, vazia) chega primeiro, depois a diária (também obsoleta, vazia) — ordem trocada.
    await reconcileFoodUsageForCompleteDay(uid, TODAY, [], 'subscribeToDiaryWeek');
    await reconcileFoodUsageForCompleteDay(uid, TODAY, [], 'subscribeToDiaryDay');
    expect((await getFoodUsageIndexSnapshot(uid))?.events.map((e) => e.itemId)).toEqual(['i1']);
  });

  it('16. duas mutações confirmadas durante reconciliações vazias intercaladas — ambas permanecem protegidas', async () => {
    const uid = 'causal-16';
    await recordFoodUsageConfirmed(uid, { itemId: 'i1', foodId: 'f1', source: 'catalog_food', localDate: TODAY, revision: 0 });
    await reconcileFoodUsageForCompleteDay(uid, TODAY, []);
    await recordFoodUsageConfirmed(uid, { itemId: 'i2', foodId: 'f2', source: 'catalog_food', localDate: TODAY, revision: 0 });
    await reconcileFoodUsageForCompleteDay(uid, TODAY, []);
    expect((await getFoodUsageIndexSnapshot(uid))?.events.map((e) => e.itemId).sort()).toEqual(['i1', 'i2']);
  });
});

describe('Grupo C (item 23) — ausência ambígua nunca cria proteção permanente', () => {
  it('um tombstone criado por reconciliação (ausência inferida) nunca é definitivo — é sempre restaurável por uma reconciliação autoritativa posterior que reafirme o item', async () => {
    const uid = 'ambiguous-23';
    await recordFoodUsageConfirmed(uid, { itemId: 'i1', foodId: 'f1', source: 'catalog_food', localDate: TODAY, revision: 0 });
    // Esgota as tentativas de graça para forçar a remoção real (não apenas protegida).
    for (let i = 0; i < PENDING_CONFIRMATION_GRACE_STRIKES; i += 1) await reconcileFoodUsageForCompleteDay(uid, TODAY, []);
    await reconcileFoodUsageForCompleteDay(uid, TODAY, []); // esta remove de fato
    expect((await getFoodUsageIndexSnapshot(uid))?.events).toHaveLength(0);
    const tombstoned = (await getFoodUsageIndexSnapshot(uid))?.tombstones.find((t) => t.itemId === 'i1');
    expect(tombstoned?.source).toBe('reconciliation_absence'); // nunca 'confirmed_removal'

    // Uma reconciliação autoritativa POSTERIOR reafirma o item — deve restaurá-lo.
    await reconcileFoodUsageForCompleteDay(uid, TODAY, [{ id: 'i1', foodId: 'f1', source: 'catalog_food', revision: 0 }]);
    const restored = await getFoodUsageIndexSnapshot(uid);
    expect(restored?.events.map((e) => e.itemId)).toEqual(['i1']);
    expect(restored?.tombstones.some((t) => t.itemId === 'i1')).toBe(false);
  });
});

describe('Grupo D — recuperação de históricos afetados pelo bug', () => {
  it('24/25/26. um índice v2 persistido contendo um tombstone indevido (criado pela versão anterior, sem proveniência) é recuperado assim que uma reconciliação autoritativa suficiente reafirma o item', async () => {
    const uid = 'recovery-24-25-26';
    // Simula o estado exato que a versão anterior (sem este fix) deixava
    // para trás: v2 persistido, SEM o campo `source` (schema anterior a
    // esta etapa), com um tombstone para um item que na verdade continua
    // válido no diário real.
    storage.set(KEY(uid), JSON.stringify({
      schemaVersion: 2, uid, updatedAt: 1000,
      events: [], tombstones: [{ itemId: 'victim', localDate: TODAY, removedAt: 1000 }],
      metadataByFoodId: { f1: { foodId: 'f1', name: 'Aveia', updatedAt: 1000 } },
    }));
    // Confirma que a migração v2->v3 ocorreu e classificou o tombstone como overridable.
    const migrated = await getFoodUsageIndexSnapshot(uid);
    expect(migrated?.schemaVersion).toBe(3);
    expect(migrated?.tombstones[0]).toMatchObject({ itemId: 'victim', source: 'reconciliation_absence' });

    // O registro correspondente CONTINUA válido no diário real — uma
    // reconciliação natural (reabrir o dia) o reafirma.
    await reconcileFoodUsageForCompleteDay(uid, TODAY, [{ id: 'victim', foodId: 'f1', source: 'catalog_food', revision: 0 }]);
    const recovered = await getFoodUsageIndexSnapshot(uid);
    expect(recovered?.events.map((e) => e.itemId)).toEqual(['victim']); // recuperado
    expect(recovered?.tombstones.some((t) => t.itemId === 'victim')).toBe(false); // tombstone removido
    expect(recovered?.metadataByFoodId.f1).toMatchObject({ foodId: 'f1', name: 'Aveia' }); // metadados preservados

    const ranking = rankFoodsByFrecency(recovered, { now: new Date() });
    expect(ranking[0]).toMatchObject({ foodId: 'f1', score: 1 }); // recomendações atualizadas automaticamente
  });

  it('27/28. um tombstone LEGÍTIMO (exclusão confirmada) continua protegido e NUNCA é restaurado por uma reconciliação, mesmo obsoleta, que mostre o item presente', async () => {
    const uid = 'recovery-27-28';
    await recordFoodUsageConfirmed(uid, { itemId: 'deleted-item', foodId: 'f1', source: 'catalog_food', localDate: TODAY, revision: 0 });
    await recordFoodUsageRemoved(uid, 'deleted-item'); // exclusão CONFIRMADA — tombstone 'confirmed_removal'
    const afterDelete = await getFoodUsageIndexSnapshot(uid);
    expect(afterDelete?.tombstones.find((t) => t.itemId === 'deleted-item')?.source).toBe('confirmed_removal');

    // Um snapshot obsoleto (de antes da exclusão) reaparece mostrando o item presente.
    await reconcileFoodUsageForCompleteDay(uid, TODAY, [{ id: 'deleted-item', foodId: 'f1', source: 'catalog_food', revision: 0 }]);
    const snapshot = await getFoodUsageIndexSnapshot(uid);
    expect(snapshot?.events).toHaveLength(0); // NUNCA restaurado — proteção absoluta preservada
    expect(snapshot?.tombstones.find((t) => t.itemId === 'deleted-item')?.source).toBe('confirmed_removal');
  });

  it('29. recuperação sobrevive a uma reinicialização simulada (cache em memória limpo) — a correção não depende de nenhum estado em memória', async () => {
    const uid = 'recovery-29';
    storage.set(KEY(uid), JSON.stringify({
      schemaVersion: 2, uid, updatedAt: 1000,
      events: [], tombstones: [{ itemId: 'victim', localDate: TODAY, removedAt: 1000 }],
      metadataByFoodId: {},
    }));
    await getFoodUsageIndexSnapshot(uid); // hidrata e migra
    clearFoodUsageIndexMemory(uid); // simula o restart do app
    await reconcileFoodUsageForCompleteDay(uid, TODAY, [{ id: 'victim', foodId: 'f1', source: 'catalog_food', revision: 0 }]);
    const recovered = await getFoodUsageIndexSnapshot(uid);
    expect(recovered?.events.map((e) => e.itemId)).toEqual(['victim']);
  });

  it('30. recuperação progressiva — dias diferentes se recuperam independentemente, conforme são naturalmente reconciliados', async () => {
    const uid = 'recovery-30';
    const yesterday = '2026-12-28';
    storage.set(KEY(uid), JSON.stringify({
      schemaVersion: 2, uid, updatedAt: 1000,
      events: [],
      tombstones: [
        { itemId: 'victim-today', localDate: TODAY, removedAt: 1000 },
        { itemId: 'victim-yesterday', localDate: yesterday, removedAt: 1000 },
      ],
      metadataByFoodId: {},
    }));
    // Só o dia de hoje é reconciliado naturalmente (ex. o usuário só abriu o diário de hoje).
    await reconcileFoodUsageForCompleteDay(uid, TODAY, [{ id: 'victim-today', foodId: 'f1', source: 'catalog_food', revision: 0 }]);
    let snapshot = await getFoodUsageIndexSnapshot(uid);
    expect(snapshot?.events.map((e) => e.itemId)).toEqual(['victim-today']);
    expect(snapshot?.tombstones.some((t) => t.itemId === 'victim-yesterday')).toBe(true); // ainda não recuperado — dia não visitado

    // Mais tarde, o usuário navega para o dia anterior — recuperação progressiva.
    await reconcileFoodUsageForCompleteDay(uid, yesterday, [{ id: 'victim-yesterday', foodId: 'f2', source: 'catalog_food', revision: 0 }]);
    snapshot = await getFoodUsageIndexSnapshot(uid);
    expect(snapshot?.events.map((e) => e.itemId).sort()).toEqual(['victim-today', 'victim-yesterday']);
  });

  it('32. a migração v2->v3 nunca duplica eventos — eventos existentes são preservados exatamente uma vez', async () => {
    const uid = 'recovery-32';
    storage.set(KEY(uid), JSON.stringify({
      schemaVersion: 2, uid, updatedAt: 1000,
      events: [{ itemId: 'i1', foodId: 'f1', source: 'catalog_food', localDate: TODAY, revision: 0 }],
      tombstones: [],
      metadataByFoodId: {},
    }));
    const snapshot = await getFoodUsageIndexSnapshot(uid);
    expect(snapshot?.events).toHaveLength(1);
    // Confirmação repetida (replay) do mesmo evento após a migração também não duplica.
    await recordFoodUsageConfirmed(uid, { itemId: 'i1', foodId: 'f1', source: 'catalog_food', localDate: TODAY, revision: 0 });
    expect((await getFoodUsageIndexSnapshot(uid))?.events).toHaveLength(1);
  });
});

describe('Metadados históricos (F-04) preservados durante a correção', () => {
  it('a captura de metadados nunca é afetada pelas proteções causais — continua atualizando independentemente de eventos/tombstones', async () => {
    const uid = 'metadata-preserved';
    await recordFoodUsageMetadata(uid, { foodId: 'f1', name: 'Aveia em flocos', sourceType: 'taco', sourceId: '1', sourceName: 'TACO', nutritionPer100g: { kcal: 389, proteinG: 17, carbsG: 66, fatG: 7 } });
    await recordFoodUsageConfirmed(uid, { itemId: 'i1', foodId: 'f1', source: 'catalog_food', localDate: TODAY, revision: 0 });
    await reconcileFoodUsageForCompleteDay(uid, TODAY, []); // protegido (grace)
    const snapshot = await getFoodUsageIndexSnapshot(uid);
    expect(snapshot?.metadataByFoodId.f1).toMatchObject({ foodId: 'f1', name: 'Aveia em flocos' });
  });
});
