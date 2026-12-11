# Etapa 10 — Auditoria Final Consolidada do Módulo de Nutrição

## Seção 4: Busca e registro alimentar

**Status: CONCLUÍDA.** Escopo: completude/ranking/sinônimos/acentuação/deduplicação/paginação da busca, sugestões recentes/frequentes, registro por gramas/unidades naturais/porções, separação logging/generation. Auditoria somente leitura — nenhuma alteração de código foi feita.

### Achados

**1. `searchNutritionCatalog` (catálogo de geração) não tem o fallback de refino que `searchFoodLogCatalog` tem — pode retornar ZERO resultados para uma busca multi-palavra legítima (Alto)**
- Evidência: `src/services/nutritionFoods.ts:204-207`:
  ```ts
  const refined = candidates.filter((food) => matchesRefineWords(food, plan.refineWords));
  const ranked = rankNutritionCatalogResults(refined, text);
  return { foods: ranked.slice(0, pageSize), ... };
  ```
  Compare com `src/services/foodLogCatalog.ts:132-135`:
  ```ts
  const refined = candidates.filter((food) => matchesRefineWords(food, refineWords));
  const pool = refined.length > 0 ? refined : candidates; // ← fallback ausente no catálogo de geração
  const ranked = rankFoodLogResults(pool, text, ...);
  ```
- O comentário em `nutritionFoods.ts:160-182` afirma explicitamente "Reused exactly: ... `matchesRefineWords` (client-side refinement over the candidate pool)" — mas a reutilização NÃO foi exata: o fallback "se o refino zerar o pool, usa o pool bruto em vez de nada" foi perdido na adaptação da etapa 8.
- Cenário de falha concreto: usuário digita uma busca de duas palavras (ex.: "frango grelhado") no seletor de alimentos preferidos/usuais/excluídos do Perfil Nutricional (único consumidor do catálogo `generation`). A palavra-âncora ("grelhado", mais seletiva) traz até 40 candidatos via `array-contains-any`; se NENHUM desses 40 candidatos contiver "frango" também no nome/alias (plausível — o pool de 40 é ordenado por `documentId()`, não por relevância), `refined` fica vazio e a função retorna `foods: []` — zero resultados — mesmo que existam, em outra página do pool bruto, alimentos que satisfariam as duas palavras. O comentário do próprio catálogo de logging usa EXATAMENTE este exemplo ("frango grelhado ainda deve mostrar correspondências de frango") como o comportamento desejado — e é o comportamento que falta aqui.
- Impacto: zero resultados falsos-negativos em buscas multi-palavra no picker de Perfil Nutricional — não afeta o catálogo de logging/diário (que tem o fallback).
- Correção recomendada: aplicar o mesmo fallback (`const pool = refined.length > 0 ? refined : candidates;`) em `searchNutritionCatalog`, usando `pool` em vez de `refined` na chamada de `rankNutritionCatalogResults`.

**2. Preview de quantidade de receita mostra um valor de calorias incorreto (possivelmente muito maior que o real) — o registro final é sempre correto (Alto, cosmético mas enganoso)**
- Evidência: `src/services/nutritionRecipes.ts:192-198`, `calculateStoredRecipeNutrition` retorna `calculateRecipeNutrition(recipe.ingredients, values)` — a soma TOTAL de nutrientes de todos os ingredientes na receita (ex.: para uma receita de 850 g no total, isso é a nutrição de 850 g, não de 100 g).
- `src/screens/nutrition/FoodSearchScreen.tsx:433-438` e `:576,:582` atribuem esse total à variável/campo `nutritionPer100g`:
  ```ts
  const nutritionPer100g = await calculateStoredRecipeNutrition(user.uid, recipe.id);
  trackedSelect({ foodId: recipe.id, name: recipe.name, origin: 'recipe', nutritionPer100g });
  ```
  (e de novo na seção "Favoritos" nova da etapa 9: `nutritionPer100g: recipe.breakdown!.total` — mesmo padrão, `total` tratado como se fosse "per 100 g").
- `src/screens/nutrition/RecipeQuantityModal.tsx` (etapa 9, P1-9) usa esse valor diretamente como base per-100g para a pré-visualização: `nutrientsForGrams(nutritionPer100g, grams)` — ou seja, multiplica o TOTAL da receita por `grams/100`. Para a receita de 850 g do exemplo, se o usuário pedir 150 g, a pré-visualização mostra `total_da_receita_inteira * 1.5` em vez de `(total/8.5) * 1.5` — um valor ~8,5× maior que o correto.
- **O registro efetivo no diário NÃO tem esse bug**: `src/services/nutritionDiary.ts:214-222` (`resolveAuthoritativeFoodNutrition`, chamado por `buildLoggedItem` em TODA criação de item) ignora completamente o `nutritionPer100g` vindo do cliente e resolve fresco via `calculateStoredRecipeBreakdown` (que SIM divide corretamente por `resolvedWeightG/100`, honrando `finalWeightG`). Confirmado por teste indireto — este é o mesmo caminho "nunca confiar em macro calculado pelo cliente" usado por todo o restante do diário.
- Severidade: Alto porque é um bug de CORRETUDE visível, ativamente mostrado ao usuário bem no momento da decisão (quanto vou comer), introduzido/exposto pela própria melhoria da etapa 9 (antes da etapa 9 não havia pré-visualização nesse modal, então o valor mal-rotulado nunca era exibido). Não é um bloqueador de integridade de dados (o que é gravado está sempre certo), mas é uma regressão de confiança do usuário.
- Correção recomendada: ou (a) trocar `calculateStoredRecipeNutrition`/o call-site por `calculateStoredRecipeBreakdown(...).per100g` nos dois pontos (`FoodSearchScreen.selectRecipe` e a seção de Favoritos), ou (b) renomear e corrigir a função para realmente devolver a base per-100g. Opção (a) é mais simples e já existe pronta.

**3. Deduplicação por identidade (`dedupeFoodLogSearchResults`) — confirmada intacta, sem regressão (Baixo/garantia confirmada)**
- `src/nutrition/foodLog/rank.ts:107-120` segue dedupicando por `source.type:sourceId` e por `barcode`, totalmente independente da remoção (etapa 9) da deduplicação por nome. Nenhum código das etapas 7-9 toca essa função.

**4. Favoritos/recentes como sinal de tie-break apenas — confirmado correto (Baixo/garantia confirmada)**
- `rankFoodLogResults` (`src/nutrition/foodLog/rank.ts:87-98`) e `sortFavoritesFirst` (`src/nutrition/ui/searchMatch.ts:34-36`) só comparam `personalRank`/posição de favorito DEPOIS de `tierDiff === 0` — nunca sobrepõem relevância textual. Lido diretamente no código (não apenas no comentário).

**5. Paginação com refinamento client-side — limitação pré-existente, continua corretamente documentada, não é uma regressão nova (Baixo/informativo)**
- Tanto `searchFoodLogCatalog` quanto `searchNutritionCatalog` ainda avançam o cursor sobre a consulta bruta (`array-contains-any`), não sobre a view ranqueada/refinada — "carregar mais" pode, em tese, re-ranquear/re-filtrar entre páginas. Isso já era uma limitação aceita e documentada desde a etapa 8 (`searchFoodLogCatalog`'s doc comment) e continua sendo — não encontrei nenhum caso onde isso DEGENEROU para perda silenciosa de itens (o pior caso observado é reordenação entre páginas, não exclusão).

**6. Sugestões recentes/frequentes resolvendo dados atuais — confirmado completo para TODAS as origens elegíveis (Baixo/garantia confirmada, com uma nota)**
- A única origem de sugestão existente no sistema é `food_log` (`flc_`, via `buildFoodLogSuggestions`) — não existe sugestão equivalente para `custom_`/receita/`nf_` hoje (o "Meus"/"Minhas receitas"/"Favoritos" da busca vazia sempre lê o documento ATUAL via `getAllCustomFoodsCached`/`getAllRecipesCached`/`loadFavoriteFoods`/`loadFavoriteRecipes` — nunca um snapshot de diário). Portanto a correção da etapa 9 cobre 100% dos casos onde um snapshot histórico poderia ter sido usado para popular uma seleção. Nenhuma lacuna remanescente encontrada neste ponto.
- Nota: embora a *seleção* de uma sugestão `food_log` resolva o dado atual corretamente (item #2 da pendência da etapa 9), o bug #2 desta auditoria (preview de receita) mostra que "resolver dado atual" e "usar esse dado corretamente na matemática de pré-visualização" são garantias distintas — a primeira está ok para receitas, a segunda não.

**7. Matemática de gramas/unidades naturais/porções (`nutrientsForGrams`, `nutrientsForServing`, `recipePortionToGrams`, `calculateRecipeBreakdown`) — correta, incluindo o caso de borda com peso final informado (Baixo/garantia confirmada)**
- `recipePortionToGrams` (`src/nutrition/catalog/math.ts:169-178`) e `calculateRecipeBreakdown` (`:154-166`) usam EXATAMENTE a mesma regra de resolução de peso (`finalWeightG` quando presente e > 0, senão soma dos ingredientes) — não há divergência entre o cálculo "por porção" e o cálculo "por 100 g" quando peso final está presente. Tentei ativamente achar um caso onde os dois discordassem e não encontrei — a base (`resolvedWeightG`) é derivada por uma única regra reaproveitada nos dois lugares.
- `MAX_RECIPE_INGREDIENTS = 12` é idêntico e importado da mesma fonte em cliente (`src/nutrition/catalog/math.ts`) e servidor (`functions/.../shared/nutrition/catalog/math.ts`, `functions/.../library/recipes.ts`, `functions/.../diary/mutate.ts`) — sem divergência.
- `nutrientsForServing`/`servingGrams` (`src/nutrition/catalog/servings.ts`) nunca fabricam uma equivalência grama/ml não declarada pela fonte — retornam `null` em vez de adivinhar densidade. Comportamento correto e conservador.

**8. Separação entre catálogos `logging`/`generation` — confirmada intacta (Baixo/garantia confirmada)**
- Toda a infraestrutura nova das etapas 7-9 (favoritos no seletor, sugestões, cache de itens próprios) é condicionada a `catalog === 'logging'` (`FoodSearchScreen.tsx:264`, `:546-548`) — nunca executa para o catálogo `generation`, e a query de elegibilidade (`where('generationStatus', '==', 'approved')`, `nutritionFoods.ts:195`) não foi tocada por nenhuma etapa 7-9. Confirmado: nenhuma mistura de catálogos.

**9. Código morto: `excludeDuplicatesOfOwnFoods` (Baixo)**
- `src/nutrition/ui/searchMatch.ts:49-53` não é mais chamada por nenhum código de produção (`grep` confirma zero referências fora do próprio arquivo e de `searchMatch.test.ts`) — a função foi deliberadamente removida do uso em `FoodSearchScreen.tsx` na etapa 9 (pendência #4), mas nem a função nem seu teste dedicado foram removidos. Não é um bug funcional, é limpeza pendente — ver também a seção 5 (Regressões/integridade do código) para o inventário completo de código morto.

### Resumo da seção
Dois achados de severidade Alta, ambos concretos e com evidência direta de código — nenhum compromete a integridade dos dados gravados (o diário sempre resolve nutrição fresca e corretamente no servidor/serviço, independente do que o cliente envia), mas ambos degradam a experiência de busca/registro de forma real e reproduzível: (1) zero resultados falsos-negativos no catálogo de geração para buscas multi-palavra, e (2) uma pré-visualização de calorias incorreta ao registrar uma receita por grama/porção. Recomendo os dois como candidatos a correção na próxima rodada de implementação (não bloqueadores de merge/produção por si só, já que não há risco de dados incorretos persistidos, mas afetam diretamente a qualidade percebida da funcionalidade entregue nas etapas 8-9). Todas as demais garantias solicitadas (deduplicação de identidade, tie-break de favoritos, paginação documentada, separação de catálogos, matemática de porções/peso final, sugestões resolvendo dados atuais) foram verificadas e estão corretas.
