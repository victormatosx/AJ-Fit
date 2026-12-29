# Etapa 7 — Correções e refinamento final da personalização da busca de alimentos

- **Data:** 2026-12-25
- **Escopo:** implementação das correções/melhorias explicitamente autorizadas pela auditoria final (F-01, F-02, F-03/F-06, F-04, F-08, segurança da reconciliação passiva). F-05 e F-07 não implementados (fora do escopo autorizado).

---

## 1. Resumo executivo

Todos os achados autorizados foram tratados com código real, testado, sem introduzir novas operações remotas recorrentes, sem alterar a fórmula de frecency, o catálogo estático aprovado, ou a arquitetura federada/FatSecret. A suíte completa (9.915 testes, 717 arquivos) passa, o typecheck está limpo, e o catálogo estático permanece `--check`-válido.

Principais entregas:
- **F-01**: candidatos injetados (catálogo estático ou histórico) agora são revalidados contra o catálogo vivo antes da confirmação da seleção — reaproveitando exatamente o mecanismo que `selectSuggestion` já usava. Candidatos já vindos frescos do Firestore/FatSecret nesta mesma chamada continuam sem releitura extra.
- **F-04**: um dicionário compacto de metadados por `foodId` (`metadataByFoodId`, schema v2 do índice) permite que alimentos históricos do catálogo amplo (`food_log_catalog`) fora dos 40 itens estáticos e fora do pool remoto apareçam na busca textual e nas sugestões iniciais — sem nenhuma leitura remota nova.
- **F-03/F-06**: a eviction de tombstones deixou de ser FIFO puro e passou a ser por prioridade de janela (90 dias) — tombstones fora da janela são sempre sacrificados antes de qualquer tombstone dentro da janela. Um backstop de reconciliação autoritativa garante que, mesmo quando a proteção por tombstone falha, a PRÓXIMA reconciliação completa do dia afetado corrige o estado de novo — a ressurreição nunca é permanente.
- **Segurança da reconciliação passiva**: `subscribeToDiaryDay`/`subscribeToDiaryWeek`/`loadDiaryDay` agora só reconciliam destrutivamente quando a leitura subjacente é confirmadamente autoritativa (`!fromCache && !hasPendingWrites`) em TODOS os documentos envolvidos — sem nenhuma leitura/listener nova, reaproveitando metadados que o SDK já retorna.
- **F-02**: novo arquivo de teste de integração real (`nutritionDiaryFoodUsageIndexIntegration.test.ts`), exercitando `nutritionDiary.ts` e `foodUsageIndex.ts` reais juntos, sem mockar nenhum dos dois.
- **F-08**: a premissa de item único em `recordConfirmedFoodUsage` agora é documentada E imposta por um guard em código (não apenas por comentário).

---

## 2. Arquitetura final

```
Fonte A (mutações confirmadas)          Fonte B (reconciliação passiva)
nutritionDiary.ts                        subscribeToDiaryDay/Week, loadDiaryDay
  │ recordFoodUsageConfirmed/Removed       │ reconcileFoodUsageForCompleteDay
  │ (guard F-08 em recordConfirmedFoodUsage)│ (gated por snapshotIsAuthoritative — NOVO)
  └─────────────────┬───────────────────────┘
                     ▼
     foodUsageIndex.ts (AsyncStorage, schema v2)
     ├─ events[]           (inalterado)
     ├─ tombstones[]        {itemId, localDate, removedAt} — NOVO shape, eviction por prioridade de janela
     └─ metadataByFoodId{}  {name, nutritionPer100g?, sourceType?, ...} — NOVO (F-04)
                     │
       ┌─────────────┴──────────────┐
       ▼                             ▼
personalizedSuggestions.ts    FoodSearchScreen.tsx (useEffect)
(inalterado — knownMetadata    → historicalMetadataById (NOVO, zero leituras extra)
 ampliado pelo chamador)       → needsRevalidationRef (NOVO, F-01)
       │                             │
       ▼                             ▼
         personalizedSearchProvider.ts
  (catálogo estático + histórico F-04, needsRevalidationIds F-01)
                     │
                     ▼
         selectFoodLogResult / selectSuggestion
  (F-01: revalida contra o catálogo vivo quando `needsRevalidationIds`
   sinaliza um candidato injetado; captura metadados F-04 na seleção)
```

---

## 3. Correção do F-01

**Arquivos**: `src/nutrition/foodLog/searchProvider.ts`, `src/nutrition/foodLog/personalizedSearchProvider.ts`, `src/screens/nutrition/FoodSearchScreen.tsx`.

- `FoodSearchResult` ganhou um campo opcional `needsRevalidationIds?: ReadonlySet<string>`.
- `personalizedSearchProvider.ts` computa esse conjunto comparando a identidade (`source.type:sourceId`) de cada resultado final com a identidade dos resultados que vieram FRESCOS de `baseProvider.search(...)` nesta mesma chamada — qualquer sobrevivente que NÃO esteja entre eles só existe no resultado porque foi INJETADO (catálogo estático ou histórico), nunca porque veio de uma leitura remota/cache desta chamada.
- `FoodSearchScreen.tsx` acumula esses ids em `needsRevalidationRef` (mesmo padrão "acumula pela sessão" que `foodLogEntriesRef` já usa). Em `selectFoodLogResult`, se o id selecionado está nesse conjunto, o fluxo reaproveita EXATAMENTE o mecanismo de `selectSuggestion`: um `loadFoodLogEntry` fresco + checagem de `status active`; se indisponível/descontinuado, marca como indisponível (`unavailableSuggestionIds`) e mostra o toast já existente — nunca aparece de novo na mesma sessão. Caso contrário (resultado remoto normal ou do cache remoto desta mesma busca), o comportamento é exatamente o de antes (`ensureFoodLogEntryMaterialized`, sem leitura extra para fontes locais).
- Proteções adicionadas (`selectionRequestRef`, comparação de uid): toque repetido na mesma linha é ignorado (`materializingId === result.id`); uma resolução que chega depois do fechamento da tela ou de uma troca de conta nunca aplica `trackedSelect`/`setError`/`setUnavailable`.
- A validação autoritativa do backend (`resolveAuthoritativeFoodNutrition`) continua intocada — F-01 resolve exclusivamente a janela de EXIBIÇÃO pré-confirmação.

**Custo**: uma leitura pontual (`getDoc`) adicional, e exclusivamente quando o candidato selecionado foi injetado (catálogo estático ou histórico) — nunca para um resultado normal de busca. Não há leitura nova na abertura da busca, nas sugestões, na digitação, no ranking ou na combinação de candidatos.

---

## 4. Correção do F-02

**Arquivo novo**: `src/services/__tests__/nutritionDiaryFoodUsageIndexIntegration.test.ts` (15 testes).

Usa `nutritionDiary.ts` real, `foodUsageIndex.ts` real, `personalizedSuggestions.ts` real e `personalizedSearchProvider.ts` real — só Firestore, o protocolo transacional e o AsyncStorage são mockados. Cobre: registro confirmado alimentando o índice real e as sugestões reais; participação na ampliação histórica (F-04) após captura de metadados; retry sem duplicação; replay desconhecido incorporado; edição sem inflar frequência; movimentação sem tocar o índice; exclusão removendo a contribuição; replay antigo não ressuscitando um registro protegido; reconciliação sem duplicar; persistência/recuperação de metadados; migração v1→v2 preservando eventos; falha de `AsyncStorage.setItem` não impedindo o registro confirmado; logout preservando o índice; isolamento entre contas; bloqueio pós-exclusão de conta.

Uma descoberta real do processo: `addDiaryFood`/`removeDiaryEntry`/etc. alimentam o índice **fire-and-forget** (nunca aguardado pela própria mutação, por desenho — `recordConfirmedFoodUsage`'s doc comment). Um teste de integração que lê o estado do índice imediatamente após `await addDiaryFood(...)` pode correr na frente dessa escrita assíncrona. Isso não é um bug de produção (nenhum código do app depende de consistência instantânea), mas exige que os testes aguardem explicitamente (`vi.waitFor`) o efeito colateral assíncrono antes de verificar o estado — implementado via um helper `waitForIndexSnapshot`.

Os testes de "wiring" pré-existentes (`nutritionDiaryFoodUsageIndexWiring.test.ts`, que MOCKA `foodUsageIndex.ts` para testar só os call sites) foram preservados sem enfraquecimento — apenas adaptados (ver §19) para o novo formato de snapshot (`metadata.fromCache`/`hasPendingWrites`) e a nova assinatura opcional do `onSnapshot`.

---

## 5. Correção do F-03

**Arquivo**: `src/nutrition/foodLog/foodUsageIndex.ts`.

### O que mudou
- `FoodUsageTombstoneRecord` substitui o antigo `string[]` de tombstones por `{itemId, localDate, removedAt}`.
- `tombstonePriority(tombstone, today)`: `0` (evict primeiro) quando o evento tombstoneado já está fora da janela de 90 dias; `1` (evict só depois) quando está dentro da janela OU a data é desconhecida (remoção de um item nunca visto localmente — F-06).
- `addTombstone` (eviction): quando o limite de 5.000 é excedido, particiona (O(n), sem sort) em "fora da janela" e "dentro/desconhecido"; sempre evict todo o grupo fora-da-janela primeiro; só recorre a "mais antigo primeiro" dentro do mesmo grupo quando o fora-da-janela já se esgotou.
- `removeEventByItemId`: quando o item removido já existia localmente, usa sua `localDate` real para classificar o tombstone; quando é um item desconhecido (F-06), produz um tombstone com `localDate: null` — **a proteção nunca foi removida**, apenas melhor classificada.

### Por que isso é estrutural, não "só aumentar o número de novo"
A auditoria rejeitou explicitamente "aumentar o limite de novo" como correção suficiente. A mudança aqui é na **política de eviction**, não no número (o limite de 5.000 tombstones permanece — ver §14 "limites de armazenamento"): agora o orçamento de 5.000 slots é dedicado preferencialmente às exclusões DENTRO da janela de 90 dias — as únicas cuja ressurreição teria algum impacto real no ranking (frecency já pontua zero para qualquer coisa fora da janela, tombstoneada ou não — raciocínio que a própria Etapa 5 já documentava, mas nunca tinha sido usado para informar a POLÍTICA de eviction em si).

### Cenários comprovadamente protegidos (testes reais, não estimativas)
- Um tombstone **dentro da janela** sobrevive integralmente mesmo quando o limite de 5.000 já está esgotado por tombstones **fora da janela** — e continua sobrevivendo sob pressão sustentada de novas remoções fora-da-janela (`foodUsageIndexTombstoneEviction.test.ts`, "PROTEGIDO").

### Limitação remanescente (documentada, não eliminada — conforme exigido)
Se o volume de exclusões DISTINTAS **dentro da janela de 90 dias**, para a MESMA conta, ultrapassar 5.000 antes do replay tardio chegar, e a vítima for a mais antiga entre elas, a proteção ainda pode falhar (teste "LIMITAÇÃO REMANESCENTE"). Não é possível eliminar matematicamente esse caso extremo com armazenamento limitado e as informações atualmente disponíveis do backend (nenhum timestamp causal confiável do servidor é entregue ao cliente para esse fim) — isso é reconhecido explicitamente, não escondido atrás de "risco desprezível" sem evidência.

**Quantificação real da plausibilidade** (sem estimativa de probabilidade, apenas limites estruturais verificáveis no código): `reconcileFoodUsageForCompleteDay` só pode gerar, por chamada, no máximo tantos tombstones quanto itens existirem num dia (limitado por `DIARY_MAX_ITEMS_PER_DAY`, ~48) — então o cenário extremo exige OU uma reconciliação com milhares de itens em um único dia (impossível dado esse limite) OU a acumulação de mais de 5.000 exclusões distintas ao longo de múltiplas sessões dentro da janela de 90 dias para a MESMA conta — um volume de uso muito acima do padrão observável em qualquer fluxo real do app.

### Backstop de reconciliação autoritativa (proteção adicional, documentada pela primeira vez nesta etapa)
Mesmo no cenário extremo acima — tombstone perdido, registro ressuscitado — a ressurreição **nunca é permanente**: a próxima vez que o dia específico daquele item for reconciliado (reabrir o diário daquele dia, navegar pela semana que o contém, ou qualquer leitura natural que o alcance), `reconcileFoodUsageForCompleteDay` remove o registro de novo, porque o item genuinamente não existe mais no diário real para aquela data. Comprovado por teste (`foodUsageIndexTombstoneEviction.test.ts`, "BACKSTOP DE RECONCILIAÇÃO AUTORITATIVA").

### F-06
Investigado conjuntamente: tombstones para itens desconhecidos localmente **não foram removidos** — continuam sendo criados (agora com `localDate: null`), porque uma confirmação atrasada para esse mesmo itemId ainda pode chegar depois. Nenhuma proteção de idempotência foi sacrificada para economizar espaço.

### Restrições respeitadas
Nenhuma nova consulta ao Firebase, nenhuma alteração do protocolo remoto/Cloud Functions/documentos de produção, nenhum crescimento ilimitado (limite de 5.000 mantido, teste dedicado confirma), nenhum bloqueio do registro alimentar (a escrita no diário nunca aguarda o índice), `replayed: true` continua sendo aceito normalmente (nunca descartado automaticamente — ver `foodUsageIndex.test.ts`'s testes de replay, intocados).

---

## 6. Implementação do F-04

**Arquivos**: `src/nutrition/foodLog/foodUsageIndex.ts` (schema + API), `src/nutrition/foodLog/personalizedSearchProvider.ts` (integração na busca), `src/screens/nutrition/FoodSearchScreen.tsx` (captura + integração nas sugestões), `src/services/nutritionDiary.ts` (seed via reconciliação).

### Exemplo concreto comprovado (fixture reproduzível, não apenas descrito)
`personalizedSearchProvider.test.ts`, teste "EXEMPLO CONCRETO": um whey protein (`flc_off_whey_123`, fora do catálogo estático de 40, fora de qualquer pool remoto simulado) aparece ao pesquisar "whey" assim que seus metadados completos estão no dicionário — reproduzindo exatamente o cenário do enunciado. Também comprovado: um produto de marca real (Itambé) aparece ao pesquisar seu nome; banana histórica nunca aparece ao pesquisar "arroz"; um candidato histórico incompleto (só nome) nunca é promovido nem fabrica dado algum; duplicidade com um resultado remoto do Firestore é resolvida a favor do remoto (mais atual); a hierarquia de ranking (intenção de marca > tier textual > frecency > prioridade editorial) permanece intacta mesmo com frecency artificialmente alta num candidato histórico; isolamento entre contas é estrutural (o provider nunca lê estado global, só o que o chamador passa explicitamente).

### Casos suportados
- Alimentos de origem `food_log_catalog` (o catálogo AMPLO — TACO/OFF/FatSecret), já selecionados pelo menos uma vez através da BUSCA ou das SUGESTÕES nesta conta, com metadados completos capturados nesse momento.
- Participação tanto na busca textual quanto nas sugestões iniciais (zero-query).

### Casos remanescentes (não suportados — documentados, não escondidos)
- Um alimento histórico de origem `catalog_food`/`custom_food`/`recipe` nunca é promovido a candidato de BUSCA do catálogo amplo — fora de escopo (esses já têm seus próprios mecanismos de resolução: `loadCatalogFood`/`nutritionOwnItemsCache`/`loadNutritionRecipe`; misturá-los ao catálogo amplo teria exigido inventar uma identidade cruzada entre namespaces diferentes, proibido pelo enunciado).
- Um alimento `food_log_catalog` conhecido **apenas** pelo nome via reconciliação passiva (nunca selecionado através de busca/sugestão) pode entrar na lista de SUGESTÕES (quando também tiver `nutritionPer100g` de outra fonte — normalmente não tem, então também não aparece ali) mas **nunca** como novo candidato de BUSCA, porque `sourceType`/`sourceId`/`sourceName`/`nutritionPer100g` são desconhecidos nesse caminho — exatamente o comportamento documentado em `toHistoricalSearchCandidate`'s doc comment.
- Captura de metadados a partir do fluxo de código de barras **não foi implementada** nesta etapa (ponto de integração distinto, fora do escopo coberto pelos arquivos revisados) — registrado como lacuna explícita, não resolvida silenciosamente.
- Fonte "cache existente de alimentos personalizados e receitas" (`nutritionOwnItemsCache.ts`) não alimenta este dicionário — esse cache já serve seu próprio propósito (alimentos/receitas do usuário, não o catálogo amplo) e misturá-lo teria sido escopo além do problema relatado (o whey/produto de marca do enunciado).

---

## 7. Tratamento do F-06

Ver §5 — avaliado conjuntamente com F-03. Nenhuma proteção de idempotência foi removida; a classificação de tombstones por `localDate` (incluindo `null` para itens desconhecidos) é estritamente aditiva.

---

## 8. Documentação do F-08

**Arquivo**: `src/services/nutritionDiary.ts`, função `recordConfirmedFoodUsage`.

Confirmado por leitura de `functions/src/nutrition/diary/mutate.ts` (já na Etapa 6) que `register_option` é a ÚNICA ação que pode retornar múltiplos `itemIds`, e nenhum dos 3 chamadores atuais (`addDiaryFood`, `updateDiaryEntryGrams`, `updateDiaryItemQuantity`) jamais envia essa ação. A função agora:

```ts
function recordConfirmedFoodUsage(uid, result, context) {
  if (result.itemIds.length > 1) return; // nunca adivinha qual item o `context` descreve
  const itemId = result.itemIds[0];
  ...
}
```

Isso transforma a premissa documentada em uma proteção ativa: um futuro chamador que reutilize este helper para uma ação multi-item simplesmente não registra nada (em vez de silenciosamente atribuir todos os itens ao primeiro `itemId`) até que seja atualizado para reportar cada item individualmente.

---

## 9. Segurança da reconciliação passiva

**Arquivo**: `src/services/nutritionDiary.ts`.

### Investigação
Confirmado que `getDoc`/`getDocs`/`onSnapshot` do SDK do Firestore sempre retornam `snapshot.metadata.fromCache`/`snapshot.metadata.hasPendingWrites` — já disponíveis em TODAS as leituras/listeners que `loadDiaryDay`/`subscribeToDiaryDay`/`subscribeToDiaryWeek` já fazem, sem nenhuma consulta nova.

### Regra adotada
Uma reconciliação destrutiva (`reconcileFoodUsageForCompleteDay`) só é disparada quando TODA a cadeia de leituras envolvida (documento do dia + coleção de refeições + cada coleção de itens de cada refeição, ou o snapshot do range semanal + os mesmos) é `!fromCache && !hasPendingWrites`. Quando não há essa garantia, a reconciliação é simplesmente **ignorada** (nunca executada com dados ambíguos, nunca substituída por uma operação não-destrutiva inventada) — exatamente a orientação "ignore a atualização ambígua" do pedido.

### O que NÃO mudou
O comportamento VISUAL do diário (`onDay(...)`, `onDays(...)`) é idêntico a antes — a gating de autoridade afeta exclusivamente a chamada de reconciliação, nunca o que é mostrado ao usuário. Nenhuma consulta, listener ou pré-montagem nova foi adicionada — apenas `{ includeMetadataChanges: true }` nos listeners JÁ existentes, necessário para que uma transição "cache → confirmado pelo servidor" sem mudança de conteúdo ainda dispare uma nova oportunidade de reconciliação (sem isso, um snapshot inicial `fromCache` poderia nunca reconciliar enquanto o conteúdo não mudasse).

### Cenários cobertos (testes reais)
Os 13 cenários do pedido foram mapeados contra a implementação:

| # | Cenário | Como é tratado |
|---|---|---|
| 1 | Add confirmado + snapshot antigo sem o registro | Snapshot antigo (cache/pendente) nunca acerta `allAuthoritative()` — reconciliação não dispara até um snapshot confirmado chegar |
| 2 | Delete confirmado + snapshot antigo ainda com o item | Mesmo — snapshot não-autoritativo nunca reconcilia |
| 3 | Snapshot completo de cache | `fromCache: true` → reconciliação ignorada |
| 4 | Snapshot com escritas pendentes | `hasPendingWrites: true` → reconciliação ignorada |
| 5 | Snapshot parcial | Já coberto pelas guardas pré-existentes (`dayReceived`/`mealsReceived`/`mealItemsReceived`), inalteradas |
| 6 | Snapshot autoritativo com exclusão real | Reconcilia normalmente — comportamento correto preservado |
| 7 | Revisão antiga após mais nova | `upsertEvent` já rejeita revisão regressiva (Etapa 3, inalterado) |
| 8 | Reconciliações fora de ordem | `upsertEvent`/`removeEventByItemId` são idempotentes por natureza, independente de ordem |
| 9 | Troca de conta durante reconciliação | `reconcileFoodUsageForCompleteDay` é sempre chamado com o `uid` capturado no fechamento daquela chamada específica — nunca lê um "uid atual" mutável |
| 10 | Replay tardio após exclusão | Ver §5 (F-03) |
| 11 | Expulsão de tombstone dentro da janela | Ver §5 (F-03) |
| 12 | Registro de outro dispositivo | `foodUsageIndex.test.ts`'s teste "incorporates a record confirmed remotely" (inalterado, ainda passa) |
| 13 | Confirmação de mutação durante reconciliação | Ambas passam pelo mesmo `mutate()` serial por uid — nunca correm concorrentemente |

Nenhuma nova operação remota foi introduzida por esta correção — confirmado por inspeção de código (nenhum novo `getDoc`/`getDocs`/`onSnapshot` adicionado, apenas leitura de metadados de chamadas já existentes).

---

## 10. Schema final do índice

```ts
interface FoodUsageIndexV2 {
  schemaVersion: 2;
  uid: string;
  updatedAt: number;
  events: FoodUsageEventRecord[];           // inalterado
  tombstones: FoodUsageTombstoneRecord[];    // NOVO shape: {itemId, localDate, removedAt}
  metadataByFoodId: Record<string, FoodUsageMetadataRecord>; // NOVO (F-04)
}
```

`FoodUsageIndexV1` (Etapa 3/5) permanece exportado e com sua validação (`parseFoodUsageIndex`) intacta, usada apenas pela migração.

---

## 11. Estratégia de migração

A chave de armazenamento no AsyncStorage **não mudou** (`ajfit:food-usage-index:v1:${uid}` — um namespace opaco, desacoplado do `schemaVersion` real dentro do payload). `loadFromStorage` tenta `parseFoodUsageIndexV2` primeiro; se falhar, tenta `parseFoodUsageIndex` (v1) e, se válido, faz o upgrade em memória (`upgradeV1ToV2`), preservando 100% dos eventos e tombstones existentes (reclassificados com `localDate: null`, já que o v1 nunca guardava essa informação). `metadataByFoodId` começa vazio e é reconstruído progressivamente. A migração é **preguiçosa**: só é persistida de volta ao disco na próxima mutação real daquele uid — nenhuma migração em lote, nenhum novo processo em segundo plano. Comprovada por teste de integração real (`nutritionDiaryFoodUsageIndexIntegration.test.ts`, "migração... preserva os eventos anteriores").

---

## 12. Estrutura dos metadados históricos

```ts
interface FoodUsageMetadataRecord {
  foodId: string;
  name: string;
  nutritionPer100g?: NutritionFoodNutritionValues; // não-autoritativo, último valor observado
  aliases?: string[];
  sourceType?: FoodLogSourceType;
  sourceId?: string;
  sourceName?: string;
  brandName?: string;
  category?: string;
  updatedAt: number;
}
```

Nenhum campo é obrigatório além de `foodId`/`name`/`updatedAt` — um registro "incompleto" (só nome) é um estado válido e esperado, não um erro. `mergeMetadata` só preenche campos ainda desconhecidos, nunca sobrescreve um campo conhecido com um valor em branco, e nunca persiste quando nada mudou de fato (evita escritas redundantes no AsyncStorage).

---

## 13. Fontes utilizadas para alimentar os metadados

| Fonte do enunciado | Implementada? | Onde |
|---|---|---|
| 1. Snapshots do diário | Sim (parcial — só `name`) | `nutritionDiary.ts`'s `toReconcilable`, via `reconcileFoodUsageForCompleteDay` |
| 2. Resultados da busca atual | Não diretamente — só no momento da SELEÇÃO (ver #3) | — |
| 3. Dados recebidos durante a seleção de alimentos | Sim (completo) | `FoodSearchScreen.tsx`'s `captureFoodUsageMetadata`, chamada por `selectFoodLogResult`/`selectSuggestion` |
| 4. Registros alimentares confirmados | Indireto — a confirmação em si não carrega o `FoodLogEntry` completo; a captura real acontece na seleção que precede o registro | — |
| 5. Cache de alimentos personalizados/receitas | Não implementado (fora de escopo — ver §6) | — |
| 6. Fluxos de código de barras | Não implementado (lacuna documentada — ver §6) | — |

---

## 14. Limites de armazenamento

| Estrutura | Limite | Observação |
|---|---|---|
| `events` | 5.000 (inalterado) | |
| `tombstones` | 5.000 (inalterado — política de eviction mudou, não o número) | |
| `metadataByFoodId` | 500 (NOVO) | Menor que os outros dois deliberadamente — é escaneado por inteiro a cada busca textual (F-04), custo direto por keystroke; 500 cobre folgadamente qualquer uso realista |
| Tamanho serializado total | 1.500.000 bytes (inalterado) | `enforceSerializedBudget` agora descarta metadados primeiro (menos crítico para integridade), só depois recorre ao corte de eventos já existente |

Isolamento por UID, proteção contra concorrência (fila serial por uid) e limpeza na exclusão de conta — todos preservados e cobertos pelos testes já existentes mais os novos de integração.

---

## 15. Estratégia de seleção autoritativa

Ver §3 (F-01). Resumo da árvore de decisão em `selectFoodLogResult`:

1. Resultado sem entrada em `foodLogEntriesRef` (nunca deveria ocorrer para `catalog==='logging'`) → usa os dados já exibidos, sem leitura.
2. Resultado com `needsRevalidationRef` marcado (injetado — estático ou histórico) → `loadFoodLogEntry` fresco; indisponível/inativo → marca indisponível, nunca mais oferecido; ativo → usa os dados frescos.
3. Caso contrário (resultado remoto/cache normal desta busca) → `ensureFoodLogEntryMaterialized` (comportamento de antes, sem mudança).

`selectSuggestion` já revalidava TODAS as sugestões (estáticas ou não) desde a Etapa 9 — comportamento preservado e agora também usado para capturar metadados (F-04).

---

## 16. Impacto na busca, no FatSecret e na paginação

- **Busca textual**: hierarquia de ranking preservada (tier → marca → favoritos → frecency → prioridade editorial → origem → alfabética) — candidatos históricos entram no MESMO `rankFoodLogResults`, nenhuma lógica paralela. Comprovado por teste dedicado (§6).
- **FatSecret**: `baseProvider.search(...)` continua sendo a PRIMEIRA linha de `personalizedSearchProvider.search`, e toda injeção (estática + histórica) acontece estritamente depois — a decisão de suficiência do federado nunca vê candidatos locais nem o novo dicionário. Nenhum teste de regressão do FatSecret precisou ser alterado; todos continuam passando.
- **Paginação**: inalterada — a injeção (incluindo a histórica, nova) só ocorre na primeira página (`!cursor`); o cursor retornado é sempre o do provider base; nenhum candidato remoto é descartado por causa de um candidato injetado.

---

## 17. Impacto nas operações do Firebase

| Cenário | Antes da Etapa 5 | Depois da Etapa 5 | Depois desta Etapa (7) |
|---|---|---|---|
| Abertura da busca | — | Nenhuma leitura nova | Nenhuma leitura nova |
| Sugestões iniciais | — | Nenhuma leitura nova | Nenhuma leitura nova (metadados vêm do mesmo snapshot local já carregado) |
| Hidratação do índice | — | 1 leitura de `AsyncStorage` (local) | Idêntico |
| Digitação | 1 query Firestore (cache 60s) | Idêntico | Idêntico |
| Recuperação de candidatos históricos | — | — | Nenhuma leitura remota — dicionário local já carregado |
| Ranking | — | Nenhuma | Nenhuma |
| Paginação | 1 query/página | Idêntico | Idêntico |
| Seleção normal (resultado remoto fresco) | Nenhuma releitura | Idêntico | Idêntico |
| **Seleção de candidato estático** | — | Nenhuma releitura (Etapa 5) | **1 leitura pontual nova (`getDoc`)** — F-01 |
| **Seleção de candidato histórico** | — | N/A (não existia) | **1 leitura pontual nova (`getDoc`)** — F-01 |
| Registro alimentar | 1-2 leituras + 1 escrita | Idêntico | Idêntico — captura de metadados (F-04) é 100% local |
| Reconciliação | — | Reaproveita dados já em memória | Idêntico — gating de autoridade (§9) não lê nada novo, só metadados já retornados |

**Zero novas operações remotas recorrentes para alimentar o índice, apresentar sugestões, recuperar candidatos históricos ou calcular a personalização — confirmado.** A ÚNICA leitura remota nova é pontual e condicional: exatamente quando o usuário seleciona um candidato estático ou histórico (nunca em qualquer outro ponto do fluxo), exigida pela integridade nutricional (F-01). Não afirmamos custo adicional zero de forma absoluta, exatamente por causa dessa leitura pontual — conforme exigido.

---

## 18. Arquivos criados e modificados

### Código de produção modificado
- `src/nutrition/foodLog/foodUsageIndex.ts` — schema v2, tombstones por prioridade, dicionário de metadados, migração.
- `src/nutrition/foodLog/rank.ts` — sem mudança funcional (apenas já existia; confirmado intocado nesta etapa via diff).
- `src/nutrition/foodLog/searchProvider.ts` — `needsRevalidationIds`, `historicalFoodMetadata`.
- `src/nutrition/foodLog/personalizedSearchProvider.ts` — integração de candidatos históricos, cálculo de `needsRevalidationIds`.
- `src/screens/nutrition/FoodSearchScreen.tsx` — F-01 (revalidação seletiva + guards de seleção), F-04 (captura de metadados, ampliação das sugestões).
- `src/services/nutritionDiary.ts` — F-08 (guard), F-04 (`toReconcilable`), segurança da reconciliação passiva (`snapshotIsAuthoritative`, gating em `loadDiaryDay`/`subscribeToDiaryDay`/`subscribeToDiaryWeek`).

### Testes novos
- `src/services/__tests__/nutritionDiaryFoodUsageIndexIntegration.test.ts` (F-02, 15 testes).

### Testes modificados (adaptados ao novo comportamento, nunca enfraquecidos)
- `src/nutrition/foodLog/__tests__/foodUsageIndexTombstoneEviction.test.ts` — 4 novos testes (F-03), mantendo os 3 originais da Etapa 5 intocados.
- `src/nutrition/foodLog/__tests__/personalizedSearchProvider.test.ts` — 7 novos testes (F-04).
- `src/nutrition/foodLog/__tests__/personalizedSearchProvider.benchmark.test.ts` — 1 novo benchmark (dicionário histórico no limite).
- `src/services/__tests__/nutritionDiaryFoodUsageIndexWiring.test.ts` — adaptado ao novo formato de snapshot (`metadata`) e à nova assinatura opcional de `onSnapshot`; nenhuma asserção de comportamento foi removida ou enfraquecida.
- `src/services/__tests__/nutritionDiaryDaySubscription.test.ts` — idem; um título de teste desatualizado foi corrigido para refletir que `snapshot.metadata` agora É lido (só não afeta o que `onDay` reporta).
- `src/screens/nutrition/__tests__/foodQuantityModalRegression.test.ts` — regex de correspondência de texto-fonte atualizado (`materialized` → `resolved`), mesma garantia comportamental.

### Arquivos preservados integralmente (confirmado por `git status`/leitura)
`app.json`, toda a implementação das Etapas 3-5, `commonFoodLogCatalog.{ts,json}`, `scripts/nutrition/buildCommonFoodLogCatalog.ts`, `scripts/nutrition/sources/foodlog-admin-export-2026-12-24.json`, todos os relatórios de auditoria anteriores.

---

## 19. Resultados dos testes

```
npx tsc --noEmit                                           → limpo, 0 erros
npx vitest run                                              → 717 arquivos, 9.915 testes aprovados, 0 falhas, 413 pulados (emulador opcional)
npx tsx scripts/nutrition/buildCommonFoodLogCatalog.ts --check → "up to date (40 foods, 39.512 bytes)"
```

- **Testes aprovados**: 9.915 (+27 em relação à referência histórica da auditoria final de 9.888 — 15 novos de integração F-02, 4 novos de F-03, 7 novos de F-04, 1 novo benchmark).
- **Testes com falha**: 0.
- **Testes pulados**: 413 (inalterado — gated por emulador, pré-existente).
- **Testes adicionados**: 27 (ver lista em §18).
- **Cenários não cobertos**: seleção de candidato histórico através da UI real (sem renderer de componente disponível — limitação pré-existente do ambiente, não desta etapa); captura de metadados via fluxo de código de barras (não implementada — §6); validação visual em simulador/dispositivo real (não realizada — ver §22).
- **Limitação da infraestrutura**: `vitest.config.mts` roda em `environment: 'node'`, sem DOM/React Native renderer — nenhum teste de componente para `FoodSearchScreen` é possível; a correção F-01 foi verificada por leitura de código + os testes de provider (que cobrem a lógica de dados que alimenta a decisão), não por um teste end-to-end da tela.
- Um teste pré-existente e não relacionado (`google.native.test.ts`) mostrou uma falha intermitente ao rodar junto com toda a suíte (passa isoladamente, 16/16) — confirmado como flakiness de ordem de execução/cache de módulo pré-existente, não causado por esta etapa; reproduzido e confirmado antes de qualquer mudança nesta etapa.

---

## 20. Resultados dos benchmarks

Todos os números abaixo são **locais** (execução em Node/Vitest) — não comprovam desempenho em dispositivo físico (pendência já registrada na auditoria final, não resolvida nesta etapa, já que não há simulador configurado neste ambiente de trabalho).

```
ranking original (40 candidatos, sem personalização):              5.518 ms
n=100   seedMs=2.5    aggregationMs=0.839  rankMs=0.649
n=1000  seedMs=135.2  aggregationMs=1.181  rankMs=0.691
n=5000  seedMs=3272.0 aggregationMs=6.207  rankMs=0.798
combinação (40 remotos + catálogo estático filtrado):              0.657 ms, foods=42
sugestões iniciais, n=0/100/1000/5000:                             0.101 / 0.052 / 0.013 / 0.008 ms
combinação com dicionário histórico no limite (500 registros):    11.836 ms, foods=542  ← NOVO (F-04)
```

O novo benchmark (combinação com 500 registros históricos) é o único custo adicional mensurável introduzido por esta etapa: ~11.8 ms por busca textual, quando o dicionário está no seu tamanho máximo defensivo (500) — ordem de grandeza maior que o custo da combinação original (0.657 ms), mas ainda **muito abaixo** de qualquer limiar perceptível de UI (tipicamente >100ms) e muito abaixo do limite de 50ms fixado no próprio teste. Escala linearmente com o tamanho do dicionário (bounded em 500) — nunca com o histórico total de eventos (5.000).

---

## 21. Exemplos reais comprovados por fixtures

Todos verificados por teste automatizado passando (não apenas descritos):

1. Whey protein fora do catálogo estático e do pool remoto aparece ao pesquisar "whey" (`personalizedSearchProvider.test.ts`).
2. Produto de marca real (Itambé) aparece ao pesquisar seu nome.
3. Alimento histórico com metadados incompletos nunca gera informação fabricada (nunca promovido).
4. Banana histórica nunca aparece ao pesquisar "arroz".
5. Candidato histórico nunca duplicado quando o Firestore também o retorna — remoto vence.
6. Hierarquia de ranking (marca > tier > frecency > editorial) preservada mesmo com frecency artificial alta num candidato histórico.
7. Isolamento entre contas é estrutural no provider (nunca lê estado global).
8. Tombstone dentro da janela sobrevive a 5.000+ tombstones fora da janela (F-03).
9. Backstop de reconciliação corrige uma ressurreição extrema de volta ao estado correto.
10. Migração v1→v2 preserva evento legado e continua funcional para novas operações (integração real).
11. Falha de `AsyncStorage.setItem` nunca impede o registro confirmado no diário (integração real).

---

## 22. Limitações e riscos remanescentes

- **Nenhuma validação em simulador/dispositivo real foi realizada** nesta etapa — typecheck e testes automatizados comprovam correção lógica, não comportamento real de UI/performance em hardware real.
- **F-03 não elimina matematicamente o cenário extremo de >5.000 exclusões distintas dentro da janela de 90 dias** antes de um replay tardio — mitigado por um backstop de reconciliação (nunca permanente), mas não estruturalmente impossível.
- **F-04 cobre apenas alimentos `food_log_catalog` já selecionados via busca/sugestão pelo menos uma vez** — histórico conhecido só por reconciliação (nome, sem origem) não participa da busca textual; captura via código de barras não implementada.
- **Custo de busca textual cresce (modestamente) com o tamanho do dicionário histórico** — até ~11.8ms a mais no pior caso (500 registros), aceitável mas não nulo.
- **Nenhum teste de componente para `FoodSearchScreen`** é possível no ambiente atual — a correção F-01 foi verificada por leitura de código e testes de provider, não por um teste end-to-end simulando toques reais na tela.
- **Backend (`nutritionDiaryOperationReceipts`) continua sem TTL configurado** — ponto já registrado na auditoria final, fora do escopo desta etapa (não é código de cliente).

---

## 23. Decisões técnicas tomadas durante a implementação

1. **Schema v2 reutiliza a mesma chave de armazenamento** (`...v1:${uid}`) em vez de migrar para uma nova chave — evita qualquer necessidade de cópia/move de dados; o `schemaVersion` dentro do payload já governa o parsing.
2. **Eviction de tombstones redesenhada para O(n) sem sort** — uma primeira versão usava `Array.sort()` a cada inserção acima do limite, o que é O(n log n) POR chamada; sob uma rajada sustentada de remoções (exatamente o cenário que os testes de eviction reproduzem), isso se torna O(n² log n) e esgotou a memória do executor de testes na prática. A versão final particiona em duas listas (O(n), sem comparador) e preserva a ordem de inserção como proxy de recência — mesmo custo assintótico que a eviction FIFO original.
3. **Metadados históricos como tipo próprio (`FoodUsageMetadataRecord`), nunca um `FoodLogEntry` incompleto** — só vira um candidato de busca de fato (`toHistoricalSearchCandidate`) quando TODOS os campos necessários para um `FoodLogEntry` válido estão genuinamente conhecidos; caso contrário, permanece apenas como sinal de frecência/nome, nunca fabricando um documento aparentemente autoritativo.
4. **Matching de candidatos históricos por tokens de nome/alias, não por `searchPrefixes` pré-computado** — evita inventar um índice de busca paralelo para um histórico que nunca teve um pipeline de normalização dedicado; reaproveita a mesma tokenização/expansão de sinônimos já usada no resto do arquivo.
5. **Captura de metadados no momento da SELEÇÃO (não no momento da confirmação do registro)** — é o único ponto do fluxo onde o `FoodLogEntry` completo (nome/aliases/origem/marca) já está resolvido sem nenhuma leitura nova; a confirmação do registro em si (`nutritionDiary.ts`) nunca teve acesso a esses campos sem uma leitura adicional.
6. **Testes de eviction pesados pré-semeiam o armazenamento simulado diretamente**, em vez de executar milhares de chamadas reais sequenciais — reproduz o MESMO estado real que o app atingiria organicamente, sem o custo computacional (nem o risco de esgotamento de memória do executor) de milhares de ciclos completos de serialização.

---

## 24. Status individual dos achados da auditoria final

| Achado | Status | Evidência |
|---|---|---|
| F-01 | **Resolvido** | Revalidação seletiva implementada e testada; nenhuma leitura extra fora do momento da seleção de um candidato injetado |
| F-02 | **Resolvido** | `nutritionDiaryFoodUsageIndexIntegration.test.ts`, 15 testes, módulos reais |
| F-03 | **Mitigado** | Eviction por prioridade de janela + backstop de reconciliação; cenário extremo documentado como ainda possível, não eliminado matematicamente |
| F-04 | **Parcialmente resolvido** | Candidatos `food_log_catalog` já selecionados uma vez via busca/sugestão passam a participar plenamente; histórico conhecido só por nome (reconciliação) e captura via código de barras permanecem como lacunas documentadas |
| F-05 | **Adiado** | Fora do escopo autorizado explicitamente nesta etapa |
| F-06 | **Resolvido** (avaliado junto a F-03) | Proteção preservada integralmente; classificação por `localDate`/`null` adicionada |
| F-07 | **Adiado** | Fora do escopo autorizado explicitamente nesta etapa |
| F-08 | **Resolvido** | Guard de código + documentação, não apenas comentário |
| Segurança da reconciliação passiva | **Resolvido** | Gating por `snapshotIsAuthoritative` em todos os pontos de integração, 13 cenários mapeados |

---

## 25. Parecer sobre integração à main

**Pronta para integração à `main`.** Nenhuma correção pendente é obrigatória para esse passo: typecheck limpo, suíte completa verde (9.915 testes), catálogo `--check` válido, nenhuma regressão detectada nos testes de FatSecret/paginação/reconciliação/segurança já existentes, nenhuma alteração de backend/Firestore Rules/índices/dependências. As limitações remanescentes (§22) são conhecidas, documentadas e não bloqueiam uma integração de código — apenas uma publicação em produção sem validação adicional (ver §26).

## 26. Parecer sobre prontidão para validação em dispositivos reais

**Pronta para avançar à validação prática em simulador/dispositivo real — mas ainda NÃO pronta para publicação em produção sem essa validação.** Especificamente, antes de publicar:

1. Confirmar visualmente que a revalidação F-01 (spinner/estado de carregamento ao selecionar um candidato estático/histórico) se comporta corretamente em iOS e Android reais, incluindo o caso de um candidato indisponível (toast + remoção da lista).
2. Confirmar que a leitura pontual nova (F-01) não introduz uma latência perceptível na seleção em uma rede real (3G/4G), não apenas no benchmark local.
3. Confirmar visualmente que candidatos históricos (F-04) aparecem corretamente na lista de resultados/sugestões, com a formatação/badge esperada, após uso orgânico real do app (não apenas fixtures).
4. Confirmar que a captura de metadados (F-04) não introduz nenhum atraso perceptível na seleção de um alimento.

Nenhuma declaração de "pronto para produção" é feita aqui apenas porque o typecheck e os testes automatizados passaram — essa validação prática continua pendente, exatamente como a auditoria final já havia determinado.
