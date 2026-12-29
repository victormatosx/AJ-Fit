# Etapa 3 — Fundação técnica do índice local de personalização da busca de alimentos

- **Data:** 2026-12-24
- **Tipo:** Implementação de código, escopo estritamente limitado à fundação técnica (índice local de uso de alimentos + adequação dos serviços de mutação do diário). Nenhuma mudança visual, de ordenação de busca, ou de comportamento percebido pelo usuário.
- **Base:** `docs/audits/food-search-personalization-audit.md` e `docs/audits/food-search-personalization-complementary-audit.md` (não modificados).

---

## 1. Resumo executivo

Foi implementado o índice local de uso de alimentos (`src/nutrition/foodLog/foodUsageIndex.ts`), os cinco serviços de mutação do diário (`src/services/nutritionDiary.ts`) foram adequados para capturar e propagar o resultado tipado de cada operação confirmada, e a reconciliação passiva foi integrada diretamente na camada de serviço (não em uma tela específica), cobrindo todos os fluxos que já carregam o diário hoje: `subscribeToDiaryDay`, `subscribeToDiaryWeek` e `loadDiaryDay`.

**Nenhuma leitura ou escrita remota nova foi introduzida.** O índice é alimentado exclusivamente por dados que o app já lê/escreve por outros motivos — confirmado por inspeção de código (seção 14) e por testes que mockam o Firestore e verificam que nenhuma chamada adicional ocorre.

**Divergência deliberada em relação ao relatório complementar**: por instrução explícita desta etapa, o índice **não** é alimentado exclusivamente por callbacks de mutação (como a auditoria anterior recomendava) — ele também é alimentado por reconciliação passiva a partir de dados já carregados, e o logout **preserva** o índice persistido (só limpa o espelho em memória), ao contrário da recomendação anterior de apagá-lo. Essas divergências foram implementadas conforme as diretrizes aprovadas nesta etapa, que prevalecem sobre os relatórios anteriores.

**Pronto para a próxima etapa?** Sim, com uma ressalva registrada na seção 15 (dedup de tombstones é FIFO limitado a 1.000 entradas, não baseado em tempo).

---

## 2. Arquitetura efetivamente implementada

```
┌───────────────────────────────────────────────────────────────┐
│ nutritionDiary.ts — 5 funções de mutação                       │
│  addDiaryFood / updateDiaryEntryGrams / updateDiaryItemQuantity │
│  / removeDiaryEntry / moveDiaryEntry                            │
│  → capturam DiaryMutationResult (transacional OU legado)       │
│  → em caso de sucesso confirmado, chamam (fire-and-forget):     │
│     recordFoodUsageConfirmed / recordFoodUsageRemoved           │
└───────────────────────────────────────────────────────────────┘
                              │
┌───────────────────────────────────────────────────────────────┐
│ nutritionDiary.ts — subscribeToDiaryDay / subscribeToDiaryWeek  │
│ / loadDiaryDay (já existentes, dados já carregados pelo app)    │
│  → ao resolver um dia COMPLETO (todas as refeições/itens),      │
│    chamam (fire-and-forget): reconcileFoodUsageForCompleteDay   │
└───────────────────────────────────────────────────────────────┘
                              │
                              ▼
┌───────────────────────────────────────────────────────────────┐
│ foodUsageIndex.ts — índice local (AsyncStorage, por uid)        │
│  - upsert idempotente por itemId (nunca duplica, nunca regride) │
│  - tombstones (FIFO) impedem ressurreição pós-exclusão          │
│  - fila serial por uid (sem corrida de escrita)                 │
│  - poda determinística em 5.000 registros                       │
│  - rankFoodsByFrecency / computeFoodFrecencyScore (puras)        │
└───────────────────────────────────────────────────────────────┘
```

A reconciliação foi centralizada na camada de **serviço**, não em `NutritionShell.tsx` — todas as telas que já usam `subscribeToDiaryDay`/`subscribeToDiaryWeek`/`loadDiaryDay` (hoje: diário principal, registro de refeição avulso, e qualquer consumidor futuro) alimentam o índice automaticamente, sem qualquer mudança nessas telas.

---

## 3. Arquivos criados e modificados

| Arquivo | Tipo | O que mudou |
|---|---|---|
| `src/nutrition/foodLog/foodUsageIndex.ts` | **Criado** | Módulo do índice local — schema, validação, upsert/remove idempotentes, reconciliação, frecência pura. |
| `src/services/nutritionDiary.ts` | Modificado | As 5 funções de mutação agora retornam `DiaryMutationResult`/`DiaryMutationResult \| null` tipado e alimentam o índice em caso de sucesso; `subscribeToDiaryDay`, `subscribeToDiaryWeek`, `loadDiaryDay` passaram a chamar `reconcileFoodUsageForCompleteDay`. |
| `src/services/nutritionDiaryProtocol.ts` | Modificado | `sendDiaryCommandResult` passou de função privada do módulo para exportada — nenhuma mudança de comportamento, protocolo remoto intocado. |
| `src/state/AuthContext.tsx` | Modificado | `logout()` agora chama `clearFoodUsageIndexMemory(outgoingUid)` — limpa só o espelho em memória, preserva o índice persistido. |
| `src/services/accountDeletionShutdown.ts` | Modificado | Adicionado `removeFoodUsageIndex(uid)` à lista de limpeza client-side da exclusão de conta. |
| `src/nutrition/foodLog/__tests__/foodUsageIndex.test.ts` | **Criado** | 57 testes unitários do módulo do índice. |
| `src/nutrition/foodLog/__tests__/foodUsageIndex.benchmark.test.ts` | **Criado** | Benchmark local reprodutível (100/1.000/5.000 registros). |
| `src/services/__tests__/nutritionDiaryFoodUsageIndexWiring.test.ts` | **Criado** | 16 testes de integração — prova que `nutritionDiary.ts` chama o índice corretamente, nos caminhos transacional e legado. |
| `src/services/__tests__/nutritionDiaryRevisionRecovery.integration.test.ts` | Modificado (1 linha) | Alargado o tipo de um parâmetro de teste (`() => Promise<void>` → `() => Promise<unknown>`) para compilar após a mudança de assinatura de `removeDiaryEntry`/`moveDiaryEntry` — nenhuma mudança de comportamento do teste. |

Nenhum outro arquivo foi tocado. `app.json` permanece exatamente como estava antes desta etapa (alteração local preexistente, não relacionada).

---

## 4. Schema final do índice

```ts
interface FoodUsageEventRecord {
  itemId: string;    // identidade de deduplicação — estável entre edit/move
  foodId: string;     // ponteiro para o catálogo/custom food/receita — NUNCA um valor nutricional
  source: 'catalog_food' | 'custom_food' | 'recipe' | 'food_log_catalog'; // plan_snapshot excluído
  localDate: string;  // dia do diário (data efetiva de consumo) — YYYY-MM-DD
  revision: number;   // última revisão confirmada conhecida — só para ordenação de atualização, nunca para pontuação
}

interface FoodUsageIndexV1 {
  schemaVersion: 1;
  uid: string;          // validado também dentro do conteúdo serializado
  updatedAt: number;
  events: FoodUsageEventRecord[];   // máx. 5.000, poda determinística
  tombstones: string[];             // FIFO, máx. 1.000 — impede ressurreição de itemId excluído
}
```

Chave de armazenamento: `ajfit:food-usage-index:v1:${uid}` — mesmo padrão de `src/lib/homePresentationSnapshot.ts`.

**Decisões de design que divergem de uma leitura literal do pedido** (explicadas na seção 17):
- **Nenhum valor nutricional é armazenado** — nem mesmo como cache de apresentação. O `foodId` é só um ponteiro; qualquer sugestão futura precisa reler o catálogo antes de oferecer/registrar (mesmo padrão que `FoodSearchScreen.selectSuggestion` já usa).
- **Nenhum campo de dia/refeição (slot) é armazenado** além de `localDate` — a reconciliação opera por DIA completo, não por refeição, então o slot não participa de nenhuma decisão de correção/dedup. Armazená-lo seria duplicar dado do diário sem uso funcional (violaria "não duplique desnecessariamente").
- **Frequência e recência nunca são persistidas como campos independentes** — são sempre derivadas de `events` em `rankFoodsByFrecency`.

---

## 5. Fluxo de atualização por mutações (Fonte A)

As 5 funções em `src/services/nutritionDiary.ts` foram adequadas assim:

| Função | Antes | Depois |
|---|---|---|
| `addDiaryFood` | `Promise<void>` | `Promise<DiaryMutationResult>` — grava `recordFoodUsageConfirmed` com `revision: 0` |
| `updateDiaryEntryGrams` | `Promise<void>` | `Promise<DiaryMutationResult>` — grava com `revision` incrementada (transacional) ou `0` (legado, que nunca numera revisão) |
| `updateDiaryItemQuantity` | `Promise<void>` | `Promise<DiaryMutationResult>` — grava só quando `item.source !== 'plan_snapshot'` |
| `removeDiaryEntry` | `Promise<void>` | `Promise<DiaryMutationResult>` — chama `recordFoodUsageRemoved` |
| `moveDiaryEntry` | `Promise<void>` | `Promise<DiaryMutationResult \| null>` — **deliberadamente não chama o índice** (ver seção 9) |

Todas as chamadas ao índice são **fire-and-forget** (`void recordFoodUsageConfirmed(...).catch(() => undefined)`), nunca aguardadas pela ação de diário em si — atende ao requisito "não aguardar a persistência local para concluir uma ação já confirmada pelo backend".

Verifiquei todos os chamadores antes de alterar as assinaturas (`NutritionShell.tsx`, `RegisterMealScreen.tsx` — que delega para os handlers de `NutritionShell`, nunca chama essas funções diretamente). Todos os chamadores usam `await`/`void` sem desestruturar o valor de retorno — a mudança de `Promise<void>` para `Promise<DiaryMutationResult>` é 100% compatível, confirmado pelo typecheck limpo.

---

## 6. Fluxo de reconciliação passiva (Fonte B)

`reconcileFoodUsageForCompleteDay(uid, localDate, items)` é chamada em três pontos, todos já existentes, nenhum novo:

1. **`subscribeToDiaryDay`'s `emit()`** — chamada exatamente no mesmo ponto em que `onDay(...)` já é chamado, ou seja, só depois que o dia doc E todos os listeners de item de cada refeição já entregaram seu primeiro snapshot (as mesmas guardas `dayReceived`/`mealsReceived`/`mealItemsReceived` que já garantem que `onDay` nunca vê um estado parcial).
2. **`loadDiaryDay`** — equivalente one-shot do acima.
3. **`subscribeToDiaryWeek`** — para cada dia resolvido via `loadDayMeals` (que já é uma leitura completa de todas as refeições/itens daquele dia).

**Contrato de completude documentado explicitamente** no próprio código (`reconcileFoodUsageForCompleteDay`'s doc comment): só pode ser chamada com um escopo de dia **comprovadamente completo**. Os três pontos acima são os ÚNICOS lugares do código-base que satisfazem esse contrato — nenhuma tela chama a função diretamente, nenhum outro lugar foi identificado que devesse chamá-la.

---

## 7. Estratégia de idempotência

Toda escrita no índice (confirmada ou reconciliada) passa por `upsertEvent`, chaveado por `itemId`:

- `itemId` desconhecido → adiciona.
- `itemId` conhecido, revisão igual ou mais nova → atualiza em vigor (nunca duplica).
- `itemId` conhecido, revisão **mais antiga** que a armazenada → ignorado (nunca regride uma edição mais nova).
- `itemId` presente em `tombstones` → ignorado (nunca ressuscita um registro excluído).

Isso satisfaz a regra crítica do pedido: **a idempotência não depende do campo `replayed`** — `recordConfirmedFoodUsage` (helper interno em `nutritionDiary.ts`) chama o índice **independentemente** do valor de `replayed`. Testado explicitamente: `foodUsageIndex.test.ts` → *"incorporates a replay of an event the index never knew about yet"*.

---

## 8. Tratamento de replay e revisões

| Cenário do pedido | Comportamento implementado | Teste |
|---|---|---|
| Replay de registro já conhecido | No-op, sem duplicar | `foodUsageIndex.test.ts` → "never double-counts a repeated confirmation" |
| Replay de registro ainda desconhecido (cenário crítico do enunciado) | Incorporado normalmente | `foodUsageIndex.test.ts` → "incorporates a replay of an event the index never knew about yet" |
| Replay antigo após remoção | Ignorado via tombstone — nunca ressuscita | `foodUsageIndex.test.ts` → "a late replay of the original add arriving after confirmed deletion never resurrects" |
| Revisão antiga recebida após revisão nova | Ignorada, nunca regride | `foodUsageIndex.test.ts` → "never regresses a stored record with a stale/older revision" + "a stale snapshot (older revision) received after a confirmed newer edit" |
| Edição de quantidade | Atualiza em vigor, nunca soma uma nova contagem | `foodUsageIndex.test.ts` → "editing quantity ... updates in place without increasing frequency" |
| Movimentação entre refeições | Não é reportada ao índice (ver seção 9) | `nutritionDiaryFoodUsageIndexWiring.test.ts` → "moveDiaryEntry — deliberately never touches the food-usage index" |

---

## 9. Por que `moveDiaryEntry` não alimenta o índice

Mover um item entre refeições preserva `itemId` e `localDate` — não há nenhum sinal novo de frecência. `moveDiaryEntry` também não recebe `foodId`/`source` como parâmetro; buscar esses dados só para registrar um evento sem efeito prático exigiria uma leitura adicional do Firestore, violando o requisito de "nenhuma leitura/escrita obrigatória nova". Por isso, a decisão foi **não alimentar o índice a partir de `moveDiaryEntry`**, em nenhum dos dois caminhos (transacional ou legado) — documentado no próprio código e coberto por teste explícito.

---

## 10. Isolamento de contas e lifecycle

| Evento | Comportamento implementado |
|---|---|
| Fechar/reiniciar app | Índice persistido em AsyncStorage sobrevive (comportamento de plataforma, nada a fazer). |
| Logout comum | `clearFoodUsageIndexMemory(uid)` chamado em `AuthContext.tsx` — limpa **só** o espelho em memória. O índice persistido continua no disco, isolado por uid. **Diverge deliberadamente** da recomendação do relatório complementar (apagar no logout) — por instrução explícita desta etapa. |
| Novo login | Nenhuma ação especial necessária — a próxima leitura (`getFoodUsageIndexSnapshot(uid)`) carrega exclusivamente a chave daquele uid; chaves de outros uids nunca são tocadas. |
| Troca de conta | Segura por construção — toda leitura/escrita do índice é explicitamente parametrizada por `uid` (nunca um "uid atual" global implícito), e a chave de armazenamento inclui o uid. Testado: *"switching accounts on the same device never leaks one uid's data into another's read"*. |
| Exclusão de conta | `removeFoodUsageIndex(uid)` adicionado a `accountDeletionShutdown.ts` — bloqueia o uid permanentemente (`blockedUids`) e apaga a chave do AsyncStorage. |
| Escrita tardia após logout (mesmo uid) | **Aceita e persiste** — decisão deliberada desta etapa (preserva aprendizado entre sessões da mesma conta). Testado explicitamente. |
| Escrita tardia após exclusão de conta | **Descartada** — `blockedUids` impede qualquer escrita para aquele uid daí em diante, mesmo que já estivesse na fila. Testado explicitamente. |
| Operações concorrentes | Fila serial por uid (`enqueue`) — testado com 20 escritas concorrentes para o mesmo uid, nenhuma perdida. |

Não foi necessário o padrão de "owner tag comparado no callback" (AGENTS.md §2) porque **não há nenhum estado reativo de UI** neste módulo — toda função pública recebe `uid` explicitamente como parâmetro, nunca infere identidade de um contexto implícito. O risco que esse padrão mitiga (callback assíncrono de uma sessão anterior aplicando resultado sobre a identidade errada) não existe aqui por construção.

---

## 11. Algoritmo de frecency

```
score = Σ 2^(-ageInDays / 14), para cada registro elegível
```

Implementado em `computeFoodFrecencyScore` — pura, determinística, recebe `now: Date` injetado (nunca `Date.now()`/`new Date()` internamente). `ageInDays` é a diferença de calendário entre `localDate` do registro e a data de hoje (derivada de `now`), calculada via `Date.UTC` (`daysBetweenLocalDates`) — imune a fuso horário/DST, pois opera só sobre strings de calendário, nunca sobre instantes.

- Registro de hoje → `ageInDays=0` → score 1. ✓ testado.
- 14 dias → 0.5. ✓ testado.
- 28 dias → 0.25. ✓ testado.
- 42 dias → 0.125. ✓ testado.
- Fora da janela de 90 dias → 0 (excluído). ✓ testado.
- Data futura (`ageInDays < 0`) → 0 (nunca pontua antecipadamente). ✓ testado.

`rankFoodsByFrecency` agrupa por `foodId`, soma a contribuição de cada evento elegível, e ordena por: **(1) score desc, (2) última data de uso elegível desc, (3) frequência total na janela desc, (4) `foodId` asc** — todos os quatro critérios testados individualmente, incluindo o caso de empate completo nos três primeiros critérios recaindo no `foodId` alfabético.

Nenhum arredondamento intermediário é aplicado em nenhum ponto da comparação — os floats de `2 ** (-ageInDays/14)` são comparados diretamente.

Constantes centralizadas e exportadas: `FOOD_USAGE_WINDOW_DAYS = 90`, `FOOD_USAGE_HALF_LIFE_DAYS = 14`, `FOOD_USAGE_MAX_EVENTS = 5000`.

**Este algoritmo não foi integrado à busca** — conforme exigido, é consumível mas não consumido nesta etapa.

---

## 12. Limites de armazenamento

- **5.000 registros**: poda determinística (`pruneEvents`) — ordena por `localDate` desc + `itemId` asc (tie-break estável) e mantém os 5.000 mais recentes. A poda só roda quando o array cresce além do limite (no caminho de inserção de um `itemId` novo), não em toda leitura/renderização.
- **Backstop de bytes serializados** (1,5 MB, bem abaixo do teto típico de AsyncStorage): `enforceSerializedBudget` — só é acionado em um cenário patológico (nunca no uso normal com 5.000 registros do schema atual, que serializa em ~700KB); remove 10% mais antigos repetidamente, até 20 iterações, até caber no orçamento.
- **Tombstones**: FIFO, limite de 1.000 — ver limitação registrada na seção 15.
- Poda testada explicitamente com 5.005 escritas sequenciais, confirmando que os 5 primeiros registros (mais antigos) foram descartados e os mais recentes preservados.

---

## 13. Resultados dos testes

```
npx tsc --noEmit                    → limpo, 0 erros
npx vitest run                      → 708 arquivos de teste passaram, 29 pulados (emulador opcional)
                                       9.809 testes passaram, 413 pulados, 0 falharam
```

Testes novos desta etapa:
- `foodUsageIndex.test.ts` — **57 testes**: validação de schema, idempotência (add/replay/edit/revisão), remoção e anti-ressurreição, reconciliação (inicial, repetida, mesclagem com callback, outro dispositivo, remoção em escopo completo, preservação entre semanas, snapshot obsoleto), persistência/segurança (restart, corrupção, uid incompatível, logout, troca de conta, exclusão, escrita tardia em ambos os casos, concorrência, falha de AsyncStorage), frecência (pontuação em 0/14/28/42 dias, soma, janela, data futura, desempate determinístico em 4 níveis), poda em 5.000 registros.
- `nutritionDiaryFoodUsageIndexWiring.test.ts` — **16 testes**: prova que as 5 funções de `nutritionDiary.ts` chamam o índice corretamente nos caminhos transacional e legado, que `moveDiaryEntry` nunca chama, e que `subscribeToDiaryDay`/`subscribeToDiaryWeek`/`loadDiaryDay` reconciliam com o conjunto completo e correto de itens.
- `foodUsageIndex.benchmark.test.ts` — benchmark informativo (seção 14).

Toda a suíte pré-existente relacionada a diário, autenticação e lifecycle foi executada e permanece verde, incluindo os arquivos emulador-gated (que ficam pulados por padrão, como já era o caso antes desta etapa — não foram executados contra um emulador real nesta auditoria, nenhuma asserção foi desabilitada ou ignorada para obter aprovação).

---

## 14. Resultados dos benchmarks

Execução local (Node, Vitest, AsyncStorage mockado em memória — **não é uma garantia de desempenho em dispositivo físico real**, apenas evidência reprodutível de que o custo por operação permanece pequeno mesmo próximo do teto de 5.000 registros):

| N registros já no índice | Custo total de N escritas sequenciais | Custo médio por escrita | Tempo de `rankFoodsByFrecency` |
|---|---|---|---|
| 100 | 3,2 ms | 0,032 ms | 0,29 ms |
| 1.000 | 123,9 ms | 0,124 ms | 5,11 ms |
| 5.000 | 2.932,1 ms | 0,586 ms | 4,77 ms |

**Interpretação importante**: o custo por escrita cresce porque cada escrita confirmada serializa (`JSON.stringify`) o array inteiro antes de persistir — o teste mede o pior caso artificial de 5.000 escritas **em sequência apertada**, que nunca acontece no uso real (um usuário não registra 5.000 alimentos em segundos). No uso real, cada registro de alimento ocorre isoladamente, e o custo relevante é a **coluna "custo médio por escrita" no pior caso** (0,586 ms com o índice já no teto) — imperceptível fora do caminho crítico, e de qualquer forma nunca aguardado pela ação de registro (fire-and-forget, seção 5).

A reconciliação (`reconcileFoodUsageForCompleteDay`) não está sujeita a esse custo acumulado da mesma forma: cada chamada processa apenas os itens de UM dia (tipicamente poucas unidades), não o índice inteiro.

**Limitação explícita**: estes números não substituem medição em dispositivo físico (AsyncStorage real tem overhead de I/O nativo maior que o mock em memória usado aqui) — nenhuma alegação de desempenho em produção é feita com base neles.

---

## 15. Limitações técnicas remanescentes

1. **Tombstones são FIFO limitados a 1.000, não baseados em tempo** — em um cenário extremo (1.000+ remoções confirmadas sem nenhuma escrita nova no meio), o tombstone mais antigo poderia ser descartado antes que o risco real de replay tardio (uma resposta de rede atrasada) se dissipasse. Este é um trade-off documentado, não uma decisão de produto — aceitável porque a janela de risco real é de segundos/minutos (retry de transporte), não de centenas de operações.
2. **Nenhuma reconciliação cobre eventos perdidos de outro dispositivo fora da janela já carregada** — se outro dispositivo registrar/remover algo e o dispositivo atual nunca carregar aquele dia específico (fora do período navegado), o índice local nunca saberá. Limitação herdada da arquitetura "sem sincronização dedicada" aprovada nesta etapa, não introduzida por esta implementação.
3. **Divergência entre dispositivos da mesma conta é permanente e aceita** — cada dispositivo mantém seu próprio índice local, nunca sincronizado (mesmo precedente de `homePresentationSnapshot.ts`/`nutritionOwnItemsCache.ts`).
4. **Reinstalação/limpeza de dados apaga o índice** — reconstrução é progressiva, via reconciliação passiva, à medida que o app volta a carregar dados do diário (comportamento de plataforma, sem mitigação possível dentro do escopo "só local").
5. **Confirmação de "exclusão de refeição inteira"** — não foi identificada nenhuma função dedicada de "limpar refeição inteira" distinta de remover item a item; se essa ação existir em algum fluxo de UI não mapeado, ela já seria coberta corretamente (cada remoção individual passa por `removeDiaryEntry`), mas isso não foi verificado exaustivamente contra toda a árvore de UI — apenas contra os serviços de dados.

Nenhuma dessas limitações compromete a correção central exigida (zero duplicação de contagem, zero ressurreição pós-exclusão, zero vazamento entre contas) — todas são sobre completude de cobertura em cenários de borda de baixa frequência, não sobre integridade de dados.

---

## 16. Riscos identificados

- **Risco de regressão futura**: se um novo caminho de registro de alimento for adicionado fora de `nutritionDiary.ts` (ex. uma função de mutação completamente nova, não reaproveitando `addDiaryFood`/`updateDiaryEntryGrams`/etc.), ele não alimentará o índice automaticamente. Mitigação: a arquitetura já centraliza tudo na camada de serviço precisamente para minimizar esse risco — qualquer novo fluxo de UI que reaproveite as funções existentes (como todos os fluxos atuais já fazem) é coberto automaticamente.
- **Risco de uso incorreto de `reconcileFoodUsageForCompleteDay`**: a função confia inteiramente no chamador para garantir que o escopo é completo. Um uso futuro incorreto (passar uma lista parcial) causaria remoção indevida. Mitigado por documentação explícita no código e por não expor a função fora de `nutritionDiary.ts` para qualquer outro consumidor direto.

---

## 17. Decisões tomadas durante a implementação

1. **Captura de `localDate` como "data efetiva de consumo", não `activityLocalDate`** — investigação do código (`src/nutrition/diary/activity.ts`) revelou que `activityLocalDate` é deliberadamente a data em que a MUTAÇÃO foi confirmada (para fins de streak), não a data do diário escolhida pelo usuário ("logar hoje em um dia de ontem ainda credita hoje no streak"). Para frecência, a data correta é a do **dia do diário** (`localDate`, já disponível em todos os call sites, sem leitura adicional) — não a de `activityLocalDate`. Esta foi uma decisão técnica necessária não explicitada no prompt, documentada aqui por transparência.
2. **`moveDiaryEntry` não alimenta o índice** (seção 9) — para evitar uma leitura adicional do Firestore só para obter `foodId`/`source`, que a função não recebe como parâmetro.
3. **`slot`/refeição não é armazenado no evento** — a reconciliação opera por dia completo, não por refeição; armazenar o slot não teria uso funcional.
4. **`sendDiaryCommandResult` exportado em vez de duplicar lógica** — mudança mínima e aditiva (`function` → `export function`), preservando 100% do comportamento/protocolo remoto existente.
5. **Tipo de retorno de `moveDiaryEntry` mudou para `DiaryMutationResult | null`** (em vez de `void`) para manter um contrato tipado uniforme entre as 5 funções, mesmo não sendo consumido pelo índice — alinhado ao pedido explícito de "captura e propagação tipada" para todas as cinco.

---

## 18. Confirmação de prontidão para as próximas etapas

A fundação está tecnicamente pronta para:
- Receber a lista estática de alimentos comuns (consumível via `rankFoodsByFrecency`/leitura direta do índice, sem qualquer mudança estrutural necessária aqui).
- Alimentar a injeção de candidatos na busca (o índice já expõe `foodId` + frecência pronta para consulta síncrona em memória, sem leitura adicional).
- Nenhuma mudança visual ou de comportamento de busca foi introduzida — confirmado por: (a) nenhuma tela foi modificada, (b) nenhuma função de ranking/busca existente foi tocada, (c) toda a suíte de testes relacionada a diário/busca/UI permanece verde sem alteração de asserções além das estritamente necessárias para compilar após a mudança de assinatura.

**Não avancei automaticamente para a lista estática, injeção de candidatos, ou qualquer item listado na seção "Limites de escopo" do pedido — aguardando aprovação explícita antes de prosseguir.**
