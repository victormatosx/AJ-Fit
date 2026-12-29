/**
 * Integridade do pipeline de geração do catálogo estático de alimentos
 * comuns (Etapa 4, revisão de curadoria). Importa o SCRIPT real
 * (`scripts/nutrition/buildCommonFoodLogCatalog.ts`) — nunca duplica sua
 * lógica aqui — e confirma que o artefato já commitado
 * (`commonFoodLogCatalog.json`) é exatamente reproduzível a partir das
 * DUAS fontes canônicas locais: a TACO real (`taco-4a-edicao-2011-
 * curated.json`) e o export administrativo versionado
 * (`foodlog-admin-export-2026-12-24.json`, documentos reais lidos uma vez
 * de produção para os alimentos que a investigação confirmou não
 * existirem como item genérico TACO/TBCA).
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { foodLogId, normalizeFoodLogRecord } from '../../foodLog/normalize';
import { build, CURATED_COMMON_FOODS } from '../../../../scripts/nutrition/buildCommonFoodLogCatalog';

const ROOT = resolve(__dirname, '../../../..');
const ARTIFACT_PATH = resolve(ROOT, 'src/nutrition/catalog/commonFoodLogCatalog.json');
const SCRIPT_PATH = resolve(ROOT, 'scripts/nutrition/buildCommonFoodLogCatalog.ts');

interface TacoRecord { source: { type: string; sourceId: string; sourceName: string }; name: string; category: string; nutritionPer100g: Record<string, number | null> }
interface AdminExportRecord { id: string; source: { type: string; sourceId: string }; name: string; aliases: string[]; nutritionPer100g: Record<string, number | null>; status: string; searchSourcePriority: number }

function loadTacoSourceRecords(): Map<string, TacoRecord> {
  const raw = JSON.parse(readFileSync(resolve(ROOT, 'scripts/nutrition/sources/taco-4a-edicao-2011-curated.json'), 'utf8')) as { records: TacoRecord[] };
  return new Map(raw.records.map((record) => [record.source.sourceId, record]));
}

function loadAdminExportRecords(): Map<string, AdminExportRecord> {
  const raw = JSON.parse(readFileSync(resolve(ROOT, 'scripts/nutrition/sources/foodlog-admin-export-2026-12-24.json'), 'utf8')) as { records: AdminExportRecord[] };
  return new Map(raw.records.map((record) => [record.source.sourceId, record]));
}

describe('buildCommonFoodLogCatalog — curadoria e contagem', () => {
  it('cura exatamente 40 alimentos elegíveis', () => {
    expect(CURATED_COMMON_FOODS).toHaveLength(40);
  });

  it('nenhum (dataset, sourceId) duplicado na curadoria', () => {
    const keys = CURATED_COMMON_FOODS.map((entry) => `${entry.dataset}:${entry.sourceId}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('prioridades formam uma sequência 1..40 única, sem lacunas', () => {
    const priorities = CURATED_COMMON_FOODS.map((entry) => entry.priority).sort((a, b) => a - b);
    expect(priorities).toEqual(Array.from({ length: 40 }, (_, index) => index + 1));
  });

  it('todo item marcado como corrigido nesta revisão referencia um dataset válido e tem nota documentando o motivo', () => {
    const corrected = CURATED_COMMON_FOODS.filter((entry) => entry.note?.startsWith('CORRIGIDO'));
    // 8 dos 9 itens corrigidos migraram para o export administrativo (não existiam
    // genericamente); o patinho permaneceu em TACO (o alimento real já existia lá,
    // só a qualificação "grelhado" não — não é uma migração de fonte).
    expect(corrected.length).toBe(9);
    expect(corrected.filter((entry) => entry.dataset === 'firestore_export')).toHaveLength(8);
    expect(corrected.filter((entry) => entry.dataset === 'taco')).toHaveLength(1);
    for (const entry of corrected) expect(entry.note!.length).toBeGreaterThan(20);
  });
});

describe('buildCommonFoodLogCatalog — fidelidade às duas fontes canônicas', () => {
  const taco = loadTacoSourceRecords();
  const adminExport = loadAdminExportRecords();
  const { foods } = build();

  it('toda entrada referencia um sourceId real existente na fonte correspondente (TACO ou export administrativo)', () => {
    for (const entry of CURATED_COMMON_FOODS) {
      const exists = entry.dataset === 'taco' ? taco.has(entry.sourceId) : adminExport.has(entry.sourceId);
      expect(exists).toBe(true);
    }
  });

  it('itens TACO: o id canônico é EXATAMENTE o que normalizeFoodLogRecord (pipeline real) produziria — nenhum id inventado', () => {
    for (const entry of CURATED_COMMON_FOODS.filter((e) => e.dataset === 'taco')) {
      const source = taco.get(entry.sourceId)!;
      const normalized = normalizeFoodLogRecord({
        source: source.source, name: source.name, category: source.category,
        nutritionPer100g: source.nutritionPer100g as never, locale: 'pt-BR', status: 'active',
        provenance: { license: 'public_domain', attributionRequired: false, attributionText: 'x' },
      }, 'food-log-taco-4a-edicao-2011-v1');
      const generated = foods.find((food) => food.priority === entry.priority)!;
      expect(generated.id).toBe(normalized.id);
      expect(generated.id.startsWith('flc_taco_')).toBe(true);
    }
  });

  it('itens do export administrativo: o id armazenado bate com foodLogId(source.type, source.sourceId) — nunca copiado às cegas', () => {
    for (const entry of CURATED_COMMON_FOODS.filter((e) => e.dataset === 'firestore_export')) {
      const source = adminExport.get(entry.sourceId)!;
      const recomputed = foodLogId(source.source.type as never, source.source.sourceId);
      expect(recomputed).toBe(source.id);
      const generated = foods.find((food) => food.priority === entry.priority)!;
      expect(generated.id).toBe(source.id);
      expect(generated.id.startsWith('flc_off_')).toBe(true);
    }
  });

  it('itens TACO preservam exatamente nome, categoria, aliases, nutrição, locale, searchPrefixes e searchSourcePriority 0 da fonte canônica', () => {
    for (const entry of CURATED_COMMON_FOODS.filter((e) => e.dataset === 'taco')) {
      const source = taco.get(entry.sourceId)!;
      const normalized = normalizeFoodLogRecord({
        source: source.source, name: source.name, category: source.category,
        nutritionPer100g: source.nutritionPer100g as never, locale: 'pt-BR', status: 'active',
        provenance: { license: 'public_domain', attributionRequired: false, attributionText: 'x' },
      }, 'food-log-taco-4a-edicao-2011-v1');
      const generated = foods.find((food) => food.priority === entry.priority)!;
      expect(generated.name).toBe(normalized.name);
      expect(generated.category).toBe(normalized.category);
      expect(generated.aliases).toEqual(normalized.aliases);
      expect(generated.nutritionPer100g).toEqual(normalized.nutritionPer100g);
      expect(generated.locale).toBe(normalized.locale);
      expect(generated.searchPrefixes).toEqual(normalized.searchPrefixes);
      expect(generated.searchSourcePriority).toBe(0);
      expect(generated.source.type).toBe('taco');
      expect(generated.source.sourceId).toBe(entry.sourceId);
    }
  });

  it('itens do export administrativo preservam exatamente nome, nutrição por 100g e aliases do documento real lido de produção — nenhum valor editado manualmente', () => {
    for (const entry of CURATED_COMMON_FOODS.filter((e) => e.dataset === 'firestore_export')) {
      const source = adminExport.get(entry.sourceId)!;
      const generated = foods.find((food) => food.priority === entry.priority)!;
      expect(generated.name).toBe(source.name);
      expect(generated.nutritionPer100g).toEqual(source.nutritionPer100g);
      expect(generated.aliases).toEqual(source.aliases);
      expect(generated.source.type).toBe('off');
      expect(generated.searchSourcePriority).toBe(1);
    }
  });

  it('todo alimento gerado é elegível: status active em ambas as fontes', () => {
    for (const food of foods) expect(food.status).toBe('active');
  });

  it('searchSourcePriority é consistente com o dataset de origem de cada item (0 para taco, 1 para off)', () => {
    for (const entry of CURATED_COMMON_FOODS) {
      const generated = foods.find((food) => food.priority === entry.priority)!;
      expect(generated.searchSourcePriority).toBe(entry.dataset === 'taco' ? 0 : 1);
    }
  });

  it('nenhum id computado duplicado, nenhum nome duplicado (sem duplicidade semântica indevida)', () => {
    expect(new Set(foods.map((food) => food.id)).size).toBe(foods.length);
    expect(new Set(foods.map((food) => food.name)).size).toBe(foods.length);
  });

  it('a origem de cada alimento é taco ou off — nunca tbca (sem dados reais no repositório), fatsecret ou manual', () => {
    for (const food of foods) expect(['taco', 'off']).toContain(food.source.type);
  });

  it('exatamente 32 alimentos TACO e 8 de marca (export administrativo), refletindo a curadoria corrigida', () => {
    const tacoCount = foods.filter((food) => food.source.type === 'taco').length;
    const offCount = foods.filter((food) => food.source.type === 'off').length;
    expect(tacoCount).toBe(32);
    expect(offCount).toBe(8);
  });
});

describe('buildCommonFoodLogCatalog — export administrativo (integridade do mecanismo de exportação)', () => {
  it('todo registro do export administrativo tem seu id validado contra foodLogId(source.type, source.sourceId) — recusa silenciosa de edição manual', () => {
    const adminExport = loadAdminExportRecords();
    for (const [, record] of adminExport) {
      expect(foodLogId(record.source.type as never, record.source.sourceId)).toBe(record.id);
    }
  });

  it('o export administrativo é datado e documenta o método de leitura (metadados de proveniência, não apenas os dados)', () => {
    const raw = JSON.parse(readFileSync(resolve(ROOT, 'scripts/nutrition/sources/foodlog-admin-export-2026-12-24.json'), 'utf8')) as {
      exportedAtLocalDate: string; projectId: string; method: string;
    };
    expect(raw.exportedAtLocalDate).toBe('2026-12-24');
    expect(raw.projectId).toBe('ajfit-2f321');
    expect(typeof raw.method).toBe('string');
    expect(raw.method.length).toBeGreaterThan(0);
  });
});

describe('buildCommonFoodLogCatalog — artefato commitado', () => {
  const { output, foods } = build();

  it('é reprodutível: duas execuções do pipeline produzem byte-a-byte o mesmo resultado', () => {
    const second = build();
    expect(second.output).toBe(output);
  });

  it('o artefato já commitado está atualizado em relação às fontes (equivalente ao --check)', () => {
    const committed = readFileSync(ARTIFACT_PATH, 'utf8');
    expect(committed).toBe(output);
  });

  it('o artefato tem exatamente 40 alimentos, schemaVersion 1 e está ordenado por prioridade', () => {
    expect(foods).toHaveLength(40);
    const priorities = foods.map((food) => food.priority);
    expect(priorities).toEqual([...priorities].sort((a, b) => a - b));
    expect(priorities).toEqual(Array.from({ length: 40 }, (_, index) => index + 1));
  });

  it('não depende de nenhum módulo/import do Firebase em runtime', () => {
    const artifactSource = readFileSync(ARTIFACT_PATH, 'utf8');
    expect(artifactSource).not.toMatch(/firebase/i);
    const moduleSource = readFileSync(resolve(ROOT, 'src/nutrition/catalog/commonFoodLogCatalog.ts'), 'utf8');
    expect(moduleSource).not.toMatch(/firebase/i);
  });

  it('o mecanismo --check detecta divergência real entre o artefato e as fontes', () => {
    const backup = readFileSync(ARTIFACT_PATH, 'utf8');
    try {
      writeFileSync(ARTIFACT_PATH, backup.replace('"kcal":128', '"kcal":999'));
      expect(() => execFileSync('npx', ['tsx', SCRIPT_PATH, '--check'], { cwd: ROOT, stdio: 'pipe' }))
        .toThrow();
    } finally {
      writeFileSync(ARTIFACT_PATH, backup);
    }
  }, 20_000);

  it('--check passa limpo contra o artefato real, não corrompido', () => {
    expect(() => execFileSync('npx', ['tsx', SCRIPT_PATH, '--check'], { cwd: ROOT, stdio: 'pipe' })).not.toThrow();
  }, 20_000);
});
