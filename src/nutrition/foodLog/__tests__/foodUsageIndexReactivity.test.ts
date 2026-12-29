/**
 * Etapa 8 — regressão para a causa raiz confirmada em
 * `docs/audits/food-search-personalization-runtime-failure-audit.md`: uma
 * tela de busca que permanece CONTINUAMENTE visível durante toda uma
 * sessão (o caso real de `RegisterMealScreen`'s `FoodSearchScreen`
 * embutido) nunca recebia atualizações de frecency/metadados históricos,
 * porque o efeito responsável só recarregava numa transição `visible`
 * `false->true` que nunca acontecia nesse fluxo.
 *
 * Este arquivo prova a CORREÇÃO (Opção B — notificação local por uid, via
 * `subscribeToFoodUsageIndexChanges`) usando os módulos REAIS
 * (`foodUsageIndex.ts`, `personalizedSuggestions.ts`,
 * `personalizedSearchProvider.ts`, `rank.ts`) — nunca uma reimplementação
 * isolada da lógica. `mountPersonalizationState` abaixo reproduz
 * EXATAMENTE o que o efeito real de `FoodSearchScreen.tsx` faz (carga
 * inicial + assinatura ativa por toda a vida do "componente" simulado,
 * nunca gated por uma prop `visible`) — mas sem precisar de um renderer de
 * React Native, que este projeto não possui.
 *
 * Único módulo mockado: `@react-native-async-storage/async-storage`
 * (persistência local, como em todos os outros testes deste arquivo de
 * índice). Nenhum mock de `firebase/firestore` ou `../lib/firebase`
 * existe neste arquivo — qualquer código que dependesse de uma chamada
 * real ao Firebase falharia abertamente aqui, o que já é uma prova
 * estrutural de que esta cadeia nunca toca a rede (reforçado
 * explicitamente pelo teste 9 abaixo, que espiona `fetch` global).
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
  clearFoodUsageIndexMemory, getFoodUsageIndexSnapshot, getFoodUsageIndexVersion, rankFoodsByFrecency,
  recordFoodUsageConfirmed, recordFoodUsageMetadata, recordFoodUsageRemoved, subscribeToFoodUsageIndexChanges,
  type FoodFrecencyRanking, type FoodUsageMetadataRecord,
} from '../foodUsageIndex';
// eslint-disable-next-line import/first
import { buildPersonalizedFoodLogSuggestions, INITIAL_SUGGESTIONS_LIMIT } from '../personalizedSuggestions';
// eslint-disable-next-line import/first
import { createPersonalizedFoodLogSearchProvider } from '../personalizedSearchProvider';
// eslint-disable-next-line import/first
import { rankFoodLogResults } from '../rank';
// eslint-disable-next-line import/first
import { getCommonFoodLogCatalog } from '../../catalog/commonFoodLogCatalog';
// eslint-disable-next-line import/first
import { todayLocalDate } from '../../ui/localDate';
// eslint-disable-next-line import/first
import type { FoodLogEntry } from '../../../types/nutrition';

beforeEach(() => storage.clear());

const TODAY = todayLocalDate(new Date());

function food(partial: Partial<FoodLogEntry>): FoodLogEntry {
  return {
    id: 'flc_x', name: 'Alimento', aliases: [], source: { type: 'taco', sourceId: 'x', sourceName: 'TACO' },
    locale: 'pt-BR', category: 'cereal', nutritionPer100g: { kcal: 100, proteinG: 1, carbsG: 20, fatG: 1 },
    status: 'active', provenance: { license: 'public_domain', attributionRequired: false }, catalogVersion: 'v1',
    searchPrefixes: [], createdAt: null, updatedAt: null,
    ...partial,
  } as FoodLogEntry;
}

/**
 * Reproduz o efeito real de `FoodSearchScreen.tsx` (pós-correção): carga
 * inicial do índice + assinatura ativa, SEM nenhuma dependência de uma
 * prop `visible` — equivalente a uma tela que nunca fecha durante a
 * sessão simulada.
 */
function mountPersonalizationState(uid: string) {
  const state = { ranking: [] as readonly FoodFrecencyRanking[], metadata: new Map<string, FoodUsageMetadataRecord>(), refreshCount: 0 };
  const refresh = () => {
    void getFoodUsageIndexSnapshot(uid).then((index) => {
      state.ranking = rankFoodsByFrecency(index, { now: new Date() });
      state.metadata = new Map(Object.entries(index?.metadataByFoodId ?? {}));
      state.refreshCount += 1;
    });
  };
  refresh();
  const unsubscribe = subscribeToFoodUsageIndexChanges(uid, refresh);
  return { state, unsubscribe };
}

async function waitForRefreshCount(state: { refreshCount: number }, atLeast: number): Promise<void> {
  await vi.waitFor(() => expect(state.refreshCount).toBeGreaterThanOrEqual(atLeast), { timeout: 2000, interval: 5 });
}

describe('Reatividade local do índice (Etapa 8, Opção B) — módulos reais', () => {
  it('1. uma "tela" continuamente visível (assinatura nunca refeita, nenhuma transição de `visible` simulada) recebe a atualização após um registro confirmado', async () => {
    const uid = 'reactivity-1';
    const { state, unsubscribe } = mountPersonalizationState(uid);
    await waitForRefreshCount(state, 1);
    expect(state.ranking).toHaveLength(0);

    await recordFoodUsageConfirmed(uid, { itemId: 'i1', foodId: 'flc_aveia', source: 'food_log_catalog', localDate: TODAY, revision: 0 });
    await waitForRefreshCount(state, 2);
    expect(state.ranking.map((r) => r.foodId)).toEqual(['flc_aveia']);
    unsubscribe();
  });

  it('2. um alimento do catálogo comum registrado ganha prioridade nas recomendações — sai da ordem editorial e vai para o topo', async () => {
    const uid = 'reactivity-2';
    const common = getCommonFoodLogCatalog();
    const secondPriority = common[1];
    const { state, unsubscribe } = mountPersonalizationState(uid);
    await waitForRefreshCount(state, 1);

    const before = buildPersonalizedFoodLogSuggestions({ usageFrecencyRanking: state.ranking, knownMetadata: [], limit: INITIAL_SUGGESTIONS_LIMIT });
    expect(before[0].foodId).toBe(common[0].id); // ordem editorial original, sem histórico

    await recordFoodUsageConfirmed(uid, { itemId: 'i2', foodId: secondPriority.id, source: 'food_log_catalog', localDate: TODAY, revision: 0 });
    await waitForRefreshCount(state, 2);

    const after = buildPersonalizedFoodLogSuggestions({ usageFrecencyRanking: state.ranking, knownMetadata: [], limit: INITIAL_SUGGESTIONS_LIMIT });
    expect(after[0].foodId).toBe(secondPriority.id); // agora no topo — frecency real supera a ordem editorial
    unsubscribe();
  });

  it('3. um alimento fora do catálogo estático, com metadados capturados na seleção pela busca E registrado, passa a aparecer nas recomendações e nos candidatos de busca textual', async () => {
    const uid = 'reactivity-3';
    const { state, unsubscribe } = mountPersonalizationState(uid);
    await waitForRefreshCount(state, 1);

    // Simula exatamente o que `FoodSearchScreen.selectFoodLogResult` faz no momento da seleção (F-04).
    await recordFoodUsageMetadata(uid, {
      foodId: 'flc_off_aveia_real', name: 'Aveia em Flocos', sourceType: 'off', sourceId: 'aveia-1', sourceName: 'Open Food Facts',
      nutritionPer100g: { kcal: 389, proteinG: 17, carbsG: 66, fatG: 7 },
    });
    await waitForRefreshCount(state, 2);
    await recordFoodUsageConfirmed(uid, { itemId: 'i3', foodId: 'flc_off_aveia_real', source: 'food_log_catalog', localDate: TODAY, revision: 0 });
    await waitForRefreshCount(state, 3);

    // Mesmo filtro que `FoodSearchScreen.tsx`'s `historicalSuggestionMetadata` aplica — só registros com `nutritionPer100g` já observado participam (nunca um valor fabricado).
    const knownMetadata = [...state.metadata.values()]
      .filter((record): record is FoodUsageMetadataRecord & { nutritionPer100g: NonNullable<FoodUsageMetadataRecord['nutritionPer100g']> } => !!record.nutritionPer100g)
      .map((record) => ({ foodId: record.foodId, name: record.name, nutritionPer100g: record.nutritionPer100g }));
    const suggestions = buildPersonalizedFoodLogSuggestions({ usageFrecencyRanking: state.ranking, knownMetadata, limit: INITIAL_SUGGESTIONS_LIMIT });
    expect(suggestions.some((s) => s.foodId === 'flc_off_aveia_real')).toBe(true);

    const base = { providerName: 'base', search: async () => ({ foods: [], nextCursor: null }) };
    const provider = createPersonalizedFoodLogSearchProvider({ baseProvider: base });
    const result = await provider.search('aveia', {
      frecencyScores: new Map(state.ranking.map((r) => [r.foodId, r.score])), historicalFoodMetadata: state.metadata,
    });
    expect(result.foods.some((f) => f.id === 'flc_off_aveia_real')).toBe(true);
    unsubscribe();
  });

  it('4. dois alimentos registrados consecutivamente NA MESMA sessão (mesma assinatura, nunca desfeita/refeita) atualizam corretamente a ordenação final', async () => {
    const uid = 'reactivity-4';
    const { state, unsubscribe } = mountPersonalizationState(uid);
    await waitForRefreshCount(state, 1);

    await recordFoodUsageConfirmed(uid, { itemId: 'iA', foodId: 'flc_a', source: 'food_log_catalog', localDate: TODAY, revision: 0 });
    await waitForRefreshCount(state, 2);
    expect(state.ranking.map((r) => r.foodId)).toEqual(['flc_a']);

    await recordFoodUsageConfirmed(uid, { itemId: 'iB', foodId: 'flc_b', source: 'food_log_catalog', localDate: TODAY, revision: 0 });
    await waitForRefreshCount(state, 3);
    expect(state.ranking.map((r) => r.foodId).sort()).toEqual(['flc_a', 'flc_b']); // ambos presentes, frecency ~1 cada
  // final tie-break determinístico (foodId alfabético) confirma que nenhum dos dois foi perdido
    expect(state.ranking.map((r) => r.foodId)).toEqual(['flc_a', 'flc_b']);
    unsubscribe();
  });

  it('5. uma exclusão confirmada modifica as recomendações — o alimento removido deixa de ter prioridade de frecency', async () => {
    const uid = 'reactivity-5';
    const { state, unsubscribe } = mountPersonalizationState(uid);
    await waitForRefreshCount(state, 1);
    await recordFoodUsageConfirmed(uid, { itemId: 'i5', foodId: 'flc_c', source: 'food_log_catalog', localDate: TODAY, revision: 0 });
    await waitForRefreshCount(state, 2);
    expect(state.ranking.map((r) => r.foodId)).toEqual(['flc_c']);

    await recordFoodUsageRemoved(uid, 'i5');
    await waitForRefreshCount(state, 3);
    expect(state.ranking).toHaveLength(0);
    unsubscribe();
  });

  it('6. a busca textual usa as pontuações de frecency atualizadas imediatamente após a notificação — sem nenhuma nova consulta', async () => {
    const uid = 'reactivity-6';
    const { state, unsubscribe } = mountPersonalizationState(uid);
    await waitForRefreshCount(state, 1);
    const a = food({ id: 'flc_aveia_a', name: 'Aveia em flocos' });
    const b = food({ id: 'flc_aveia_b', name: 'Aveia em flocos finos' });

    const before = rankFoodLogResults([a, b], 'aveia', { frecencyScores: new Map(state.ranking.map((r) => [r.foodId, r.score])) });
    expect(before.map((f) => f.id)).toEqual(['flc_aveia_a', 'flc_aveia_b']); // empatados, alfabético

    await recordFoodUsageConfirmed(uid, { itemId: 'i6', foodId: 'flc_aveia_b', source: 'food_log_catalog', localDate: TODAY, revision: 0 });
    await waitForRefreshCount(state, 2);

    const after = rankFoodLogResults([a, b], 'aveia', { frecencyScores: new Map(state.ranking.map((r) => [r.foodId, r.score])) });
    expect(after[0].id).toBe('flc_aveia_b'); // agora na frente, graças à frecency recém-notificada
    unsubscribe();
  });

  it('7. o índice é recuperado corretamente após uma reinicialização simulada (cache em memória limpo, releitura real do AsyncStorage) — e a assinatura pós-restart continua reativa', async () => {
    const uid = 'reactivity-7';
    await recordFoodUsageConfirmed(uid, { itemId: 'i7', foodId: 'flc_d', source: 'food_log_catalog', localDate: TODAY, revision: 0 });
    clearFoodUsageIndexMemory(uid); // simula o restart do app — um processo novo nunca teria este cache em memória

    const { state, unsubscribe } = mountPersonalizationState(uid);
    await waitForRefreshCount(state, 1);
    expect(state.ranking.map((r) => r.foodId)).toEqual(['flc_d']); // recuperado do AsyncStorage, não perdido

    await recordFoodUsageConfirmed(uid, { itemId: 'i7b', foodId: 'flc_e', source: 'food_log_catalog', localDate: TODAY, revision: 0 });
    await waitForRefreshCount(state, 2); // a reatividade sobrevive ao restart simulado
    expect(state.ranking.map((r) => r.foodId).sort()).toEqual(['flc_d', 'flc_e']);
    unsubscribe();
  });

  it('8. a troca de conta nunca apresenta dados da assinatura/sessão anterior — a desinscrição é estrutural (listener removido do conjunto do uid antigo), não apenas uma checagem condicional em runtime', async () => {
    const uidA = 'reactivity-8-a';
    const uidB = 'reactivity-8-b';
    const mountA = mountPersonalizationState(uidA);
    await waitForRefreshCount(mountA.state, 1);
    await recordFoodUsageConfirmed(uidA, { itemId: 'i8a', foodId: 'flc_f', source: 'food_log_catalog', localDate: TODAY, revision: 0 });
    await waitForRefreshCount(mountA.state, 2);
    mountA.unsubscribe(); // simula o cleanup do efeito ao trocar de conta

    const mountB = mountPersonalizationState(uidB);
    await waitForRefreshCount(mountB.state, 1);
    expect(mountB.state.ranking).toHaveLength(0); // conta nova, sem histórico de A

    // Uma escrita tardia para a conta A (ex.: resposta de rede atrasada) nunca deve alcançar o estado de B.
    await recordFoodUsageConfirmed(uidA, { itemId: 'i8a2', foodId: 'flc_g', source: 'food_log_catalog', localDate: TODAY, revision: 0 });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(mountB.state.refreshCount).toBe(1); // nenhuma notificação cruzada de A para B
    mountB.unsubscribe();
  });

  it('9. a reatividade local nunca provoca nenhuma chamada de rede — registro, remoção, metadados e notificação são 100% locais', async () => {
    const fetchSpy = vi.spyOn(global, 'fetch').mockImplementation(() => { throw new Error('nenhuma chamada de rede era esperada nesta cadeia'); });
    const uid = 'reactivity-9';
    const { state, unsubscribe } = mountPersonalizationState(uid);
    await waitForRefreshCount(state, 1);
    await recordFoodUsageConfirmed(uid, { itemId: 'i9', foodId: 'flc_h', source: 'food_log_catalog', localDate: TODAY, revision: 0 });
    await waitForRefreshCount(state, 2);
    await recordFoodUsageMetadata(uid, { foodId: 'flc_h', name: 'Alimento H', sourceType: 'taco', sourceId: 'h', sourceName: 'TACO', nutritionPer100g: { kcal: 1, proteinG: 1, carbsG: 1, fatG: 1 } });
    await waitForRefreshCount(state, 3);
    await recordFoodUsageRemoved(uid, 'i9');
    await waitForRefreshCount(state, 4);
    expect(fetchSpy).not.toHaveBeenCalled();
    unsubscribe();
    fetchSpy.mockRestore();
  });

  it('bônus — a versão do índice só avança em mutações REAIS, nunca em escritas redundantes (evita notificações/renderizações desnecessárias)', async () => {
    const uid = 'reactivity-version';
    const v0 = getFoodUsageIndexVersion(uid);
    await recordFoodUsageConfirmed(uid, { itemId: 'iv', foodId: 'flc_v', source: 'food_log_catalog', localDate: TODAY, revision: 0 });
    const v1 = getFoodUsageIndexVersion(uid);
    expect(v1).toBeGreaterThan(v0);

    // Replay idêntico (mesmo itemId/foodId/source/localDate/revision) é um no-op reconhecido — não deve avançar a versão.
    await recordFoodUsageConfirmed(uid, { itemId: 'iv', foodId: 'flc_v', source: 'food_log_catalog', localDate: TODAY, revision: 0 });
    const v2 = getFoodUsageIndexVersion(uid);
    expect(v2).toBe(v1);
  });
});
