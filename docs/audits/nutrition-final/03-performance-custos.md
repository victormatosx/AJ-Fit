# Etapa 10 — Auditoria Final Consolidada do Módulo de Nutrição

## Seção 3: Performance, Custos e Escalabilidade

**Status: CONCLUÍDA.** Escopo: contagem real de documentos faturáveis, custo das 4 novas Cloud Functions, cache de itens próprios, favoritos, paginação, resolução de receitas, concorrência, listeners, comparação arquitetural. Auditoria somente leitura — nenhuma alteração de código.

### Achados

**1. `deleteCustomFoodV1` lê até 1000 documentos de receita por EXCLUSÃO de alimento — Alto**
- Evidência: `functions/src/nutrition/library/foods.ts:30,42,44-45` — `MAX_RECIPES_SCANNED = 1000`; `recipesQuery = user.collection('nutritionRecipes').limit(MAX_RECIPES_SCANNED)`; a transação faz `tx.get(recipesQuery)` incondicionalmente, lendo **todas** as receitas do usuário (até o teto) para verificar se alguma referencia o alimento.
- Impacto: um usuário com, por exemplo, 150 receitas próprias paga **~150 leituras de documento por cada exclusão de alimento**, independentemente de quantas receitas realmente usam aquele alimento. Para 1000 receitas (o teto), são 1000 leituras numa única chamada de função — e se o teto for excedido, a função falha com `TOO_MANY_RECIPES_TO_VERIFY` (fail-closed, correto do ponto de vista de integridade, mas um usuário "power user" de receitas fica bloqueado de excluir qualquer alimento).
- Isto é uma troca DELIBERADA e documentada (substituiu um contador mutável e inseguro — ver auditoria de Segurança, achado já confirmado correto). Do ponto de vista de custo/escala, porém, é um padrão O(N) onde N = total de receitas do usuário, sem nenhum índice que permita consultar "quais receitas contêm o ingrediente X" diretamente (Firestore não indexa dentro de arrays de objetos sem um campo auxiliar).
- Recomendação (não implementar agora): se o produto crescer a ponto de usuários acumularem centenas de receitas, considerar manter um índice auxiliar auditável server-side (ex.: subcoleção `users/{uid}/recipeIngredientIndex/{foodId}` com a lista de recipeIds, escrita pela própria função de criar/editar receita, sempre a partir da fonte real — não um contador solto). Até lá, o comportamomento atual é correto e seguro, só caro em escala.

**2. Favoritos de receita custam até 13 leituras cada (até 260 no total) — Médio**
- Evidência: `src/services/nutritionFavorites.ts:161-172` (`loadFavoriteRecipes`) chama `calculateStoredRecipeBreakdown` por id, que por sua vez (`src/services/nutritionRecipes.ts:210-215`) faz `loadNutritionRecipe` (1 leitura) + `resolveRecipeFoodValues` (até `MAX_RECIPE_INGREDIENTS` = 12 leituras paralelas, uma por ingrediente único).
- Impacto: com o teto de `MAX_NUTRITION_FAVORITE_IDS = 20` (`src/services/nutritionFavorites.ts:20`) IDs totais (comida+receita), o pior caso é ~20 receitas favoritas × 13 leituras = **~260 leituras só para resolver a seção de favoritos** — pago toda vez que a Biblioteca (aba Receitas/Favoritos) ou a seção "Favoritos" do seletor (etapa 9) é aberta, sem cache (diferente do cache de itens próprios).
- Nenhuma leitura é redundante entre si (ingredientes distintos por receita), mas não há nenhum cache/memoização entre aberturas consecutivas na mesma sessão — cada abertura da Biblioteca/seletor paga de novo.
- Recomendação: aplicar o mesmo padrão de cache por uid+TTL já usado em `nutritionOwnItemsCache.ts` para os resultados de `loadFavoriteFoods`/`loadFavoriteRecipes`, invalidando no toggle de favorito (já existe o call site certo: `toggleFavoriteFoodId`/`toggleFavoriteRecipeId`).

**3. Resolução de receitas na aba "Receitas" da Biblioteca — mesmo padrão, mitigado pela paginação (Médio)**
- Evidência: `src/screens/nutrition/NutritionLibraryScreen.tsx:201-203,211-213` — `resolveLibraryRecipeSource` chama `resolveRecipeFoodValues` por receita; a página carrega até `PAGE_SIZE = 50` receitas (`NutritionLibraryScreen.tsx:27`) e resolve TODAS em paralelo (`Promise.all`).
- Impacto: uma única abertura da aba Receitas, com uma página cheia (50 receitas, pior caso 12 ingredientes cada, todos distintos) custa até **50 × 12 = 600 leituras de ingrediente + 50 leituras de receita = 650 leituras**. Na prática o caso médio é muito menor (poucos ingredientes, muitos repetidos entre receitas — mas sem deduplicação entre receitas diferentes, cada receita resolve seus próprios ingredientes de novo mesmo que outra receita na mesma página já tenha lido o mesmo `foodId`).
- Achado complementar: **não há deduplicação de leituras entre receitas da mesma página** — se 10 receitas usam o mesmo `custom_arroz`, esse documento é lido 10 vezes na mesma renderização (`resolveRecipeFoodValues` é chamado isoladamente por receita, sem um cache compartilhado do tipo `Map<foodId, value>` por página).
- Recomendação: (a) deduplicar leituras de ingrediente entre as receitas da MESMA página antes de resolver (um `Map` compartilhado construído uma vez por `ids` únicos de toda a página, não por receita); (b) considerar reduzir `PAGE_SIZE` para a aba Receitas especificamente (ex. 20) já que o custo por item é muito maior que o da aba Alimentos (que não resolve nada extra).

**4. As 4 novas Cloud Functions — custo por chamada, sem leitura redundante (Baixo, confirmado correto)**
- `createNutritionRecipeV1` (`recipes.ts:116-135`): 4 leituras fixas em paralelo (accountLock, account, existing-pelo-id-determinístico, libraryLock) + N leituras (N = ingredientes `custom_` distintos, tipicamente 0-12) + 1 escrita (`tx.create`). Nenhuma leitura duplicada.
- `updateNutritionRecipeV1` (`recipes.ts:170-197`): mesmo padrão, 4 + N leituras, 1 escrita (`tx.set`, replace completo).
- `deleteNutritionRecipeV1` (`recipes.ts:209-227`): 5 leituras fixas (inclui `preferencesRef` para limpeza atômica de favoritos), 1-2 escritas (delete + update condicional de preferences).
- `deleteCustomFoodV1`: ver achado #1 acima — a única das 4 com custo variável e potencialmente alto.
- Nenhuma das 4 lê o mesmo documento duas vezes dentro da própria transação. Custo de invocação (billing de Cloud Functions) é desprezível nas 4 — `maxInstances: 3`, sem `minInstanceCount`, sem concorrência de instância ociosa.

**5. Cache `nutritionOwnItemsCache.ts` — corretamente isolado por uid; sem limpeza no logout, mas sem risco de vazamento entre contas (Baixo)**
- Evidência: `src/services/nutritionOwnItemsCache.ts:35-36,55-56` — os `Map`s são indexados pela própria `uid`, nunca um cache "global" único. Login de um usuário B depois de A **nunca** retorna os dados cacheados de A, porque a chave do Map é diferente.
- `grep` confirmou: nenhuma chamada a `clearAllNutritionOwnItemsCachesForTests`/limpeza equivalente existe fora dos testes; não há listener de `signOut`/`onAuthStateChanged` que limpe o cache.
- Impacto real: em um dispositivo COMPARTILHADO entre múltiplas contas (cenário raro, mas existente — ex. tablet de família), cada conta acumula sua própria entrada no Map, que nunca é removida (só expira por `expiresAt`, mas a entrada expirada continua ocupando memória até ser sobrescrita). É um vazamento de memória de baixo impacto (alguns KB por uid "esquecido"), não um vazamento de dados entre contas.
- Recomendação: opcionalmente, limpar as duas caches (foods/recipes) no fluxo de `signOut` (`src/state/AuthContext.tsx`) — ganho pequeno, mas de baixo custo de implementação.
- **Entre DISPOSITIVOS diferentes do MESMO usuário**: o cache é por processo JS (não compartilhado via rede), então um alimento criado no celular não aparece automaticamente no cache já carregado do tablet — mas a invalidação em escrita (`invalidateCustomFoodsCache`) só dispara no processo QUE ESCREVEU; o outro processo só verá o dado novo quando seu próprio TTL de 5 min expirar (ou se ele mesmo escrever algo, o que invalida só o seu próprio cache local, já correto, pois o processo não tem conhecimento de escritas de outro processo). **Isto é uma inconsistência eventual aceitável** (5 min de atraso no pior caso) para um cache client-side sem canal de invalicação push — mas vale documentar explicitamente esse limite, hoje só implícito no comentário do arquivo.

**6. Concorrência dentro do mesmo processo — corretamente coalescida (Baixo, confirmado correto por teste)**
- Evidência: `src/services/nutritionOwnItemsCache.ts:41-47,61-67` (`foodsInFlight`/`recipesInFlight`) e `src/services/__tests__/nutritionOwnItemsCache.test.ts` ("coalesces concurrent requests for the same uid into a single read") — duas chamadas simultâneas para o mesmo uid resultam em UMA leitura, nunca duas.

**7. Nenhum listener (`onSnapshot`) desnecessário introduzido pelas etapas 6-9 (Baixo, confirmado correto)**
- Os únicos `onSnapshot` tocando nutrição (`NutritionShell.tsx` para `nutritionProfile`/`onboardingNutritionState`, `nutritionDiary.ts` para o diário do dia, `nutritionPlans.ts`/`nutritionGeneration.ts`, `src/nutrition/rollout.ts` para o rollout global) são todos PRÉ-EXISTENTES (etapas 1-5), não introduzidos pelas etapas 6-9. A Biblioteca, o seletor de alimentos, favoritos e o cache novo usam exclusivamente leituras pontuais (`getDoc`/`getDocs`/transação) — nenhum listener realtime novo foi adicionado, e nenhum dos existentes ficou sem cleanup (todos os `useEffect` relevantes retornam a função de unsubscribe).

**8. Seletor de alimentos (`FoodSearchScreen`) — ciclo de abertura, custo real (Baixo/Informativo)**
- Primeira abertura por sessão (cache frio): `getAllCustomFoodsCached` (pagina TODOS os alimentos próprios, 1 leitura por doc) + `getAllRecipesCached` se `includeRecipes` (idem para receitas) — mesmo custo que a etapa 8 já pagava.
- Aberturas subsequentes dentro do TTL de 5 min: **zero leituras adicionais** para essas duas listas (confirmado por teste).
- Favoritos (seção nova da etapa 9): até 20 `getDoc`s (ver achado #2), sem cache — repetido em toda abertura.
- Busca (`searchNutritionCatalog`/`searchFoodLogCatalog`): bounded a um "candidate pool" de até 40 documentos por página — já analisado/confirmado em etapas anteriores, sem mudança nesta etapa.

### Comparação arquitetura anterior (etapas 1-5) vs. atual (etapas 6-9)

| Fluxo | Antes (etapas 1-5) | Depois (etapas 6-9) | Veredito |
|---|---|---|---|
| Excluir alimento | Decrementava um contador `recipeReferenceCount` já em memória no próprio doc do alimento (1 leitura + 1 escrita) — RÁPIDO mas inseguro (contador podia dessincronizar) | Lê até 1000 receitas para recalcular dependência sob demanda (ver achado #1) — SEGURO mas caro em escala | Troca correta de segurança por custo; aceitável hoje, precisa de índice auxiliar se o produto escalar |
| Listar alimentos/receitas próprios para busca | `listCustomFoods`/`listNutritionRecipes`, capados silenciosamente em 200 (bug de completude) | `listAllCustomFoods`/`listAllRecipes` com paginação completa + cache de 5 min (etapas 8-9) | Estritamente melhor: corrige o bug de completude E reduz custo repetido |
| Resolver nutrição de receita | Provavelmente um campo calculado armazenado no próprio documento (a julgar pelos comentários "nunca confiar em macro salvo") | Sempre recalculado a partir dos ingredientes atuais, nunca de um valor em cache no documento | Estritamente mais correto (nunca mostra nutrição desatualizada), mas paga N leituras por receita toda vez — ver achados #2/#3 |
| Criar/editar receita | Escrita direta do cliente + contador do lado cliente | Cloud Function com transação, idempotência e verificação de integridade | Mais seguro, custo de leitura comparável (poucas leituras fixas + N ingredientes `custom_`) |

### Resumo da seção
Nenhum achado crítico. Dois achados de severidade **Alta/Média** (#1 exclusão de alimento O(N) receitas; #2/#3 resolução de receitas sem dedup/cache entre itens da mesma página ou entre aberturas) são reais, quantificados, e representam o principal risco de escala do módulo — mas são **bloqueadores de otimização futura, não de merge nem de publicação** no volume atual de usuários (2 usuários reais, por conta da auditoria de custo pré-existente do projeto). Recomendo reavaliar a prioridade destes dois itens quando a base de usuários (ou a contagem média de receitas/alimentos por usuário) crescer significativamente.
