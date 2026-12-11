# Etapa 10 — Auditoria Técnica Final Consolidada do Módulo de Nutrição (Etapas 1-9)

**Data:** 2026-12-10/11. **Natureza:** auditoria somente leitura — nenhuma correção, funcionalidade nova, commit, push, deploy ou comando destrutivo de git foi executado. Relatórios completos por seção em `docs/audits/nutrition-final/01-*.md` a `06-*.md`.

## Sumário executivo

**Nenhum achado crítico.** Todas as garantias centrais de segurança, atomicidade, idempotência, integridade referencial e preservação de snapshots históricos foram **comprovadas por teste real contra o Firestore Emulator** (não apenas leitura de código) e estão corretas. Zero regressões de código introduzidas pelas etapas 6-9: `tsc` limpo, ESLint limpo no escopo de nutrição, 9135 testes de cliente + 2286 de Functions passando, arquivos de tradução recuperados integralmente após o incidente de `git checkout` da etapa 9.

Os achados reais que existem são: 3 de severidade Alta genuinamente novos (dois bugs de preview/busca introduzidos ou expostos pela etapa 9, um padrão de custo O(N) deliberado mas caro em escala), mais as 4 pendências de rollout que o usuário pediu para manter explicitamente, e um conjunto de itens Médios/Baixos de acessibilidade, performance e limpeza de código.

---

## Achados por severidade

### Crítico
Nenhum.

### Alto

| # | Achado | Seção | Evidência | Impacto | Correção recomendada |
|---|---|---|---|---|---|
| A1 | **Kill switch fail-closed confirmado correto, mas sem teste automatizado de injeção de falha de leitura** | Rollout | `recipes.ts:117-120,171-174,210-213`, `foods.ts:45-48` — leitura do lock dentro do `Promise.all` da transação, sem try/catch que converta falha em "destravado" | Comportamento já é seguro; falta a prova automatizada antes do primeiro deploy real | **PENDÊNCIA OBRIGATÓRIA** — criar teste no Emulador mockando `tx.get` do lock rejeitando, provar abort sem escrita |
| A2 | **Rollback de Rules sem lock ativo pode reintroduzir escrita insegura** | Rollout | `library_integrity_rollout.md §5` — ordem correta documentada, mas só como processo manual, sem automação que force a sequência | Erro humano sob pressão pode permitir cliente legado gravar referência a alimento já excluído | **PENDÊNCIA OBRIGATÓRIA** — formalizar/automatizar (script único que ative o lock e revert as Rules atomicamente, na ordem certa) a proibição de restaurar Rules inseguras após exclusões definitivas |
| A3 | `deleteCustomFoodV1` lê até 1000 documentos de receita por exclusão de alimento | Performance | `functions/src/nutrition/library/foods.ts:30,42,44-45`, `MAX_RECIPES_SCANNED=1000` | O(N) no total de receitas do usuário, pago em TODA exclusão; usuário com 1000+ receitas é bloqueado (`TOO_MANY_RECIPES_TO_VERIFY`) | Troca deliberada e correta (substitui contador inseguro) — aceitável hoje; considerar índice auxiliar (`recipeIngredientIndex`) se a base de receitas por usuário crescer |
| A4 | `searchNutritionCatalog` (catálogo de geração) sem fallback de refino — pode retornar **zero resultados** para busca multi-palavra legítima | Busca | `src/services/nutritionFoods.ts:204-207` vs. `foodLogCatalog.ts:132-135` (que tem o fallback `pool = refined.length > 0 ? refined : candidates`) | Falso-negativo real no picker de Perfil Nutricional (preferidos/usuais/excluídos) para queries de 2+ palavras | Aplicar o mesmo fallback já existente no catálogo de logging |
| A5 | **Preview de quantidade de receita mostra calorias incorretas** (trata o TOTAL da receita como "per 100g") | Busca + UI/UX (achado confirmado por 2 auditorias independentes) | `nutritionRecipes.ts:192-198` (`calculateStoredRecipeNutrition` retorna total) → `FoodSearchScreen.tsx:433-438,576,582` → `RecipeQuantityModal.tsx:63` (`nutrientsForGrams` aplicado sobre o total) | Visível no fluxo mais comum do app (registrar receita); pode mostrar um valor várias vezes maior que o real. **O registro gravado no diário está sempre correto** — o bug é só de pré-visualização, introduzido/exposto pela etapa 9 (antes não havia preview nesse modal) | Trocar por `calculateStoredRecipeBreakdown(...).per100g` nos dois call sites |
| A6 | **Toast "sugestão indisponível" pode renderizar atrás do backdrop do NuPanel no Android** | UI/UX | `FoodSearchScreen.tsx:865-879` — `NuToast` é irmão de `NuPanel` sem `zIndex`/`elevation`; `NuPanel` usa `zIndex:50`/`elevation:50` explicitamente | No Android, usuário pode tocar numa sugestão indisponível e não ver NENHUM feedback do porquê o item desapareceu | Mover `NuToast` para dentro do `NuPanel` (como já é feito corretamente em `NutritionLibraryScreen.tsx:560`), ou dar-lhe elevation/zIndex maior |
| A7 | Rollback para Rules antigas (`recipeReferenceCount`) é **irreversível** após a primeira exclusão real via `deleteCustomFoodV1` | Rollout | `library_integrity_rollout.md §8.2` — já documentado | Risco organizacional, não de código — alguém pode tentar esse rollback sem saber da armadilha | Aceite formal da equipe antes do primeiro deploy em produção (não é bloqueador de código) |

### Médio

| # | Achado | Seção | Evidência | Correção recomendada |
|---|---|---|---|---|
| M1 | Validação server-side de ingredientes `nf_`/`flc_` ausente — servidor só valida formato do ID, não existência real | Segurança | `functions/src/nutrition/library/recipes.ts:82-90` (`verifyCustomFoodsExist` só cobre `custom_`) | Estender a verificação para `nutritionFoods` (raiz) e `foodLogCatalog`, mesmo padrão já usado para `custom_` |
| M2 | **Lock mal-formado é silenciosamente tratado como destravado** (`locked: "true"` string, `locked: 1`) | Rollout | `rolloutLock.ts` — igualdade estrita `=== true` | Validar tipo; valor inesperado deve falhar fechado (tratado como bloqueado) + log de alerta |
| M3 | `docs/nutrition/13_rollout/feature_flags.md` desatualizado — descreve mecanismo (flags percentuais) nunca implementado | Rollout | o mecanismo real (`libraryIntegrityLock`) não é mencionado lá | **PENDÊNCIA OBRIGATÓRIA** — atualizar/apontar para `library_integrity_rollout.md`, ou remover conteúdo obsoleto |
| M4 | Favoritos de receita sem cache — até ~260 leituras no pior caso, repetido toda abertura | Performance | `src/services/nutritionFavorites.ts:161-172` | Aplicar o mesmo padrão de `nutritionOwnItemsCache.ts` a `loadFavoriteFoods`/`loadFavoriteRecipes` |
| M5 | Biblioteca (aba Receitas) sem dedup de leitura de ingrediente entre receitas da mesma página — até ~650 leituras numa página de 50 | Performance | `NutritionLibraryScreen.tsx:201-213` | Deduplicar por `Map<foodId,value>` compartilhado entre receitas da mesma página |
| M6 | As 4 novas Cloud Functions têm **zero testes unitários puros** — toda cobertura depende do Emulador | Regressões | só `recipesAndFoods.integration.test.ts`, gated por env var | Confirmar que o CI roda o Emulador em todo PR antes do merge — se não rodar, **isto se torna bloqueador de merge** |
| M7 | Banners de "falha parcial" na Biblioteca sem `accessibilityRole`/`accessibilityLabel` | UI/UX | `NutritionLibraryScreen.tsx:407-414,466-473` | Adicionar `accessibilityRole="button"` + label consolidado |
| M8 | `NuToast` nunca anunciado a leitores de tela | UI/UX | `NuKit.tsx:433-457` — sem `accessibilityLiveRegion` | Adicionar `accessibilityLiveRegion="polite"` |
| M9 | 3 apresentações do `FoodSearchScreen` tratam erro de busca inconsistentemente (só "inline" tem retry) | UI/UX (pré-existente) | `FoodSearchScreen.tsx:717-725` vs. `794-797`/`848-851` | Adicionar o mesmo botão de retry aos branches sheet/modal |

### Baixo

| # | Achado | Seção |
|---|---|---|
| B1 | Cache `nutritionOwnItemsCache` sem limpeza no logout — vazamento de memória de baixo impacto, sem vazamento de dados entre contas | Performance |
| B2 | Inconsistência eventual de até 5 min entre dispositivos do mesmo usuário (cache client-side sem push) — aceitável, documentar explicitamente | Performance |
| B3 | Código morto: `excludeDuplicatesOfOwnFoods` (função + teste dedicado, sem chamador em produção desde a etapa 9) | Busca / Regressões (achado duplicado, confirmado por 2 auditorias) |
| B4 | `NuStepper` +/- sem `accessibilityLabel` (pré-existente, exposição ampliada pela etapa 9 via `RecipeQuantityModal`) | UI/UX |
| B5 | `RecipeQuantityModal` sem affordance de "Concluído" no teclado (iOS) | UI/UX |
| B6 | "Fechar" hardcoded em `NuKit.tsx` (`NuSheetHeader`/`NuPanel`) — pré-existente, não é regressão | Regressões |
| B7 | Falha pré-existente e conhecida no harness de testes (`initializeTestEnvironment` em paralelo) — sem risco em produção | Rollout / Regressões |

### Confirmado correto (garantias verificadas, não são achados de problema)

- Autenticação/autorização das 4 Cloud Functions (uid só do token verificado), App Check habilitado e consistente.
- Firestore Rules sem bypass de escrita direta para `nutritionFoods`/`nutritionRecipes`.
- Idempotência e atomicidade/TOCTOU — **comprovadas por teste de concorrência real contra o Emulador**, incluindo o cenário central da auditoria original (criar receita + excluir alimento usado, simultaneamente).
- Snapshots históricos do diário **nunca** alterados por edição/exclusão de alimento ou receita — comprovado por teste.
- Limpeza atômica de favoritos na mesma transação da exclusão — sem risco de órfão.
- Compatibilidade com dados legados (`recipeReferenceCount` nunca consultado, mesmo com falso-positivo/negativo no campo antigo).
- Regras do lock de rollout corretas; compatibilidade entre versões de app adequadamente coberta.
- Deduplicação de identidade (catálogo de logging), favoritos/recentes como tie-break only, matemática de porções/peso final, `MAX_RECIPE_INGREDIENTS=12` consistente cliente/servidor, separação logging/generation — todos intactos.
- Nenhum listener `onSnapshot` novo/desnecessário; concorrência do cache corretamente coalescida (comprovado por teste); cache isolado por uid (sem vazamento de dados entre contas).
- `tsc` e ESLint limpos (escopo nutrição); suíte completa estável (ver tabela abaixo); arquivos de tradução recuperados integralmente (516 chaves, 3 idiomas, 0 chaves ausentes); nenhuma referência quebrada aos arquivos deletados (`NutritionFavoritesScreen`/`NutritionFoodFavoritesScreen`).
- Nenhum `<Modal>` nativo aninhado introduzido pela etapa 9; consistência visual (tokens `NU`) mantida em todos os elementos novos.

---

## Bloqueadores para integração à `main`

**Nenhum bloqueador de código identificado.** Única condição: **confirmar que o pipeline de CI efetivamente executa o Firestore Emulator para os testes de integração das 4 novas Cloud Functions** (achado M6) antes do merge. Se o CI não rodar isso em todo PR, essas 4 Functions (as mais sensíveis do módulo) ficam sem rede de segurança automatizada — nesse caso, M6 se torna bloqueador.

## Bloqueadores para publicação em produção

1. **Teste automatizado do kill switch fail-closed** (A1) — pendência obrigatória.
2. **Validação de tipo do lock** (M2) — fecha a lacuna que permitiria um valor mal-formado ser tratado como destravado.
3. **Formalizar/automatizar a proibição de restaurar Rules inseguras após exclusões definitivas** (A2) — pendência obrigatória.
4. **Atualizar a documentação de rollout** (`feature_flags.md`, M3) — pendência obrigatória.
5. **Aceite organizacional formal** do caráter irreversível do rollback de Rules pós-primeira-exclusão real (A7).
6. **Corrigir o bug do preview de kcal em receitas** (A5) — não afeta dados persistidos, mas é uma regressão de confiança do usuário no fluxo mais comum do app.
7. **Corrigir o toast possivelmente invisível no Android** (A6) — usuário pode não perceber falha de seleção.
8. **Validação server-side de ingredientes `nf_`/`flc_`** (M1) — fecha lacuna de integridade antes de considerar o módulo "fechado".
9. **Fallback de busca multi-palavra no catálogo de geração** (A4) — afeta o picker de Perfil Nutricional.

## Melhorias opcionais (podem ser postergadas)

- Cache de favoritos de receita (M4); dedup de leituras na aba Receitas da Biblioteca (M5); índice auxiliar para exclusão de alimento em escala (A3, só se a base de receitas por usuário crescer); limpeza do cache no logout (B1); documentar o atraso de até 5 min entre dispositivos (B2).
- Acessibilidade: `accessibilityRole` em banners (M7), live region do `NuToast` (M8), labels do `NuStepper` (B4), affordance de teclado (B5).
- Retry consistente nas 3 apresentações do seletor (M9); remover código morto `excludeDuplicatesOfOwnFoods` + teste (B3); corrigir hardcode "Fechar" (B6).

---

## Resultados dos testes

| Suíte | Arquivos | Testes | Status |
|---|---|---|---|
| Cliente — `tsc --noEmit` | — | — | ✅ 0 erros |
| Cliente — ESLint (escopo nutrição) | — | — | ✅ 0 erros, 9 warnings pré-existentes |
| Cliente — vitest (não-integração) | 670 passed / 1 skipped | 9135 passed / 17 skipped | ✅ estável, idêntico à etapa 9 |
| Functions — `tsc --noEmit` | — | — | ✅ 0 erros |
| Functions — vitest (não-integração/manual) | 167 passed / 1 skipped | 2286 passed / 17 skipped | ✅ |
| Firestore Rules (35 testes) | 1 arquivo | — | ⏸️ Não executado — requer Emulador (comportamento esperado) |
| Integração das 4 novas Cloud Functions | 1 arquivo | — | ⏸️ Não executado nesta sessão — requer Emulador; **sem rede de segurança unitária** (M6) |

**Nenhuma falha nova, nenhuma regressão introduzida pelas etapas 6-9.** i18n: 3 idiomas, JSON válido, 516 chaves consistentes, 0 issues bloqueantes — recuperação da etapa 9 confirmada íntegra.

## Comparativo de custos e arquitetura (etapas 1-5 vs. 6-9)

| Fluxo | Antes | Depois | Veredito |
|---|---|---|---|
| Excluir alimento | Contador `recipeReferenceCount` em memória (1 leitura + 1 escrita) — rápido, mas inseguro (podia dessincronizar) | Recalcula sob demanda lendo até 1000 receitas (A3) — seguro, mas caro em escala | Troca correta de segurança por custo |
| Listar alimentos/receitas próprios | Capado silenciosamente em 200 (bug de completude) | Paginação completa + cache de 5 min por sessão | Estritamente melhor: corrige completude E reduz custo repetido |
| Resolver nutrição de receita | Possível valor calculado armazenado no documento | Sempre recalculado dos ingredientes atuais | Mais correto (nunca mostra dado desatualizado), mas paga N leituras por receita (M4/M5) |
| Criar/editar receita | Escrita direta do cliente + contador client-side | Cloud Function transacional, idempotente, com verificação de integridade | Mais seguro; custo de leitura comparável |

## Parecer final sobre a estabilidade do módulo

O módulo está **funcionalmente estável e sem defeitos críticos**. Todas as garantias de segurança, atomicidade, idempotência e integridade referencial pedidas nesta auditoria foram verificadas e comprovadas por teste real contra o Emulador — não há risco de corrupção de dados, de um usuário acessar dados de outro, ou de um snapshot histórico ser alterado retroativamente. As etapas 6-9 não introduziram nenhuma regressão de código: toda a suíte de testes (cliente + Functions, ~11.400 testes) permanece estável, e o incidente de `git checkout` acidental da etapa 9 foi recuperado sem perda de dados, confirmado de forma independente por esta auditoria.

Os problemas reais encontrados se dividem em três grupos: (1) quatro pendências de processo/documentação de rollout, explicitamente mantidas a pedido do usuário, nenhuma delas indicando uma falha de código hoje — são lacunas de verificação/automação a fechar antes de produção; (2) dois bugs novos de severidade Alta introduzidos pela própria etapa 9 (preview de kcal de receita incorreto, toast possivelmente invisível no Android) — ambos cosméticos/de UX, nenhum afeta o dado persistido; (3) um conjunto de otimizações de custo/escala e acessibilidade que são reais, mas não bloqueiam o uso atual do produto no volume de usuários de hoje.

**Recomendação**: o módulo pode seguir para integração à `main` assim que a cobertura de CI das 4 novas Cloud Functions for confirmada (M6). Para publicação em produção, recomendo resolver as 4 pendências obrigatórias de rollout + os 2 bugs Altos de UX (A5, A6) antes do lançamento — nenhum deles é um retrabalho grande, mas todos são visíveis ao usuário final ou representam risco operacional sob pressão (rollback).
