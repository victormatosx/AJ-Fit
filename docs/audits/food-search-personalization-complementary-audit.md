# Auditoria complementar — Viabilidade de índice local de personalização da busca de alimentos

- **Data:** 2026-12-24
- **Tipo:** Auditoria somente-leitura, continuação de `docs/audits/food-search-personalization-audit.md` (não modificado). Nenhum código, configuração ou dado foi alterado. Único artefato produzido/modificado: este documento.
- **Objetivo desta etapa:** avaliar se é possível implementar Zero-Query Suggestions + Frecency Ranking + Popularity padrão **sem nenhuma leitura/escrita remota obrigatória nova**, via índice local (AsyncStorage), e produzir um plano técnico detalhado — sem implementar nada.
- **Método:** 4 investigações paralelas read-only sobre o código real, cobrindo (1) storage local e reconciliação do diário, (2) ciclo de vida de conta/isolamento por uid, (3) compatibilidade de `onboardingCatalog.json`, (4) arquitetura do pool de candidatos de busca e cache. Toda afirmação é rastreada a arquivo:linha. Pontos não confirmados são marcados como hipótese/avaliação.

---

## 1. Resumo executivo

**Resposta direta às 7 perguntas do relatório (detalhadas nas seções correspondentes):**

1. **É possível implementar com zero leituras/escritas remotas *adicionais* obrigatórias?** Sim, para o caminho feliz de contagem de uso — mas com uma ressalva crítica: o mecanismo de idempotência que já existe no backend (`requestId` + `nutritionDiaryOperationReceipts`) **não é hoje consumido pelo cliente** (os call-sites descartam o resultado da mutação). Sem corrigir isso, qualquer índice local de frequência corre risco real de contar duplicado em retries de rede — não é uma leitura/escrita *nova*, é usar um dado que a resposta já devolve e hoje é jogado fora. Ver seção 3.2.
2. **Qual arquitetura é mais adequada?** Índice local por evento (estratégia B — "registro de eventos individuais", não "contadores agregados" puros), namespaced por uid, seguindo o padrão já estabelecido em `src/lib/homePresentationSnapshot.ts`. Ver seções 2 e 9.
3. **Como garantir que a frequência não seja inflada por duplicatas?** (a) nunca contar a partir de snapshots do listener (`onSnapshot` reemite itens já vistos a cada remontagem — fato confirmado), só a partir de callbacks de mutação bem-sucedida; (b) capturar `replayed` do resultado da mutação e ignorar quando `true`; (c) deduplicar por `itemId` estável antes de agregar. Ver seção 3.
4. **Como incluir alimentos frequentes fora do pool original de 40 candidatos?** Injetar candidatos extra (histórico local + lista estática) no ponto já existente de "candidatos → ranking" em `src/services/foodLogCatalog.ts:132-136`, reaproveitando `matchesRefineWords`/`rankFoodLogResults`/`dedupeFoodLogSearchResults` (funções puras e schema-agnósticas — fato confirmado). Ver seção 6.
5. **Como disponibilizar alimentos comuns antes da digitação sem comprometer integridade?** `onboardingCatalog.json` **não é diretamente reaproveitável** para o catálogo de logging — schema errado (IDs `nf_`, sem `status`/`searchSourcePriority`/etc) e sem gate de aprovação equivalente no backend para esse caminho. Recomenda-se gerar um novo export estático a partir do subconjunto `foodLogCatalog` com `searchSourcePriority === 0` (TACO/TBCA), usando o pipeline de build já existente como modelo. Ver seção 5.
6. **Limitações que permanecerão?** Divergência permanente do índice entre dispositivos da mesma conta (sem sincronização — aceito, há precedente); risco residual de exibir uma sugestão de histórico com status desatualizado até o momento da seleção (mitigado, não eliminado, pelo padrão já existente de `selectSuggestion`); drift não detectável em runtime entre catálogo estático e o catálogo vivo. Ver seção 12 (limitações) e seções 5-7.
7. **Estamos tecnicamente prontos para implementar?** Quase — falta um pré-requisito de código concreto e pequeno (capturar `replayed`/`itemIds` nos 5 call-sites de mutação do diário) antes que qualquer índice local de frequência possa ser considerado confiável. Sem isso, a estratégia funciona "na maior parte do tempo" mas tem um buraco de correção conhecido. Ver seção 3.2 e seção 10 (plano).

---

## 2. Persistência local do histórico de utilização

### 2.1 Mecanismos de storage local já existentes (fato confirmado)

Não há um módulo central único — o padrão estabelecido no projeto é **um arquivo por feature**, cada um com: chave namespaced por uid, fila FIFO local serializando leitura-modificação-escrita, parse defensivo com fallback seguro. Exemplares diretos a seguir como modelo:

- `src/lib/homePresentationSnapshot.ts` — **precedente mais direto**: já é um "índice de frequência local por uid" (frequência de treino), cacheado, validado, sem sincronização entre dispositivos. Modelo estrutural recomendado para o índice novo.
- `src/lib/profilePresentationCache.ts` — mesmo padrão, com `uid` embutido no valor serializado e validado no parse (defesa em profundidade contra chave certa com conteúdo de outra identidade).
- `src/services/nutritionDiaryProtocol.ts:22` — já usa AsyncStorage para idempotência de request (`@ajfit/diary-v1/${uid}/...`), relevante porque é o mesmo domínio (diário) e já resolve parte do problema de "qual foi o resultado da última chamada".

Não há SQLite/MMKV/Realm no projeto (`grep` confirmado só bate em nomes de teste/i18n não relacionados). Não há limite de tamanho documentado para AsyncStorage no repositório — qualquer novo índice precisa assumir o limite padrão de plataforma (~6MB Android) por conta própria, como nenhum mecanismo existente trata isso hoje.

### 2.2 Estratégia A (contadores agregados) vs. B (log de eventos individuais)

**Recomendação: B, com ressalva prática.**

| | A — contador agregado por foodId | B — log de eventos individuais |
|---|---|---|
| Estrutura | `{ [foodId]: { count, lastUsedAt } }` | `{ [foodId]: [{itemId, loggedAt, revision}, ...] }` |
| Consistência diante de replay | Frágil — soma incrementada sem registro do evento causador; se um replay for contado, a correção exige reconstruir do zero | Robusta — cada evento é identificável por `itemId`; um replay detectado depois pode ser removido sem afetar os demais |
| Consistência diante de deleção | Precisa decrementar sem registro do que foi somado — risco de drift | Remove o evento específico; a agregação (count/lastUsedAt) é sempre *derivada*, nunca a fonte de verdade |
| Custo de armazenamento | Menor | Maior, mas limitável por poda (mesmo padrão `pruned` já usado em `src/services/streakCelebrationStorage.ts:92-97`) |
| Precedente no backend | Nenhum — contraria o modelo de idempotência por evento que o próprio backend já usa (`requestId`+receipt) | Espelha o modelo de idempotência do backend — cada evento (`itemId`) é a unidade atômica de contagem, igual ao backend trata cada mutação |

**Fundamentação (fato confirmado):** o backend só garante idempotência por `requestId`+receipt, não por contador acumulado — e os `itemId`s são estáveis entre `add`/`edit`/`move` (mesmo id preservado, só `revision` muda — `functions/src/nutrition/diary/mutate.ts:220-242`). Um índice de eventos por `itemId` consegue, por construção, nunca contar o mesmo `itemId` duas vezes (basta checar presença antes de inserir), enquanto um contador agregado puro depende inteiramente da disciplina do call-site em não incrementar duas vezes — disciplina que, como mostrado na seção 3, **hoje não existe**.

---

## 3. Consistência e prevenção de duplicidades

### 3.1 Fatos confirmados sobre os caminhos de mutação do diário

- Caminhos de escrita: `addDiaryFood`, `updateDiaryEntryGrams`/`updateDiaryItemQuantity`, `removeDiaryEntry`, `moveDiaryEntry` (todos em `src/services/nutritionDiary.ts`). **Não existe** ação de "copiar/duplicar refeição" no código atual (`logMealOption` foi removido).
- `itemId`: no caminho transacional (produção padrão), é **gerado server-side e determinístico** a partir do `requestId` (`di_${hash(requestId)}`, `mutate.ts:206`) — preservado entre `edit`/`move`, só `revision` incrementa.
- **Deleção é física, sem tombstone** (`tx.delete(...)`, `mutate.ts:342`) — não há campo `deletedAt`. O client só sabe que um item sumiu porque ele deixa de aparecer no próximo snapshot da subcoleção.
- **`revision`** é só para concorrência otimista (`expectedRevision`), não é um identificador de evento.
- **Idempotência real**: `nutritionDiaryOperationReceipts` (`mutate.ts:20,146-159`) — uma segunda chamada com o mesmo `requestId`+payload retorna `{...result, replayed: true}` sem reexecutar.
- **Reemissão de snapshot**: `subscribeToDiaryWeek`/`subscribeToDiaryDay` são listeners `onSnapshot` puros — toda reabertura de tela reemite o snapshot completo, incluindo itens já vistos antes. O código atual usa `snap.docs.map(...)` direto, **não** `docChanges()` — ou seja, nem a distinção nativa do SDK (`added`/`modified`/`removed`) está sendo usada hoje.
- **Callback de sucesso explícito**: já existe e já é instrumentado para analytics — `src/screens/nutrition/NutritionShell.tsx:1293-1296,1318-1322,732-733` (`.then(() => trackNutritionEvent({name: 'nutrition_diary_item_added', ...}))` logo após `addDiaryFood(...)` resolver). Este é o ponto correto para encadear o incremento do índice — nunca o snapshot do listener.

### 3.2 O problema crítico: call-sites descartam `replayed` hoje

**Fato confirmado:** `sendDiaryCommandResult` (`nutritionDiaryProtocol.ts:39-41`) retorna um objeto contendo `replayed`/`itemIds`, mas **todos os 5 call-sites atuais** (`addDiaryFood:428`, `removeDiaryEntry:494`, `moveDiaryEntry:508`, `updateDiaryEntryGrams:463`, `updateDiaryItemQuantity:548`, em `src/services/nutritionDiary.ts`) fazem `await sendDiaryCommandResult(...)` **sem capturar o valor de retorno**. O caminho legado (não-transacional, `replaceMealItemsOnMeal`) não tem `requestId`/receipt algum.

**Por que isso importa para o índice local:** se o índice incrementar "a cada chamada de `addDiaryFood` que resolve sem lançar", ele conta tanto a chamada original quanto qualquer replay de rede que o backend detectou e desduplicou (`replayed: true`) — porque hoje essa informação nunca chega ao chamador.

**Aprofundamento pedido — o que mudaria, sem implementar agora:**

| Arquivo:linha atual | Mudança necessária (desenho, não implementação) |
|---|---|
| `src/services/nutritionDiaryProtocol.ts:33-41` (`sendDiaryCommand`) | Já retorna o resultado da callable — não precisa mudar a assinatura; já expõe `replayed`/`itemIds` no objeto resolvido. Nenhuma mudança aqui. |
| `src/services/nutritionDiary.ts:418-428` (`addDiaryFood`) | Trocar `await sendDiaryCommandResult(...)` por `const result = await sendDiaryCommandResult(...)`, e repassar `result` (ou um subconjunto `{itemIds, replayed}`) para quem chamou, em vez de `void`. A assinatura de retorno da função passaria de implícita (`Promise<void>`) para `Promise<{itemIds: string[]; replayed: boolean}>`. |
| `src/services/nutritionDiary.ts:453,544` (`updateDiaryEntryGrams`/`updateDiaryItemQuantity`) | Mesmo padrão — capturar e repassar `replayed`. |
| `src/services/nutritionDiary.ts:493` (`removeDiaryEntry`) | Capturar e repassar `replayed` — necessário para o decremento do índice não dobrar em retry. |
| `src/services/nutritionDiary.ts:504` (`moveDiaryEntry`) | Capturar, mas tipicamente **não deveria afetar contagem** (mesmo `itemId`, só mudou de slot) — o índice trataria `move` como neutro, igual já faz `nutritionActivityDeltas` para streak (`src/nutrition/diary/activity.ts:120-147`, precedente direto já confirmado na auditoria anterior). |
| `src/screens/nutrition/NutritionShell.tsx:1293-1296,1318-1322,732-733` (chamadores) | Já têm o padrão `.then(() => trackNutritionEvent(...))` — bastaria adicionar, no mesmo `.then`, a chamada ao índice local, condicionada a `!result.replayed`. |

Isso é uma mudança de código real (ainda que pequena e mecânica), portanto **não faz parte desta auditoria** — fica registrada aqui como pré-requisito explícito do plano de implementação (seção 10), a ser feita como primeiro passo, antes de qualquer lógica de índice.

**Mitigação possível no app sem essa mudança** (avaliação, não substitui a correção): como os `itemId`s do caminho transacional são determinísticos a partir do `requestId` (e o `requestId` já é persistido em AsyncStorage para fins de retry, `nutritionDiaryProtocol.ts:22-34`), o índice local poderia, como defesa em profundidade, também deduplicar por `itemId` observado — se o mesmo `itemId` já estiver registrado no índice, um segundo "evento de sucesso" com o mesmo id não incrementa de novo. Isso cobre o caso de replay (mesmo `itemId`, portanto mesmo evento), mas é redundante e inferior a simplesmente consumir `replayed` diretamente — é apresentado aqui só como rede de segurança adicional, não como alternativa à correção dos call-sites.

### 3.3 Demais cenários do pedido (fato + avaliação)

| Cenário | Tratamento correto (avaliação fundamentada no que foi confirmado) |
|---|---|
| Edição de quantidade | Mesmo `itemId` — não é um "novo uso" do alimento, é o mesmo evento atualizado. O índice guarda por `itemId`; uma edição só atualiza o registro existente (ex. `grams`), não cria novo. |
| Substituição de alimento (remove + add) | Dois eventos distintos com `itemId`s diferentes — tratados corretamente como "um uso removido, um uso novo" se cada callback de sucesso for respeitado isoladamente. |
| Exclusão de registro | Evento de remoção (callback de sucesso de `removeDiaryEntry`, condicionado a `!replayed`) decrementa/remove a entrada do índice correspondente ao `itemId`. |
| Exclusão de refeição | Não existe uma única operação atômica de "excluir refeição inteira" identificada no código (`removeDiaryEntry` opera por item) — se existir essa ação na UI, ela provavelmente dispara múltiplas chamadas de remoção individuais, cada uma tratável pelo mesmo mecanismo por item. **Não confirmado**: não investiguei explicitamente se existe uma função de limpar slot inteiro — marcado como ponto a confirmar antes da implementação. |
| Cópia/duplicação de refeição | **Não existe hoje no código** (confirmado por busca). Se vier a existir, cada item copiado teria seu próprio `itemId` novo gerado pelo backend, tratável como eventos novos distintos — nenhuma lógica especial adicional necessária, desde que cada cópia passe pelo mesmo call-site de `add`. |
| Recarregamento da mesma semana | Nunca deve re-contar — mitigado por nunca usar o snapshot do listener como gatilho de contagem (só o callback de mutação bem-sucedida). |
| Recebimento repetido do mesmo snapshot | Idem — o listener não é fonte de eventos de contagem. |
| Atualização otimista | Caminho legado (`replaceMealItemsOnMeal`) não tem idempotência real — uma atualização otimista que falhar e for refeita manualmente pelo usuário geraria um novo "evento de sucesso" genuíno (não é duplicata lógica, é uma ação nova do usuário) — comportamento aceitável. |
| Falha de sincronização / retry de operação | Coberto pelo mecanismo de `requestId`+`replayed` (3.2), desde que os call-sites sejam corrigidos. |
| Alterações em outro dispositivo | O índice local **não vê** eventos de sucesso de outro dispositivo (eles nunca passam pelo callback local) — limitação aceita, ver seção 12. |
| Registros retroativos | `loggedAt`/`localDate` do item podem ser de uma data passada — o índice deveria usar o campo de data do próprio evento (não "agora") para calcular recência corretamente; isso é um detalhe de implementação a especificar no plano, não investigado a fundo aqui. |
| Mudança de semana/mês/ano | Sem efeito direto no índice se ele for mantido por `foodId` (não por página de calendário) — a métrica de "frecency" atravessa naturalmente fronteiras de semana/mês, ao contrário do mecanismo atual (`buildFoodLogSuggestions`) que é limitado à janela assinada. |

**Deleção vs. "saiu da janela carregada" (pergunta específica do usuário):** como a deleção é física e sem tombstone, o único jeito confiável de distinguir "foi deletado" de "só não está mais na janela que assinei" é **nunca inferir deleção a partir da ausência em um snapshot** — só tratar como deleção um evento explícito de sucesso de `removeDiaryEntry`. Isso é consistente com a recomendação central desta seção: o índice só reage a callbacks de mutação, nunca a snapshots do listener.

**Limitação inevitável documentada:** se o usuário deletar um item em outro dispositivo, ou o app for reaberto depois de muito tempo sem ter processado aquele evento de remoção (app fechado durante a operação em outro device), o índice local **nunca saberá** da remoção — ele vai continuar contando aquele uso indefinidamente até, na melhor das hipóteses, uma reconciliação periódica contra uma janela de histórico real (ver seção 12).

---

## 4. Isolamento de contas e ciclo de vida

### 4.1 Fatos confirmados

- **Login**: `src/state/AuthContext.tsx` (Context central), `onAuthStateChanged` dispara `loadUserState(uid)`.
- **Logout**: `AuthContext.tsx:716-745` limpa seletivamente caches de apresentação namespaced por uid (`removeProfilePresentationCache`, `removeEvolutionSummaryPresentationCache`, `removeHomePresentationSnapshot`) — **não** chama `AsyncStorage.clear()` genérico. Outros dados namespaced por uid (diário, streaks) não são limpos no logout, e isso é aceitável *desde que* a chave seja namespaced (ver 4.2) — eles simplesmente ficam "órfãos" no dispositivo até serem sobrescritos pela mesma conta de novo.
- **Exclusão de conta**: `src/services/accountDeletionShutdown.ts` tem uma lista explícita de limpeza client-side — **nenhum dado de nutrição/diário local aparece nela hoje**, só os 3 caches de apresentação. Um índice novo precisaria ser **adicionado manualmente a essa lista**.
- **Padrão de proteção de identidade para dados assíncronos** (exigido por `AGENTS.md` §2): tag de "owner" atribuída dentro do callback, comparada contra a identidade atual — **nunca** um hook reativo com `setState` durante render. Já aplicado em `todayDiaryOwnerKey`/`todayDiaryIsCurrent` (ver `docs/23_navegacao_e_lifecycle.md` §18.2) e em `profilePresentationCache.ts`/`homePresentationSnapshot.ts` (uid embutido no valor serializado, validado no parse).
- **Risco real e documentado** (anti-precedente a evitar): `src/services/workoutSubstitutionsStorage.ts` (`ajfit-subs`) e `src/units/unitsStorage.ts` usam **chave global sem uid** — vazamento residual confirmado entre contas em troca de conta no mesmo dispositivo (admitido no próprio comentário do código).
- **Cold start/reinstalação**: comportamento padrão de plataforma — AsyncStorage sobrevive a cold start, é apagado em reinstalação/limpeza de dados do app. Nenhum mecanismo no projeto contorna isso; os caches existentes já toleram esse "miss" implicitamente.
- **Multi-dispositivo**: já há precedente direto e explícito de aceitar divergência permanente para dado local client-side (`src/services/nutritionOwnItemsCache.ts:34-43`, comentário citando exatamente esse cenário). `homePresentationSnapshot.ts` é o exemplo mais próximo (frequência local de treino, nunca sincronizada).

### 4.2 Recomendação direta

Seguir literalmente o modelo de `src/lib/homePresentationSnapshot.ts`: `keyFor(uid)` com uid embutido no corpo serializado, fila serial (`enqueue`), `blockedUids` para descartar escritas tardias pós-logout, e **adicionar explicitamente** `removeFoodUsageIndex(uid)` em dois pontos:
1. `AuthContext.tsx` (logout, junto às linhas 738-744) — por higiene de dispositivo compartilhado, não por risco de vazamento (que já é zero com chave namespaced).
2. `accountDeletionShutdown.ts` (lista de limpeza) — **necessário**, pois hoje nenhum dado de nutrição local é varrido na exclusão de conta.

---

## 5. Lista estática de alimentos comuns — viabilidade de `onboardingCatalog.json`

### 5.1 Conclusão: **não é diretamente reaproveitável** para o catálogo de logging

Fatos confirmados:
- Schema real do JSON: `{id, name, aliases, nutritionPer100g, source, searchPrefixes}`, IDs com prefixo `nf_`. **Falta tudo** que `FoodLogEntry` exige para aparecer corretamente no fluxo de logging: `status`, `searchSourcePriority`, `barcode`, `servings`, `provenance`, `locale`, `category`.
- **Não existe crosswalk codificado** entre `nf_` e `flc_`. Existe uma correlação de hash coincidente (mesmo algoritmo FNV/djb2 sobre `${type}:${sourceId}`, só mudando o prefixo) — verificada empiricamente, mas **não testada em nenhum lugar do código e não usada em runtime**. Depender disso seria inventar um contrato implícito frágil, quebrável silenciosamente se qualquer hash mudar.
- O backend sempre relê o Firestore antes de aceitar um registro (`mutate.ts:93-101`, `tx.get(ref)` dentro da transação) — **a premissa de "zero leitura Firestore ao logar via `nf_...`" é falsa**: o servidor sempre consulta.
- **Lacuna de segurança real encontrada**: para `source: 'catalog_food'` (`nf_...`), o backend **não verifica `generationStatus`** — só verifica existência do documento. Isso significa que, mesmo que um item tenha sido bloqueado (`blocked`) por motivo de segurança/qualidade de IA desde a geração do JSON estático, ele continuaria sendo aceito para registro no diário via esse caminho. Isso é uma lacuna pré-existente no backend, não introduzida por esta investigação — mas relevante porque significa que usar `onboardingCatalog.json` para logging herdaria esse risco sem nenhuma mitigação adicional.
- `NutritionFood` não tem um campo `status` equivalente a `active/hidden/deprecated` — tem `generationStatus`, com semântica diferente ("apto para geração de IA"), explicitamente documentado no código como não equivalente.

### 5.2 Alternativa recomendada

Exportar estaticamente, com o mesmo pipeline de build já existente (`scripts/nutrition/buildOnboardingCatalog.ts`) como modelo, um subconjunto do **próprio `foodLogCatalog`** filtrado por `searchSourcePriority === 0` (TACO/TBCA — dados de composição nacionais, já usados hoje como boost de prioridade na busca). Isso produz um JSON com:
- IDs `flc_...` nativos (sem depender de correlação de hash).
- Schema `FoodLogEntry` correto, incluindo `status` (já checado corretamente pelo backend para esse caminho: `mutate.ts:101`).
- Mesma fonte de dados (`scripts/nutrition/sources/taco-4a-edicao-2011-curated.json`) já usada pelo import real de logging (`scripts/nutrition/foodLog/importTaco.ts`), então sem inventar um pipeline novo.

Drift residual: mesma limitação de detecção só em build-time (não contra o Firestore vivo), mas risco estritamente menor que usar `generationStatus`, porque dados TACO/TBCA raramente mudam de status, ao contrário de itens revisados por critérios de segurança de IA.

**Decisão explícita para a próxima etapa** (não tomada aqui): qual exatamente o critério de curadoria dos 30-50 itens (todos os TACO/TBCA com prioridade 0? um subconjunto manualmente escolhido por categoria/popularidade intuitiva?) — é decisão de produto.

---

## 6. Limitação do pool de candidatos da busca

### 6.1 Fatos confirmados

- O cache (`FoodLogSearchCache`) armazena **candidatos brutos, antes do ranking** (`src/services/foodLogCatalog.ts:125-130`) — isso é favorável à arquitetura proposta: re-ranquear sobre um cache-hit não exige invalidar nada.
- Ponto único de interceptação limpo: `candidates → refined (matchesRefineWords) → pool → rankFoodLogResults → dedupeFoodLogSearchResults` (`foodLogCatalog.ts:132-136`). Um segundo ponto de merge pré-ranking já existe como precedente direto: `federatedSearchProvider.ts:82-83` (junta resultado local + FatSecret, dedup, re-ranking único).
- `matchesRefineWords`/`rankFoodLogResults` são **funções puras, schema-agnósticas** — dependem só de `name`/`aliases`/`brand`/`source`/`id`, nunca de metadados exclusivos do Firestore (`searchPrefixes` só é usado na query, não no ranking). Confirmado por comentário explícito no código ("Pure, no Firestore import").
- `dedupeFoodLogSearchResults` dedupe por `source.type:sourceId` (+barcode) — reutilizável para itens injetados, desde que tenham um `source` preenchido de forma estável e única (para itens da lista estática, precisaria de um `source.type: 'static'` com `sourceId` estável).

### 6.2 Riscos identificados (avaliação fundamentada)

- **Falso positivo em `isLocalResultSufficient`** (`federatedSearchProvider.ts:25-33`): essa função olha só o top-3 **já ranqueado** e usa correspondência de substring simples (sem sinônimos/tiers) para decidir se chama o FatSecret. Injetar itens de histórico/lista estática ANTES dessa checagem aumenta o risco de um item "lexicalmente abrangente mas pouco relevante" subir ao top-3 e suprimir indevidamente a chamada ao fallback externo. **Mitigação recomendada**: rodar `isLocalResultSufficient` apenas sobre os candidatos vindos do Firestore, injetando os itens extras *depois* dessa checagem — nunca deixando itens injetados contarem a favor de "suficiência local".
- **Paginação/cursor**: o cursor é construído a partir de `(searchSourcePriority, documentId)` — só existe para documentos reais do Firestore. Itens injetados não têm essa estrutura nativa. **Recomendação**: injeção só na primeira página (sem cursor), nunca em "load more" — espelhando o padrão já adotado para o fallback FatSecret, que também só atua na primeira página.
- **Snapshots desatualizados**: já existe exatamente o padrão certo para isso, mas só para `foodLogSuggestions` da tela vazia: `FoodSearchScreen.tsx:466-496` (`selectSuggestion`) relê o documento atual (`loadFoodLogEntry`) e confere `status === 'active'` **no momento da seleção**, nunca confiando no snapshot congelado para logar. Esse mesmo padrão precisaria ser reaplicado para qualquer item injetado via busca textual (hoje o caminho de seleção de resultado de busca normal não faz esse refetch). Dado o requisito de "zero leitura adicional", a abordagem correta é: mostrar otimisticamente (sem reler ao exibir), e só reler/validar no momento em que o usuário efetivamente seleciona o item — isso já tem precedente de UX aceito no app (`unavailableSuggestionIds`, toast "indisponível").
- **Itens ocultos/descontinuados**: mesma lógica — aceitar o risco de exibição ocasional de um item desatualizado, filtrar só na seleção. É a única opção compatível com "zero leitura Firestore adicional" durante a busca.
- **Invalidação de cache após novo registro na mesma sessão**: **não é necessária mudança nenhuma** — o cache guarda só candidatos brutos; o ranking (onde `recentIds`/`favoriteIds` entram via `personalRank`) roda sempre de novo, cache hit ou miss. Atualizar a prop `recentFoodIds` da tela-pai após um registro já basta para a próxima busca reordenar corretamente, sem tocar no `FoodLogSearchCache`.

---

## 7. Cache e performance

- Ranking roda sempre sobre o pool (cache hit ou miss) — personalização (reordenação) já é "grátis" hoje, sem custo de recálculo adicional relevante (é uma função síncrona sobre no máximo ~40-60 itens).
- Não recalcular "todo o histórico" a cada caractere: o índice local deve ser mantido como estrutura já agregada/indexada por `foodId` em memória (carregada uma vez do AsyncStorage ao montar a tela/sessão), não relido do AsyncStorage a cada tecla — leitura de AsyncStorage é assíncrona e não deve estar no caminho crítico de cada busca.
- Abertura de tela rápida: o índice deve ser carregado de forma não-bloqueante (ex. no bootstrap da sessão/tela, análogo a `homePresentationSnapshot`), com fallback para "sem personalização" até carregar, nunca atrasando a renderização inicial.
- Consumo de memória: limitar o índice a um número máximo de `foodId`s distintos e/ou eventos por `foodId` (poda periódica, mesmo padrão `pruned` já usado em `streakCelebrationStorage.ts`).

---

## 8. Avaliação das diretrizes de produto propostas (seção 8 do pedido)

| Diretriz proposta | Avaliação |
|---|---|
| Personalização só no catálogo de logging | **Adequado** — consistente com o fato confirmado de que o catálogo de generation (Perfil Nutricional) já tem semântica diferente (preferências permanentes, não histórico de consumo) e o próprio código já documenta essa separação. |
| Popularidade padrão via lista estática curada | **Adequado**, mas usar o subconjunto `foodLogCatalog` (seção 5.2), não `onboardingCatalog.json` diretamente. |
| Sem agregação cross-user | **Adequado e consistente** com a ausência total de infraestrutura de popularidade global hoje (confirmado na auditoria anterior). |
| Sem motor de busca externo adicional | **Adequado** — consistente com a decisão já registrada pelo time (`17_c4_performance_cost.md:48`). |
| Sem novos contadores persistidos no Firestore | **Adequado e viável**, com a ressalva do pré-requisito da seção 3.2 (capturar `replayed`). |
| Preferência por armazenamento local | **Adequado** — ver seção 2. |
| Reaproveitar `buildFoodLogSuggestions` | **Adequado** — é a base lógica correta, só precisa de uma fonte de dados mais profunda que a janela atual (o índice local supre isso). |
| Alimentos personalizados/receitas/código de barras considerados, respeitando elegibilidade | **Adequado** — todos têm `foodId` estável, então participam naturalmente do índice por evento, desde que o call-site de `add` para cada um passe pelo mesmo callback de sucesso. |
| `plan_snapshot` fora da v1 | **Tecnicamente necessário, não só preferível** — confirmado na auditoria anterior que esses itens não têm `foodId`, portanto não podem participar de nenhuma agregação por alimento sem mudança de schema (fora de escopo). |
| Relevância textual sempre preservada | **Já é a garantia estrutural atual** (`personalRank` nunca sobrepõe tier semântico) — a nova arquitetura deve preservar esse invariante, não introduzir um caminho que o quebre. |

Nenhuma diretriz proposta é tecnicamente inadequada; a única correção material é trocar a fonte da lista estática (seção 5).

---

## 9. Comparação arquitetural definitiva

| Estratégia | Performance | Custo leitura/escrita | Consistência | Escalabilidade | Complexidade | Persistência entre sessões | Compat. usuários existentes | Multi-dispositivo | Privacidade/isolamento | Risco de regressão | Manutenção |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 1. Só histórico semanal atual | Alta | Zero extra | Alta (já em produção) | Baixa (janela curta) | Já existe | Não (recalculado sempre) | Total | N/A (deriva do listener já sincronizado) | Já resolvido | Nenhum (sem mudança) | Baixa |
| 2. Ampliar janela Firestore | Média (mais dados por listener) | Médio (mais docs lidos/assinados) | Alta | Média | Baixa | Depende do listener, não persistido localmente | Total | Sincronizado (via Firestore) | Já resolvido | Baixo | Baixa |
| 3. Contador persistido no Firebase | Alta leitura (O(1)) | **Alto** (escrita extra por mutação) | Alta (transacional) | Alta | Média-Alta (novo write path) | Sim | Requer backfill ou aceitar zero inicial | Sincronizado nativamente | Resolvido por Rules | Médio (novo write path a testar) | Média |
| 4. Contador agregado local | Alta | Zero extra | **Frágil** (seção 2.2) | Baixa-Média | Baixa | Sim | Total (dados já existem localmente) | Divergente, permanente | Resolvido por namespacing uid | Médio (risco de drift silencioso) | Baixa |
| 5. Log de eventos local + derivação | Alta | Zero extra | **Alta** (dado atômico por evento, corrigível) | Média (poda necessária) | Média | Sim | Total | Divergente, permanente (aceito) | Resolvido por namespacing uid | Baixo (eventos auditáveis) | Média |
| 6. Híbrida (5 + fallback para janela Firestore quando índice vazio) | Alta | Zero extra no caminho feliz | Alta | Média-Alta | Média-Alta | Sim | Total, com melhor cold-start para quem reinstalou | Divergente, mas com piso de qualidade (janela recente sempre disponível via listener já existente) | Resolvido | Baixo | Média-Alta |

### Recomendação final

**Estratégia 6 (híbrida)**: log de eventos local (5) como fonte primária de frecency, com fallback automático para o mecanismo já existente (`buildFoodLogSuggestions` sobre a janela semanal já assinada) quando o índice local estiver vazio/não inicializado — isto é, reinstalação, troca de dispositivo, ou primeira sessão após a feature ser lançada. Isso:
- Preserva "zero leitura/escrita remota obrigatória adicional" no caminho feliz.
- Evita que um usuário existente com histórico real veja uma experiência pior só porque o índice local ainda não foi populado (o fallback já teria dados imediatamente, pois a janela semanal já é assinada hoje independentemente desta feature).
- Não compete com a estratégia 3 (contador remoto) — pode ser adotada como evolução futura sem conflito, caso a experiência precise de sincronização entre dispositivos.

---

## 10. Plano de implementação (sem implementar)

### 10.1 Arquitetura recomendada

```
┌─────────────────────────────────────────────────────────────┐
│  Callback de mutação bem-sucedida (NutritionShell.tsx)        │
│  addDiaryFood(...).then(result => {                           │
│    trackNutritionEvent(...);               // já existe       │
│    if (!result.replayed) recordFoodUsageEvent(uid, {...});    │ ← NOVO
│  })                                                            │
└─────────────────────────────────────────────────────────────┘
                              │
                              ▼
┌─────────────────────────────────────────────────────────────┐
│  FoodUsageIndex (novo módulo, AsyncStorage, keyFor(uid))      │
│  - log de eventos por foodId (itemId, loggedAt, revision)     │
│  - API: recordUsage, recordRemoval, getFrecencyFor(ids),      │
│    getTopFrecent(limit)                                       │
│  - fila serial + blockedUids (padrão homePresentationSnapshot)│
└─────────────────────────────────────────────────────────────┘
                              │
              ┌───────────────┴───────────────┐
              ▼                                ▼
┌───────────────────────────┐   ┌───────────────────────────────┐
│ FoodSearchScreen (vazio)   │   │ foodLogCatalog.ts (candidatos)  │
│ browseSuggestions:          │   │ pool = [...firestoreCandidates, │
│ topFrecent + staticCommon   │   │  ...injectedFromIndex,          │
│ (fallback: buildFoodLog     │   │  ...injectedFromStaticList]     │
│  Suggestions se índice vazio)│   │ → matchesRefineWords → rank →  │
│                              │   │   dedupe (ponto já existente)  │
└───────────────────────────┘   └───────────────────────────────┘
```

### 10.2 Estrutura proposta de armazenamento

Chave: `ajfit:food-usage-index:v1:${uid}` (seguindo literalmente `homePresentationSnapshot.ts`).

```ts
interface FoodUsageIndexV1 {
  uid: string;              // validado no parse, igual aos precedentes
  updatedAt: number;
  events: {
    [foodId: string]: Array<{
      itemId: string;       // chave de deduplicação
      loggedAt: number;     // data do registro (não "agora") — para registros retroativos
      revision: number;
    }>;
  };
}
```

Contadores (`count`, `lastUsedAt` por `foodId`) são **sempre derivados** de `events`, nunca armazenados separadamente — elimina a classe de bug de drift entre contador e eventos.

### 10.3 Estratégia de atualização e reconciliação

- `recordUsage(uid, foodId, itemId, loggedAt)`: se `itemId` já existe em `events[foodId]`, no-op (idempotente por construção). Senão, `push`.
- `recordRemoval(uid, foodId, itemId)`: remove a entrada com aquele `itemId` de `events[foodId]`.
- `recordEdit`/`recordMove`: no-op sobre a contagem (mesmo `itemId`) — opcionalmente atualiza `revision` armazenada, sem efeito em frecency.
- Poda: ao escrever, descartar eventos com `loggedAt` mais antigo que a janela móvel (hipótese inicial: 90 dias, **não decidido** — ver seção 12) e limitar a N `foodId`s mais recentes/frequentes se o total exceder um teto (ex. 500 `foodId`s distintos) para controlar tamanho.

### 10.4 Estratégia de deduplicação

Dedup primária: por `itemId` dentro de `events[foodId]` (idempotência estrutural, independe de `replayed`).
Dedup secundária (defesa em profundidade, seção 3.2): ignorar evento se `result.replayed === true`.

### 10.5 Integração com a busca atual

- Ponto de injeção: `src/services/foodLogCatalog.ts`, antes da linha atual de `matchesRefineWords`/`rankFoodLogResults` (hoje ~132-136) — concatenar `pool` com candidatos top-N do índice local (ex. top 20 `foodId`s por frecência) filtrados pelos mesmos critérios de `matchesRefineWords`.
- `isLocalResultSufficient` (`federatedSearchProvider.ts:25-33`) deve continuar operando **só sobre os candidatos vindos do Firestore**, antes da injeção — requer que o ponto de injeção fique posicionado depois dessa checagem no fluxo do federated provider, ou que a checagem receba explicitamente a lista pré-injeção.
- Itens injetados precisam de um `source`/`id` estável para a função `dedupeFoodLogSearchResults` funcionar sem modificação.
- Seleção de item injetado (histórico ou lista estática): reaplicar o padrão de `selectSuggestion` (`FoodSearchScreen.tsx:466-496`) — reler o doc atual antes de confirmar o registro, nunca confiar no snapshot do índice local para os valores nutricionais logados.

### 10.6 Integração com o cache

Nenhuma mudança no `FoodLogSearchCache` — ele já guarda só o pool bruto do Firestore; a injeção acontece depois do cache (hit ou miss), não dentro dele.

### 10.7 Estratégia de inicialização

Carregar o índice uma vez por sessão (ex. no bootstrap da tela de nutrição, análogo a `homePresentationSnapshot`), de forma assíncrona e não-bloqueante — a busca funciona normalmente (sem personalização extra) enquanto o índice carrega.

### 10.8 Tratamento de falhas

- Parse inválido/corrompido → tratar como índice vazio (fallback para o mecanismo atual, `buildFoodLogSuggestions`), nunca lançar.
- Escrita falhando (quota de AsyncStorage excedida) → best-effort, não bloquear a UX de registro de alimento.

### 10.9 Pré-requisito obrigatório antes de iniciar (não desta etapa)

Alterar os 5 call-sites de `src/services/nutritionDiary.ts` para capturar e repassar `replayed`/`itemIds` do resultado de `sendDiaryCommandResult` (detalhado na seção 3.2). Sem isso, qualquer passo seguinte do plano abaixo fica sobre uma base instável.

### 10.10 Arquivos a criar/modificar (visão geral, sem codar)

| Arquivo | Ação |
|---|---|
| `src/services/nutritionDiary.ts` | Modificar 5 funções para repassar `replayed`/`itemIds` (pré-requisito, 3.2) |
| `src/nutrition/foodLog/foodUsageIndex.ts` (novo) | Módulo de storage local (seção 10.2-10.4) |
| `src/screens/nutrition/NutritionShell.tsx` | Chamar `recordUsage`/`recordRemoval` nos callbacks de sucesso já existentes |
| `src/services/foodLogCatalog.ts` | Ponto de injeção de candidatos (seção 10.5) |
| `src/nutrition/foodLog/federatedSearchProvider.ts` | Garantir que `isLocalResultSufficient` opera só sobre candidatos pré-injeção |
| `scripts/nutrition/buildCommonFoodLogCatalog.ts` (novo, modelo em `buildOnboardingCatalog.ts`) | Gerar lista estática a partir de `foodLogCatalog` com `searchSourcePriority===0` (seção 5.2) |
| `src/nutrition/catalog/commonFoodLogCatalog.json` (novo) | Output do script acima |
| `src/screens/nutrition/FoodSearchScreen.tsx` | Consumir `topFrecent`/lista estática no estado vazio, com fallback para `buildFoodLogSuggestions` |
| `src/state/AuthContext.tsx` | Adicionar limpeza do índice no logout (seção 4.2) |
| `src/services/accountDeletionShutdown.ts` | Adicionar limpeza do índice na exclusão de conta (seção 4.2) |

### 10.11 Ordem recomendada de implementação

1. Corrigir call-sites para capturar `replayed` (pré-requisito, 3.2).
2. Criar `foodUsageIndex.ts` com testes unitários de dedup/poda/reconciliação, isolado (sem UI).
3. Integrar callbacks de sucesso no `NutritionShell.tsx` (popular o índice, ainda sem consumir na UI de busca).
4. Gerar a lista estática (`buildCommonFoodLogCatalog.ts` + `--check` de drift).
5. Integrar injeção de candidatos em `foodLogCatalog.ts`/`federatedSearchProvider.ts`.
6. Integrar estado vazio (`FoodSearchScreen.tsx`) com fallback para o mecanismo atual.
7. Integrar limpeza de logout/exclusão de conta.
8. QA manual: novo usuário, usuário existente, troca de conta no mesmo device, reinstalação.

### 10.12 Testes necessários

- Unitários: dedup por `itemId`, no-op em `replayed=true`, remoção correta, poda por janela/teto, parse defensivo de valor corrompido, validação de `uid` no parse.
- Unitários: `matchesRefineWords`/`rankFoodLogResults` continuam puros ao receber itens injetados com o schema correto.
- Integração: `isLocalResultSufficient` não é afetado por itens injetados (teste de regressão direto para o risco da seção 6.2).
- Integração: dedup entre candidato do Firestore e candidato injetado do mesmo `foodId` (não deve duplicar visualmente).
- Comportamental: logout/exclusão de conta limpa o índice; troca de conta no mesmo device não vaza sugestões.

### 10.13 Critérios objetivos de aceitação (sugeridos, não aprovados)

- Nenhum item aparece duplicado nos resultados de busca após injeção.
- Um replay de rede comprovado (mesmo `requestId`) não altera a contagem de frecência.
- Após deletar um registro, o `foodId` correspondente deixa de contar aquele evento imediatamente (mesma sessão).
- Troca de conta no mesmo dispositivo nunca exibe sugestões personalizadas da conta anterior.
- Tempo de abertura da tela de busca não aumenta de forma perceptível (orçamento: sem nova leitura de rede bloqueante).

### 10.14 Impacto esperado nas operações Firebase

Zero leituras/escritas novas **obrigatórias** no caminho feliz de personalização. Única leitura adicional possível é a já existente (`loadFoodLogEntry` em `selectSuggestion`/seleção de item injetado), que já ocorre hoje para sugestões de histórico — não é uma leitura nova introduzida por esta feature, é a reaplicação do padrão existente a mais casos.

### 10.15 Sobre fórmula de frecência (não decidida aqui)

Se uma fórmula for necessária para ordenar `topFrecent` (combinação de contagem e recência), uma opção comum na literatura é um decaimento exponencial por tempo desde o último uso combinado com contagem total — mas **nenhum peso, meia-vida ou período é definido nesta auditoria**. Exemplos de forma (não de valores) a avaliar na próxima etapa: `score = count * decay(now - lastUsedAt)` vs. simplesmente `count desc, lastUsedAt desc` (o que `buildFoodLogSuggestions` já faz hoje, sem decaimento contínuo). A escolha entre essas formas, e qualquer constante associada, fica para aprovação explícita antes de implementar.

---

## 11. Limitações que permanecerão (resposta direta)

1. **Divergência entre dispositivos**: o índice local nunca sincroniza entre dispositivos da mesma conta — aceito, com precedente direto (`nutritionOwnItemsCache`, `homePresentationSnapshot`).
2. **Eventos perdidos de outros dispositivos**: uma remoção feita em outro device nunca chega ao índice local do device atual — o `foodId` continuará contando aquele uso até, na melhor das hipóteses, uma reconciliação futura contra a janela remota real (mecanismo de reconciliação não especificado nesta auditoria — ponto em aberto).
3. **Perda total em reinstalação/limpeza de dados**: comportamento de plataforma, sem mitigação possível dentro do escopo "só local".
4. **Risco residual de exibir item desatualizado**: mitigado (reler só no momento da seleção), não eliminado — pode ocasionalmente mostrar uma sugestão que se revela "indisponível" ao clicar (UX já existente e aceita hoje para `foodLogSuggestions`).
5. **Drift não detectável em runtime** entre a lista estática e o catálogo vivo — só detectável em build-time contra o arquivo fonte.
6. **Dependência de correção de código prévia** (seção 3.2/10.9) — sem ela, a garantia de "não inflar por duplicata" fica mais fraca (dependente só da dedup por `itemId`, sem a camada `replayed`).

---

## 12. Prontidão técnica — resposta final

**Quase pronto, não totalmente.** A arquitetura é viável e todos os blocos de construção necessários já existem no código (pontos de injeção limpos, funções puras reutilizáveis, padrão de storage namespaced por uid testado em produção, padrão de refetch-on-select já existente). O único bloqueio real é um pré-requisito de código pequeno e isolado (capturar `replayed` em 5 call-sites) que deveria ser o primeiro passo de qualquer implementação futura — sem ele, a feature funcionaria no dia a dia, mas teria um buraco de correção conhecido e documentado (duplicação de contagem em retry de rede) desde o primeiro commit.

---

## 13. Evidências e limitações desta auditoria

- Toda afirmação de seções 2-10 é rastreável a arquivo:linha reportado pelas 4 investigações paralelas desta etapa.
- Não investigado a fundo (marcado como pendência, não como fato): existência de uma ação de "excluir refeição inteira" na UI (seção 3.3); mecanismo de reconciliação entre índice local e histórico remoto para cobrir o cenário de eventos perdidos de outro dispositivo (seção 11, item 2) — fica como decisão de design para a próxima etapa.
- Nenhum código foi executado ou testado nesta auditoria — toda avaliação de viabilidade é baseada em leitura estática do código-fonte real.
- `app.json` e demais alterações locais preexistentes permanecem intocados.
