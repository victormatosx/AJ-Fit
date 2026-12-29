/**
 * Etapa 5 §13 — benchmark local, reprodutível (não é garantia de desempenho
 * em dispositivo físico). Mede, separadamente: ranking original (sem
 * personalização) vs. personalizado com 100/1.000/5.000 registros de
 * histórico, custo da combinação de candidatos (remoto + estático +
 * histórico), e custo de acesso às sugestões iniciais.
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
import { getFoodUsageIndexSnapshot, rankFoodsByFrecency, recordFoodUsageConfirmed } from '../foodUsageIndex';
// eslint-disable-next-line import/first
import { rankFoodLogResults } from '../rank';
// eslint-disable-next-line import/first
import { createPersonalizedFoodLogSearchProvider } from '../personalizedSearchProvider';
// eslint-disable-next-line import/first
import { buildPersonalizedFoodLogSuggestions } from '../personalizedSuggestions';
// eslint-disable-next-line import/first
import { getCommonFoodLogCatalog } from '../../catalog/commonFoodLogCatalog';
// eslint-disable-next-line import/first
import type { FoodLogEntry } from '../../../types/nutrition';
// eslint-disable-next-line import/first
import type { Timestamp } from 'firebase/firestore';

beforeEach(() => storage.clear());

function remotePool(n: number): FoodLogEntry<Timestamp>[] {
  return Array.from({ length: n }, (_, index) => ({
    id: `flc_taco_bench_${index}`, source: { type: 'taco', sourceId: `bench-${index}`, sourceName: 'TACO' },
    name: `Frango bench ${index}`, aliases: [], locale: 'pt-BR', category: 'protein_source',
    nutritionPer100g: { kcal: 165, proteinG: 31, carbsG: 0, fatG: 3.6, fiberG: null },
    status: 'active', provenance: { license: 'public_domain', attributionRequired: false }, catalogVersion: 'v1',
    searchPrefixes: ['frango', 'bench'], searchSourcePriority: 0, createdAt: {} as Timestamp, updatedAt: {} as Timestamp,
  }));
}

async function seedUsageIndex(uid: string, n: number): Promise<void> {
  for (let index = 0; index < n; index += 1) {
    await recordFoodUsageConfirmed(uid, {
      itemId: `item-${index}`, foodId: `flc_taco_bench_${index % 100}`, source: 'food_log_catalog',
      localDate: '2026-01-01', revision: 0,
    });
  }
}

describe('Etapa 5 — benchmark local (informativo, não é medição de dispositivo)', () => {
  it('mede ranking ORIGINAL (sem personalização) vs. o pool remoto de 40 candidatos', () => {
    const pool = remotePool(40);
    const t0 = performance.now();
    rankFoodLogResults(pool, 'frango bench', {});
    const originalMs = performance.now() - t0;
     
    console.log(`[benchmark] ranking original (40 candidatos, sem personalização): ${originalMs.toFixed(3)} ms`);
    expect(originalMs).toBeLessThan(50);
  });

  it.each([100, 1000, 5000])('mede ranking personalizado com %i registros de histórico', async (n) => {
    const uid = `bench-rank-${n}`;
    const tSeed0 = performance.now();
    await seedUsageIndex(uid, n);
    const seedMs = performance.now() - tSeed0;

    const tAgg0 = performance.now();
    const index = await getFoodUsageIndexSnapshot(uid);
    const ranking = rankFoodsByFrecency(index, { now: new Date('2026-02-01T00:00:00Z') });
    const aggregationMs = performance.now() - tAgg0;

    const frecencyScores = new Map(ranking.map((entry) => [entry.foodId, entry.score]));
    const pool = remotePool(40);
    const tRank0 = performance.now();
    rankFoodLogResults(pool, 'frango bench', { frecencyScores });
    const rankMs = performance.now() - tRank0;

     
    console.log(`[benchmark] n=${n} seedMs=${seedMs.toFixed(1)} aggregationMs=${aggregationMs.toFixed(3)} rankMs=${rankMs.toFixed(3)} distinctFoodsRanked=${ranking.length}`);
    expect(rankMs).toBeLessThan(50); // o custo de ranking em si nunca escala com n — só com o tamanho do pool (40)
  }, 60_000);

  it('mede o custo de combinação de candidatos (remoto + estático + histórico) via o provider personalizado completo', async () => {
    const base = { providerName: 'base', search: async () => ({ foods: remotePool(40), nextCursor: null }) };
    const provider = createPersonalizedFoodLogSearchProvider({ baseProvider: base });
    const frecencyScores = new Map(getCommonFoodLogCatalog().map((entry, index) => [entry.id, 5 - index * 0.01]));
    const t0 = performance.now();
    const result = await provider.search('frango', { frecencyScores });
    const combineMs = performance.now() - t0;
     
    console.log(`[benchmark] combinação de candidatos (40 remotos + catálogo estático filtrado): ${combineMs.toFixed(3)} ms, foods=${result.foods.length}`);
    expect(combineMs).toBeLessThan(50);
  });

  it('mede o acesso às sugestões iniciais (Zero-Query) com histórico de diferentes tamanhos', () => {
    const metadata = Array.from({ length: 60 }, (_, index) => ({
      foodId: `flc_taco_bench_${index}`, name: `Frango bench ${index}`,
      nutritionPer100g: { kcal: 165, proteinG: 31, carbsG: 0, fatG: 3.6, fiberG: null },
    }));
    for (const n of [0, 100, 1000, 5000]) {
      const ranking = Array.from({ length: Math.min(n, 100) }, (_, index) => ({
        foodId: `flc_taco_bench_${index}`, score: 5 - index * 0.01, lastUsedLocalDate: '2026-01-01', usageCount: 1,
      }));
      const t0 = performance.now();
      const suggestions = buildPersonalizedFoodLogSuggestions({ usageFrecencyRanking: ranking, knownMetadata: metadata });
      const ms = performance.now() - t0;
       
      console.log(`[benchmark] sugestões iniciais, histórico correspondente a n=${n}: ${ms.toFixed(3)} ms, resultados=${suggestions.length}`);
      expect(ms).toBeLessThan(20);
    }
  });

  it('Etapa 7 (F-04) — mede o custo de correspondência de candidatos históricos com o dicionário de metadados no tamanho máximo defensivo (500 registros)', async () => {
    const historicalFoodMetadata = new Map(Array.from({ length: 500 }, (_, index) => [`flc_off_hist_${index}`, {
      foodId: `flc_off_hist_${index}`, name: `Produto histórico ${index} frango`, sourceType: 'off' as const,
      sourceId: `hist-${index}`, sourceName: 'Open Food Facts',
      nutritionPer100g: { kcal: 165, proteinG: 31, carbsG: 0, fatG: 3.6, fiberG: null },
      updatedAt: Date.now(),
    }]));
    const base = { providerName: 'base', search: async () => ({ foods: remotePool(40), nextCursor: null }) };
    const provider = createPersonalizedFoodLogSearchProvider({ baseProvider: base });
    const t0 = performance.now();
    const result = await provider.search('frango', { historicalFoodMetadata });
    const ms = performance.now() - t0;

    console.log(`[benchmark] combinação com dicionário histórico no limite (500 registros): ${ms.toFixed(3)} ms, foods=${result.foods.length}`);
    expect(ms).toBeLessThan(50);
  });
});
