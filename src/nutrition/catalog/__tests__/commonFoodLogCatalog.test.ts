import { describe, expect, it } from 'vitest';
import {
  COMMON_FOOD_LOG_CATALOG_GENERATED_FROM,
  COMMON_FOOD_LOG_CATALOG_SCHEMA_VERSION,
  COMMON_FOOD_LOG_CATALOG_VERSION,
  getCommonFoodLogCatalog,
  getCommonFoodLogFoodById,
  getCommonFoodLogPriority,
  getTopCommonFoodLogFoods,
  isCommonFoodLogFood,
} from '../commonFoodLogCatalog';

describe('commonFoodLogCatalog — API local, síncrona, sem Firebase', () => {
  it('expõe metadados de versão do snapshot', () => {
    expect(COMMON_FOOD_LOG_CATALOG_SCHEMA_VERSION).toBe(1);
    expect(typeof COMMON_FOOD_LOG_CATALOG_VERSION).toBe('string');
    expect(typeof COMMON_FOOD_LOG_CATALOG_GENERATED_FROM.taco).toBe('string');
    expect(typeof COMMON_FOOD_LOG_CATALOG_GENERATED_FROM.firestoreExport).toBe('string');
  });

  it('getCommonFoodLogCatalog retorna a lista completa, ordenada por prioridade, de forma síncrona', () => {
    const result = getCommonFoodLogCatalog();
    expect(result).not.toBeInstanceOf(Promise);
    expect(result).toHaveLength(40);
    const priorities = result.map((food) => food.priority);
    expect(priorities).toEqual([...priorities].sort((a, b) => a - b));
    expect(priorities[0]).toBe(1);
  });

  it('a lista retornada é imutável — tentar mutar lança ou é ignorado, nunca corrompe o estado compartilhado', () => {
    const result = getCommonFoodLogCatalog();
    expect(() => { (result as unknown as unknown[]).push({}); }).toThrow();
    expect(() => { (result[0] as { priority: number }).priority = 999; }).toThrow();
    // Uma segunda chamada continua vendo os dados originais, intactos.
    expect(getCommonFoodLogCatalog()[0].priority).toBe(1);
  });

  it('getTopCommonFoodLogFoods respeita o limite pedido', () => {
    expect(getTopCommonFoodLogFoods(5)).toHaveLength(5);
    expect(getTopCommonFoodLogFoods(1)[0].priority).toBe(1);
    expect(getTopCommonFoodLogFoods(5).map((food) => food.priority)).toEqual([1, 2, 3, 4, 5]);
  });

  it('getTopCommonFoodLogFoods nunca excede o tamanho real da lista', () => {
    expect(getTopCommonFoodLogFoods(1000)).toHaveLength(40);
  });

  it('getTopCommonFoodLogFoods trata entradas inválidas/negativas como zero resultados', () => {
    expect(getTopCommonFoodLogFoods(0)).toEqual([]);
    expect(getTopCommonFoodLogFoods(-5)).toEqual([]);
    expect(getTopCommonFoodLogFoods(Number.NaN)).toEqual([]);
  });

  it('getCommonFoodLogFoodById encontra um alimento conhecido pelo id canônico', () => {
    const first = getCommonFoodLogCatalog()[0];
    const found = getCommonFoodLogFoodById(first.id);
    expect(found).not.toBeNull();
    expect(found?.id).toBe(first.id);
    expect(found?.priority).toBe(first.priority);
  });

  it('getCommonFoodLogFoodById retorna null para um id desconhecido/inexistente', () => {
    expect(getCommonFoodLogFoodById('flc_taco_nao_existe_000')).toBeNull();
    expect(getCommonFoodLogFoodById('')).toBeNull();
  });

  it('getCommonFoodLogPriority retorna a prioridade de um alimento conhecido e null para um desconhecido', () => {
    const first = getCommonFoodLogCatalog()[0];
    expect(getCommonFoodLogPriority(first.id)).toBe(first.priority);
    expect(getCommonFoodLogPriority('flc_taco_nao_existe_000')).toBeNull();
  });

  it('isCommonFoodLogFood identifica pertencimento sem busca textual', () => {
    const first = getCommonFoodLogCatalog()[0];
    expect(isCommonFoodLogFood(first.id)).toBe(true);
    expect(isCommonFoodLogFood('flc_taco_nao_existe_000')).toBe(false);
    expect(isCommonFoodLogFood('nf_taco_1_572391fd67dc9877')).toBe(false); // namespace nf_ nunca é confundido com flc_
  });

  it('todos os 40 ids são únicos e usam o namespace flc_ (catálogo de registro, nunca nf_)', () => {
    const ids = getCommonFoodLogCatalog().map((food) => food.id);
    expect(new Set(ids).size).toBe(40);
    for (const id of ids) expect(id.startsWith('flc_')).toBe(true);
  });

  it('cada alimento é compatível com o schema de FoodLogEntry (campos essenciais presentes e tipados corretamente)', () => {
    for (const food of getCommonFoodLogCatalog()) {
      expect(typeof food.id).toBe('string');
      expect(['taco', 'off']).toContain(food.source.type);
      expect(typeof food.name).toBe('string');
      expect(Array.isArray(food.aliases)).toBe(true);
      expect(typeof food.category).toBe('string');
      expect(typeof food.nutritionPer100g.kcal).toBe('number');
      expect(food.status).toBe('active');
      expect(Array.isArray(food.searchPrefixes)).toBe(true);
      expect([0, 1]).toContain(food.searchSourcePriority);
      expect(typeof food.locale).toBe('string');
      expect(typeof food.catalogVersion).toBe('string');
      expect(typeof food.priority).toBe('number');
    }
  });

  it('itens de marca (origem off) preservam o campo brand quando a fonte real o fornece — nunca um nome inventado', () => {
    const branded = getCommonFoodLogCatalog().filter((food) => food.source.type === 'off');
    expect(branded.length).toBeGreaterThan(0);
    const withBrand = branded.filter((food) => food.brand != null);
    // A maioria dos itens off desta curadoria tem marca real conhecida — mas
    // "Batata Cozida" e "Macarrão cozido santa amália" (produção) não têm o
    // campo `brand` separado (no segundo caso, a marca está só no texto do
    // nome) — preservado verbatim, nunca inventado aqui.
    expect(withBrand.length).toBe(6);
    expect(branded.length - withBrand.length).toBe(2);
    for (const food of withBrand) expect(typeof food.brand?.name).toBe('string');
  });
});
