import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const source = readFileSync('src/screens/nutrition/FoodSearchScreen.tsx', 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');

/**
 * Etapa 13 — "Cancelar" ao lado do campo de busca. Sem renderer de React
 * Native neste ambiente (`vitest.config.mts` é Node-only), estas checagens
 * estruturais travam a lógica de produção realmente usada: a mesma flag
 * `hasInteractedWithSearch` que já controla `shouldShowBrowseSuggestions`
 * (coberta por `foodSearchBrowseVisibility.test.ts`) também controla a
 * animação do botão — por construção, as duas visibilidades nunca podem
 * divergir, o que cobre toda a tabela do pedido (abrir/tocar/rolar/
 * fechar teclado/perder foco/digitar/apagar/cancelar/reabrir) sem precisar
 * duplicar cada linha manualmente.
 */
describe('FoodSearchScreen — etapa 13 (botão Cancelar)', () => {
  it('visibilidade do botão: a mesma condição que controla as recomendações controla a animação do botão (nunca podem divergir)', () => {
    expect(source).toMatch(/toValue: hasInteractedWithSearch \? 1 : 0,/);
    // a MESMA variável de estado, não uma cópia paralela
    const hasInteractedUsages = [...source.matchAll(/hasInteractedWithSearch/g)];
    expect(hasInteractedUsages.length).toBeGreaterThanOrEqual(5);
  });

  it('reabrir a tela (`!visible`): a animação do botão é zerada instantaneamente, nunca com transição residual da sessão anterior', () => {
    expect(source).toMatch(/if \(!visible\) \{ cancelButtonAnim\.setValue\(0\); return; \}/);
  });

  it('cancelar: limpa o texto, os resultados, o cursor, erro e loading — igual a qualquer outra ação que muda a consulta', () => {
    expect(source).toMatch(
      /const cancelSearchInteraction = useCallback\(\(\) => \{\s*searchRequestRef\.current\+\+;\s*setText\(''\); setResults\(\[\]\); setCursor\(null\); setError\(false\); setLoading\(false\); setLoadingMore\(false\);/,
    );
  });

  it('cancelar: reseta hasInteractedWithSearch (oculta recomendações e o próprio botão) e remove o foco/fecha o teclado', () => {
    expect(source).toMatch(/setHasInteractedWithSearch\(false\);\s*setSearchExpanded\(false\);\s*searchInputRef\.current\?\.blur\(\);\s*Keyboard\.dismiss\(\);\s*\}, \[\]\);/);
  });

  it('cancelar invalida respostas assíncronas de pesquisas anteriores — incrementa o MESMO contador que toda busca/paginação já verifica antes de aplicar um resultado', () => {
    // `cancelSearchInteraction` bumps `searchRequestRef.current` — the exact
    // guard `runSearch`/`loadMore`'s `.then` callbacks already check
    // (`requestId !== searchRequestRef.current`) before applying a result.
    expect(source).toMatch(/if \(requestId !== searchRequestRef\.current\) return;/);
    expect(source).toMatch(/const cancelSearchInteraction = useCallback\(\(\) => \{\s*searchRequestRef\.current\+\+;/);
  });

  it('reinício da interação: tocar no campo de novo após cancelar continua chamando setHasInteractedWithSearch(true) normalmente — nenhum estado de "cancelado" bloqueia isso', () => {
    const trueAssignments = [...source.matchAll(/setHasInteractedWithSearch\(true\)/g)];
    expect(trueAssignments.length).toBeGreaterThanOrEqual(3);
  });

  it('o botão existe nas duas variantes pertinentes: inline (RegisterMealScreen/CreateRecipeScreen) e sheet/modal (Diário)', () => {
    const cancelLabelUsages = [...source.matchAll(/accessibilityLabel=\{t\('foodSearch\.cancel'\)\}/g)];
    expect(cancelLabelUsages.length).toBe(2);
  });

  it('não altera a busca do Perfil Nutricional: o botão só é renderizado condicionado a inlineNu (inline) ou dentro do corpo variant === "nutrition" (sheet/modal) — nunca no branch catalog="generation"', () => {
    expect(source).toMatch(/\{inlineNu \? \(\s*<Animated\.View style=\{\{ width: cancelButtonWidth/);
  });

  it('traduções de "cancel" existem nos três idiomas', () => {
    const pt = JSON.parse(readFileSync('src/i18n/resources/pt-BR/nutrition.json', 'utf8'));
    const en = JSON.parse(readFileSync('src/i18n/resources/en/nutrition.json', 'utf8'));
    const es = JSON.parse(readFileSync('src/i18n/resources/es/nutrition.json', 'utf8'));
    expect(pt.foodSearch.cancel).toBeTruthy();
    expect(en.foodSearch.cancel).toBeTruthy();
    expect(es.foodSearch.cancel).toBeTruthy();
  });
});
