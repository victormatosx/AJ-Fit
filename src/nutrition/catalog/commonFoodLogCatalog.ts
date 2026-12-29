import type { FoodLogEntryBody } from '../foodLog/normalize';
import rawSnapshot from './commonFoodLogCatalog.json';

/**
 * Etapa 4 (personalização da busca de alimentos) — catálogo estático de
 * ~40 alimentos comuns, gerado por `scripts/nutrition/buildCommonFoodLogCatalog.ts`
 * a partir do MESMO pipeline de normalização usado para popular o
 * `foodLogCatalog` real (`prepareFoodLogImport`/`normalizeFoodLogRecord`).
 *
 * Síncrono, 100% local — nenhuma leitura/listener/escrita no Firestore em
 * nenhuma função deste módulo. `priority` é um metadado EDITORIAL da
 * curadoria do AJ Fit (ordem de prioridade inicial), não uma medição
 * estatística de popularidade real entre usuários — ver
 * `docs/audits/food-search-common-catalog-implementation.md` §4/§8.
 *
 * Esta API não realiza NENHUMA validação autoritativa de elegibilidade —
 * ela só expõe o snapshot estático empacotado no bundle. Qualquer consumo
 * futuro que vá OFERECER ou REGISTRAR um destes alimentos deve revalidar
 * contra o catálogo vivo antes de confiar nos dados (mesmo padrão que
 * `FoodSearchScreen.selectSuggestion` já usa para sugestões de histórico —
 * nunca confiar num snapshot congelado para logar).
 */

export type CommonFoodLogEntry = Pick<
  FoodLogEntryBody,
  'id' | 'source' | 'name' | 'aliases' | 'brand' | 'barcode' | 'category' | 'subCategory' | 'nutritionPer100g'
  | 'status' | 'searchPrefixes' | 'searchSourcePriority' | 'locale' | 'catalogVersion' | 'servings' | 'defaultServingId'
> & { priority: number };

interface CommonFoodLogCatalogSnapshot {
  schemaVersion: 1;
  version: string;
  /** TACO itens: versão do catálogo `foodLogCatalog` real. Itens de marca (`off`): data do export administrativo que os originou — ver `buildCommonFoodLogCatalog.ts`. */
  generatedFrom: { taco: string; firestoreExport: string };
  foods: CommonFoodLogEntry[];
}

const snapshot = rawSnapshot as unknown as CommonFoodLogCatalogSnapshot;

export const COMMON_FOOD_LOG_CATALOG_SCHEMA_VERSION = snapshot.schemaVersion;
export const COMMON_FOOD_LOG_CATALOG_VERSION = snapshot.version;
/** `{ taco, firestoreExport }` — see `CommonFoodLogCatalogSnapshot.generatedFrom` above. */
export const COMMON_FOOD_LOG_CATALOG_GENERATED_FROM = snapshot.generatedFrom;

// Congelado para impedir mutação acidental do snapshot compartilhado pelo módulo — um
// consumidor que faça `foods.sort()`/`foods.push()` por engano corromperia a ordem/
// conteúdo para toda a sessão do processo, já que `import` entrega a MESMA referência.
const orderedFoods: readonly CommonFoodLogEntry[] = Object.freeze(
  [...snapshot.foods].sort((a, b) => a.priority - b.priority).map((food) => Object.freeze(food)),
);
const byId = new Map<string, CommonFoodLogEntry>(orderedFoods.map((food) => [food.id, food]));

/** Lista completa, já ordenada por `priority` (1 = maior prioridade editorial) — O(1), nenhum reordenamento feito a cada chamada. */
export function getCommonFoodLogCatalog(): readonly CommonFoodLogEntry[] {
  return orderedFoods;
}

/** Os N primeiros alimentos comuns, na ordem de prioridade — `n` é limitado ao tamanho real da lista (nunca retorna `undefined`/buracos). */
export function getTopCommonFoodLogFoods(n: number): readonly CommonFoodLogEntry[] {
  if (!Number.isFinite(n) || n <= 0) return [];
  return orderedFoods.slice(0, Math.min(n, orderedFoods.length));
}

/** Busca por `id` canônico (`flc_...`) — O(1) via mapa construído uma vez no carregamento do módulo. */
export function getCommonFoodLogFoodById(id: string): CommonFoodLogEntry | null {
  return byId.get(id) ?? null;
}

/** Prioridade editorial padrão de um alimento, ou `null` se ele não pertence à lista de comuns. */
export function getCommonFoodLogPriority(id: string): number | null {
  return byId.get(id)?.priority ?? null;
}

/** Pertencimento O(1) — nunca dispara nenhuma busca textual; ver o módulo doc acima. */
export function isCommonFoodLogFood(id: string): boolean {
  return byId.has(id);
}
