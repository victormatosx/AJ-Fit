# Auditoria técnica — Busca e seleção de alimentos (preparação para Personalized Search Ranking)

- **Data:** 2026-12-24
- **Tipo:** Auditoria somente-leitura. Nenhum código, configuração ou dado foi alterado. Único artefato produzido: este documento.
- **Escopo:** Arquitetura atual de busca/seleção de alimentos, catálogo de dados, histórico de diário alimentar, popularidade global, persistência/performance/custo. Avaliação de viabilidade de Zero-Query Suggestions, Popularity Ranking, Personalized Search Ranking e Frecency Ranking.
- **Método:** 4 investigações paralelas, somente leitura, sobre o código real (`src/`, `functions/src/`, `docs/`, `firestore.rules`, `firestore.indexes.json`). Toda afirmação abaixo é rastreada a arquivo:linha quando possível. Pontos não confirmados são marcados explicitamente como tal.

---

## 1. Resumo executivo

O AJ Fit já tem uma base de busca de alimentos mais sofisticada do que o esperado para "preparar" personalização: ranking lexical em tiers determinísticos, normalização de texto robusta (acentos, stopwords, sinônimos curados, compostos hifenizados), cache em memória por página, e **já existe um protótipo funcional de frecency ranking** (`buildFoodLogSuggestions`, `src/nutrition/foodLog/recent.ts`) usado hoje só como desempate dentro de tiers e para a lista "recentes/frequentes" no estado vazio da busca.

O que falta para a visão completa de Personalized Search Ranking + Zero-Query + Frecency é, essencialmente, três lacunas, todas confirmadas no código (ausência verificada por busca exaustiva, não suposição):

1. **Não existe popularidade global** (nenhum campo `rank`/`score`/`popularity` em nenhum catálogo, nenhuma lista estática priorizada, nenhuma agregação cross-user). Usuários novos sem histórico hoje veem busca puramente textual, sem nenhum sinal de "alimentos mais comuns".
2. **Não existe contador de uso persistido por alimento** (`usageCount`/`lastUsedAt` não existem — confirmado, inclusive com comentário explícito no código justificando a decisão deliberada de não persistir). A frequência/recência atual é recalculada em memória a cada render, limitada à janela já assinada (semana atual + hoje).
3. **O catálogo de geração de dieta por IA (`nutritionFoods` / `catalog='generation'`) não tem cache** nem sinal de personalização — ao contrário do catálogo de registro no diário (`foodLogCatalog` / `catalog='logging'`), que já tem cache de 60s e já recebe favoritos/recentes como desempate.

Nenhum problema de **inconsistência de identificação** foi encontrado entre catálogo e histórico: todo item do diário com relevância para frecency carrega um `foodId` estável e namespaced por prefixo (`nf_`, `flc_`, `custom_`, `recipe_`), exceto itens de plano seguido (`source: 'plan_snapshot'`), que não têm `foodId` e portanto ficam fora de qualquer agregação por alimento — isso é uma limitação real, não um bug.

**Recomendação preliminar** (ver seção 10): estender o padrão em memória já existente (`buildFoodLogSuggestions`) antes de introduzir contadores persistidos, e tratar popularidade global como uma lista estática/curada de baixo custo (reaproveitando `searchSourcePriority` e o próprio catálogo TACO já pré-carregado em `onboardingCatalog.json`) em vez de agregação cross-user em tempo real.

---

## 2. Mapeamento da arquitetura atual

### 2.1 Telas e pontos de entrada

Todos os fluxos convergem para **um único componente compartilhado**: `FoodSearchScreen` (`src/screens/nutrition/FoodSearchScreen.tsx:145`), parametrizado por `catalog` (`'generation'` | `'logging'`), `presentation` (`'modal'` | `'sheet'` | `'inline'`) e `variant` (`'profile'` | `'nutrition'` | `'onboarding'`).

| Ponto de entrada | Arquivo:linha | catalog | presentation |
|---|---|---|---|
| Diário → "+ Adicionar alimento" | `src/screens/nutrition/NutritionShell.tsx:1238` | logging | sheet |
| Registro de refeição | `src/screens/nutrition/RegisterMealScreen.tsx:329` | logging | inline |
| Criação de receita (busca de ingrediente) | `src/screens/nutrition/CreateRecipeScreen.tsx:344` | logging | inline |
| Perfil Nutricional (preferidos/habituais/excluídos) | `src/screens/nutrition/NutritionProfileScreen.tsx:282,304` | generation | inline |
| Scanner de código de barras | `src/screens/nutrition/BarcodeScannerModal.tsx:45` | — (resolução direta, não busca textual) | modal |
| Biblioteca pessoal (`NutritionLibraryScreen`) | `src/nutrition/ui/libraryModel.ts:102-106` | — mecanismo totalmente separado, filtro local substring sobre itens já carregados do próprio usuário | — |

**Não encontrado**: busca de alimentos por reconhecimento de imagem de prato/foto. Nenhuma referência a isso no repositório.

### 2.2 Dois catálogos globais paralelos (não um único catálogo)

| Coleção Firestore | Propósito | Escrita client | Regras |
|---|---|---|---|
| `nutritionFoods` (raiz) | Catálogo curado para **geração de dieta por IA** — só alimentos simples aprovados | `allow write: if false` | `firestore.rules:3624-3627` |
| `foodLogCatalog` (raiz) | Catálogo amplo para **busca/registro no diário** — inclui industrializados/marcas | `allow write: if false` | `firestore.rules:3636-3639` |
| `nutritionCatalogMeta/current`, `foodLogCatalogMeta/current` | Metadados de versão | leitura autenticada | `firestore.rules:3625,3637-3641` |

Adicionalmente:
- `src/nutrition/catalog/onboardingCatalog.json` — 173 alimentos TACO 4ª ed. 2011, empacotado estaticamente no bundle, com `searchPrefixes` pré-computado.
- FatSecret API (externa) — busca de produtos de marca sob demanda; materializada em `foodLogCatalog` após seleção (`functions/src/nutrition/foodLog/materializeExternalFood.ts`).
- Open Food Facts — lookup de código de barras ao vivo (`functions/src/nutrition/foodLog/offLiveClient.ts`) e import bulk manual via scripts (`scripts/nutrition/foodLog/importOffBulk.ts`).
- TACO/TBCA — fonte-base importada via scripts manuais (`scripts/nutrition/foodLog/importTaco.ts`).

### 2.3 Tipos de alimento e identificação

Namespaces por prefixo de ID, estáveis mas não unificados entre si:

| Prefixo | Tipo | Armazenamento |
|---|---|---|
| `nf_{source}_{sourceId}_{hash16}` | Catálogo de geração (`nutritionFoods`) | raiz Firestore |
| `flc_...` | Catálogo de registro (`foodLogCatalog`) | raiz Firestore |
| `custom_{...}` | Alimento personalizado do usuário | `users/{uid}/nutritionFoods` (subcoleção, mesmo nome de coleção do catálogo raiz, mas entidade diferente) |
| `recipe_{...}` | Receita do usuário | `users/{uid}/nutritionRecipes` |

Campo `origin` no tipo `NutritionFoodPick` (`FoodSearchScreen.tsx:35`) marca explicitamente `'catalog' | 'custom' | 'recipe' | 'food_log'` em cada seleção. Favoritos **não** são um tipo — são uma flag booleana por id, aplicável sobre qualquer `origin`.

**Consistência catálogo ↔ diário**: cada item do diário guarda um `snapshot`/`snapshotPer100g` **congelado** no momento do registro — alterações futuras no catálogo nunca afetam retroativamente dietas/diário já registrados (`functions/src/nutrition/diary/mutate.ts:94`, `docs/nutrition/04_food_catalog/food_catalog_model.md:169-181`). O `foodId` resolve para a coleção correta conforme o campo `source` do item (`catalog_food→nutritionFoods`, `food_log_catalog→foodLogCatalog`, `custom_food/recipe→subcoleções do usuário`). Não há merge automático entre fontes diferentes (ex. TBCA x TACO) — exige revisão manual.

### 2.4 Schemas de dados relevantes

`NutritionFood` (generation, `src/types/nutrition.ts:461-493`) e `FoodLogEntry` (logging, `types/nutrition.ts:597-630`) compartilham a maior parte da estrutura: `name`, `aliases`, `category`, `source`, `nutritionPer100g`, `catalogVersion`, `searchPrefixes`. Diferenças notáveis: `FoodLogEntry` tem `barcode`, `status` (active/hidden/deprecated), `searchSourcePriority` (0=genérico, 1=marca) e `servings` (unidades naturais). `NutritionFood` tem `generationStatus` (gate de elegibilidade para IA) e `dietaryFlags`/`allergens`.

`NutritionCustomFood` e `NutritionRecipe` são schemas reduzidos, sem `aliases`/`searchPrefixes` — consistente com nunca passarem por query Firestore de texto (filtro client-side simples sobre listas pequenas já carregadas).

---

## 3. Fluxo completo da busca de alimentos

1. **Abertura da tela** (`FoodSearchScreen`): nenhuma query é disparada com campo vazio.
2. **Estado vazio** (`catalog='logging'` apenas — nunca para `generation`): renderiza `browseSuggestions` (`FoodSearchScreen.tsx:569-635`), nesta ordem — (a) recentes/frequentes (`foodLogSuggestions`, derivado pelo chamador via `buildFoodLogSuggestions`, sem leitura própria aqui), (b) favoritos ainda não listados, (c) "meus alimentos" (cap 8), (d) "minhas receitas" (cap 8). Se `catalog='generation'` ou nada disponível: nenhuma sugestão, apenas prompt "digite mais".
3. **Digitação**: debounce de 350ms (`DEBOUNCE_MS`, `FoodSearchScreen.tsx:53`), mínimo de 2 caracteres para disparar busca (`query.trim().length < 2` → não busca, linha 337). Um contador de requisição (`searchRequestRef`) descarta respostas de buscas obsoletas (race condition guard).
4. **Resolução de fonte** (`catalog='logging'`): arquitetura federada — primeiro consulta local (`foodLogCatalog` via Firestore), e só se o resultado local não cobrir todos os tokens da query (`isLocalResultSufficient`, `federatedSearchProvider.ts:25-33`) cai para FatSecret via Cloud Function. Resultados externos só são persistidos quando o usuário efetivamente seleciona o item (`materializeExternalFoodFatSecret`).
5. **Resolução de fonte** (`catalog='generation'`): query direta e única a `nutritionFoods`, sem fallback externo.
6. **Código de barras**: fluxo paralelo, não textual — resolve local primeiro, depois Cloud Function que consulta Open Food Facts/FatSecret ao vivo.
7. **Ranking** aplicado client-side sobre o pool de candidatos retornado (ver seção 4).
8. **Paginação**: cursor-based, `pageSize` default 20 (máx 30), pool de candidatos de 40 documentos por página lidos do Firestore antes do ranking (`CANDIDATE_POOL_SIZE = 40`).

---

## 4. Critérios atuais de ordenação

Ranking **puramente lexical/determinístico, sem ML, sem popularidade**, implementado em duas funções quase idênticas:

- `rankFoodLogResults` (`src/nutrition/foodLog/rank.ts:47-100`, catalog=logging) — escada de 10 tiers: match exato de nome normalizado → alias não-marca exato → token inicial → todos os tokens como palavra inteira no nome → alias de marca exato → todos os tokens em nome OU aliases → algum token inteiro → prefixo → substring → fallback por sinônimo.
- `rankNutritionCatalogResults` (`src/nutrition/catalog/rank.ts:26-51`, catalog=generation) — mesma lógica, 9 tiers (sem conceito de marca).

**Dentro de cada tier**, critério de desempate, nesta ordem: (a) intenção de marca na query, (b) `personalRank` — favoritos antes de recentes antes do resto (**nunca sobrepõe relevância textual** — comentário explícito no código, `rank.ts:6`), (c) `sourceRank` — fontes genéricas (TACO/TBCA) antes de marcas, (d) alfabético pt-BR final.

**Pré-ranking no servidor**: campo `searchSourcePriority` (0=genérico, 1=marca) gravado no documento e usado em `orderBy()` na própria query Firestore — já ordena o pool de candidatos antes do ranking client-side.

**Tratamento de texto**: normalização central (`normalizeSearchText`, `src/nutrition/catalog/normalize.ts:49-52`) — NFD, remove diacríticos, lowercase, remove não-alfanumérico. Múltiplas palavras: a palavra mais longa não-stopword vira "âncora" da query Firestore (`array-contains-any`), as demais são filtradas client-side. Stopwords pt-BR fixas (`de, da, do, das, dos, com, sem, e, a, o, em`). Sinônimos: dicionário curado manualmente, pequeno (`FOOD_LOG_SYNONYM_GROUPS`, ex. mussarela/muçarela/mozarela). Compostos hifenizados geram alias extra na importação. **Não há stemming/singular-plural genérico. Não há lib de fuzzy search (Fuse.js/Algolia/Typesense/MiniSearch) em uso** — confirmado por grep em ambos `package.json` (app e functions).

---

## 5. Estrutura e disponibilidade do histórico alimentar

### 5.1 Armazenamento

`users/{uid}/nutritionDailyLogs/{localDate}/meals/{slot}/items/{itemId}` — um doc por item logado, dentro de um doc por slot de refeição fixo, dentro de um doc por dia. Escrita autoritativa via Cloud Function transacional `mutateNutritionDiaryV1` (`functions/src/nutrition/diary/mutate.ts:141-357`); existe também um caminho legado client-direct para contas ainda não migradas.

### 5.2 Referência vs. snapshot

Ambos coexistem por tipo: itens com `source` ∈ `{catalog_food, custom_food, food_log_catalog, recipe}` carregam `foodId` (FK estável) **e** um `snapshotPer100g` congelado — edição de quantidade sempre reescala a partir do snapshot congelado, nunca relendo o catálogo atual. Itens `plan_snapshot` (seguiu opção de plano recomendado) **não têm `foodId`** — ficam fora de qualquer agregação por alimento.

### 5.3 O que NÃO existe (confirmado por busca exaustiva, zero ocorrências)

- Contador persistido de uso por alimento (`usageCount`/`timesUsed`). O próprio código documenta a decisão deliberada de não persistir (`src/nutrition/foodLog/recent.ts:38-46`): introduzir isso exigiria um novo write path a cada mutação de diário e um novo documento por `(uid, foodId)`.
- Campo `lastUsedAt`/`lastLoggedAt` por `(uid, foodId)`. Existe apenas `loggedAt` por item individual.

### 5.4 O que já existe (protótipo funcional de frecency, hoje subutilizado)

`buildFoodLogSuggestions` (`src/nutrition/foodLog/recent.ts:56-78`) — agrupa os itens já carregados (semana atual + hoje) por `foodId`, conta ocorrências e guarda `lastLoggedAtMs`, ordena por `count desc, lastLoggedAtMs desc`. **Isto já é literalmente frecency ranking**, mas:
- Recomputado em memória a cada render, nunca persistido.
- Limitado à janela já assinada via `subscribeToDiaryWeek` (semana atual + hoje) — "não é frequência real de todo o histórico", por decisão explícita de custo documentada no código.
- Usado apenas (a) na lista de sugestões do estado vazio e (b) como desempate de tier no ranking — nunca sobrepõe relevância textual.

Não há lista de recentes/frequentes na Home nutricional.

### 5.5 Fluxos alternativos

- **Reconhecimento de imagem/IA de prato**: não existe no código.
- **Código de barras**: resolve para um `foodId` com prefixo `flc_`, entra no diário como `source: 'food_log_catalog'` — participa normalmente da agregação por `foodId`.
- **Receita**: `foodId` = id da receita (`recipe_...`), nutrição sempre recalculada dos ingredientes, participa normalmente da agregação.

Em nenhum dos três fluxos há atribuição especial de ID que quebre a agregação por `foodId` — a única exceção estrutural é `plan_snapshot`.

### 5.6 Local vs. remoto

Não há persistência offline do Firestore habilitada — confirmado explicitamente em `src/lib/firebase.ts` e documentado em `docs/phase3-cache-audit.md:7-8`: "Persistência global Firestore: C — não suportada no React Native pelo Firebase JS SDK". Diário é recarregado via `onSnapshot` a cada abertura de tela, dependente de rede, só se beneficiando do cache de sessão em memória do próprio SDK (não durável entre reinícios). `AsyncStorage` é usado apenas para idempotência de requisição (retry), não como cache de dados.

### 5.7 Isolamento por usuário

Estrito em múltiplas camadas: paths `users/{uid}/...`, Firestore Rules exigindo `isOwner(userId) && accountActive(userId)`, e a Cloud Function de mutação valida `expectedUid === uid` e checa locks de exclusão de conta antes de escrever.

---

## 6. Mecanismos existentes que podem ser reaproveitados

| Mecanismo | Arquivo | Reaproveitável para |
|---|---|---|
| `buildFoodLogSuggestions` (frecency em memória) | `src/nutrition/foodLog/recent.ts:56-78` | Base direta para frecency ranking — já implementa a fórmula `count desc, lastLoggedAtMs desc`; falta estender a janela/persistência |
| `personalRank` (desempate favoritos/recentes) | `src/nutrition/foodLog/rank.ts` | Ponto de extensão natural para pesos de personalização adicionais, sem tocar na escada de tiers textual |
| `searchSourcePriority` (boost pré-computado no documento) | `src/nutrition/foodLog/normalize.ts:169` | Padrão já validado para introduzir um boost estático (ex. popularidade por categoria) sem custo de leitura extra |
| `FoodLogSearchCache` (TTL 60s + LRU em memória) | `src/nutrition/foodLog/searchCache.ts` | Modelo pronto para cache de resultados personalizados, desde que a chave de cache incorpore identidade do usuário quando necessário |
| `onboardingCatalog.json` (173 itens TACO pré-embalados) | `src/nutrition/catalog/onboardingCatalog.json` | Candidato de baixo custo para lista estática de "alimentos comuns" no Zero-Query para usuários novos |
| Padrão transacional de contador (usado para `streakNutritionDays`) | `functions/src/nutrition/diary/mutate.ts` | Modelo já testado em produção para, se decidido, introduzir um contador `(uid, foodId)` transacionalmente seguro |
| `favoriteFoodIds`/`favoriteRecipeIds` (Set já resolvido pelo chamador) | `FoodSearchScreen.tsx:316-317` | Mostra que sinais de personalização já fluem sem custo de leitura extra quando passados pelo chamador — padrão a repetir |

---

## 7. Análise de performance e custos (fatos comprovados vs. hipóteses)

### 7.1 Fatos comprovados no código

- Busca é sempre `getDocs` (leitura única), nunca listener, por query.
- Pool de candidatos: até 40 documentos lidos por busca fria, por página (`CANDIDATE_POOL_SIZE`/`GENERATION_CATALOG_CANDIDATE_POOL_SIZE = 40`).
- Benchmark real documentado (`docs/nutrition/catalog-expansion/17_c4_performance_cost.md`): 151 queries sobre 23.606 docs → média de **32,5 leituras por busca fria** (antes: ~45, com pool 60) — redução de reads totais de 6.788 para 4.900 nas 151 queries testadas.
- Cache de 60s + LRU existe **apenas** para `catalog='logging'` (`searchFoodLogCatalog`). Um hit evita completamente a leitura Firestore daquela página.
- `catalog='generation'` (`searchNutritionCatalog`) **não tem cache** — toda busca é leitura fria.
- Índices Firestore existentes para `searchPrefixes` (array-contains) em ambos os catálogos, mais índice dedicado para busca por barcode.
- Sem persistência offline do Firestore (confirmado, não estimado).
- Sem React Query/SWR no projeto (grep confirmado em `package.json`).
- Ranking (incluindo personalização atual por favoritos/recentes) é 100% client-side pós-leitura, sobre o pool já lido — **não adiciona leituras hoje**.
- Diário semanal usa leituras one-shot por dia alterado em vez de listeners aninhados por dia (decisão de custo documentada em comentário no código).

### 7.2 Hipóteses/riscos não comprovados pelo código (declarados como tal)

- Custo monetário de Firestore não foi convertido pelo próprio time ("porque preço, região, franquia e contrato não estão fixados" — citação do documento interno `17_c4_performance_cost.md:44`). Esta auditoria também não estima custo em R$/US$ — seria hipótese, não fato.
- Se uma futura personalização exigir dados adicionais por usuário que não cabem no pool de 40 documentos já lido (ex. embeddings, scores externos), isso adicionaria leituras — risco identificado, não medido, pois a funcionalidade não existe ainda.
- O catálogo `generation` (sem cache) teria custo marginal maior que `logging` para qualquer mudança que force mais buscas nesse caminho — inferência lógica a partir da ausência de cache confirmada, não um número medido.

### 7.3 Decisão já registrada pelo próprio time (não desta auditoria)

`docs/nutrition/catalog-expansion/17_c4_performance_cost.md:48`: decisão explícita de **não introduzir** Algolia/Typesense, com reavaliação condicionada a "telemetria de produção que demonstre p95/custo inadequado". Esta auditoria não encontrou motivo para contradizer essa decisão — o ranking atual já é determinístico e rápido o suficiente para operar sobre um pool pequeno sem motor de busca dedicado.

---

## 8. Problemas, riscos e limitações encontrados

Classificados por gravidade (Alto/Médio/Baixo), com status de confirmação.

1. **[Médio, confirmado]** Assimetria de cache entre catálogos: `generation` não tem cache de 60s que `logging` tem. Qualquer personalização que precise re-buscar com mais frequência nesse catálogo pagará custo sem amortecimento.
2. **[Médio, confirmado]** Frecency atual está limitada à janela de "semana atual + hoje" por decisão deliberada de custo — não é frequência real de todo o histórico do usuário. Qualquer promessa de produto de "progressivamente personalizar conforme o usuário registra" precisa decidir se essa janela basta ou precisa ser estendida (com custo associado).
3. **[Médio, confirmado]** Itens `source: 'plan_snapshot'` não têm `foodId` — não podem contribuir para frecency/popularidade por alimento. Se uma parcela relevante dos registros vier desse fluxo, a cobertura de qualquer personalização por alimento será sistematicamente incompleta para esses casos.
4. **[Baixo, confirmado]** Sem persistência offline do Firestore — toda sessão nova é leitura de rede plena. Isso já é uma limitação estrutural pré-existente do app inteiro (não introduzida por esta investigação), mas relevante para projetar custo de qualquer feature nova que leia mais dados.
5. **[Baixo, confirmado]** Nenhum mecanismo de popularidade global existe hoje — usuários novos sem histórico não têm nenhum sinal além da ordenação textual pura. Não é um "bug", é uma ausência de funcionalidade a ser construída.
6. **[Informativo, não é problema]** Não há inconsistência de identificação de ID entre catálogo e histórico para os tipos que importam (catalog_food, custom_food, food_log_catalog, recipe) — os namespaces de prefixo (`nf_`, `flc_`, `custom_`, `recipe_`) são estáveis e cada item do diário carrega `foodId` + snapshot congelado. Isso foi investigado especificamente a pedido e **não encontrado** problema.

---

## 9. Alternativas arquiteturais para a futura implementação

### 9.1 Zero-Query Suggestions

- **Para usuário com histórico**: já existe (`foodLogSuggestions` no estado vazio). Risco/decisão: estender a janela de lookback além de "semana atual + hoje".
- **Para usuário novo sem histórico**: não existe hoje. Alternativas:
  - (A) Lista estática curada (reaproveitar `onboardingCatalog.json` ou subconjunto do catálogo TACO com `searchSourcePriority=0`) — custo zero de leitura adicional, mas precisa de curadoria manual de quais itens exibir.
  - (B) Query Firestore com `orderBy(searchSourcePriority)` sem filtro de texto, limitada (ex. `limit(20)`) — baixo custo, não exige dado novo, mas não é "popularidade" real, é só priorização de fonte.
  - (C) Agregação cross-user real (ex. contagem de quantos usuários já registraram cada alimento) — exige infraestrutura nova (write path + agregação), maior custo e complexidade.

### 9.2 Popularity Ranking

Não existe hoje nenhuma forma, nem estática nem dinâmica, de popularidade. Para implementar:
- Mais simples: lista estática curada manualmente (igual onboarding), atualizada por import, sem custo de leitura em tempo real.
- Mais robusto: contador agregado por alimento (`popularityCount` no próprio documento do catálogo), incrementado via Cloud Function na mutação do diário (mesmo padrão transacional já usado para `streakNutritionDays`) — exige novo write path, mais custo de escrita, e decisão sobre janela temporal (é "popularidade de sempre" ou "dos últimos N dias"?) — decisão de produto, não técnica, e não deve ser tomada nesta auditoria.

### 9.3 Personalized Search Ranking

Caminho de menor atrito: estender `personalRank` (desempate dentro de tier) com mais sinais (frecency, não só favorito/recente booleano), continuando a garantir que personalização nunca sobrepõe relevância textual — preservando a garantia de qualidade de busca já documentada no código atual.

### 9.4 Frecency Ranking

Já prototipado (`buildFoodLogSuggestions`). Dois caminhos de evolução, com trade-offs opostos:
- **(A) Estender em memória**: ampliar a janela de dados já assinados (ex. 30 dias em vez de semana atual), sem introduzir contador persistido. Custo: mais dados lidos ao assinar o diário (listener maior), mas zero novo write path.
- **(B) Introduzir contador persistido `(uid, foodId) → {count, lastUsedAt}`**: write path novo na transação de mutação do diário (padrão já validado para streaks). Custo: uma escrita adicional por mutação de diário, mas leitura de frecency se torna O(1) independente da janela de histórico.

Nenhuma das duas é claramente superior sem decisão de produto sobre profundidade de histórico desejada — ver seção 10.

### Comparação por critério

| Critério | Lista estática | Query Firestore sem agregação | Contador em memória estendido | Contador persistido novo |
|---|---|---|---|---|
| Simplicidade | Alta | Alta | Média | Baixa |
| Performance | Alta (zero custo) | Média | Média (depende da janela) | Alta (O(1) na leitura) |
| Escalabilidade | Baixa (manual) | Média | Baixa (cresce com histórico) | Alta |
| Custo Firebase | Nenhum | Baixo | Médio (mais dados por listener) | Médio (write extra por mutação) |
| Consistência | Alta (congelada) | Alta | Alta | Requer transação cuidadosa |
| Compatibilidade com usuários existentes | Total | Total | Total (dados já existem) | Requer backfill ou aceitar contagem zerada no início |
| Preserva relevância textual | N/A (é zero-query) | N/A | Sim (desempate apenas) | Sim (desempate apenas) |
| Manutenção | Exige curadoria manual | Baixa | Baixa | Média (novo write path a manter) |

---

## 10. Recomendação técnica preliminar

Com base exclusivamente nas evidências acima — **sem definir pesos, fórmulas ou períodos**, apenas direção arquitetural:

1. **Zero-Query para usuário novo**: começar pela alternativa (A) da seção 9.1 — lista estática reaproveitando dados já existentes (`onboardingCatalog.json`/`searchSourcePriority`). É a única opção com custo zero e compatibilidade total, sem exigir nenhuma infraestrutura nova. Evoluir para agregação cross-user real só se houver evidência de que a lista estática é insuficiente.
2. **Frecency**: evoluir o protótipo já existente (`buildFoodLogSuggestions`) em vez de criar um mecanismo paralelo — ele já resolve a lógica de combinação frequência+recência corretamente. A decisão entre estender a janela em memória vs. introduzir contador persistido depende de quão "profunda" a personalização precisa ser (decisão de produto, não técnica) — ver pendências abaixo.
3. **Personalized Ranking**: manter a garantia estrutural já presente no código — personalização nunca deve sobrepor relevância textual, apenas desempatar dentro do mesmo tier semântico. Essa garantia é hoje uma decisão de design deliberada e documentada; reverter isso teria efeito colateral real (ex. um alimento pouco relevante aparecer antes de um mais relevante só por ser usado com frequência).
4. **Catálogo `generation`**: antes de estender qualquer personalização a esse catálogo, avaliar se vale a pena introduzir o mesmo cache de 60s que `logging` já tem — hoje ele pagaria custo mais alto por falta desse amortecimento.
5. **Não** introduzir Algolia/Typesense/motor de busca externo neste momento — a decisão já registrada pelo time de manter Firestore + ranking client-side é consistente com as evidências desta auditoria (pool pequeno, ranking rápido, sem necessidade demonstrada de full-text search real).

---

## 11. Arquivos e funções provavelmente envolvidos na implementação futura

| Arquivo | Papel provável |
|---|---|
| `src/nutrition/foodLog/recent.ts` | Base para evoluir frecency (`buildFoodLogSuggestions`, `recentFoodLogIds`) |
| `src/nutrition/foodLog/rank.ts` | Ponto de extensão de `personalRank` para novos sinais de personalização |
| `src/nutrition/catalog/rank.ts` | Equivalente para catálogo `generation`, se personalização for estendida a ele |
| `src/screens/nutrition/FoodSearchScreen.tsx` | Consumo de sinais de personalização no estado vazio e durante digitação |
| `src/services/foodLogCatalog.ts` | Cache de busca (`FoodLogSearchCache`), candidato a adaptação para considerar identidade do usuário na chave |
| `src/services/nutritionFoods.ts` | Catálogo `generation` — candidato a receber cache equivalente |
| `functions/src/nutrition/diary/mutate.ts` | Write path transacional — ponto de extensão se um contador persistido `(uid, foodId)` for decidido |
| `src/nutrition/catalog/onboardingCatalog.json` | Fonte candidata para lista estática de Zero-Query para usuários novos |
| `src/types/nutrition.ts` | Schemas (`NutritionFood`, `FoodLogEntry`, `NutritionLoggedFoodItem`) a estender se novos campos de personalização forem necessários |
| `docs/nutrition/catalog-expansion/17_c4_performance_cost.md` | Referência de custo/benchmark a manter atualizada se o pool de candidatos ou estratégia de cache mudar |

---

## 12. Decisões que ainda precisam ser tomadas antes de implementar

Nenhuma destas foi decidida por esta auditoria — são explicitamente de produto/arquitetura, a definir pelo time antes de codar:

1. Profundidade de histórico para frecency: manter janela curta (ex. semana) em memória, ou estender para persistência com contador de longo prazo?
2. Se introduzir contador persistido: qual a unidade de decaimento de recência (dias? uma função de half-life?) — **não definir fórmula agora**, só decidir se have essa funcionalidade.
3. Popularidade global: lista estática curada manualmente vs. agregação cross-user real — e, se agregação, qual a política de privacidade/anonimização (nenhum mecanismo cross-user existe hoje, então isso seria infraestrutura nova desde o zero).
4. Como tratar itens `plan_snapshot` (sem `foodId`) na futura cobertura de frecency/popularidade — aceitar a lacuna, ou mudar esse fluxo para também carregar `foodId`?
5. Se o catálogo `generation` (Perfil Nutricional) deve ou não receber a mesma personalização do catálogo `logging` — hoje são semanticamente diferentes (preferências permanentes vs. registro de consumo), e o próprio código já documenta que consumo recente não deve influenciar os pickers do Perfil Nutricional.
6. Orçamento de leitura/escrita Firestore aceitável para a nova feature — nenhum teto foi definido nesta auditoria, só o estado atual (pool de 40, cache de 60s só em `logging`).
7. Se vale introduzir cache equivalente no catálogo `generation` antes ou depois de adicionar personalização ali.

---

## 13. Evidências, referências e limitações da auditoria

### 13.1 Metodologia

Realizada por 4 investigações paralelas, cada uma somente-leitura (sem Edit/Write em código), cobrindo: (1) UI/hooks/componentes de busca, (2) catálogo de alimentos e popularidade global, (3) histórico/diário alimentar e persistência de uso, (4) performance/cache/custos Firestore. Cada investigação citou arquivo:linha para suas afirmações; achados de ausência (ex. "não existe contador de uso") foram verificados por busca exaustiva de termos (grep) no código-fonte, não por amostragem.

### 13.2 O que é fato comprovado pelo código vs. hipótese

- **Fatos comprovados**: toda a seção 2-7 é baseada em leitura direta de código-fonte, schemas, Firestore Rules e índices — não em suposição.
- **Hipóteses/estimativas explicitamente marcadas**: custo monetário de Firestore (seção 7.2), risco de custo marginal de personalização no catálogo `generation` (inferência lógica, não medida), e as recomendações da seção 10 (julgamento técnico, não fato verificável no código).
- **Decisões de produto já tomadas pelo próprio time antes desta auditoria** (não geradas por esta investigação): manter Firestore em vez de Algolia/Typesense (`17_c4_performance_cost.md:48`), e a decisão deliberada de não persistir contador de frequência (`recent.ts:38-46`).

### 13.3 Limitações desta auditoria

- Não foi executado nenhum código, benchmark ou teste — toda conclusão de performance vem de documentação/comentários já existentes no repositório, não de medição nova.
- Não foi analisado volume real de produção (quantos usuários, quantos registros por dia) — qualquer estimativa de escala não foi feita aqui.
- Não foi revisado o cliente FatSecret/Open Food Facts em profundidade de contrato de API (limites de rate, custo por chamada externa) — mencionados apenas como existência confirmada do mecanismo.
- Esta auditoria não leu `docs/23_navegacao_e_lifecycle.md` nem `docs/26_bootstrap_e_navegacao_raiz.md` em profundidade (fora do escopo de busca de alimentos) — caso a implementação futura envolva nova tela/lifecycle, esses documentos devem ser lidos antes, conforme `AGENTS.md` §1.
