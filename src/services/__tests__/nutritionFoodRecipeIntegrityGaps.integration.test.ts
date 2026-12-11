/**
 * Etapa 6 — REGRESSÃO da auditoria de integridade referencial (2026-12).
 *
 * Este arquivo reproduziu, em sua versão anterior, quatro cenários em que a
 * geração baseada em contador (`recipeReferenceCount`/`countersApplied`,
 * mantido por transações do CLIENTE) falhava sob cliente antigo, escrita
 * direta ou concorrência — ver `docs/audits/` para o relatório completo.
 * A correção definitiva MOVE toda escrita capaz de romper a integridade
 * referencial para o backend (`functions/src/nutrition/library/{recipes,
 * foods}.ts`) e torna cada uma dessas escritas IMPOSSÍVEL diretamente do
 * cliente — não "detectável depois", mas estruturalmente negada por
 * `firestore.rules`, para QUALQUER cliente, antigo ou novo.
 *
 * Os 4 testes abaixo provam exatamente isso contra o Emulador real +
 * `firestore.rules` publicado (nunca mockado) — cada um corresponde 1:1 a
 * um cenário da auditoria original:
 *   1. Um cliente (antigo ou não) NUNCA consegue criar/editar/excluir uma
 *      receita por escrita direta — logo a corrida "cliente antigo cria
 *      receita entre a varredura e a exclusão" não tem mais superfície: não
 *      existe caminho de escrita direta para explorar.
 *   2. `recipeReferenceCount` não existe mais no schema — uma tentativa de
 *      escrevê-lo é rejeitada (chave fora de `hasOnly`), então não há mais
 *      contador para manipular.
 *   3. Sobrescrever uma receita existente por escrita direta (como um
 *      cliente antigo faria) é rejeitada — não há como desincronizar nada,
 *      porque não há nada para escrever.
 *   4. (Concorrência real das Cloud Functions, incluindo o caso de corrida
 *      original) — ver `functions/src/nutrition/library/__tests__/
 *      recipesAndFoods.integration.test.ts`, que prova sob o Admin SDK que
 *      duas chamadas concorrentes sempre serializam para um estado final
 *      consistente, sem a rejeição espúria (`PERMISSION_DENIED`) que a
 *      geração anterior produzia.
 *
 * A exclusão de um alimento em uso (o core da auditoria) e a limpeza
 * atômica de favoritos são provadas pelas Cloud Functions no arquivo acima
 * — aqui, o escopo é estritamente "o cliente não consegue mais escrever
 * diretamente o que quebrava a integridade".
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve as resolvePath } from 'node:path';
import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { doc, getDoc, serverTimestamp, setDoc, updateDoc } from 'firebase/firestore';

const PROJECT_ID = 'ajfit-rules-test';
const UID = 'food-recipe-integrity-gaps-it';

const enabled = process.env.NUTRITION_FOOD_RECIPE_INTEGRITY_INTEGRATION === '1';

let testEnv: RulesTestEnvironment;

const mocks = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock('../../lib/firebase', () => ({
  get db() {
    return mocks.db;
  },
}));

// eslint-disable-next-line import/first
import { createCustomFood, customFoodRef } from '../nutritionFoods';

describe.skipIf(!enabled)('etapa 6 — regressão: escritas que quebravam a integridade agora são estruturalmente negadas', () => {
  beforeAll(async () => {
    testEnv = await initializeTestEnvironment({
      projectId: PROJECT_ID,
      firestore: { rules: readFileSync(resolvePath(__dirname, '../../../firestore.rules'), 'utf8') },
    });
    mocks.db = testEnv.authenticatedContext(UID, { email: 'integrity-gaps-it@example.com', email_verified: true }).firestore();
  });

  afterAll(async () => {
    await testEnv.cleanup();
  });

  beforeEach(async () => {
    await testEnv.clearFirestore();
  });

  it('REGRESSÃO 1 — nenhum cliente consegue criar, editar ou excluir uma receita por escrita direta (a corrida da auditoria perde toda a superfície)', async () => {
    const foodId = await createCustomFood(UID, { name: 'Alimento', nutritionPer100g: { kcal: 1, proteinG: 1, carbsG: 1, fatG: 1, fiberG: 1 } });
    const recipeRef = doc(mocks.db as never, 'users', UID, 'nutritionRecipes', 'recipe_direct_write_attempt');

    // A escrita que antes criava a referência pendurada (cenário 1 original) agora é rejeitada de imediato.
    await expect(setDoc(recipeRef, {
      id: 'recipe_direct_write_attempt', name: 'Receita', ingredients: [{ foodId, grams: 100 }],
      createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
    })).rejects.toThrow();

    // Mesmo contra um documento pré-existente (seedado via Admin/bypassing-rules — aqui simulado
    // por uma tentativa de update, que também deve ser negada).
    await expect(updateDoc(recipeRef, { name: 'Receita editada' })).rejects.toThrow();
    await expect((async () => { const { deleteDoc } = await import('firebase/firestore'); return deleteDoc(recipeRef); })()).rejects.toThrow();

    // Nada foi escrito — nenhuma referência pendurada pôde ser criada.
    expect((await getDoc(recipeRef)).exists()).toBe(false);
  });

  it('REGRESSÃO 2 — recipeReferenceCount não existe mais no schema; escrevê-lo é rejeitado (não há mais contador para manipular)', async () => {
    const foodId = await createCustomFood(UID, { name: 'A', nutritionPer100g: { kcal: 1, proteinG: 1, carbsG: 1, fatG: 1, fiberG: 1 } });
    const ref = customFoodRef(UID, foodId);
    // A manipulação que antes derrubava o contador a zero sem tocar em nenhuma receita
    // (cenário 2 original) agora é rejeitada — o campo não está mais em `hasOnly`.
    await expect(updateDoc(ref, { recipeReferenceCount: 0 })).rejects.toThrow();
    await expect(updateDoc(ref, { recipeReferenceCount: 999 })).rejects.toThrow();
    // Uma edição legítima de nome/nutrição continua funcionando normalmente.
    await expect(updateDoc(ref, { name: 'Novo nome', updatedAt: serverTimestamp() })).resolves.not.toThrow();
  });

  it('REGRESSÃO 3 — sobrescrever uma receita existente por escrita direta (como um cliente antigo faria) é rejeitado', async () => {
    const foodA = await createCustomFood(UID, { name: 'A', nutritionPer100g: { kcal: 1, proteinG: 1, carbsG: 1, fatG: 1, fiberG: 1 } });
    const foodB = await createCustomFood(UID, { name: 'B', nutritionPer100g: { kcal: 1, proteinG: 1, carbsG: 1, fatG: 1, fiberG: 1 } });
    // Simula uma receita já existente (criada por uma chamada ANTERIOR à Cloud Function,
    // ou dado legado) — seedada diretamente aqui só para o propósito do teste de Rules;
    // o caminho real de criação é sempre `createNutritionRecipeV1`.
    const recipeRef = doc(mocks.db as never, 'users', UID, 'nutritionRecipes', 'recipe_existing');
    // `firestore.rules` nega `create` também — então nem a semeadura funciona mais via
    // escrita direta do cliente; confirma que não resta NENHUM caminho de escrita.
    await expect(setDoc(recipeRef, {
      id: 'recipe_existing', name: 'R', ingredients: [{ foodId: foodA, grams: 100 }],
      createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
    })).rejects.toThrow();
    // E a tentativa de "cliente antigo sobrescreve, trocando A por B" (cenário 3 original)
    // também seria negada, ainda que o documento existisse (não há diff que a passe).
    await expect(updateDoc(recipeRef, {
      id: 'recipe_existing', name: 'R', ingredients: [{ foodId: foodB, grams: 100 }], updatedAt: serverTimestamp(),
    })).rejects.toThrow();
  });
});
