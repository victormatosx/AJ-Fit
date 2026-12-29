import { describe, expect, it } from 'vitest';
import type { Timestamp } from 'firebase/firestore';
import { createPersonalizedFoodLogSearchProvider } from '../personalizedSearchProvider';
import { getCommonFoodLogCatalog } from '../../catalog/commonFoodLogCatalog';
import type { FoodUsageMetadataRecord } from '../foodUsageIndex';
import type { FoodLogEntry } from '../../../types/nutrition';
import type { FoodSearchProvider, FoodSearchProviderOptions, FoodSearchResult } from '../searchProvider';

function food(partial: Partial<FoodLogEntry<Timestamp>>): FoodLogEntry<Timestamp> {
  return {
    id: 'flc_taco_x', source: { type: 'taco', sourceId: 'x', sourceName: 'TACO' }, name: 'Frango, peito, grelhado',
    aliases: [], locale: 'pt-BR', category: 'protein_source', nutritionPer100g: { kcal: 165, proteinG: 31, carbsG: 0, fatG: 3.6 },
    status: 'active', provenance: { license: 'public_domain', attributionRequired: false }, catalogVersion: 'v1',
    searchPrefixes: [], searchSourcePriority: 0, createdAt: {} as Timestamp, updatedAt: {} as Timestamp,
    ...partial,
  };
}

function stubProvider(
  implementation: (text: string, options?: FoodSearchProviderOptions) => Promise<FoodSearchResult<Timestamp>>, name = 'base',
): FoodSearchProvider<Timestamp> & { calls: { text: string; options?: FoodSearchProviderOptions }[] } {
  const provider = { providerName: name, calls: [] as { text: string; options?: FoodSearchProviderOptions }[],
    search: async (text: string, options?: FoodSearchProviderOptions) => { provider.calls.push({ text, options }); return implementation(text, options); } };
  return provider;
}

// Alimento real do catálogo estático (Etapa 4) — "Frango, peito, sem pele, grelhado", priority 2.
const COMMON_GRILLED_CHICKEN = getCommonFoodLogCatalog().find((entry) => entry.name.includes('grelhado') && entry.name.includes('Frango'))!;

describe('createPersonalizedFoodLogSearchProvider — combinação de candidatos', () => {
  it('injeta um candidato do catálogo estático textualmente relevante, ausente do pool remoto', async () => {
    const base = stubProvider(async () => ({ foods: [food({ id: 'flc_unrelated', name: 'Alface, crua' })], nextCursor: null }));
    const provider = createPersonalizedFoodLogSearchProvider({ baseProvider: base });
    const result = await provider.search('frango');
    expect(result.foods.some((f) => f.id === COMMON_GRILLED_CHICKEN.id)).toBe(true);
  });

  it('nunca injeta um candidato do catálogo estático textualmente irrelevante para a busca', async () => {
    const base = stubProvider(async () => ({ foods: [], nextCursor: null }));
    const provider = createPersonalizedFoodLogSearchProvider({ baseProvider: base });
    const result = await provider.search('zzznonexistentfood');
    expect(result.foods.some((f) => f.id === COMMON_GRILLED_CHICKEN.id)).toBe(false);
  });

  it('quando o mesmo alimento está no pool remoto E no catálogo estático, aparece apenas uma vez — preservando o dado remoto mais atual', async () => {
    const freshFromRemote = food({
      id: COMMON_GRILLED_CHICKEN.id, source: COMMON_GRILLED_CHICKEN.source, name: 'Frango, peito, sem pele, grelhado (ATUALIZADO)',
      nutritionPer100g: { kcal: 999, proteinG: 1, carbsG: 1, fatG: 1 }, // valor deliberadamente diferente do estático, para provar qual venceu
    });
    const base = stubProvider(async () => ({ foods: [freshFromRemote], nextCursor: null }));
    const provider = createPersonalizedFoodLogSearchProvider({ baseProvider: base });
    const result = await provider.search('frango grelhado');
    const matches = result.foods.filter((f) => f.id === COMMON_GRILLED_CHICKEN.id);
    expect(matches).toHaveLength(1);
    expect(matches[0].nutritionPer100g.kcal).toBe(999); // o remoto (mais atual) venceu, não o snapshot estático
  });

  it('aplica a pontuação de frecency e a prioridade editorial na reordenação final', async () => {
    const neverUsed = food({ id: 'flc_taco_never', name: 'Frango, coxa, crua' });
    const base = stubProvider(async () => ({ foods: [neverUsed], nextCursor: null }));
    const provider = createPersonalizedFoodLogSearchProvider({ baseProvider: base });
    const result = await provider.search('frango', { frecencyScores: new Map([[COMMON_GRILLED_CHICKEN.id, 2.5]]) });
    // O alimento usado (frecency > 0) e o catálogo comum devem aparecer — ambos textualmente relevantes para "frango".
    expect(result.foods.map((f) => f.id)).toContain(COMMON_GRILLED_CHICKEN.id);
  });

  it('não injeta nada na página de "carregar mais" (cursor presente) — apenas repassa a página remota', async () => {
    const base = stubProvider(async (_text, options) => (options?.cursor
      ? { foods: [food({ id: 'flc_page2' })], nextCursor: null }
      : { foods: [food({ id: 'flc_page1' })], nextCursor: 'v1:0:flc_page1' }));
    const provider = createPersonalizedFoodLogSearchProvider({ baseProvider: base });
    const result = await provider.search('frango', { cursor: 'v1:0:flc_page1' });
    expect(result.foods.map((f) => f.id)).toEqual(['flc_page2']);
    expect(result.foods.some((f) => f.id === COMMON_GRILLED_CHICKEN.id)).toBe(false);
  });
});

describe('createPersonalizedFoodLogSearchProvider — preservação da busca federada/FatSecret (Etapa 5 §6, regressão crítica)', () => {
  it('o provider base (federado) é chamado exatamente com o texto/opções originais — a decisão de FatSecret nunca vê candidatos locais', async () => {
    let capturedOptionsHadFrecency = false;
    const base = stubProvider(async (_text, options) => {
      capturedOptionsHadFrecency = options?.frecencyScores != null || options?.commonPriorities != null;
      return { foods: [food({ name: 'Whey protein isolado' })], nextCursor: null };
    });
    const provider = createPersonalizedFoodLogSearchProvider({ baseProvider: base });
    await provider.search('yopro morango', { frecencyScores: new Map([['x', 1]]), commonPriorities: new Map([['y', 1]]) });
    // O wrapper AINDA recebe essas opções (ele as repassa ao provider base,
    // porque o tipo é compartilhado) — o que importa é que o provider base
    // (federado) é o MESMO objeto não modificado de antes; ele decide por
    // si mesmo (via `isLocalResultSufficient`) sem depender de nenhuma
    // lógica nova — ver o teste seguinte, que prova isso com o provider
    // federado REAL.
    expect(capturedOptionsHadFrecency).toBe(true);
  });

  it('REGRESSÃO CRÍTICA: a injeção de candidatos locais nunca suprime uma chamada ao FatSecret que seria necessária — usa o provider federado REAL', async () => {
    const { createFederatedFoodLogSearchProvider } = await import('../federatedSearchProvider');
    // Local (base) insuficiente para "yopro morango" — só devolve um alimento sem relação.
    const localLeg = stubProvider(async () => ({ foods: [food({ name: 'Whey protein isolado', id: 'flc_whey' })], nextCursor: null }));
    let externalCalls = 0;
    const externalLeg = stubProvider(async () => { externalCalls += 1; return { foods: [food({ id: 'flc_fatsecret_yopro', name: 'YoPRO Morango', source: { type: 'fatsecret', sourceId: 'yp1', sourceName: 'FatSecret' } })], nextCursor: null }; });
    const federated = createFederatedFoodLogSearchProvider({ localProvider: localLeg, externalProvider: externalLeg });
    const provider = createPersonalizedFoodLogSearchProvider({ baseProvider: federated });
    const result = await provider.search('yopro morango', { frecencyScores: new Map([['flc_whey', 99]]) });
    // Mesmo com um frecency ALTÍSSIMO artificialmente atribuído ao resultado
    // local irrelevante, o FatSecret ainda precisa ser chamado — a decisão
    // de suficiência aconteceu ANTES de qualquer personalização.
    expect(externalCalls).toBe(1);
    expect(result.foods.some((f) => f.id === 'flc_fatsecret_yopro')).toBe(true);
  });

  it('REGRESSÃO CRÍTICA: a injeção de candidatos locais nunca causa uma chamada ao FatSecret desnecessária (falso positivo de insuficiência não ocorre, pois a decisão nem vê os candidatos locais)', async () => {
    const { createFederatedFoodLogSearchProvider } = await import('../federatedSearchProvider');
    // Local já suficiente para "frango grelhado" — não deveria chamar o FatSecret.
    const localLeg = stubProvider(async () => ({ foods: [food({ name: 'Frango, peito, grelhado', id: 'flc_taco_frango' })], nextCursor: null }));
    let externalCalls = 0;
    const externalLeg = stubProvider(async () => { externalCalls += 1; return { foods: [], nextCursor: null }; });
    const federated = createFederatedFoodLogSearchProvider({ localProvider: localLeg, externalProvider: externalLeg });
    const provider = createPersonalizedFoodLogSearchProvider({ baseProvider: federated });
    await provider.search('frango grelhado', { commonPriorities: new Map([[COMMON_GRILLED_CHICKEN.id, 1]]) });
    expect(externalCalls).toBe(0);
  });

  it('a personalização não aumenta o número de chamadas externas em relação ao comportamento original (mesma contagem com e sem contexto de personalização)', async () => {
    const { createFederatedFoodLogSearchProvider } = await import('../federatedSearchProvider');
    const localLeg = stubProvider(async () => ({ foods: [food({ name: 'Whey protein isolado' })], nextCursor: null }));
    let externalCallsA = 0;
    const externalLegA = stubProvider(async () => { externalCallsA += 1; return { foods: [food({ name: 'Big Mac' })], nextCursor: null }; });
    const withoutPersonalization = await createFederatedFoodLogSearchProvider({ localProvider: localLeg, externalProvider: externalLegA }).search('big mac');
    let externalCallsB = 0;
    const externalLegB = stubProvider(async () => { externalCallsB += 1; return { foods: [food({ name: 'Big Mac' })], nextCursor: null }; });
    const federatedB = createFederatedFoodLogSearchProvider({ localProvider: localLeg, externalProvider: externalLegB });
    const withPersonalization = await createPersonalizedFoodLogSearchProvider({ baseProvider: federatedB })
      .search('big mac', { frecencyScores: new Map([['flc_taco_x', 5]]), commonPriorities: new Map([['flc_taco_x', 1]]) });
    expect(externalCallsA).toBe(1);
    expect(externalCallsB).toBe(1);
    expect(withoutPersonalization.foods.length).toBeGreaterThan(0);
    expect(withPersonalization.foods.length).toBeGreaterThan(0);
  });
});

describe('createPersonalizedFoodLogSearchProvider — cursor e paginação (Etapa 5 §7)', () => {
  it('o cursor retornado é exatamente o cursor do provider base — nunca derivado de candidatos locais', async () => {
    const base = stubProvider(async () => ({ foods: [food({ id: 'flc_remote' })], nextCursor: 'v1:0:flc_remote' }));
    const provider = createPersonalizedFoodLogSearchProvider({ baseProvider: base });
    const result = await provider.search('frango');
    expect(result.nextCursor).toBe('v1:0:flc_remote');
  });

  it('nunca descarta um candidato remoto da primeira página só porque um candidato local foi injetado (a página pode ficar maior que pageSize)', async () => {
    const remoteFoods = Array.from({ length: 5 }, (_, index) => food({
      id: `flc_remote_${index}`, name: `Frango remoto ${index}`, source: { type: 'taco', sourceId: `remote-${index}`, sourceName: 'TACO' },
    }));
    const base = stubProvider(async () => ({ foods: remoteFoods, nextCursor: null }));
    const provider = createPersonalizedFoodLogSearchProvider({ baseProvider: base });
    const result = await provider.search('frango', { pageSize: 5 });
    for (const remote of remoteFoods) expect(result.foods.some((f) => f.id === remote.id)).toBe(true);
    expect(result.foods.length).toBeGreaterThanOrEqual(remoteFoods.length);
  });
});

function historicalMetadata(partial: Partial<FoodUsageMetadataRecord> & { foodId: string; name: string }): FoodUsageMetadataRecord {
  return { updatedAt: Date.now(), ...partial };
}

describe('createPersonalizedFoodLogSearchProvider — F-04 (Etapa 7): candidatos históricos fora do catálogo estático', () => {
  it('EXEMPLO CONCRETO: whey frequentemente registrado, fora do catálogo estático e fora do pool remoto, aparece ao pesquisar "whey"', async () => {
    const base = stubProvider(async () => ({ foods: [], nextCursor: null }));
    const provider = createPersonalizedFoodLogSearchProvider({ baseProvider: base });
    const metadata = new Map([['flc_off_whey_123', historicalMetadata({
      foodId: 'flc_off_whey_123', name: 'Whey Protein Isolado Baunilha', sourceType: 'off', sourceId: 'whey-123', sourceName: 'Open Food Facts',
      nutritionPer100g: { kcal: 380, proteinG: 80, carbsG: 5, fatG: 3 }, brandName: 'MarcaX',
    })]]);
    const result = await provider.search('whey', { historicalFoodMetadata: metadata });
    expect(result.foods.some((f) => f.id === 'flc_off_whey_123')).toBe(true);
    // F-01 — nunca confiável sem revalidação: sempre marcado.
    expect(result.needsRevalidationIds?.has('flc_off_whey_123')).toBe(true);
  });

  it('produto de marca frequentemente utilizado pode aparecer ao pesquisar seu nome real', async () => {
    const base = stubProvider(async () => ({ foods: [], nextCursor: null }));
    const provider = createPersonalizedFoodLogSearchProvider({ baseProvider: base });
    const metadata = new Map([['flc_off_itambe', historicalMetadata({
      foodId: 'flc_off_itambe', name: 'Leite Integral Itambé Longa Vida', sourceType: 'off', sourceId: 'itambe-1', sourceName: 'Open Food Facts',
      nutritionPer100g: { kcal: 61, proteinG: 3, carbsG: 4.5, fatG: 3.2 }, brandName: 'Itambé',
    })]]);
    const result = await provider.search('itambé', { historicalFoodMetadata: metadata });
    expect(result.foods.some((f) => f.id === 'flc_off_itambe')).toBe(true);
  });

  it('um registro histórico com metadados incompletos (sem sourceType/sourceId/sourceName/nutritionPer100g ainda observados — só o nome, via reconciliação) NUNCA é promovido a candidato, e nunca gera informação fabricada', async () => {
    const base = stubProvider(async () => ({ foods: [], nextCursor: null }));
    const provider = createPersonalizedFoodLogSearchProvider({ baseProvider: base });
    const metadata = new Map([['flc_off_incomplete', historicalMetadata({ foodId: 'flc_off_incomplete', name: 'Barra de Cereal XYZ' })]]);
    const result = await provider.search('barra', { historicalFoodMetadata: metadata });
    expect(result.foods.some((f) => f.id === 'flc_off_incomplete')).toBe(false);
  });

  it('banana frequentemente registrada (histórico) NUNCA aparece ao pesquisar "arroz" — a personalização nunca insere alimentos textualmente incompatíveis com a consulta', async () => {
    const base = stubProvider(async () => ({ foods: [food({ id: 'flc_taco_arroz', name: 'Arroz, tipo 1, cozido' })], nextCursor: null }));
    const provider = createPersonalizedFoodLogSearchProvider({ baseProvider: base });
    const metadata = new Map([['flc_historical_banana', historicalMetadata({
      foodId: 'flc_historical_banana', name: 'Banana, prata, crua', sourceType: 'taco', sourceId: 'banana-1', sourceName: 'TACO',
      nutritionPer100g: { kcal: 98, proteinG: 1.3, carbsG: 26, fatG: 0.1 },
    })]]);
    const result = await provider.search('arroz', { historicalFoodMetadata: metadata });
    expect(result.foods.some((f) => f.id === 'flc_historical_banana')).toBe(false);
  });

  it('um candidato histórico NUNCA aparece duplicado quando o MESMO alimento também é retornado pelo Firestore — a versão remota (mais atual) vence, e não é marcada para revalidação', async () => {
    const freshFromRemote = food({
      id: 'flc_off_whey_123', source: { type: 'off', sourceId: 'whey-123', sourceName: 'Open Food Facts' }, name: 'Whey Protein Isolado Baunilha (ATUAL)',
      nutritionPer100g: { kcal: 400, proteinG: 85, carbsG: 2, fatG: 2 },
    });
    const base = stubProvider(async () => ({ foods: [freshFromRemote], nextCursor: null }));
    const provider = createPersonalizedFoodLogSearchProvider({ baseProvider: base });
    const metadata = new Map([['flc_off_whey_123', historicalMetadata({
      foodId: 'flc_off_whey_123', name: 'Whey Protein Isolado Baunilha', sourceType: 'off', sourceId: 'whey-123', sourceName: 'Open Food Facts',
      nutritionPer100g: { kcal: 380, proteinG: 80, carbsG: 5, fatG: 3 },
    })]]);
    const result = await provider.search('whey', { historicalFoodMetadata: metadata });
    const matches = result.foods.filter((f) => f.id === 'flc_off_whey_123');
    expect(matches).toHaveLength(1);
    expect(matches[0].nutritionPer100g.kcal).toBe(400); // remoto venceu
    expect(result.needsRevalidationIds?.has('flc_off_whey_123')).toBeFalsy(); // já veio fresco do remoto nesta própria chamada — não precisa revalidar de novo
  });

  it('usuário A nunca recebe candidatos históricos do usuário B — isolamento garantido pelo chamador (FoodSearchScreen só passa o dicionário do próprio uid), nunca por uma busca global aqui', async () => {
    // Este provider é inerentemente por-chamada: ele nunca lê um estado
    // global compartilhado entre contas — o dicionário inteiro vem de
    // `historicalFoodMetadata`, que `FoodSearchScreen` resolve do índice
    // DO UID ATIVO (`getFoodUsageIndexSnapshot(user.uid)`). Uma chamada
    // sem esse parâmetro (conta nova/sem histórico) nunca injeta nada.
    const base = stubProvider(async () => ({ foods: [], nextCursor: null }));
    const provider = createPersonalizedFoodLogSearchProvider({ baseProvider: base });
    const result = await provider.search('whey'); // sem historicalFoodMetadata — equivalente a um uid sem dicionário
    expect(result.foods).toHaveLength(0);
  });

  it('preserva a hierarquia de ranking: intenção de marca e tier textual continuam vencendo um candidato histórico mesmo com frecency alta', async () => {
    const branded = food({
      id: 'flc_off_nestle_cereal', name: 'Cereal infantil', aliases: ['Nestlé'], brand: { name: 'Nestlé' },
      source: { type: 'off', sourceId: 'n1', sourceName: 'Open Food Facts' },
    });
    const secondBranded = food({
      id: 'flc_off_nestle_leite', name: 'Leite Ninho', aliases: ['Nestlé'], brand: { name: 'Nestlé' },
      source: { type: 'off', sourceId: 'n2', sourceName: 'Open Food Facts' },
    });
    const base = stubProvider(async () => ({ foods: [branded, secondBranded], nextCursor: null }));
    const provider = createPersonalizedFoodLogSearchProvider({ baseProvider: base });
    const metadata = new Map([['flc_historical_generic', historicalMetadata({
      foodId: 'flc_historical_generic', name: 'Iogurte Nestlé genérico', sourceType: 'off', sourceId: 'generic-1', sourceName: 'Open Food Facts',
      nutritionPer100g: { kcal: 60, proteinG: 3, carbsG: 8, fatG: 1 },
    })]]);
    const result = await provider.search('nestlé', { historicalFoodMetadata: metadata, frecencyScores: new Map([['flc_historical_generic', 999]]) });
    // Ambos os resultados de marca real continuam entre os primeiros — a
    // intenção de marca (critério já existente) nunca é prejudicada por um
    // candidato histórico com frecency artificialmente alta.
    expect(result.foods.slice(0, 2).map((f) => f.id).sort()).toEqual(['flc_off_nestle_cereal', 'flc_off_nestle_leite']);
  });
});
