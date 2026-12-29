#!/usr/bin/env -S node --import tsx
/**
 * Etapa 4 (personalização da busca de alimentos) — gera o catálogo estático
 * de alimentos comuns para Zero-Query Suggestions / popularidade padrão.
 *
 * Duas fontes canônicas, ambas locais e versionadas (nenhuma consulta ao
 * Firestore acontece quando este script roda — a leitura administrativa
 * já aconteceu uma única vez, fora deste script, e seu resultado foi
 * congelado no arquivo abaixo):
 *
 * 1. `scripts/nutrition/sources/taco-4a-edicao-2011-curated.json` — a
 *    fonte TACO já usada por `importTaco.ts`, passada pelo MESMO pipeline
 *    de normalização real (`toFoodLogRecord` + `prepareFoodLogImport` ->
 *    `normalizeFoodLogRecord`) que populou `foodLogCatalog`.
 * 2. `scripts/nutrition/sources/foodlog-admin-export-2026-12-24.json` —
 *    export CANÔNICO, VERSIONADO e REPRODUZÍVEL de documentos REAIS lidos
 *    uma única vez do `foodLogCatalog` de produção (projeto `ajfit-2f321`),
 *    via leitura administrativa pontual (`firebase-admin`, credenciais
 *    `gcloud` ADC já configuradas no ambiente, autorizada explicitamente
 *    para esta correção de curadoria — ver
 *    `docs/audits/food-search-common-catalog-implementation.md` §1).
 *    Cada registro é o documento VERBATIM (sem `createdAt`/`updatedAt`,
 *    que são `Timestamp`s não representáveis estaticamente e não fazem
 *    parte de `FoodLogEntryBody`) — nenhum valor nutricional, alias, ou
 *    id foi editado manualmente. Usado SOMENTE para os alimentos que a
 *    investigação confirmou NÃO existirem como item genérico (TACO/TBCA)
 *    em produção, mas que existem como item real de marca (`off`) —
 *    preferível a uma substituição de categoria inadequada.
 *
 * Nenhum ID é inventado em nenhum dos dois caminhos: para TACO, o `id` é
 * recomputado pelo algoritmo real (`foodLogId`) a partir do `sourceId`;
 * para o export administrativo, o `id` já vem do documento real e é
 * RE-VALIDADO aqui (recomputando `foodLogId(source.type, source.sourceId)`
 * e comparando) antes de aceitar o registro — nunca apenas copiado às
 * cegas.
 *
 * TBCA foi considerada e descartada como fonte: `src/nutrition/foodLog/
 * tbcaAdapter.ts` é um SCAFFOLD sem nenhum dado real (autorização comercial
 * da USP/FoRC nunca obtida) — nenhum alimento TBCA entra nesta lista.
 *
 * LIMITAÇÃO EXPLÍCITA: o export administrativo é um SNAPSHOT datado
 * (2026-12-24) — se esses documentos específicos mudarem em produção
 * depois dessa data, este script não saberá (ele nunca consulta o
 * Firestore em tempo de execução, por design). Ver a seção de limitações
 * do relatório desta etapa.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { prepareFoodLogImport, type FoodLogImportFile } from '../../src/nutrition/foodLog/import';
import { foodLogId, type FoodLogEntryBody, type RawFoodLogRecord } from '../../src/nutrition/foodLog/normalize';
import { FOOD_LOG_SOURCE_TYPES, FOOD_LOG_STATUSES } from '../../src/types/nutrition';

const root = resolve(__dirname, '../..');
const FOOD_LOG_CATALOG_VERSION = 'food-log-taco-4a-edicao-2011-v1'; // mesma versão usada por importTaco.ts — necessário para o `foodId` bater idêntico ao de produção.
const COMMON_CATALOG_VERSION = 'common-food-log-v2';

interface TacoGenerationRecord {
  source: { type: string; sourceId: string; sourceName: string; sourceVersion?: string };
  name: string;
  aliases?: string[];
  category: string;
  nutritionPer100g: { kcal: number; proteinG: number; carbsG: number; fatG: number; fiberG?: number | null };
}

/** Idêntico a `toFoodLogRecord` em `scripts/nutrition/foodLog/importTaco.ts` — duplicado deliberadamente (função não exportada de lá) em vez de importar um script irmão; qualquer mudança real nesse mapeamento precisa ser replicada aqui também. */
function toFoodLogRecord(record: TacoGenerationRecord): RawFoodLogRecord {
  return {
    source: record.source,
    name: record.name,
    aliases: record.aliases,
    category: record.category,
    nutritionPer100g: record.nutritionPer100g,
    locale: 'pt-BR',
    status: 'active',
    provenance: { license: 'public_domain', attributionRequired: false,
      attributionText: 'TACO - Tabela Brasileira de Composicao de Alimentos, NEPA/UNICAMP, 4a edicao revisada e ampliada (2011)' },
  };
}

/**
 * Curadoria editorial — `dataset` seleciona de qual fonte local o
 * alimento vem (`taco` = passa pelo pipeline real de normalização;
 * `firestore_export` = documento real já normalizado, lido uma vez de
 * produção, apenas re-validado aqui). `sourceId` é o ID real dentro
 * daquela fonte. `priority` é a ordem editorial (1 = maior prioridade
 * inicial). `note` documenta a correção/decisão quando aplicável — ver
 * o relatório desta etapa para a tabela completa com motivos.
 */
interface CuratedFood {
  priority: number;
  dataset: 'taco' | 'firestore_export';
  sourceId: string;
  referenceLabel: string;
  note?: string;
}

export const CURATED_COMMON_FOODS: readonly CuratedFood[] = [
  { priority: 1, dataset: 'taco', sourceId: '3', referenceLabel: 'Arroz branco cozido' },
  { priority: 2, dataset: 'taco', sourceId: '410', referenceLabel: 'Peito de frango grelhado' },
  { priority: 3, dataset: 'taco', sourceId: '488', referenceLabel: 'Ovo cozido' },
  { priority: 4, dataset: 'taco', sourceId: '561', referenceLabel: 'Feijão carioca cozido' },
  { priority: 5, dataset: 'taco', sourceId: '182', referenceLabel: 'Banana prata' },
  { priority: 6, dataset: 'taco', sourceId: '53', referenceLabel: 'Pão francês' },
  { priority: 7, dataset: 'taco', sourceId: '1', referenceLabel: 'Arroz integral cozido' },
  { priority: 8, dataset: 'taco', sourceId: '567', referenceLabel: 'Feijão preto cozido' },
  { priority: 9, dataset: 'taco', sourceId: '408', referenceLabel: 'Peito de frango cozido' },
  { priority: 10, dataset: 'taco', sourceId: '88', referenceLabel: 'Batata-doce cozida' },
  {
    priority: 11, dataset: 'firestore_export', sourceId: '7896051111016', referenceLabel: 'Leite integral',
    note: 'CORRIGIDO (revisão de curadoria): a Etapa 4 original usou "achocolatado" por não existir leite líquido integral genérico (TACO/TBCA) no dataset local. Investigação confirmou que isso também é verdade em produção para o catálogo genérico — mas existe "Leite Integral Itambé Longa Vida" como item de marca (`off`) real em produção. Usado via export administrativo (não TACO).',
  },
  { priority: 12, dataset: 'taco', sourceId: '463', referenceLabel: 'Queijo muçarela' },
  { priority: 13, dataset: 'taco', sourceId: '490', referenceLabel: 'Ovo frito' },
  { priority: 14, dataset: 'taco', sourceId: '179', referenceLabel: 'Banana nanica' },
  { priority: 15, dataset: 'taco', sourceId: '221', referenceLabel: 'Maçã' },
  { priority: 16, dataset: 'taco', sourceId: '7', referenceLabel: 'Aveia em flocos' },
  { priority: 17, dataset: 'taco', sourceId: '448', referenceLabel: 'Iogurte natural' },
  {
    priority: 18, dataset: 'taco', sourceId: '326', referenceLabel: 'Carne bovina moída cozida',
    note: 'TACO cataloga carne moída cozida sob o corte "acém" ("Carne, bovina, acém, moído, cozido") — mesmo alimento, apenas com o corte explícito no nome canônico. Não alterado nesta revisão.',
  },
  { priority: 19, dataset: 'taco', sourceId: '52', referenceLabel: 'Pão de forma integral' },
  { priority: 20, dataset: 'taco', sourceId: '157', referenceLabel: 'Tomate' },
  { priority: 21, dataset: 'taco', sourceId: '77', referenceLabel: 'Alface' },
  { priority: 22, dataset: 'taco', sourceId: '110', referenceLabel: 'Cenoura' },
  { priority: 23, dataset: 'taco', sourceId: '129', referenceLabel: 'Mandioca cozida' },
  { priority: 24, dataset: 'taco', sourceId: '277', referenceLabel: 'Atum em conserva' },
  { priority: 25, dataset: 'taco', sourceId: '471', referenceLabel: 'Café sem açúcar' },
  { priority: 26, dataset: 'taco', sourceId: '208', referenceLabel: 'Laranja' },
  { priority: 27, dataset: 'taco', sourceId: '226', referenceLabel: 'Mamão' },
  { priority: 28, dataset: 'taco', sourceId: '239', referenceLabel: 'Morango' },
  { priority: 29, dataset: 'taco', sourceId: '163', referenceLabel: 'Abacate' },
  { priority: 30, dataset: 'taco', sourceId: '100', referenceLabel: 'Brócolis cozido' },
  { priority: 31, dataset: 'taco', sourceId: '461', referenceLabel: 'Queijo minas frescal' },
  {
    priority: 32, dataset: 'firestore_export', sourceId: '1740721852112', referenceLabel: 'Batata inglesa cozida',
    note: 'CORRIGIDO: a Etapa 4 original substituiu por "batata baroa" (categoria diferente). Investigação em produção encontrou "Batata Cozida" — item real, sem marca, exatamente o alimento pedido. Usado via export administrativo.',
  },
  {
    priority: 33, dataset: 'taco', sourceId: '376', referenceLabel: 'Patinho bovino',
    note: 'CORRIGIDO: a Etapa 4 original substituiu por "contra-filé" (corte diferente). TACO tem "patinho" real (cru, sem gordura) — usado diretamente, sem substituição de corte. Único ajuste: sem a qualificação "grelhado" (não existe versão grelhada genérica).',
  },
  {
    priority: 34, dataset: 'firestore_export', sourceId: '7896021315253', referenceLabel: 'Macarrão cozido',
    note: 'CORRIGIDO: a Etapa 4 original usou a versão crua/seca (único estado TACO genérico disponível). Investigação em produção encontrou "Macarrão cozido santa amália" (item de marca, `off`) — macarrão efetivamente cozido. Usado via export administrativo.',
  },
  { priority: 35, dataset: 'taco', sourceId: '533', referenceLabel: 'Cuscuz de milho' },
  {
    priority: 36, dataset: 'firestore_export', sourceId: '7891527062991', referenceLabel: 'Tilápia',
    note: 'CORRIGIDO: a Etapa 4 original substituiu por "salmão" (espécie diferente). Investigação em produção encontrou "Filé de Tilápia" (Copacol, `off`) — tilápia real, filé simples (não empanado/temperado). Usado via export administrativo. Preparo é cru/congelado — não existe uma versão "grelhada" cadastrada.',
  },
  {
    priority: 37, dataset: 'firestore_export', sourceId: '7896051169499', referenceLabel: 'Leite desnatado',
    note: 'CORRIGIDO: a Etapa 4 original usou "leite fermentado" (produto diferente). Investigação em produção encontrou "Leite Desnatado" (Itambé, `off`) — leite desnatado líquido real. Usado via export administrativo.',
  },
  {
    priority: 38, dataset: 'firestore_export', sourceId: '7896035990095', referenceLabel: 'Tapioca',
    note: 'CORRIGIDO: a Etapa 4 original usou "tapioca com manteiga" (adiciona gordura não pedida). Investigação em produção encontrou "Massa para Tapioca" (Amafil, `off`) — goma de tapioca simples, sem manteiga. Usado via export administrativo.',
  },
  {
    priority: 39, dataset: 'firestore_export', sourceId: '7804630540256', referenceLabel: 'Azeite de oliva',
    note: 'CORRIGIDO: a Etapa 4 original substituiu por "manteiga" (gordura diferente). Investigação em produção encontrou múltiplas marcas reais de azeite de oliva — usado "Azeite de Oliva Extra Virgem Orgânico" (Nova Olinda, `off`), composição limpa (900 kcal/100g, 100g gordura, 0 proteína/carboidrato, consistente com azeite puro). Usado via export administrativo.',
  },
  {
    priority: 40, dataset: 'firestore_export', sourceId: '0736532173645', referenceLabel: 'Pasta de amendoim integral',
    note: 'CORRIGIDO: a Etapa 4 original substituiu por "amendoim torrado" (produto diferente, não é pasta). Investigação em produção encontrou "Pasta de amendoim integral" (Amendo Lovers, `off`) — nome canônico idêntico ao pedido. Usado via export administrativo.',
  },
] as const;

interface StaticCommonFood {
  id: string;
  priority: number;
  source: FoodLogEntryBody['source'];
  name: string;
  aliases: string[];
  brand?: FoodLogEntryBody['brand'];
  barcode?: FoodLogEntryBody['barcode'];
  category: FoodLogEntryBody['category'];
  subCategory?: FoodLogEntryBody['subCategory'];
  nutritionPer100g: FoodLogEntryBody['nutritionPer100g'];
  status: FoodLogEntryBody['status'];
  searchPrefixes: string[];
  searchSourcePriority: FoodLogEntryBody['searchSourcePriority'];
  locale: string;
  catalogVersion: string;
  servings?: FoodLogEntryBody['servings'];
  defaultServingId?: FoodLogEntryBody['defaultServingId'];
}

function loadTacoSource(): { catalogVersion: string; records: TacoGenerationRecord[] } {
  const raw = JSON.parse(readFileSync(resolve(root, 'scripts/nutrition/sources/taco-4a-edicao-2011-curated.json'), 'utf8')) as {
    catalogVersion: string; records: TacoGenerationRecord[];
  };
  return raw;
}

/**
 * Valida estruturalmente um registro do export administrativo — campos
 * essenciais presentes e com o TIPO/forma que `FoodLogEntryBody` exige.
 * Não re-executa `normalizeFoodLogRecord` sobre ele (já é um documento
 * normalizado real, lido verbatim) — apenas confirma que não foi
 * corrompido/editado à mão antes de aceitá-lo.
 */
function validateAdminExportRecord(record: unknown): asserts record is FoodLogEntryBody {
  if (!record || typeof record !== 'object') throw new Error('INVALID_ADMIN_EXPORT_RECORD');
  const r = record as Record<string, unknown>;
  if (typeof r.id !== 'string' || !r.id.startsWith('flc_')) throw new Error(`INVALID_ADMIN_EXPORT_ID: ${String(r.id)}`);
  if (!r.source || typeof r.source !== 'object') throw new Error('INVALID_ADMIN_EXPORT_SOURCE');
  const source = r.source as Record<string, unknown>;
  if (!FOOD_LOG_SOURCE_TYPES.includes(source.type as never)) throw new Error(`INVALID_ADMIN_EXPORT_SOURCE_TYPE: ${String(source.type)}`);
  if (typeof source.sourceId !== 'string' || !source.sourceId) throw new Error('INVALID_ADMIN_EXPORT_SOURCE_ID');
  if (typeof r.name !== 'string' || !r.name.trim()) throw new Error('INVALID_ADMIN_EXPORT_NAME');
  if (!Array.isArray(r.aliases)) throw new Error('INVALID_ADMIN_EXPORT_ALIASES');
  if (!r.nutritionPer100g || typeof r.nutritionPer100g !== 'object') throw new Error('INVALID_ADMIN_EXPORT_NUTRITION');
  if (!FOOD_LOG_STATUSES.includes(r.status as never)) throw new Error(`INVALID_ADMIN_EXPORT_STATUS: ${String(r.status)}`);
  if (!Array.isArray(r.searchPrefixes)) throw new Error('INVALID_ADMIN_EXPORT_SEARCH_PREFIXES');
  if (r.searchSourcePriority !== 0 && r.searchSourcePriority !== 1) throw new Error('INVALID_ADMIN_EXPORT_SEARCH_SOURCE_PRIORITY');
  // Nenhuma edição manual: o `id` real precisa bater com o algoritmo real a partir de `source.type`/`source.sourceId`.
  const recomputed = foodLogId(source.type as never, source.sourceId);
  if (recomputed !== r.id) throw new Error(`ADMIN_EXPORT_ID_MISMATCH: stored=${String(r.id)} recomputed=${recomputed}`);
}

function loadAdminExportSource(): { exportedAtLocalDate: string; projectId: string; records: FoodLogEntryBody[] } {
  const raw = JSON.parse(readFileSync(resolve(root, 'scripts/nutrition/sources/foodlog-admin-export-2026-12-24.json'), 'utf8')) as {
    exportedAtLocalDate: string; projectId: string; records: unknown[];
  };
  raw.records.forEach(validateAdminExportRecord);
  return { exportedAtLocalDate: raw.exportedAtLocalDate, projectId: raw.projectId, records: raw.records as FoodLogEntryBody[] };
}

export function build(): { output: string; foods: StaticCommonFood[] } {
  const taco = loadTacoSource();
  const tacoBySourceId = new Map(taco.records.map((record) => [record.source.sourceId, record]));
  const adminExport = loadAdminExportSource();
  const adminBySourceId = new Map(adminExport.records.map((record) => [record.source.sourceId, record]));

  // Detecta referência inexistente — falha alto e explicitamente, nunca omite silenciosamente um item.
  const missing = CURATED_COMMON_FOODS.filter((entry) =>
    entry.dataset === 'taco' ? !tacoBySourceId.has(entry.sourceId) : !adminBySourceId.has(entry.sourceId));
  if (missing.length > 0) {
    throw new Error(`CURATED_SOURCE_ID_NOT_FOUND: ${missing.map((entry) => `${entry.dataset}:${entry.sourceId}`).join(', ')}`);
  }

  // Detecta (dataset, sourceId) duplicado na curadoria antes de normalizar.
  const seen = new Map<string, number>();
  for (const entry of CURATED_COMMON_FOODS) {
    const key = `${entry.dataset}:${entry.sourceId}`;
    seen.set(key, (seen.get(key) ?? 0) + 1);
  }
  const duplicated = [...seen.entries()].filter(([, count]) => count > 1);
  if (duplicated.length > 0) throw new Error(`DUPLICATE_CURATED_SOURCE_ID: ${duplicated.map(([key]) => key).join(', ')}`);

  // Detecta prioridade duplicada/fora de 1..N.
  const priorities = CURATED_COMMON_FOODS.map((entry) => entry.priority).sort((a, b) => a - b);
  const expectedPriorities = CURATED_COMMON_FOODS.map((_, index) => index + 1);
  if (JSON.stringify(priorities) !== JSON.stringify(expectedPriorities)) throw new Error('INVALID_PRIORITY_SEQUENCE');

  const tacoEntries = CURATED_COMMON_FOODS.filter((entry) => entry.dataset === 'taco');
  const importFile: FoodLogImportFile = {
    schemaVersion: 1,
    catalogVersion: FOOD_LOG_CATALOG_VERSION,
    // Reaproveita INTEGRALMENTE o pipeline real de normalização/validação de
    // `foodLogCatalog` para os itens TACO — mesmo código que rejeitaria um
    // registro malformado na importação real (schema, nutrição plausível, dedup por id).
    records: tacoEntries.map((entry) => toFoodLogRecord(tacoBySourceId.get(entry.sourceId)!)),
  };
  const { foods: normalizedTaco, rejected } = prepareFoodLogImport(importFile);
  if (rejected.length > 0) throw new Error(`REJECTED_RECORDS: ${JSON.stringify(rejected)}`);
  if (normalizedTaco.length !== tacoEntries.length) {
    throw new Error(`UNEXPECTED_FOOD_COUNT: expected ${tacoEntries.length} taco foods, got ${normalizedTaco.length}`);
  }
  const normalizedTacoById = new Map(normalizedTaco.map((food) => [food.id, food]));

  const foods: StaticCommonFood[] = CURATED_COMMON_FOODS.map((entry) => {
    const food = entry.dataset === 'taco'
      ? normalizedTacoById.get(foodLogId('taco', entry.sourceId))
      : adminBySourceId.get(entry.sourceId);
    if (!food) throw new Error(`NORMALIZED_FOOD_NOT_FOUND_FOR_SOURCE_ID: ${entry.dataset}:${entry.sourceId}`);
    if (food.status !== 'active') throw new Error(`INELIGIBLE_STATUS: ${food.id} (${food.status})`);
    return {
      id: food.id,
      priority: entry.priority,
      source: food.source,
      name: food.name,
      aliases: food.aliases,
      ...(food.brand ? { brand: food.brand } : {}),
      ...(food.barcode ? { barcode: food.barcode } : {}),
      category: food.category,
      ...(food.subCategory ? { subCategory: food.subCategory } : {}),
      nutritionPer100g: food.nutritionPer100g,
      status: food.status,
      searchPrefixes: food.searchPrefixes,
      searchSourcePriority: food.searchSourcePriority,
      locale: food.locale,
      catalogVersion: food.catalogVersion,
      ...(food.servings && food.servings.length > 0 ? { servings: food.servings, defaultServingId: food.defaultServingId } : {}),
    };
  }).sort((a, b) => a.priority - b.priority);

  const idSet = new Set(foods.map((food) => food.id));
  if (idSet.size !== foods.length) throw new Error('DUPLICATE_COMPUTED_FOOD_ID');

  const output = `${JSON.stringify({ schemaVersion: 1, version: COMMON_CATALOG_VERSION, generatedFrom: {
    taco: FOOD_LOG_CATALOG_VERSION, firestoreExport: adminExport.exportedAtLocalDate,
  }, foods }, null, 0)}\n`;
  return { output, foods };
}

function main(): void {
  const { output, foods } = build();
  const target = resolve(root, 'src/nutrition/catalog/commonFoodLogCatalog.json');
  if (process.argv.includes('--check')) {
    const current = readFileSync(target, 'utf8');
    if (current !== output) throw new Error('STALE_COMMON_FOOD_LOG_CATALOG');
    console.log(`Common food-log catalog: up to date (${foods.length} foods, ${Buffer.byteLength(output)} bytes).`);
    return;
  }
  writeFileSync(target, output);
  console.log(`Common food-log catalog: ${foods.length} foods, ${Buffer.byteLength(output)} bytes written to ${target}.`);
}

if (require.main === module) main();
