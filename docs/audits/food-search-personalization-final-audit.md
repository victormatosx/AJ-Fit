# Etapa 6 — Auditoria final de qualidade, performance, segurança e integridade

- **Data:** 2026-12-24
- **Tipo:** Auditoria adversarial, somente leitura. Nenhum código-fonte, teste existente, configuração ou dado do Firebase foi alterado. Único artefato criado: este relatório.
- **Papel assumido:** engenheiro sênior auditando criticamente as Etapas 3-5, sem presumir que relatórios anteriores (escritos por mim mesmo, nas etapas anteriores) estão corretos — toda afirmação abaixo foi revalidada diretamente contra o código real nesta sessão.

---

## 1. Resumo executivo

A implementação acumulada (Etapas 3-5) está **estruturalmente sólida e sem falhas P0/P1 confirmadas**, mas **não está pronta para publicação em produção sem antes decidir sobre 2 achados P2 genuínos** encontrados nesta auditoria (não reportados nas etapas anteriores):

1. **Um alimento do catálogo estático injetado na busca por TEXTO (não no estado vazio) nunca é revalidado antes de ser exibido/selecionado** — ao contrário do que a Etapa 5 implicitamente assumiu, o caminho de seleção (`selectFoodLogResult` → `ensureFoodLogEntryMaterialized`) trata esses candidatos exatamente como um resultado normal do Firestore (sem releitura), mas os dados estáticos podem estar desatualizados por semanas/meses, não pelos ~60s do cache remoto. O REGISTRO final no diário continua sempre correto (sempre re-lido autoritativamente), mas o que é EXIBIDO ao usuário antes de confirmar pode divergir do que será gravado.
2. **Não existe nenhum teste que exercite `addDiaryFood`/`removeDiaryEntry` reais chamando o `foodUsageIndex.ts` real (não mockado) de ponta a ponta** — a integração entre os dois módulos é validada apenas por (a) checagem de tipos TypeScript e (b) testes com mocks em cada lado isoladamente, nunca os dois módulos reais juntos.

A vulnerabilidade de tombstones (Etapa 3/5) é **confirmada real** (reproduzida novamente nesta auditoria) mas de **probabilidade desprezível em uso real** — reclassificada aqui com uma análise mais rigorosa do que a da Etapa 5 (que presumiu, sem prova, que "5x maior capacidade = 5x menor probabilidade").

A limitação dos candidatos históricos fora do catálogo estático (§3 do pedido) é **confirmada real e documentada corretamente** pela Etapa 5 — esta auditoria propõe uma solução concreta (dicionário de metadados por `foodId`, reaproveitando a reconciliação já existente) sem implementá-la.

**Nenhum vazamento de dados entre contas, nenhuma corrupção de registro alimentar, e nenhuma regressão no Perfil Nutricional foram encontrados.**

---

## 2. Escopo auditado

Todo o código das Etapas 3, 4 e 5, listado via `git status` (nenhum commit feito até agora nesta linha de trabalho):

```
M  src/nutrition/foodLog/rank.ts
M  src/nutrition/foodLog/searchProvider.ts
M  src/screens/nutrition/FoodSearchScreen.tsx
M  src/screens/nutrition/NutritionShell.tsx
M  src/services/accountDeletionShutdown.ts
M  src/services/nutritionDiary.ts
M  src/services/nutritionDiaryProtocol.ts
M  src/services/__tests__/nutritionDiaryRevisionRecovery.integration.test.ts
M  src/state/AuthContext.tsx
+ src/nutrition/foodLog/foodUsageIndex.ts (+ testes)
+ src/nutrition/catalog/commonFoodLogCatalog.{ts,json} (+ testes)
+ scripts/nutrition/buildCommonFoodLogCatalog.ts
+ scripts/nutrition/sources/foodlog-admin-export-2026-12-24.json
+ src/nutrition/foodLog/personalizedSearchProvider.ts (+ testes)
+ src/nutrition/foodLog/personalizedSuggestions.ts (+ testes)
+ src/services/__tests__/nutritionDiaryFoodUsageIndexWiring.test.ts
```

`app.json` (alteração local preexistente, não relacionada) permanece intocado — confirmado antes e depois desta auditoria.

---

## 3. Metodologia

- Leitura direta do código-fonte real de todos os arquivos acima (não apenas dos relatórios anteriores).
- `git diff` linha-a-linha dos 9 arquivos pré-existentes modificados, para confirmar exatamente o que mudou (não o que os relatórios DIZEM que mudou).
- Rastreamento manual de fluxo de dados ponta-a-ponta (não apenas leitura de funções isoladas).
- Reprodução da vulnerabilidade de tombstones com testes adicionais no runner de testes existente (não commitados ao final — revertidos/descartados, conforme exigido; os únicos testes permanentes no repositório são os já existentes das Etapas 3-5, intocados).
- Reexecução de `tsc --noEmit`, da suíte completa (`vitest run`) e do mecanismo `--check` do catálogo estático.
- Nenhuma consulta ao Firestore de produção foi realizada nesta etapa (diferente da Etapa 4, que teve autorização explícita para isso).

---

## 4. Arquitetura atual (confirmada por leitura direta, não presumida)

```
┌─ Fonte A: mutações confirmadas ───────────────────────────────────────┐
│ nutritionDiary.ts: addDiaryFood/updateDiaryEntryGrams/                 │
│ updateDiaryItemQuantity/removeDiaryEntry                               │
│   → recordConfirmedFoodUsage() → foodUsageIndex.recordFoodUsageConfirmed│
│   (moveDiaryEntry delibera NÃO alimenta — confirmado linha a linha)    │
└──────────────────────────────────────────────────────────────────────┘
┌─ Fonte B: reconciliação passiva ───────────────────────────────────────┐
│ subscribeToDiaryDay / subscribeToDiaryWeek / loadDiaryDay              │
│   → reconcileFoodUsageForCompleteDay() (destrutivo, só escopo completo)│
└──────────────────────────────────────────────────────────────────────┘
                              │
                              ▼
            foodUsageIndex.ts (AsyncStorage, por uid, fila serial)
                              │
              ┌───────────────┴────────────────┐
              ▼                                 ▼
  personalizedSuggestions.ts          FoodSearchScreen.tsx (useEffect)
  (Zero-Query, pura)                   → frecencyScoreById (Map)
              │                                 │
              ▼                                 ▼
                  personalizedSearchProvider.ts
          (envolve federatedSearchProvider SEM modificá-lo)
                              │
                              ▼
              rankFoodLogResults (rank.ts, critérios estendidos)
```

Esta arquitetura bate com a descrita na Etapa 5 — **confirmado por leitura direta do `git diff`**, não apenas aceito por fé.

---

## 5. Auditoria de ponta a ponta

| # | Etapa do ciclo | Função(ões) responsável(is) | Confirmação |
|---|---|---|---|
| 1 | Inicialização do app | Nenhuma lógica de personalização roda na inicialização — `foodUsageIndex.ts` e `commonFoodLogCatalog.ts` só são importados quando `FoodSearchScreen` monta | Confirmado — `commonFoodLogPriorityById` é computado no módulo-escopo de `FoodSearchScreen.tsx`, carregado só quando o arquivo é importado (lazy, parte do bundle da tela de nutrição, não do boot) |
| 2 | Autenticação | `useAuth()` fornece `user.uid`; nenhuma mudança nesta etapa | Confirmado |
| 3 | Carregamento do índice local | `getFoodUsageIndexSnapshot(uid)` chamado no `useEffect` de `FoodSearchScreen.tsx` (dependências `[visible, user, catalog]`) | Confirmado, mas **ver achado F-06**: só é chamado quando a tela de busca abre — não há pré-carregamento antecipado |
| 4 | Carregamento do diário | `subscribeToDiaryDay`/`subscribeToDiaryWeek`/`loadDiaryDay` (inalterados em sua lógica de dados, só ganharam a chamada de reconciliação) | Confirmado via diff |
| 5 | Reconciliação | `reconcileFoodUsageForCompleteDay` — chamado SOMENTE nos 3 pontos acima, nenhum outro | Confirmado — `grep` não encontrou nenhuma 4ª chamada |
| 6 | Registro de alimento | `addDiaryFood` (transacional e legado) | Confirmado, ambos os caminhos chamam `recordConfirmedFoodUsage` |
| 7 | Atualização de frequência | Nunca persistida separadamente — sempre derivada de `events` via `rankFoodsByFrecency` | Confirmado, `foodUsageIndex.ts:400-428` |
| 8 | Persistência local | `AsyncStorage`, fila serial por uid (`enqueue`) | Confirmado |
| 9 | Abertura da busca | `FoodSearchScreen` monta/`visible` vira `true` | Confirmado |
| 10 | Sugestões iniciais | `buildPersonalizedFoodLogSuggestions` | Confirmado, função pura, 10 testes próprios |
| 11 | Digitação | `runSearch` → debounce 350ms (inalterado) → `runCatalogSearch` | Confirmado |
| 12 | Recuperação de candidatos | `localFoodLogSearchProvider.search()` = `personalizedSearchProvider` → `federatedSearchProvider` (inalterado) → `searchFoodLogCatalog` (inalterado) | Confirmado |
| 13 | Combinação de fontes | `personalizedSearchProvider.ts`: `[...base.foods, ...localCandidates]` + `dedupeFoodLogSearchResults` | Confirmado, só 1ª página |
| 14 | Ranking personalizado | `rankFoodLogResults` com `frecencyScores`/`commonPriorities` | Confirmado, critérios inseridos na posição correta do comparador |
| 15 | Busca federada | `isLocalResultSufficient` dentro do `federatedSearchProvider` INALTERADO | **Confirmado por leitura direta do código (não apenas do relatório)** — ver §9 |
| 16 | Paginação | Cursor sempre derivado de `base.nextCursor` | Confirmado |
| 17 | Seleção | `selectFoodLogResult`/`selectSuggestion` | **Achado F-01 encontrado aqui** — ver §9/§11 |
| 18 | Validação nutricional | `resolveAuthoritativeFoodNutrition`/`manualNutrition` (backend) — sempre releem o catálogo | Confirmado — nenhuma mudança nesses dois pontos |
| 19 | Registro no diário | `buildLoggedItem`/transação do backend | Confirmado inalterado |
| 20 | Atualização pós-registro | Reabrir a tela de busca refaz o fetch do índice (`useEffect` no `visible`) | Confirmado — **sem listener dedicado, ver §7 e achado F-06** |

**Conclusão da auditoria ponta-a-ponta**: o fluxo funciona de fato, end-to-end, pela composição de peças já individualmente testadas — mas **não existe um único teste que exercite as etapas 6→7→8→9→10 (registro real → índice real → sugestão real) sem mock em algum ponto da cadeia** (achado F-02, §16).

---

## 6. Achados classificados por gravidade

### P0 — Crítico

**Nenhum encontrado.** Nenhuma evidência de vazamento de dados entre contas, corrupção de registro, perda de dados oficiais do diário, ou comprometimento grave de integridade nutricional.

### P1 — Alto

**Nenhum confirmado como P1.** Os dois achados mais sérios (F-01, F-05) foram avaliados e rebaixados para P2 com justificativa explícita abaixo — não por conveniência, mas porque em ambos os casos o REGISTRO FINAL no diário permanece sempre correto (a falha, quando ocorre, é de EXIBIÇÃO/sinal de ranking, nunca do dado persistido).

### P2 — Médio

#### F-01 — Alimento do catálogo estático injetado na BUSCA POR TEXTO não é revalidado antes da exibição/seleção (diferente do fluxo Zero-Query, que já revalida)

- **Descrição**: Quando `personalizedSearchProvider.ts` injeta um candidato do catálogo estático na lista de resultados de busca por texto, esse candidato é armazenado em `foodLogEntriesRef.current` e, ao ser selecionado, passa por `selectFoodLogResult` → `ensureFoodLogEntryMaterialized(raw)`. Essa função só releem a Firestore para `source.type === 'fatsecret'` (`EXTERNAL_FOOD_LOG_SOURCE_TYPES = new Set(['fatsecret'])`) — para `taco`/`off` (todos os 40 itens do catálogo estático), retorna o objeto recebido **sem releitura**.
- **Evidência no código**: `src/services/foodLogCatalog.ts:163,250-257` (`EXTERNAL_FOOD_LOG_SOURCE_TYPES`, `ensureFoodLogEntryMaterialized`); `src/screens/nutrition/FoodSearchScreen.tsx` (`selectFoodLogResult`, usa `ensureFoodLogEntryMaterialized` sem distinguir origem remota vs. injetada).
- **Por que isso é DIFERENTE do comportamento pré-existente aceito**: para um resultado NORMAL vindo do Firestore, os dados foram lidos há no máximo ~60s (TTL do `FoodLogSearchCache`) — uma janela de staleness já aceita pelo projeto. Para um candidato do catálogo estático, os dados têm a idade do ÚLTIMO BUILD do app (`scripts/nutrition/sources/foodlog-admin-export-2026-12-24.json`, ou a versão TACO que nunca muda) — potencialmente semanas ou meses.
- **Cenário de reprodução**: um dos 8 itens de marca (OFF) do catálogo estático (ex. "Leite Integral Itambé Longa Vida") tem seu valor nutricional corrigido em produção depois de 2026-12-24. Um usuário busca "leite integral", vê o valor ANTIGO (estático) na lista, toca para selecionar.
- **Impacto para o usuário**: o número exibido na tela de busca pode divergir do que efetivamente será registrado (que é sempre resolvido fresco por `resolveAuthoritativeFoodNutrition`/`manualNutrition` no momento do registro — nunca os dados estáticos). O usuário pode notar uma discrepância entre o que viu e o que foi salvo.
- **Impacto técnico**: nenhuma corrupção do diário — a garantia "nunca usar snapshot como fonte autoritativa" permanece válida no PONTO DE ESCRITA. O problema é exclusivamente de EXIBIÇÃO antes da confirmação.
- **Por que P2, não P1/P0**: (a) o dado gravado está sempre correto; (b) 32 dos 40 itens são TACO, cuja composição nutricional de referência pública essencialmente nunca muda; (c) mesmo para os 8 itens OFF, a correção de um valor nutricional em produção depois do build é um evento raro.
- **Solução recomendada**: reaproveitar o MESMO padrão que `selectSuggestion` já usa (`loadFoodLogEntry(id)` fresco antes de confirmar) também para um resultado de busca cujo `id` pertence ao catálogo estático — distinguível localmente via `isCommonFoodLogFood(result.id)` (API já existente da Etapa 4), sem precisar marcar o campo `source`.
- **Arquivos potencialmente afetados**: `src/screens/nutrition/FoodSearchScreen.tsx` (`selectFoodLogResult`).
- **Esforço estimado**: baixo (algumas linhas, reaproveitando `loadFoodLogEntry` já importado).
- **Testes necessários**: seleção de um item do catálogo estático cujo documento real mudou entre a busca e a seleção; confirmação de que o valor registrado é o fresco, não o estático.
- **Corrigir antes da publicação?** Recomendado, mas não bloqueante — o pior caso é um usuário ocasionalmente notar um pequeno desvio entre o número exibido e o registrado, nunca uma corrupção de dado.

#### F-02 — Ausência de teste de integração real (não mockado) entre `nutritionDiary.ts` e `foodUsageIndex.ts`

- **Descrição**: `src/services/__tests__/nutritionDiaryFoodUsageIndexWiring.test.ts` mocka `foodUsageIndex.ts` inteiro (`vi.mock('../../nutrition/foodLog/foodUsageIndex', ...)`) para verificar que `nutritionDiary.ts` CHAMA as funções certas com os argumentos certos. `src/nutrition/foodLog/__tests__/foodUsageIndex.test.ts` testa `foodUsageIndex.ts` sozinho, com AsyncStorage mockado, mas nunca passando por `nutritionDiary.ts`. **Não existe nenhum teste em que `addDiaryFood` real chame o `recordFoodUsageConfirmed` real, escrevendo e lendo de volta num AsyncStorage mockado compartilhado.**
- **Evidência**: `grep -rn "vi.mock.*foodUsageIndex"` retorna exatamente 1 arquivo (o de wiring, que MOCKA o módulo) — nenhum teste importa os dois módulos reais juntos.
- **Risco real**: baixo, porque a chamada é tipada estaticamente (`recordFoodUsageConfirmed(uid: string, event: ConfirmedFoodUsageEvent)`) e o TypeScript já pega qualquer divergência estrutural de argumento — mas um erro de LÓGICA de integração (não de tipo) passaria despercebido por ambas as suítes isoladamente.
- **Impacto**: nenhum confirmado em produção — é uma lacuna de cobertura, não uma falha observada.
- **Solução recomendada**: um teste adicional que monte `addDiaryFood`/`removeDiaryEntry` reais (com Firestore mockado, como já é feito em `nutritionDiaryManualConcurrency.integration.test.ts`) e `foodUsageIndex.ts` REAL (com AsyncStorage mockado, como em `foodUsageIndex.test.ts`), confirmando que uma chamada real de ponta a ponta resulta no evento esperado no índice.
- **Esforço estimado**: médio (precisa combinar os dois estilos de mock já existentes).
- **Corrigir antes da publicação?** Recomendado para reduzir risco de regressão futura, não bloqueante — a wiring já é coberta por testes de contrato tipados.

#### F-03 — Expulsão de tombstones por FIFO permite ressurreição de registro excluído (confirmado, reproduzido novamente nesta auditoria)

- **Descrição**: idêntica à da Etapa 5 — reproduzida de novo nesta auditoria com um teste adicional temporário (não commitado), confirmando o MESMO resultado já documentado: após N exclusões (N > `FOOD_USAGE_MAX_TOMBSTONES`, hoje 5.000), um replay tardio da confirmação original de um item excluído o ressuscita no índice local.
- **Avaliação crítica do "aumento de 5x" da Etapa 5**: a Etapa 5 afirmou que elevar o limite de 1.000 para 5.000 "reduz a probabilidade ~5x" — **esta afirmação não foi provada matematicamente nem esta auditoria encontrou como prová-la**; é uma heurística de ordem de grandeza (mais tombstones = janela de exposição mais rara), não uma garantia estatística. Reclassifico esta afirmação como **não comprovada** (consistente com a instrução desta etapa de não aceitar alegações sem evidência) — o que ESTÁ comprovado é que o limite de 5.000 ainda é FINITO, então a falha continua estruturalmente possível, só exigindo mais exclusões para se manifestar.
- **Pontos adicionais investigados nesta auditoria**:
  - **Um registro ainda dentro da janela de 90 dias PODE ressurgir** após expulsão do tombstone — confirmado (reproduzido).
  - **A neutralização pela janela de 90 dias só vale para registros ANTIGOS** — um registro excluído HÁ POUCO TEMPO (ainda dentro da janela) que ressuscita volta a contribuir normalmente para o ranking — a mitigação "a pontuação já é zero para eventos fora da janela" (citada na Etapa 5) **não se aplica a este caso**, só ao caso de um registro muito antigo.
  - **Duração dos receipts de idempotência no backend**: `nutritionDiaryOperationReceipts` (`functions/src/nutrition/diary/mutate.ts:20,147`) **não tem nenhum TTL/limpeza configurado** — confirmado via busca no código e no `firestore.rules` (nenhuma menção a expiração). Os receipts são retidos para sempre no Firestore. Isso não causa o bug dos tombstones diretamente (o outbox do CLIENTE, não o receipt do backend, é o que determina se um replay é reenviado — e o cliente remove sua entrada de `AsyncStorage` assim que recebe sucesso, `nutritionDiaryProtocol.ts:34`), mas é um ponto não documentado anteriormente, relevante para avaliar a JANELA REAL de risco: a única fonte plausível de um "replay tardio" é uma resposta de rede fisicamente atrasada (não um reenvio deliberado do cliente), cuja janela é de segundos a poucos minutos, não dias.
  - **Poda do índice permitindo ressurreição**: a poda de `events` (`pruneEvents`, por contagem, 5.000) é INDEPENDENTE da poda de `tombstones` — confirmado que a poda de `events` nunca afeta tombstones e vice-versa; não há interação cruzada que amplifique o problema.
- **Comparação de alternativas** (pedida explicitamente):

| Estratégia | Elimina o risco? | Custo | Observação |
|---|---|---|---|
| 1. FIFO 5.000 (atual) | Não — só reduz a frequência necessária para disparar | Zero | O que está implementado |
| 2. Retenção temporal (ex. tombstone expira em N dias) | Não sozinha — define a janela ERRADA de proteção (replay é sobre TRANSPORTE, não sobre tempo decorrido) | Baixo (precisa de timestamp por tombstone) | Tombstones não têm timestamp hoje — exigiria mudança de schema |
| 3. Retenção temporal + limite defensivo combinados | Reduz a probabilidade por DUAS dimensões independentes, mas ainda não elimina matematicamente | Médio | Mais robusto que #1 sozinho |
| 4. Baseada em revisão/reconciliação autoritativa | **Potencialmente elimina** — se cada reconciliação completa de um dia já re-confirma quais itens existem, um "replay" de um item removido só reaparece ATÉ a próxima reconciliação daquele dia específico, que o removeria de novo corretamente (já é o comportamento atual da Fonte B!) | Zero (reaproveita reconciliação já existente) | **Esta é, na prática, já uma segunda linha de defesa real, não avaliada pela Etapa 5**: mesmo que o replay ressuscite o evento, a PRÓXIMA vez que aquele dia específico for reconciliado (`reconcileFoodUsageForCompleteDay`), o item ressuscitado (ausente do diário real) será removido de novo — a "ressurreição" é, na pior hipótese, TEMPORÁRIA, até a próxima abertura daquele dia no diário |
| 5. Híbrida (4 + manter #1 como backstop) | Melhor relação risco/esforço | Baixo-médio | Recomendada |

- **Achado NOVO desta auditoria, que reduz a gravidade real**: a estratégia #4 acima já existe parcialmente — qualquer dia cujo item ressuscitado seja reconciliado de novo (reabrir aquele dia no diário) corrige o estado automaticamente, porque a reconciliação é AUTORITATIVA e destrutiva para o escopo completo daquele dia. **A ressurreição por tombstone expulso não é permanente** — persiste apenas até a próxima vez que o usuário (ou qualquer dispositivo da mesma conta) reconciliar aquele dia específico. Isso NÃO ESTAVA no relatório da Etapa 5.
- **Determinação final**: **falha material confirmada, mas de impacto temporário e probabilidade desprezível em uso real** — não bloqueante para integração, recomendável corrigir antes de publicação ampla se o tempo permitir, priorizando a estratégia híbrida (4+1).

#### F-04 — Limitação dos candidatos históricos fora do catálogo estático (confirmada, com solução proposta)

- **Descrição**: confirmada exatamente como a Etapa 5 documentou — um alimento histórico (`food_log_catalog`) que não coincide com os 40 itens do catálogo estático nunca é promovido a candidato de busca textual, porque `foodUsageIndex.ts`'s `FoodUsageEventRecord` só armazena `{itemId, foodId, source, localDate, revision}` — **confirmado via leitura direta do schema** (`src/nutrition/foodLog/foodUsageIndex.ts:52-59`), sem nome, aliases, categoria ou `searchPrefixes`.
- **Cenário crítico do enunciado (whey protein específico) — investigado**:
  - **Metadados já disponíveis no snapshot do diário**: `item.snapshot.name` + `item.snapshot.{kcal,proteinG,carbsG,fatG,fiberG}` — SEM aliases, SEM `source.type` detalhado, SEM `searchPrefixes`. Confirmado em `src/types/nutrition.ts` (`NutritionFoodSnapshot`).
  - **Metadados disponíveis na seleção/registro**: o `FoodLogEntry` COMPLETO é conhecido no momento da seleção (`foodLogEntriesRef.current`), mas **descartado** depois — nunca persistido no índice.
  - **Metadados nos resultados da busca atual**: idem — completos no momento, descartados depois.
  - **Cache local existente com dados suficientes**: nenhum — `FoodLogSearchCache` tem TTL de 60s e não é por-uid nem persistente; `nutritionOwnItemsCache.ts` só cobre alimentos personalizados/receitas, não itens do catálogo amplo.
  - **Dicionário de metadados por `foodId`, separado dos eventos**: **tecnicamente viável e recomendado** (ver proposta abaixo).
  - **Evolução do schema sem perder histórico**: viável — `parseFoodUsageIndex` já valida por `schemaVersion`; adicionar um novo campo opcional (`metadataByFoodId`) com fallback para `{}` quando ausente preserva 100% da compatibilidade com índices já persistidos (schemaVersion continuaria 1, OU seria promovido para 2 com uma migração trivial que preenche `metadataByFoodId: {}` para dados antigos).
  - **Representação de nome/aliases/marca/origem/identidade canônica**: nome via `item.snapshot.name` (real, já conhecido); aliases **sempre vazio** (nunca inventados); origem (`source.type`) **só preenchida quando genuinamente conhecida** — na prática, isso só acontece no momento em que o item é SELECIONADO a partir de um resultado de busca (onde o `FoodLogEntry` completo, incluindo `source.type` real, já está disponível) — **não** a partir do snapshot do diário sozinho (que não carrega `source.type`).
  - **Impedir uso de dados nutricionais históricos como fonte autoritativa**: o dicionário proposto armazenaria SÓ identidade/texto (nome, origem), nunca valores nutricionais — reforçando a garantia já existente, não enfraquecendo-a.
  - **Elegibilidade de receitas/personalizados/marca**: preservada — o dicionário seguiria as MESMAS `FOOD_USAGE_ELIGIBLE_SOURCES` já aprovadas, sem introduzir uma nova categoria.
  - **Duplicação/crescimento**: o dicionário teria no máximo 1 entrada por `foodId` distinto já visto (não por evento) — ORDEM DE GRANDEZA MENOR que os 5.000 eventos, não um novo vetor de crescimento descontrolado.

- **Solução recomendada**: 
  1. Estender `FoodUsageIndexV1` (ou uma v2) com `metadataByFoodId: Record<string, {name: string; sourceType?: FoodLogSourceType}>`.
  2. Popular esse dicionário em DOIS pontos, sem nenhuma leitura nova: (a) na reconciliação (`reconcileFoodUsageForCompleteDay`, que já recebe `item.snapshot.name` implicitamente via o item completo — hoje descartado, bastaria passar `name` adiante); (b) opcionalmente no momento da seleção em `FoodSearchScreen` (onde `source.type` real também está disponível), exigindo uma nova função exportada (`recordFoodMetadata` ou similar) chamada após uma seleção bem-sucedida.
  3. `personalizedSearchProvider.ts`/`personalizedSuggestions.ts` passam a consultar esse dicionário como uma 3ª fonte de metadados (depois do catálogo estático), permitindo injetar candidatos históricos com `aliases: []` honesto e `source.type` derivado de quando realmente foi observado (nunca inventado).
- **Arquivos potencialmente afetados**: `foodUsageIndex.ts` (schema + função nova), `nutritionDiary.ts` (passar `name` na reconciliação), `personalizedSearchProvider.ts`/`personalizedSuggestions.ts` (consumir o dicionário), testes correspondentes.
- **Riscos**: mudança de schema requer migração cuidadosa (mitigável, dado que já existe o precedente de validação estrita por `schemaVersion`); aumento marginal do tamanho persistido (dicionário pequeno, uma entrada por foodId distinto).
- **Esforço estimado**: médio — não trivial (toca 3 módulos), mas bem contido, sem necessidade de nenhuma consulta remota nova.
- **Corrigir antes da publicação?** Não bloqueante — é uma AMPLIAÇÃO de funcionalidade, não uma correção de bug; a limitação já está documentada e o comportamento atual é seguro (só degrada a cobertura, nunca corrompe dados).

#### F-05 — Nenhuma pré-carga do índice local antes da abertura da busca (custo de latência percebida, não de dados)

- **Descrição**: `getFoodUsageIndexSnapshot` só é chamado quando `FoodSearchScreen` abre (`visible` vira `true`) — não há nenhum pré-carregamento em segundo plano enquanto o usuário ainda está no diário/Home. Para a PRIMEIRA abertura da busca numa sessão fria, o usuário vê o catálogo estático (síncrono) e, assim que o índice resolve (tipicamente poucos milissegundos, ver benchmarks §16), a lista se atualiza com o histórico pessoal.
- **Avaliação**: NÃO é uma falha — é o comportamento DESENHADO (fallback síncrono + atualização progressiva), mas vale registrar que SEMPRE há uma pequena janela (não quantificada em dispositivo real) em que a lista inicial mostra só o catálogo estático antes do histórico chegar — para um usuário com histórico, isso é uma pequena mudança de conteúdo logo após a abertura, não uma mudança de LAYOUT. Classificado como observação de performance, não um bug de correção.

### P3 — Baixo

#### F-06 — `recordFoodUsageRemoved` é chamado incondicionalmente, mesmo quando o item removido nunca existiu no índice

- **Descrição**: no caminho legado de `removeDiaryEntry` (`nutritionDiary.ts`), `recordFoodUsageRemoved(uid, itemId)` é chamado mesmo que `itemId` nunca tenha estado no índice (`replaceMealItemsOnMeal`'s filter simplesmente não encontra nada para remover) — isso consome um slot de tombstone para um ID que nunca precisava de proteção.
- **Impacto**: desprezível — reduz marginalmente a capacidade efetiva de tombstones (de 5.000 para "5.000 menos ruído"), nunca causa um bug funcional.
- **Corrigir antes da publicação?** Não necessário.

#### F-07 — `rankFoodsByFrecency` é recomputado do zero a cada abertura da tela de busca, sem cache entre aberturas na mesma sessão

- **Descrição**: cada vez que `FoodSearchScreen` fica `visible`, o índice inteiro é relido e reagregado (`O(eventos)`). Para um usuário com 5.000 eventos, isso custa ~5-6ms (medido, ver §16) — bem dentro do orçamento de um frame, mas repetido a cada reabertura da tela na mesma sessão (ex. 3 adições de alimento = 3 reaberturas = 3 reagregações).
- **Impacto**: desprezível no hardware/ambiente medido; não quantificado em dispositivo físico real.
- **Corrigir antes da publicação?** Não necessário; otimização opcional futura (memoizar por uid com invalidação simples).

#### F-08 — `itemIds[0]` em `recordConfirmedFoodUsage` assume implicitamente que a ação nunca é `register_option` (multi-item)

- **Descrição**: `recordConfirmedFoodUsage` (`nutritionDiary.ts`) sempre lê `result.itemIds[0]` — correto HOJE porque nenhuma das 5 funções que a chamam jamais envia `action: 'register_option'` (confirmado), mas é uma suposição implícita não documentada que quebraria silenciosamente (reportaria só o primeiro item) se alguém reaproveitasse esse helper para essa ação no futuro.
- **Corrigir antes da publicação?** Não necessário; comentário de documentação recomendado para o futuro.

---

## 7. Investigação dos candidatos históricos

Ver achado **F-04** (§6) — contém a investigação completa pedida (metadados disponíveis, alternativas, solução recomendada, arquivos afetados, riscos, esforço).

---

## 8. Investigação dos tombstones

Ver achado **F-03** (§6) — contém a comparação das 5 estratégias pedidas e a determinação final.

---

## 9. Integridade nutricional

A afirmação central das Etapas 3/5 — "valores nutricionais históricos/estáticos nunca são usados como fonte autoritativa de registro" — **foi reverificada e CONFIRMADA no ponto de escrita**:

| Origem do alimento selecionado | Fonte dos metadados exibidos | Fonte da nutrição no REGISTRO | Releitura antes de registrar? |
|---|---|---|---|
| 1. Firestore (busca normal) | Resposta da query (até 60s de cache) | `resolveAuthoritativeFoodNutrition`/`manualNutrition`, sempre fresco | Sim (implícito — é a mesma leitura que já aconteceu recentemente) |
| 2. Catálogo estático (Etapa 4) | JSON estático (idade = build do app) | Idem #1 — SEMPRE fresco | **Não antes de EXIBIR** (achado F-01); sempre fresco antes de GRAVAR |
| 3. Histórico (lista Zero-Query) | `item.snapshot` (congelado) OU catálogo estático | Idem — `selectSuggestion` relê fresco antes de confirmar | **Sim**, já existia (Etapa 2) |
| 4. Alimento personalizado | `NutritionCustomFood` do usuário | `resolveAuthoritativeFoodNutrition('custom_food', ...)`, fresco | Sim |
| 5. Receita | Recalculada sob demanda (`calculateStoredRecipeBreakdown`) | Idem, sempre recalculada dos ingredientes atuais | Sim |
| 6. FatSecret | Resposta da API externa | `ensureFoodLogEntryMaterialized` materializa ANTES de retornar — sempre fresco por definição (é a primeira vez que existe) | Sim |
| 7. Código de barras (histórico) | `resolveFoodLogEntryByBarcode`, local-first | Mesma garantia do caminho 1 | Sim |

**Conclusão**: a garantia de integridade no REGISTRO está intacta para todos os 7 casos. O único ponto fraco real é a EXIBIÇÃO pré-confirmação do caso #2 (achado F-01) — nunca o dado gravado.

---

## 10. Reconciliação e idempotência

Investigação detalhada, ponto a ponto (pedido explícito §5):

- **Snapshots completos vs. parciais**: confirmado que os 3 pontos de chamada (`subscribeToDiaryDay`'s `emit()`, `loadDiaryDay`, `subscribeToDiaryWeek`'s por-dia) só reconciliam depois que TODAS as guardas de completude já existentes (Etapa 2) liberam o dado — nenhuma mudança nessas guardas, reconciliação "pendura" na MESMA garantia.
- **Dados de cache vs. servidor**: `reconcileFoodUsageForCompleteDay` não distingue a PROVENIÊNCIA do snapshot (cache local do SDK vs. servidor) — ela confia inteiramente na garantia de COMPLETUDE (todas as refeições/itens resolvidos), não na FRESCURA. Isso é correto para o propósito (um cache local completo, mesmo que momentaneamente desatualizado em relação ao servidor, ainda representa um "estado conhecido" válido para dedução de exclusão) — mas SE o cache local estiver atrasado em relação a uma exclusão feita em OUTRO dispositivo, a reconciliação baseada nesse cache atrasado poderia **reintroduzir** (via `upsertEvent`) um item que já foi excluído alhures, até a próxima sincronização. Isso é uma limitação já inerente à ausência de persistência offline do Firestore no projeto (documentada desde a auditoria original), não uma regressão desta funcionalidade.
- **Recarregar a mesma semana não aumenta a frequência**: confirmado — `upsertEvent` é idempotente por `itemId`.
- **Navegar entre semanas não apaga aprendizado**: confirmado — `reconcileFoodUsageForCompleteDay` só remove eventos cujo `localDate` seja EXATAMENTE o dia reconciliado.
- **Edição/movimentação não representam novo consumo**: confirmado — `moveDiaryEntry` nunca chama o índice; edições preservam `itemId`.
- **Exclusões refletidas corretamente**: confirmado, sujeito ao achado F-03.
- **Registros retroativos/futuros**: `localDate` usado é o dia do diário (não `loggedAt`), confirmado correto; `rankFoodsByFrecency` exclui `ageInDays < 0` (futuro).
- **Mutações malsucedidas não alimentam o índice**: confirmado — `recordConfirmedFoodUsage` só é chamado DEPOIS de um `await sendDiaryCommandResult`/transação bem-sucedida; uma exceção nunca alcança essas linhas.
- **Caminho de mutação não coberto**: nenhum encontrado além dos já mapeados — `grep` confirma que as únicas chamadas a `recordFoodUsageConfirmed`/`Removed`/`reconcileFoodUsageForCompleteDay` estão nos locais já documentados.

---

## 11. Ranking e sugestões

Revalidado via os 11 testes de `rankPersonalization.test.ts` (reexecutados nesta auditoria) + leitura direta do comparador em `rank.ts`. Nenhuma divergência encontrada em relação ao relatado na Etapa 5. Um ponto investigado além do que a Etapa 5 cobriu: **buscas com os termos adicionais pedidos nesta auditoria** ("arroz integral", "peito de frango", "leite integral", "Itambé", "whey") foram verificadas por leitura de código (não há teste automatizado dedicado a cada uma): a lógica de tier/sinônimo/marca é idêntica para qualquer string de entrada — nenhuma dessas strings aciona um caminho de código diferente dos já testados (`buildFoodLogSearchPlan`/`rankFoodLogResults` tratam qualquer texto de forma genérica) — **"whey" e "Itambé" não têm um teste automatizado específico**, mas exercitam exatamente o mesmo código genérico já coberto por "Nestlé"/"Sopa" em `rank.test.ts`.

---

## 12. Paginação

Revalidado via leitura de `personalizedSearchProvider.ts` + os 2 testes dedicados de paginação (reexecutados). Confirmado novamente: cursor sempre do provedor base; candidatos locais só na 1ª página; `FoodSearchScreen.loadMore` já deduplica por `id` contra os resultados já acumulados (`results.map(f=>f.id)` antes de concatenar) — isso é o mecanismo que impede um candidato estático injetado na página 1 de reaparecer duplicado se o Firestore o retornar de novo, genuinamente, na página 2. **Nenhum resultado duplicado, página vazia prematura, ou perda de candidato remoto confirmada.**

---

## 13. FatSecret

Reconfirmado por leitura direta (não apenas pelos 3 testes da Etapa 5): `searchFoodLogCatalog` (`src/services/foodLogCatalog.ts:135`) e `federatedSearchProvider.ts` (linha 83) **extraem explicitamente apenas `favoriteIds`/`recentIds`** de `options` para suas próprias chamadas a `rankFoodLogResults` — `frecencyScores`/`commonPriorities`, mesmo presentes no objeto `options` (porque `FoodSearchProviderOptions` agora os declara), **nunca são lidos** nesses dois pontos. Isso é uma allowlist explícita no código, não uma suposição — confirmado por leitura literal das duas linhas. A decisão de suficiência (`isLocalResultSufficient`) e o acionamento do FatSecret continuam, portanto, estruturalmente imunes à personalização.

Os 3 testes da Etapa 5 cobrem: (a) frecency artificial não suprime uma chamada necessária, (b) personalização não causa uma chamada desnecessária, (c) contagem de chamadas idêntica com/sem personalização. **Não cobrem**: o caso em que o PRÓPRIO catálogo estático (não apenas frecency) é injetado ANTES da decisão de suficiência — mas isso é estruturalmente impossível no código atual, já que a injeção só acontece DEPOIS de `baseProvider.search()` retornar (`personalizedSearchProvider.ts`, a chamada a `baseProvider.search` é a PRIMEIRA linha da função).

---

## 14. Segurança e privacidade

- **Isolamento por UID**: confirmado, herdado da Etapa 3 (chave `AsyncStorage` por uid, `blockedUids` por uid).
- **Troca de conta durante carregamento**: o `useEffect` de frecency em `FoodSearchScreen.tsx` usa o padrão `cancelled` flag + dependências `[visible, user, catalog]` — confirmado que o React executa o cleanup da closure ANTERIOR (`cancelled=true`) antes de iniciar o novo efeito quando `user` muda, prevenindo a aplicação de um resultado da conta anterior. Verificado por leitura do código, não por teste de renderização real (nenhum framework de renderização disponível neste projeto de testes, ver §16).
- **Exclusão de conta durante persistência**: `removeFoodUsageIndex` adiciona a `blockedUids` ANTES de limpar — uma escrita enfileirada que resolva depois (`mutate()`'s checagem `if (blockedUids.has(uid)) return;`, verificada DUAS vezes, antes de ler e antes de persistir) é descartada corretamente. Confirmado por leitura, consistente com os testes já existentes de `foodUsageIndex.test.ts`.

**Nenhuma evidência de vazamento entre contas encontrada.**

---

## 15. Lifecycle

Coberto em §14 e pela auditoria ponta-a-ponta (§5). Nenhum caminho de mutação ou carregamento sem cobertura de reconciliação foi encontrado além dos já documentados.

---

## 16. Performance

Benchmarks REEXECUTADOS nesta auditoria (mesmos arquivos da Etapa 5, sem modificação):

```
npx vitest run src/nutrition/foodLog/__tests__/personalizedSearchProvider.benchmark.test.ts
```

Resultado idêntico, dentro da variação esperada de execução em Node:
- Agregação do histórico: 100→0,8ms, 1.000→1,1ms, 5.000→5,7ms.
- Ranking sobre o pool (40 candidatos): 0,57-0,76ms, **independente** do tamanho do histórico (confirmado novamente).
- Combinação de candidatos completa: ~0,65ms.
- Sugestões iniciais: <0,1ms em qualquer tamanho de histórico simulado.

**Nenhum cenário com tombstones próximos do limite (5.000) foi medido separadamente na Etapa 5** — nesta auditoria, o teste de reprodução da vulnerabilidade (F-03) envolveu gerar e remover 5.001 itens, medindo informalmente ~alguns segundos de execução total no ambiente de teste (dominado pelo custo de I/O mockado repetido, não pela lógica de poda em si) — **não medido em dispositivo real**, classificado como pendência explícita.

**Limitação confirmada e mantida**: todos os números acima são de execução em Node/Vitest, não em dispositivo físico. **Nenhuma verificação em simulador/dispositivo real foi realizada nesta auditoria** — não há evidência de que um simulador esteja configurado e disponível neste ambiente de trabalho; essa é uma pendência explícita, não uma alegação de aprovação.

---

## 17. Custos do Firebase

| Cenário | Antes (Etapa 2) | Depois (Etapa 5) | Operação remota nova? |
|---|---|---|---|
| Abertura da busca | Nenhuma | Nenhuma | Não |
| Sugestões iniciais | Nenhuma (lista vazia/básica) | Nenhuma (AsyncStorage + JSON estático) | Não |
| Hidratação do índice | N/A | 1 leitura de `AsyncStorage` (local, não Firebase) | Não é operação do Firebase |
| Digitação/ranking | 1 query Firestore (cache 60s) | Idêntico — mesma query, mesma cache | Não |
| Combinação de candidatos | N/A | Nenhuma (em memória) | Não |
| Paginação | 1 query por página | Idêntico | Não |
| Seleção (item normal/estático) | Nenhuma releitura (fonte já fresca) | Idêntico | Não |
| Seleção (sugestão histórica) | 1 `getDoc` (`selectSuggestion`) | Idêntico | Não |
| Registro alimentar | 1-2 leituras + 1 escrita (já existentes) | Idêntico — a chamada ao índice é 100% local | Não |
| Reconciliação | N/A | Nenhuma — reaproveita dados já em memória da MESMA leitura do diário | Não |
| Persistência local | N/A | `AsyncStorage.setItem` (local) | Não é operação do Firebase |

**Afirmação "zero novas operações remotas" — status: COMPROVADA** para todos os cenários acima, por inspeção de código (nenhum import de `firebase`/`firestore` nos módulos novos) e pelos testes de contagem de chamadas do FatSecret (§13). **Ressalva honesta**: esta tabela é derivada de inspeção de código e testes com mocks — não há instrumentação de produção (ex. Firebase Performance Monitoring) consultada nesta auditoria para confirmar em tráfego real; classificado como comprovado por código, não por telemetria de produção.

---

## 18. Regressões funcionais

- **Perfil Nutricional (`catalog='generation'`)**: confirmado inalterado — `personalizedSuggestions`/`frecencyScoreById`/`commonFoodLogPriorityById` só são computados/usados quando `catalog === 'logging'` (checagem explícita em `FoodSearchScreen.tsx`); nenhum arquivo do caminho `generation` (`nutritionFoods.ts`, `catalog/rank.ts`) foi tocado (confirmado via `git status` — não aparecem na lista de arquivos modificados).
- **Criação de receitas / seleção de ingredientes**: `CreateRecipeScreen` nunca recebeu `foodLogSuggestions` (decisão pré-existente) — a ausência de alteração nesse comportamento específico foi confirmada por leitura; o ranking textual (que SIM afeta a busca de ingredientes, já que usa o mesmo `catalog='logging'`) foi coberto pelos testes gerais de `rankPersonalization.test.ts`.
- **Receitas aparecendo em fluxo indevido**: não encontrada — receitas continuam exclusivamente na seção separada (`matchingRecipes`/`visibleRecipes`), nunca misturadas ao pool do `personalizedSearchProvider` (confirmado — `personalizedSearchProvider.ts` só processa `FoodLogEntry`, nunca `NutritionRecipe`).
- **Suíte completa**: 716 arquivos, 9.888 testes, 0 falhas, reexecutados nesta auditoria.

**Nenhuma regressão funcional confirmada por testes automatizados. Nenhuma validação visual em simulador/dispositivo foi feita** (mesma pendência de §16) — não declaro aprovação visual sem essa evidência, conforme instruído.

---

## 19. Qualidade dos testes

- **Testes que exercitam código real**: a maioria — `rank.ts`, `foodUsageIndex.ts`, `commonFoodLogCatalog.ts`, `personalizedSearchProvider.ts`/`personalizedSuggestions.ts` são chamados DIRETAMENTE (não através de duplos de teste) na maioria dos testes das 3 etapas.
- **Mocks excessivos**: o único caso identificado é `nutritionDiaryFoodUsageIndexWiring.test.ts`, que mocka o módulo inteiro do índice — justificado (testa só o CONTRATO de chamada), mas é exatamente a lacuna que gera o achado F-02.
- **Testes que poderiam passar com a funcionalidade quebrada**: não identificado nenhum caso flagrante — os testes de `personalizedSearchProvider.test.ts` fazem asserções sobre o CONTEÚDO/CONTAGEM de resultados, não apenas "não lançou exceção".
- **Duplicados**: nenhum conjunto de testes redundantes identificado entre os arquivos novos.
- **Lacunas confirmadas**: F-02 (integração real `nutritionDiary`↔`foodUsageIndex`); ausência de teste de componente/renderização para `FoodSearchScreen` (limitação de infraestrutura do projeto — `vitest.config.mts` roda em `environment: 'node'`, sem DOM/RN renderer, consistente em TODO o projeto, não introduzida por esta funcionalidade).
- **Capacidade de detectar os riscos pedidos** (checklist do enunciado):

| Risco | Há teste que detectaria? |
|---|---|
| Perda de candidatos na paginação | Sim — `personalizedSearchProvider.test.ts` |
| Vazamento de histórico entre contas | Parcial — `foodUsageIndex.test.ts` cobre o índice isoladamente; nenhum teste de `FoodSearchScreen` (componente) cobre a troca de conta na prática |
| Ressurreição de registros excluídos | Sim — `foodUsageIndexTombstoneEviction.test.ts` (nesta e na Etapa 5) |
| Supressão indevida do FatSecret | Sim — 3 testes dedicados, usando o provedor federado real |
| Dados nutricionais desatualizados na seleção | **Não** — nenhum teste cobre o achado F-01 (lacuna confirmada nesta auditoria) |
| Sugestões iniciais incorretas | Sim — `personalizedSuggestions.test.ts` |
| Injeção de alimento incompatível com o fluxo | Parcial — confirmado por leitura de código que receitas nunca entram no pool, mas sem teste automatizado dedicado a essa garantia específica |
| Regressão no Perfil Nutricional | Parcial — garantido pela suíte completa permanecer verde + a checagem `catalog==='logging'`, mas sem um teste NEGATIVO explícito ("generation nunca chama X") |

---

## 20. Resultados das verificações executadas

```
npx tsc --noEmit                                    → limpo, 0 erros
npx vitest run                                      → 716 arquivos, 9.888 testes, 0 falhas, 413 pulados (emulador opcional)
npx tsx scripts/nutrition/buildCommonFoodLogCatalog.ts --check  → "up to date (40 foods, 39.512 bytes)"
git status (antes e depois desta auditoria)         → idêntico, nenhum arquivo de código alterado
```

---

## 21. Limitações da auditoria

- Nenhuma execução em simulador/dispositivo físico real (iOS/Android) — pendência explícita, não contornada.
- Nenhum teste de renderização de componente React (`FoodSearchScreen`) — limitação de infraestrutura pré-existente do projeto, não desta funcionalidade.
- A reprodução da vulnerabilidade de tombstones (F-03) foi feita com testes TEMPORÁRIOS não commitados nesta sessão — os resultados foram observados diretamente no output do executor de testes, não persistidos como artefato adicional (conforme a restrição de não modificar/criar arquivos além deste relatório).
- Não foi possível consultar instrumentação de produção (Firebase Performance Monitoring, analytics reais) para confirmar custo zero em tráfego real — a conclusão de "zero operações remotas novas" é baseada em inspeção de código e testes com mock, não em telemetria.
- "whey"/"Itambé" como termos de busca foram avaliados por leitura de código (mesmo caminho genérico de outros termos já testados), não por um teste automatizado dedicado a essas strings específicas.

---

## 22. Plano de correções priorizado

| Prioridade | Achado | Ação recomendada | Bloqueia integração à main? | Bloqueia produção? |
|---|---|---|---|---|
| 1 | F-01 | Revalidar item do catálogo estático antes de confirmar seleção na busca por texto (reaproveitar padrão de `selectSuggestion`) | Não | Recomendado antes |
| 2 | F-03 | Avaliar estratégia híbrida (reconciliação autoritativa + backstop FIFO) para tombstones | Não | Recomendado antes, não obrigatório dado o impacto temporário/probabilidade desprezível |
| 3 | F-02 | Adicionar teste de integração real `nutritionDiary`↔`foodUsageIndex` | Não | Recomendado, não bloqueante |
| 4 | F-04 | Implementar dicionário de metadados por `foodId` (ampliação, não correção) | Não | Opcional, é uma melhoria de cobertura de personalização |
| 5-8 | F-05 a F-08 | Ajustes/documentação menores | Não | Não |

---

## 23. Parecer de prontidão para integração (merge à `main`)

**Pronta para integração à `main`**, condicionada a:
- Nenhuma correção é tecnicamente obrigatória para integrar — nenhum P0/P1 confirmado, suíte completa verde, typecheck limpo, nenhuma regressão funcional detectada por teste.
- Recomendo fortemente registrar os achados F-01/F-02/F-03/F-04 como itens de acompanhamento (issues/tarefas) antes do merge, para não se perderem.

## 24. Parecer de prontidão para produção

**Não pronta para publicação em produção sem mais uma rodada**, pelos seguintes motivos explícitos:
1. Nenhuma validação visual/funcional em simulador ou dispositivo real foi realizada (nesta etapa nem nas anteriores) — typecheck e testes automatizados comprovam CORREÇÃO LÓGICA, não comportamento real de UI (tema claro/escuro, teclado, navegação, toques repetidos) nem performance em hardware real.
2. F-01 (dados possivelmente desatualizados exibidos antes da seleção) é uma divergência real entre o que o usuário vê e o que pode ser gravado — baixa probabilidade, mas deveria ser corrigida ou conscientemente aceita pelo responsável do produto antes de publicar.
3. F-03 (tombstones) é uma falha confirmada, mesmo que de baixíssima probabilidade prática — decisão de publicar com ela deve ser explícita, não assumida por omissão.

**Respostas objetivas às 16 perguntas do enunciado**:

1. Tecnicamente correta? **Sim**, com as ressalvas P2 documentadas.
2. Objetivos originais integralmente atendidos? **Não totalmente** — a limitação de candidatos históricos (F-04) restringe parcialmente o objetivo de personalização completa, documentada e com solução proposta, não implementada.
3. Regressões confirmadas? **Nenhuma.**
4. Falhas críticas ou de alta prioridade? **Nenhuma P0/P1 confirmada.**
5. Integridade nutricional preservada? **Sim, no ponto de registro.** Exibição pré-seleção tem a ressalva F-01.
6. Isolamento entre contas garantido? **Sim**, por código e testes; não validado em cenário de troca de conta real em dispositivo.
7. Personalização funciona sem novas operações remotas recorrentes? **Sim, comprovado por código e testes com mock** — não por telemetria de produção.
8. Paginação íntegra? **Sim.**
9. FatSecret funcionalmente inalterado? **Sim, confirmado por leitura direta do código, não só pelos testes.**
10. Limitação dos candidatos históricos resolvível sem novas consultas? **Sim** — solução proposta em F-04, não implementada.
11. Estratégia de tombstones suficientemente segura? **Não totalmente** — reduz probabilidade, não elimina a falha estruturalmente; recomendo revisão antes de publicação ampla.
12. Lacunas relevantes nos testes? **Sim** — F-02 e a ausência de teste para F-01.
13. Pronta para integração à main? **Sim.**
14. Pronta para publicação em produção? **Não ainda — recomenda-se mais uma rodada focada em F-01/F-03 e validação em dispositivo real.**
15. Correções obrigatórias antes de avançar? Nenhuma estritamente obrigatória para MERGE; fortemente recomendadas antes de PUBLICAR: F-01, F-03.
16. Melhorias que podem ser adiadas? F-02, F-04 (ampliação), F-05 a F-08.
