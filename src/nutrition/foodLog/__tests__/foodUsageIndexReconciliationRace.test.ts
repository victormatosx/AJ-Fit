/**
 * Etapa 9 — reprodução EXATA da falha observada em runtime (logs reais de
 * dispositivo) documentada em
 * `docs/audits/food-search-personalization-reconciliation-fix.md`:
 *
 *   1. metadados capturados (seleção pela busca).
 *   2. registro confirmado — evento incorporado, score=1, promovido ao topo.
 *   3. DUAS reconciliações vazias e obsoletas chegam em seguida — removem o
 *      evento recém-confirmado e criam um tombstone.
 *   4. uma reconciliação correta (contendo o item) chega depois, repetidas
 *      vezes — mas o tombstone criado no passo 3 bloqueia a recuperação.
 *
 * Usa os módulos REAIS (`foodUsageIndex.ts`) diretamente — nenhuma
 * reimplementação da lógica, nenhum mock além do AsyncStorage. Chama
 * `reconcileFoodUsageForCompleteDay` diretamente com os mesmos argumentos
 * (`itemCount`/`eligibleCount` vazios) que `subscribeToDiaryDay`/
 * `subscribeToDiaryWeek`/`loadDiaryDay` produziriam para um snapshot
 * autoritativo porém causalmente obsoleto — a reprodução não depende de
 * simular toda a máquina de listeners do Firestore para ser fiel ao
 * sintoma real: é exatamente essa chamada, com esses argumentos, que os
 * logs do dispositivo comprovam ter acontecido.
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
  getFoodUsageIndexSnapshot, rankFoodsByFrecency, recordFoodUsageConfirmed, recordFoodUsageMetadata,
  reconcileFoodUsageForCompleteDay,
} from '../foodUsageIndex';
// eslint-disable-next-line import/first
import { buildPersonalizedFoodLogSuggestions, INITIAL_SUGGESTIONS_LIMIT } from '../personalizedSuggestions';
// eslint-disable-next-line import/first
import { todayLocalDate } from '../../ui/localDate';

beforeEach(() => storage.clear());

const TODAY = todayLocalDate(new Date());
const UID = 'race-repro';
const ITEM_ID = 'item-aveia';
const FOOD_ID = 'flc_taco_7_5123888b67dc9871'; // mesmo identificador real dos logs do dispositivo
const NUTRITION = { kcal: 389, proteinG: 17, carbsG: 66, fatG: 7 };

async function registerAveiaConfirmed(): Promise<void> {
  // Passo 1 — captura de metadados (seleção pela busca) — comportamento correto, inalterado.
  await recordFoodUsageMetadata(UID, { foodId: FOOD_ID, name: 'Aveia em flocos', sourceType: 'taco', sourceId: '7', sourceName: 'TACO', nutritionPer100g: NUTRITION });
  // Passo 2 — registro confirmado — comportamento correto, inalterado.
  await recordFoodUsageConfirmed(UID, { itemId: ITEM_ID, foodId: FOOD_ID, source: 'food_log_catalog', localDate: TODAY, revision: 0 });
}

describe('Reprodução do incidente real — reconciliação vazia obsoleta remove evento recém-confirmado', () => {
  it('ANTES/DEPOIS: registro confirmado -> duas reconciliações vazias obsoletas -> reconciliação correta -> o evento DEVE permanecer ou ser recuperado, com score=1 e prioridade nas sugestões', async () => {
    await registerAveiaConfirmed();

    // Confirma o estado correto imediatamente após o registro (passos 3.3-3.5 dos logs).
    const afterConfirm = await getFoodUsageIndexSnapshot(UID);
    expect(afterConfirm?.events.map((e) => e.itemId)).toEqual([ITEM_ID]);
    const rankingAfterConfirm = rankFoodsByFrecency(afterConfirm, { now: new Date() });
    expect(rankingAfterConfirm[0]).toMatchObject({ foodId: FOOD_ID, score: 1 });
    const suggestionsAfterConfirm = buildPersonalizedFoodLogSuggestions({
      usageFrecencyRanking: rankingAfterConfirm, knownMetadata: [{ foodId: FOOD_ID, name: 'Aveia em flocos', nutritionPer100g: NUTRITION }], limit: INITIAL_SUGGESTIONS_LIMIT,
    });
    expect(suggestionsAfterConfirm[0].foodId).toBe(FOOD_ID);

    // Passo 3.6 dos logs — DUAS reconciliações vazias e obsoletas, exatamente como observado.
    await reconcileFoodUsageForCompleteDay(UID, TODAY, []);
    await reconcileFoodUsageForCompleteDay(UID, TODAY, []);

    // Passo 3.8 dos logs — a reconciliação correta chega depois, repetidamente.
    const correctItems = [{ id: ITEM_ID, source: 'food_log_catalog' as const, foodId: FOOD_ID, revision: 0, name: 'Aveia em flocos' }];
    await reconcileFoodUsageForCompleteDay(UID, TODAY, correctItems);
    await reconcileFoodUsageForCompleteDay(UID, TODAY, correctItems);

    // CRITÉRIO DE ACEITAÇÃO (deve passar DEPOIS da correção; falha ANTES dela):
    const finalSnapshot = await getFoodUsageIndexSnapshot(UID);
    expect(finalSnapshot?.events.map((e) => e.itemId)).toEqual([ITEM_ID]); // o evento permanece ou é recuperado
    expect(finalSnapshot?.tombstones.some((t) => t.itemId === ITEM_ID)).toBe(false); // nenhum tombstone indevido bloqueando

    const finalRanking = rankFoodsByFrecency(finalSnapshot, { now: new Date() });
    expect(finalRanking[0]).toMatchObject({ foodId: FOOD_ID, score: 1 }); // pontuação correta preservada/recuperada

    const finalSuggestions = buildPersonalizedFoodLogSuggestions({
      usageFrecencyRanking: finalRanking, knownMetadata: [{ foodId: FOOD_ID, name: 'Aveia em flocos', nutritionPer100g: NUTRITION }], limit: INITIAL_SUGGESTIONS_LIMIT,
    });
    expect(finalSuggestions[0].foodId).toBe(FOOD_ID); // o alimento permanece priorizado
  });
});
