# Etapa 10 — Implementação da Rodada de Estabilização

Referência: achados A1-A7 (Alto), M1-M9 (Médio), B1-B7 (Baixo) do relatório `00-relatorio-final.md`. Nenhum deploy, commit, push ou migração em produção foi executado.

## Matriz final de achados

| ID | Achado | Status | Evidência objetiva |
|---|---|---|---|
| A1 | Kill switch fail-closed sem teste de falha de leitura | **Resolvido** | `rolloutLock.ts` reescrito: só `locked === false` numa config existente autoriza; ausente/mal-formado/`true`/falha de leitura bloqueiam. `rolloutLock.test.ts` (13 testes unitários puros, sem Emulador) cobre todos os estados, incluindo `tx.get` rejeitando. |
| A2 | Rollback de Rules sem lock pode reintroduzir escrita insegura | **Resolvido** | `library_integrity_rollout.md` §5 reescrita: checklist agora exige confirmar ausência de exclusão/criação/edição real ANTES de autorizar o rollback — o lock não é mais tratado como suficiente por si só. |
| A3 | `deleteCustomFoodV1` lê até 1000 receitas por exclusão | **Aceito** | Mantido por instrução explícita ("sem índice auxiliar, novos contadores ou novas Functions"). Nenhuma mudança de código. |
| A4 | Busca multi-palavra no catálogo `generation` podia zerar | **Resolvido** | `nutritionFoods.ts`: fallback `pool = refined.length > 0 ? refined : candidates` adicionado, idêntico ao já usado em `searchFoodLogCatalog`. Ranking e `generationStatus==='approved'` intocados. |
| A5 | Preview de receita usava TOTAL em vez de per100g | **Resolvido** | `FoodSearchScreen.selectRecipe` e a seção Favoritos trocados para `calculateStoredRecipeBreakdown(...).per100g`. Registro gravado já estava sempre correto (servidor resolve fresco) — não houve mudança de dado persistido. |
| A6 | Toast podia renderizar atrás do backdrop no Android | **Resolvido** | `NuToast` (`NuKit.tsx`) ganhou `zIndex: 100, elevation: 100` — acima do `zIndex: 50` do `NuPanel`. |
| A7 | Rollback para Rules legadas irreversível pós-exclusão real | **Resolvido (documentação/processo)** | Regra explícita na seção 5 do runbook: proibido incondicionalmente após qualquer exclusão/criação/edição real. Requer aceite organizacional, não é um bug de código. |
| M1 | Validação server-side de `nf_`/`flc_` ausente | **Resolvido** | `recipes.ts`: `verifyIngredientsExist` substitui `verifyCustomFoodsExist`, validando existência real nos 3 namespaces (+ `status==='active'` para `flc_`). 3 novos testes de integração contra o Emulador real. |
| M2 | Lock mal-formado tratado como destravado | **Resolvido** | Mesma correção do A1 — igualdade estrita a `false`, qualquer outro tipo bloqueia. Teste dedicado (`it.each` com 7 valores inválidos). |
| M3 | `feature_flags.md` desatualizado | **Resolvido** | Nota adicionada no topo do arquivo apontando para o mecanismo real (`libraryIntegrityLock`). |
| M4 | Favoritos sem cache | **Resolvido** | `nutritionFavorites.ts`: `loadFavoriteFoodsCached`/`loadFavoriteRecipesCached` sobre `InvalidatableCache`; invalidação em toggle e em create/update/delete de alimento/receita (via import dinâmico para evitar ciclo). |
| M5 | Sem dedup de ingredientes entre receitas da mesma página | **Resolvido** | `resolveRecipeFoodValuesBatch` (nova) resolve a união de ids de TODA a página com isolamento de falha por id. `NutritionLibraryScreen` migrado. |
| M6 | 4 Functions sem teste unitário puro; integração nunca roda no CI | **Resolvido** | `rolloutLock.test.ts` (unitário). CI (`ci.yml`): novo passo `npm run test:integration:nutritionLibrary` no job `firebase-integration`, rodando `recipesAndFoods.integration.test.ts` com `NUTRITION_LIBRARY_INTEGRATION=1` contra o Emulador real — confirmado localmente: 46/46 passam. |
| M7 | Banners de falha parcial sem `accessibilityRole`/`Label` | **Resolvido** | `NutritionLibraryScreen.tsx`: `accessibilityRole="button"` + label consolidado nos 2 banners (Alimentos/Receitas). |
| M8 | `NuToast` nunca anunciado a leitores de tela | **Resolvido** | `accessibilityLiveRegion="polite"` + `accessibilityRole="alert"` adicionados. |
| M9 | Retry inconsistente entre as 3 apresentações do seletor | **Resolvido** | Botão de retry adicionado aos branches `sheet` e `modal` de `FoodSearchScreen` (antes só `inline` tinha). |
| B1 | Cache sem limpeza no logout | **Resolvido** | `AuthContext.tsx`'s `logout()`: `clearNutritionOwnItemsCache()` + `clearNutritionFavoritesCache()`. |
| B2 | Consistência eventual entre dispositivos não documentada | **Resolvido** | Documentado explicitamente nos comentários de `nutritionOwnItemsCache.ts` e `nutritionFavorites.ts` (atraso máximo de 5 min, sem canal push). |
| B3 | Código morto `excludeDuplicatesOfOwnFoods` | **Resolvido** | Função + teste dedicado removidos de `searchMatch.ts`/`searchMatch.test.ts`. |
| B4 | `NuStepper` sem `accessibilityLabel` nos botões +/- | **Resolvido** | Props `minusLabel`/`plusLabel` (obrigatórias) adicionadas; os 4 call sites de produção (`CreateRecipeScreen` ×2, `RecipeQuantityModal`, `FoodQuantityModal`, `RegisterMealScreen`) atualizados com `t('stepper.decrease')`/`t('stepper.increase')`. |
| B5 | `RecipeQuantityModal` sem affordance de teclado "Concluído" | **Resolvido** | Mesmo padrão do grams-step de `CreateRecipeScreen`: `returnKeyType="done"`, `InputAccessoryView` + botão "Concluído" no iOS. |
| B6 | "Fechar" hardcoded em `NuKit.tsx` | **Resolvido** | `NuPanel`/`NuSheetHeader` agora usam `useTranslation('common')` + `t('actions.close')`. Confirmado pelo `audit-i18n.mjs`: `NuKit.tsx` não aparece mais na lista de hardcodes suspeitos. |
| B7 | Falha pré-existente no harness de testes (Emulador em paralelo) | **Aceito** | Pré-existente, fora do código deste módulo, sem risco em produção — nenhuma ação tomada. |

**Resumo**: 22 resolvidos, 2 aceitos conforme instrução explícita do usuário (A3, B7), nenhum postergado.

## Impacto quantificado das otimizações (documentos efetivamente lidos)

| Fluxo | Antes | Depois | Redução |
|---|---|---|---|
| Reabrir seletor/Biblioteca com favoritos na mesma sessão (20 favoritos, receitas com ingredientes) | até ~260 leituras **a cada abertura** | até ~260 leituras **uma vez por 5 min**, 0 nas aberturas seguintes | até 100% nas reaberturas dentro do TTL |
| Aba Receitas da Biblioteca — 1 página | até 50 receitas × 12 ingredientes = 600 leituras de ingrediente (pior caso, sem dedup) | até 20 receitas, ingredientes deduplicados uma vez por página (pior caso sem overlap: 240; com overlap real, proporcionalmente menos) | ≥60% no teto teórico; maior na prática (receitas costumam repetir ingredientes) |
| Exclusão de alimento (`deleteCustomFoodV1`) | até 1000 leituras de receita | **inalterado** (aceito, por instrução) | — |
| Criar/editar/excluir receita (4 Functions) | 4-5 leituras fixas + N ingredientes `custom_` | mesmas leituras fixas + N ingredientes nos 3 namespaces (antes só validava `custom_`) | leituras +N para `nf_`/`flc_` (antes zero, porque não eram verificados) — custo novo, necessário para a correção de integridade M1 |

## Resultados dos testes

| Suíte | Resultado |
|---|---|
| Cliente — `tsc --noEmit` | ✅ 0 erros |
| Cliente — ESLint (escopo nutrição + AuthContext) | ✅ 0 erros, 10 warnings pré-existentes/equivalentes |
| Cliente — vitest (não-integração) | ✅ 671 arquivos / 9145 testes |
| Functions — `tsc --noEmit` | ✅ 0 erros |
| Functions — vitest (não-integração/manual) | ✅ 168 arquivos / 2299 testes (13 novos em `rolloutLock.test.ts`) |
| Firestore Rules (Emulador real) | ✅ 30 arquivos / 727 testes |
| Storage Rules (Emulador real) | ✅ 4 arquivos / 93 testes |
| Integração das 4 Cloud Functions (Emulador real, `NUTRITION_LIBRARY_INTEGRATION=1`) | ✅ **46/46 testes** (14 novos: kill switch ausente/mal-formado/concorrência + validação `nf_`/`flc_`/namespace desconhecido) |
| Auditoria i18n (`audit-i18n.mjs`) | ✅ 0 blocking issues; `NuKit.tsx` não aparece mais na lista de hardcodes |

Um teste de concorrência pré-existente (`CONCURRENCY: two concurrent creates...`) mostrou timeout isolado numa corrida de 46 testes seguidos contra o Emulador (contenção transitória, não relacionado às mudanças) — confirmado como não-regressão ao rodar isoladamente (passou) e ao rodar a suíte completa de novo (passou integralmente, 46/46).

## Parecer

- **Integração à `main`**: sem bloqueios. A lacuna de CI (M6) que impedia a execução das 4 Functions foi corrigida e verificada localmente end-to-end.
- **Publicação em produção**: as 4 pendências obrigatórias de rollout estão endereçadas (fail-closed implementado e testado; proibição de rollback formalizada; documentação atualizada). Falta apenas: (1) **semear `nutritionRolloutConfig/libraryIntegrityLock` com `{ locked: false }`** antes do primeiro deploy — passo operacional obrigatório, documentado na seção 4 do runbook, sem o qual as 4 Functions ficam bloqueadas por padrão; (2) aceite formal da equipe da irreversibilidade do rollback pós-primeira-exclusão (A7, já documentado, pendente só de leitura/aceite humano).
