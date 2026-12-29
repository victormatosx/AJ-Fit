import { describe, expect, it } from 'vitest';
import { buildPersonalizedFoodLogSuggestions, INITIAL_SUGGESTIONS_LIMIT } from '../personalizedSuggestions';
import { getCommonFoodLogCatalog, getTopCommonFoodLogFoods } from '../../catalog/commonFoodLogCatalog';
import type { FoodFrecencyRanking } from '../foodUsageIndex';
import type { FoodLogSuggestion } from '../recent';

function ranked(foodId: string, score: number, overrides: Partial<FoodFrecencyRanking> = {}): FoodFrecencyRanking {
  return { foodId, score, lastUsedLocalDate: '2026-01-01', usageCount: 1, ...overrides };
}

const TOP_COMMON = getCommonFoodLogCatalog()[0]; // priority 1 — "Arroz, tipo 1, cozido"
const SECOND_COMMON = getCommonFoodLogCatalog()[1]; // priority 2 — "Frango, peito, sem pele, grelhado"

describe('buildPersonalizedFoodLogSuggestions — Etapa 5 §3 (Zero-Query Suggestions)', () => {
  it('usuário sem histórico: a lista é exatamente o catálogo estático, na ordem editorial — disponível sem nenhum dado de frecency', () => {
    const result = buildPersonalizedFoodLogSuggestions({ usageFrecencyRanking: [], knownMetadata: [] });
    const expected = getTopCommonFoodLogFoods(INITIAL_SUGGESTIONS_LIMIT).map((entry) => entry.id);
    expect(result.map((item) => item.foodId)).toEqual(expected);
  });

  it('usuário com histórico: um alimento usado anteriormente (resolvido via metadados locais) vem ANTES de alimentos comuns sem histórico pessoal', () => {
    const usedButNotCommon: FoodLogSuggestion = { foodId: 'flc_custom_history_1', name: 'Vitamina de banana caseira', nutritionPer100g: { kcal: 90, proteinG: 1, carbsG: 20, fatG: 0.3, fiberG: 1 } };
    const result = buildPersonalizedFoodLogSuggestions({
      usageFrecencyRanking: [ranked(usedButNotCommon.foodId, 3.2)],
      knownMetadata: [usedButNotCommon],
    });
    expect(result[0].foodId).toBe(usedButNotCommon.foodId);
    expect(result.slice(1).map((item) => item.foodId)).toContain(TOP_COMMON.id);
  });

  it('resolve o nome/nutrição de um foodId ranqueado via o catálogo estático quando ele coincide com um dos 40 comuns (mesmo sem metadados do diário)', () => {
    const result = buildPersonalizedFoodLogSuggestions({ usageFrecencyRanking: [ranked(SECOND_COMMON.id, 1.5)], knownMetadata: [] });
    expect(result[0]).toEqual({ foodId: SECOND_COMMON.id, name: SECOND_COMMON.name, nutritionPer100g: SECOND_COMMON.nutritionPer100g });
  });

  it('um foodId ranqueado sem metadados locais confiáveis (nem diário, nem catálogo comum) NUNCA é inventado — simplesmente não aparece', () => {
    const result = buildPersonalizedFoodLogSuggestions({ usageFrecencyRanking: [ranked('flc_off_unresolvable_12345', 10)], knownMetadata: [] });
    expect(result.some((item) => item.foodId === 'flc_off_unresolvable_12345')).toBe(false);
  });

  it('pouco histórico: complementa a lista com o catálogo comum até o limite, sem repetir o que já apareceu via histórico', () => {
    const result = buildPersonalizedFoodLogSuggestions({ usageFrecencyRanking: [ranked(TOP_COMMON.id, 1)], knownMetadata: [] });
    expect(result.filter((item) => item.foodId === TOP_COMMON.id)).toHaveLength(1); // nunca duplicado
    expect(result).toHaveLength(INITIAL_SUGGESTIONS_LIMIT); // completado pelo catálogo comum
  });

  it('nunca repete o mesmo alimento (presente tanto no histórico quanto no catálogo comum) mais de uma vez', () => {
    const result = buildPersonalizedFoodLogSuggestions({
      usageFrecencyRanking: [ranked(TOP_COMMON.id, 5), ranked(SECOND_COMMON.id, 3)], knownMetadata: [],
    });
    const ids = result.map((item) => item.foodId);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('respeita o limite configurado (constante centralizada), nunca retornando mais que o pedido', () => {
    const result = buildPersonalizedFoodLogSuggestions({ usageFrecencyRanking: [], knownMetadata: [], limit: 5 });
    expect(result).toHaveLength(5);
  });

  it('é determinístico: a mesma entrada produz exatamente a mesma saída, em qualquer ordem de chamada', () => {
    const input = { usageFrecencyRanking: [ranked(TOP_COMMON.id, 2), ranked(SECOND_COMMON.id, 1)], knownMetadata: [] };
    const first = buildPersonalizedFoodLogSuggestions(input);
    const second = buildPersonalizedFoodLogSuggestions(input);
    expect(second).toEqual(first);
  });

  it('entradas inválidas de limite (zero/negativo/não inteiro) retornam lista vazia em vez de lançar', () => {
    expect(buildPersonalizedFoodLogSuggestions({ usageFrecencyRanking: [], knownMetadata: [], limit: 0 })).toEqual([]);
    expect(buildPersonalizedFoodLogSuggestions({ usageFrecencyRanking: [], knownMetadata: [], limit: -5 })).toEqual([]);
    expect(buildPersonalizedFoodLogSuggestions({ usageFrecencyRanking: [], knownMetadata: [], limit: Number.NaN })).toEqual([]);
  });

  it('a ordem do histórico pessoal reflete a ordem de frecency (score desc) já computada por rankFoodsByFrecency, preservada aqui', () => {
    const a: FoodLogSuggestion = { foodId: 'flc_a', name: 'A', nutritionPer100g: { kcal: 1, proteinG: 1, carbsG: 1, fatG: 1, fiberG: 0 } };
    const b: FoodLogSuggestion = { foodId: 'flc_b', name: 'B', nutritionPer100g: { kcal: 1, proteinG: 1, carbsG: 1, fatG: 1, fiberG: 0 } };
    const result = buildPersonalizedFoodLogSuggestions({ usageFrecencyRanking: [ranked('flc_b', 5), ranked('flc_a', 1)], knownMetadata: [a, b] });
    expect(result.map((item) => item.foodId).slice(0, 2)).toEqual(['flc_b', 'flc_a']);
  });
});
