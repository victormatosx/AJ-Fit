import { describe, expect, it } from 'vitest';
import { rankFoodLogResults } from '../rank';
import type { FoodLogEntry } from '../../../types/nutrition';

function entry(overrides: Partial<FoodLogEntry>): FoodLogEntry {
  return {
    id: overrides.id ?? 'flc_taco_x', name: overrides.name ?? 'Arroz', aliases: overrides.aliases ?? [],
    source: overrides.source ?? { type: 'taco', sourceId: '1', sourceName: 'TACO' },
    locale: 'pt-BR', category: 'cereal',
    nutritionPer100g: { kcal: 100, proteinG: 1, carbsG: 20, fatG: 1, fiberG: null },
    status: 'active', provenance: { license: 'public_domain', attributionRequired: false },
    catalogVersion: 'v1', searchPrefixes: [], createdAt: null, updatedAt: null,
    ...overrides,
  } as FoodLogEntry;
}

describe('rankFoodLogResults — Etapa 5, frecency/prioridade editorial (critérios hierárquicos §4)', () => {
  it('nunca altera os tiers de relevância textual existentes (regressão) — exato > prefixo > contém, independente de frecency', () => {
    const exact = entry({ id: 'a', name: 'Frango' });
    const prefix = entry({ id: 'b', name: 'Frango grelhado' });
    const contains = entry({ id: 'c', name: 'Peito de frango' });
    // Frecency altíssima no resultado menos relevante — nunca deve superar o tier.
    const ranked = rankFoodLogResults([contains, prefix, exact], 'frango', { frecencyScores: new Map([['c', 999]]) });
    expect(ranked.map((food) => food.id)).toEqual(['a', 'b', 'c']);
  });

  it('frecency é um valor numérico real (desempate contínuo), não apenas uma flag — maior pontuação sempre vence dentro do mesmo tier', () => {
    const low = entry({ id: 'low', name: 'Frango assado' });
    const mid = entry({ id: 'mid', name: 'Frango cozido' });
    const high = entry({ id: 'high', name: 'Frango grelhado' });
    const ranked = rankFoodLogResults([low, high, mid], 'frango', {
      frecencyScores: new Map([['low', 0.1], ['mid', 0.5], ['high', 2.3]]),
    });
    expect(ranked.map((food) => food.id)).toEqual(['high', 'mid', 'low']);
  });

  it('exemplo 1 do enunciado: alimento frequentemente registrado aparece entre os primeiros resultados relevantes ao pesquisar seu nome', () => {
    const frequentlyUsed = entry({ id: 'frango-grelhado', name: 'Frango, peito, sem pele, grelhado' });
    const neverUsed1 = entry({ id: 'frango-cru', name: 'Frango, peito, sem pele, cru' });
    const neverUsed2 = entry({ id: 'frango-cozido', name: 'Frango, peito, sem pele, cozido' });
    const ranked = rankFoodLogResults([neverUsed1, neverUsed2, frequentlyUsed], 'frango', {
      frecencyScores: new Map([['frango-grelhado', 4.8]]),
    });
    expect(ranked[0].id).toBe('frango-grelhado');
  });

  it('exemplo 2 do enunciado: um alimento registrado diariamente (banana) nunca aparece numa busca totalmente não relacionada (arroz)', () => {
    const banana = entry({ id: 'banana', name: 'Banana, prata, crua' });
    const arroz = entry({ id: 'arroz', name: 'Arroz, tipo 1, cozido' });
    // Mesmo com frecency altíssima, banana não corresponde textualmente a "arroz" —
    // um provider real nunca a incluiria no pool para essa busca; aqui provamos que,
    // MESMO SE incluída por engano, o tier (9, fallback) a mantém no fim, nunca no topo.
    const ranked = rankFoodLogResults([banana, arroz], 'arroz', { frecencyScores: new Map([['banana', 50]]) });
    expect(ranked[0].id).toBe('arroz');
  });

  it('exemplo 3 do enunciado: para um usuário novo (sem frecency), a prioridade editorial do catálogo comum desempata resultados de relevância textual equivalente', () => {
    const commonEgg = entry({ id: 'flc_taco_ovo_comum', name: 'Ovo, de galinha, inteiro, cozido' });
    const otherEgg = entry({ id: 'flc_off_ovo_outro', name: 'Ovo, de codorna, inteiro' });
    // Mesmo tier (token "ovo" bate inteiro em ambos), nenhuma frecency (usuário novo) —
    // só a prioridade editorial decide.
    const ranked = rankFoodLogResults([otherEgg, commonEgg], 'ovo', {
      commonPriorities: new Map([['flc_taco_ovo_comum', 1]]),
    });
    expect(ranked[0].id).toBe('flc_taco_ovo_comum');
  });

  it('exemplo 4 do enunciado: a intenção explícita de marca nunca é prejudicada pela personalização/prioridade editorial de um alimento genérico', () => {
    const genericHighPriority = entry({ id: 'generic', name: 'Iogurte natural genérico' });
    const branded = entry({
      id: 'brand', name: 'Iogurte natural', aliases: ['Nestlé'], brand: { name: 'Nestlé' },
      source: { type: 'off', sourceId: '2', sourceName: 'Open Food Facts' },
    });
    const secondBranded = entry({
      id: 'brand2', name: 'Cereal infantil', aliases: ['Nestlé'], brand: { name: 'Nestlé' },
      source: { type: 'off', sourceId: '3', sourceName: 'Open Food Facts' },
    });
    const ranked = rankFoodLogResults([genericHighPriority, secondBranded, branded], 'nestlé', {
      frecencyScores: new Map([['generic', 100]]), commonPriorities: new Map([['generic', 1]]),
    });
    // A intenção de marca (comportamento já existente, preservado) ainda vence mesmo
    // com frecency/prioridade editorial artificialmente altas no item genérico.
    expect(ranked[0].id).toBe('brand2');
  });

  it('favoritos continuam vencendo frecency dentro do mesmo tier (hierarquia §4: favoritos antes de frecency)', () => {
    const favorited = entry({ id: 'fav', name: 'Frango assado' });
    const highFrecency = entry({ id: 'frequent', name: 'Frango cozido' });
    const ranked = rankFoodLogResults([highFrecency, favorited], 'frango', {
      favoriteIds: new Set(['fav']), frecencyScores: new Map([['frequent', 99]]),
    });
    expect(ranked[0].id).toBe('fav');
  });

  it('prioridade editorial complementa (nunca compete com) a frecency: frecency decide primeiro quando ambas as pontuações existem', () => {
    const usedOften = entry({ id: 'used', name: 'Arroz, tipo 2, cozido' });
    const commonButUnused = entry({ id: 'common', name: 'Arroz, tipo 1, cozido' });
    const ranked = rankFoodLogResults([commonButUnused, usedOften], 'arroz', {
      frecencyScores: new Map([['used', 1.2]]), commonPriorities: new Map([['common', 1]]),
    });
    expect(ranked[0].id).toBe('used'); // frecency real (usado de fato) vence prioridade editorial de quem nunca foi usado
  });

  it('desempate determinístico final: sem frecency/prioridade/favoritos, cai para a prioridade de origem e depois ordem alfabética, exatamente como antes', () => {
    const b = entry({ id: 'b', name: 'Frango b' });
    const a = entry({ id: 'a', name: 'Frango a' });
    const ranked = rankFoodLogResults([b, a], 'frango', {});
    expect(ranked.map((food) => food.id)).toEqual(['a', 'b']);
  });

  it('nenhum arredondamento intermediário altera a ordenação entre pontuações de frecency muito próximas', () => {
    const slightlyHigher = entry({ id: 'higher', name: 'Frango assado' });
    const slightlyLower = entry({ id: 'lower', name: 'Frango cozido' });
    const ranked = rankFoodLogResults([slightlyLower, slightlyHigher], 'frango', {
      frecencyScores: new Map([['higher', 0.500001], ['lower', 0.500000]]),
    });
    expect(ranked.map((food) => food.id)).toEqual(['higher', 'lower']);
  });

  it('preserva múltiplas palavras, acentos e sinônimos exatamente como antes (regressão, contexto de personalização presente)', () => {
    const food = entry({ id: 'a', name: 'Queijo mussarela fatiado' });
    const ranked = rankFoodLogResults([food], 'muçarela', { frecencyScores: new Map([['a', 1]]), commonPriorities: new Map([['a', 5]]) });
    expect(ranked[0].id).toBe('a');
  });
});
