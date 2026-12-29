/**
 * Etapa 5 §12 — investigação pontual do limite FIFO de tombstones (Etapa 3,
 * `FOOD_USAGE_MAX_TOMBSTONES`). Reproduz o cenário exato do enunciado:
 * expulsão de um tombstone antigo por FIFO permitindo que um replay tardio
 * ressuscite um registro excluído. Não modifica nenhum teste existente da
 * Etapa 3 (`foodUsageIndex.test.ts`) — arquivo novo, somente leitura sobre
 * o módulo já implementado.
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
  FOOD_USAGE_MAX_EVENTS, FOOD_USAGE_WINDOW_DAYS, PENDING_CONFIRMATION_GRACE_STRIKES, getFoodUsageIndexSnapshot, rankFoodsByFrecency,
  recordFoodUsageConfirmed, recordFoodUsageRemoved, reconcileFoodUsageForCompleteDay,
} from '../foodUsageIndex';
// eslint-disable-next-line import/first
import { todayLocalDate } from '../../ui/localDate';

beforeEach(() => storage.clear());

describe('Etapa 5 §12 — expulsão de tombstone por FIFO', () => {
  it('CONFIRMADO: um tombstone expulso por FIFO permite que um replay tardio da mesma itemId ressuscite o registro', async () => {
    const uid = 'tombstone-eviction';
    // 1. Um alimento é registrado e depois excluído — tombstone criado.
    await recordFoodUsageConfirmed(uid, { itemId: 'victim', foodId: 'f-victim', source: 'catalog_food', localDate: '2026-01-01', revision: 0 });
    await recordFoodUsageRemoved(uid, 'victim');
    expect((await getFoodUsageIndexSnapshot(uid))?.events).toHaveLength(0);

    // 2. Mais itens são removidos do que o limite de tombstones permite — o
    // tombstone de 'victim' é expulso por FIFO (inserido primeiro, sai primeiro).
    const evictionCount = FOOD_USAGE_MAX_EVENTS + 1; // > FOOD_USAGE_MAX_TOMBSTONES garante expulsão
    for (let index = 0; index < evictionCount; index += 1) {
      const itemId = `filler-${index}`;
      await recordFoodUsageConfirmed(uid, { itemId, foodId: `f-filler-${index}`, source: 'catalog_food', localDate: '2026-01-02', revision: 0 });
      await recordFoodUsageRemoved(uid, itemId);
    }

    // 3. Um replay tardio (resposta de rede atrasada) da confirmação ORIGINAL de 'victim' chega agora.
    await recordFoodUsageConfirmed(uid, { itemId: 'victim', foodId: 'f-victim', source: 'catalog_food', localDate: '2026-01-01', revision: 0 });

    const snapshot = await getFoodUsageIndexSnapshot(uid);
    // Resultado confirmado: o registro é ressuscitado (comportamento indesejado,
    // documentado — não há como eliminar matematicamente dentro de um limite
    // finito de tombstones; ver o relatório da Etapa 5 §15 para a análise de
    // probabilidade/impacto residual).
    expect(snapshot?.events.some((event) => event.itemId === 'victim')).toBe(true);
  }, 30_000);

  it('o registro ressuscitado fora da janela de 90 dias nunca contribui para o ranking, mesmo ressuscitado', async () => {
    const uid = 'tombstone-eviction-old';
    const now = new Date('2026-06-01T00:00:00Z');
    // Registro de uma data MUITO antiga (fora da janela de 90 dias) — se
    // ressuscitado, ainda não deve pontuar.
    await recordFoodUsageConfirmed(uid, { itemId: 'victim-old', foodId: 'f-old', source: 'catalog_food', localDate: '2025-01-01', revision: 0 });
    await recordFoodUsageRemoved(uid, 'victim-old');
    const evictionCount = FOOD_USAGE_MAX_EVENTS + 1;
    for (let index = 0; index < evictionCount; index += 1) {
      const itemId = `filler2-${index}`;
      await recordFoodUsageConfirmed(uid, { itemId, foodId: `f-filler2-${index}`, source: 'catalog_food', localDate: '2026-05-01', revision: 0 });
      await recordFoodUsageRemoved(uid, itemId);
    }
    await recordFoodUsageConfirmed(uid, { itemId: 'victim-old', foodId: 'f-old', source: 'catalog_food', localDate: '2025-01-01', revision: 0 });
    const snapshot = await getFoodUsageIndexSnapshot(uid);
    expect(snapshot?.events.some((event) => event.itemId === 'victim-old')).toBe(true); // ressuscitado no log...
    const ranking = rankFoodsByFrecency(snapshot, { now }); // ...mas o escore de frecency já neutraliza o impacto no ranking
    expect(ranking.find((entry) => entry.foodId === 'f-old')).toBeUndefined();
  }, 30_000);

  it('dentro do limite de tombstones (sem expulsão), o replay tardio NUNCA ressuscita o registro', async () => {
    const uid = 'tombstone-not-evicted';
    await recordFoodUsageConfirmed(uid, { itemId: 'safe', foodId: 'f-safe', source: 'catalog_food', localDate: '2026-01-01', revision: 0 });
    await recordFoodUsageRemoved(uid, 'safe');
    // Bem abaixo do limite — o tombstone de 'safe' nunca é expulso.
    for (let index = 0; index < 50; index += 1) {
      const itemId = `filler3-${index}`;
      await recordFoodUsageConfirmed(uid, { itemId, foodId: `f-filler3-${index}`, source: 'catalog_food', localDate: '2026-01-02', revision: 0 });
      await recordFoodUsageRemoved(uid, itemId);
    }
    await recordFoodUsageConfirmed(uid, { itemId: 'safe', foodId: 'f-safe', source: 'catalog_food', localDate: '2026-01-01', revision: 0 });
    const snapshot = await getFoodUsageIndexSnapshot(uid);
    expect(snapshot?.events.some((event) => event.itemId === 'safe')).toBe(false);
  }, 15_000);
});

/**
 * Etapa 7 (F-03) — estes testes PRÉ-SEMEIAM o AsyncStorage simulado
 * diretamente com um índice v2 já no limite de 5.000 tombstones, em vez de
 * executar 5.000+ chamadas reais de `recordFoodUsageConfirmed`/`Removed`
 * (como os testes originais da Etapa 5 acima fazem). Essa é uma
 * reprodução EQUIVALENTE do estado real que o app atinge organicamente
 * depois de milhares de operações — `addTombstone`/`removeEventByItemId`
 * nunca distinguem "cheguei a este estado por 5.000 chamadas reais" de
 * "cheguei a este estado por um snapshot pré-carregado" — mas evita o
 * custo de computação (e, na prática, o esgotamento de memória do
 * executor de testes observado ao somar múltiplos testes dessa escala no
 * mesmo arquivo/processo) de milhares de ciclos completos de
 * serialização+AsyncStorage por teste.
 */
const key = (uid: string) => `ajfit:food-usage-index:v1:${uid}`;
function seedAtTombstoneCap(uid: string, tombstones: { itemId: string; localDate: string | null; removedAt: number }[]) {
  storage.set(key(uid), JSON.stringify({ schemaVersion: 2, uid, updatedAt: 0, events: [], tombstones, metadataByFoodId: {} }));
}

describe('Etapa 7 (F-03) — eviction por prioridade de janela, não mais FIFO puro', () => {
  const today = todayLocalDate(new Date());

  it('PROTEGIDO: um tombstone DENTRO da janela de 90 dias sobrevive à expulsão mesmo com o limite de 5.000 já esgotado por tombstones FORA da janela (eviction por prioridade, não por ordem de inserção) — e o total nunca ultrapassa 5.000', async () => {
    const uid = 'tombstone-windowed-priority';
    // Pré-semeado no limite, todos fora da janela de 90 dias.
    seedAtTombstoneCap(uid, Array.from({ length: 5000 }, (_, i) => ({ itemId: `old-filler-${i}`, localDate: '2020-01-01', removedAt: i })));
    // 'victim' é excluído HOJE (dentro da janela) — sob o FIFO puro da
    // Etapa 5 isso não mudaria nada (o próximo a entrar seria o próximo a
    // sair, mais tarde); sob a nova política, é um dos 5.000 tombstones
    // fora-da-janela que é sacrificado para abrir espaço, nunca 'victim'.
    await recordFoodUsageConfirmed(uid, { itemId: 'victim', foodId: 'f-victim', source: 'catalog_food', localDate: today, revision: 0 });
    await recordFoodUsageRemoved(uid, 'victim');
    // Pressão adicional sustentada: mais algumas remoções depois de
    // 'victim' (itemId desconhecido -> tombstone com `localDate: null`,
    // mesma banda de prioridade de 'victim') — mesmo assim, enquanto
    // restarem tombstones fora-da-janela (prioridade 0) para sacrificar
    // primeiro, nenhuma delas nem 'victim' são tocadas.
    for (let i = 0; i < 5; i += 1) await recordFoodUsageRemoved(uid, `more-filler-${i}`);
    // Replay tardio da confirmação original de 'victim'.
    await recordFoodUsageConfirmed(uid, { itemId: 'victim', foodId: 'f-victim', source: 'catalog_food', localDate: today, revision: 0 });
    const snapshot = await getFoodUsageIndexSnapshot(uid);
    expect(snapshot?.events.some((event) => event.itemId === 'victim')).toBe(false); // ainda protegido — tombstone preservado
    expect(snapshot?.tombstones.length).toBeLessThanOrEqual(5000); // limitado, nenhum crescimento ilimitado introduzido
  });

  it('LIMITAÇÃO REMANESCENTE (documentada, não eliminada): se o volume de exclusões DENTRO da janela (competindo pela MESMA prioridade) ultrapassar o limite de 5.000 e "victim2" for a mais antiga entre elas, a proteção ainda pode ser perdida — a política nova reduz a classe de cenários vulneráveis, não os elimina matematicamente', async () => {
    const uid = 'tombstone-windowed-residual-risk';
    // 'victim2' semeada como a MAIS ANTIGA (primeira) entre 5.000
    // tombstones da MESMA banda de prioridade (datas recentes/dentro da
    // janela) — o pior caso real: 5.000 outras exclusões distintas dentro
    // da janela já aconteceram antes do replay tardio de 'victim2' chegar.
    seedAtTombstoneCap(uid, [
      { itemId: 'victim2', localDate: today, removedAt: 0 },
      ...Array.from({ length: 4999 }, (_, i) => ({ itemId: `recent-filler-${i}`, localDate: today, removedAt: i + 1 })),
    ]);
    // Mais UMA exclusão da mesma banda de prioridade excede o limite —
    // como não há nenhum tombstone fora-da-janela para sacrificar
    // primeiro, a eviction cai para "mais antigo primeiro" dentro da
    // banda, e 'victim2' (a mais antiga) é quem sai.
    await recordFoodUsageRemoved(uid, 'one-more-recent-filler');
    await recordFoodUsageConfirmed(uid, { itemId: 'victim2', foodId: 'f-victim2', source: 'catalog_food', localDate: today, revision: 0 });
    const snapshot = await getFoodUsageIndexSnapshot(uid);
    // Resultado esperado E documentado: ainda vulnerável neste cenário
    // extremo — ver `docs/audits/food-search-personalization-final-refinements.md`
    // §5 para a análise de plausibilidade real deste cenário.
    expect(snapshot?.events.some((event) => event.itemId === 'victim2')).toBe(true);
  });

  it('BACKSTOP DE RECONCILIAÇÃO AUTORITATIVA: mesmo quando um registro é ressuscitado por expulsão de tombstone, reconciliações completas subsequentes daquele dia específico o removem de novo — a ressurreição nunca é permanente', async () => {
    const uid = 'tombstone-reconciliation-backstop';
    seedAtTombstoneCap(uid, [
      { itemId: 'victim3', localDate: today, removedAt: 0 },
      ...Array.from({ length: 4999 }, (_, i) => ({ itemId: `recent-filler2-${i}`, localDate: today, removedAt: i + 1 })),
    ]);
    await recordFoodUsageRemoved(uid, 'one-more-recent-filler2'); // evict 'victim3' (a mais antiga)
    await recordFoodUsageConfirmed(uid, { itemId: 'victim3', foodId: 'f-victim3', source: 'catalog_food', localDate: today, revision: 0 });
    expect((await getFoodUsageIndexSnapshot(uid))?.events.some((event) => event.itemId === 'victim3')).toBe(true); // ressuscitado (cenário extremo acima)

    // Etapa 9 (reconciliation-fix) — a MESMA chamada de `recordFoodUsageConfirmed`
    // acima agora também marca 'victim3' com proteção de confirmação
    // pendente (§9 do round brief: um item recém-confirmado NÃO pode ser
    // removido por uma única reconciliação ainda não corroborada — essa é
    // exatamente a correção para o incidente real documentado em
    // `docs/audits/food-search-personalization-reconciliation-fix.md`).
    // Isso significa que o backstop passa a precisar de ATÉ
    // `PENDING_CONFIRMATION_GRACE_STRIKES` reconciliações consecutivas
    // (em vez de exatamente uma) para corrigir uma ressurreição — uma
    // troca deliberada: tolerar um pouco mais de persistência de uma
    // ressurreição MUITO rara (exige >5.000 tombstones esgotados) em troca
    // de proteger corretamente o caso MUITO mais comum (um registro
    // genuinamente válido, confirmado agora mesmo, não pode ser apagado
    // por uma reconciliação vazia e obsoleta).
    for (let i = 0; i < PENDING_CONFIRMATION_GRACE_STRIKES; i += 1) await reconcileFoodUsageForCompleteDay(uid, today, []);

    // O app reabre o diário daquele dia (ou qualquer reconciliação passiva
    // natural para `today`) — o item 'victim3' genuinamente NÃO está mais
    // no diário real, então um feed completo e autoritativo para esse dia
    // nunca o inclui.
    await reconcileFoodUsageForCompleteDay(uid, today, []);
    const snapshot = await getFoodUsageIndexSnapshot(uid);
    expect(snapshot?.events.some((event) => event.itemId === 'victim3')).toBe(false); // corrigido de novo — nunca permanente
  });

  it('confirma que FOOD_USAGE_WINDOW_DAYS continua em 90 (fórmula/parâmetros aprovados, não alterados por esta correção)', () => {
    expect(FOOD_USAGE_WINDOW_DAYS).toBe(90);
  });
});
