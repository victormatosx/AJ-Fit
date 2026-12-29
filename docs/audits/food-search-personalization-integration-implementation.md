# Etapa 5 — Integração da busca inteligente e personalizada

- **Data:** 2026-12-24
- **Tipo:** Implementação de integração, conectando as Etapas 3 (índice local de uso) e 4 (catálogo estático) à busca real de alimentos (`FoodSearchScreen`).
- **Base:** `docs/audits/food-search-personalization-audit.md`, `docs/audits/food-search-personalization-complementary-audit.md`, `docs/audits/food-search-personalization-foundation-implementation.md`, `docs/audits/food-search-common-catalog-implementation.md` (não modificados). Etapas 1-4 preservadas e revalidadas.

---

## 1. Resumo executivo

A busca de alimentos do catálogo de registro (`catalog='logging'`) agora:
- **Antes de digitar**: mostra até 20 sugestões combinando (1) alimentos usados anteriormente, ordenados pela pontuação real de frecency do índice local (Etapa 3), e (2) o catálogo estático de 40 alimentos comuns (Etapa 4) como complemento/fallback — disponível imediatamente, de forma síncrona, mesmo antes do índice local terminar de carregar.
- **Durante a digitação**: preserva 100% os tiers de relevância textual existentes e a intenção de marca; usa a pontuação de frecency como critério numérico real (não uma flag) e a prioridade editorial do catálogo estático como critério complementar, ambos estritamente DEPOIS da relevância textual e da intenção de marca na hierarquia de desempate; amplia o pool de candidatos com o catálogo estático (quando textualmente relevante) sem tocar na decisão de fallback para o FatSecret.

**A decisão de chamar o FatSecret nunca vê os novos sinais de personalização** — garantido arquiteturalmente (o provedor federado existente não foi modificado; a personalização roda numa camada NOVA que só processa o resultado JÁ decidido) e provado por testes de regressão dedicados.

**Nenhuma nova operação remota foi introduzida** em nenhum ponto do fluxo de personalização — confirmado por inspeção de código e por benchmarks que isolam exatamente onde o tempo é gasto (agregação do histórico, combinação de candidatos, ranking final, acesso às sugestões iniciais).

**Investigação da Etapa 3 (§12 do pedido)**: confirmada uma falha real e reproduzível na expulsão FIFO de tombstones (um replay tardio pode ressuscitar um registro excluído depois de 1.000+ outras exclusões). Corrigida com uma mudança mínima de uma constante (1.000 → 5.000), documentando precisamente o risco residual que permanece.

---

## 2. Arquitetura efetivamente implementada

```
                         FoodSearchScreen (inalterado visualmente)
                                     │
            ┌────────────────────────┴────────────────────────┐
            │ Zero-Query (campo vazio)        │ Busca por texto (≥2 chars)  │
            ▼                                  ▼
  buildPersonalizedFoodLogSuggestions   localFoodLogSearchProvider.search()
  (personalizedSuggestions.ts, PURA)      = createPersonalizedFoodLogSearchProvider({
            │                                   baseProvider: federatedFoodLogSearchProvider  <- INALTERADO
            │                                 })
            │                                  │
   ┌────────┼─────────┐                        ▼
   │        │         │              1. baseProvider.search() — decide FatSecret
   │        │         │                 EXATAMENTE como antes (Etapa 2/complementar)
usageFrecency  foodLogSuggestions  commonCatalog        │
(Etapa 3, async,   (prop existente,    (Etapa 4,         ▼
 getFoodUsageIndexSnapshot)  maxIds=60)  síncrono)   2. Resultado JÁ decidido é ampliado com
                                                          candidatos do catálogo estático
                                                          (só 1ª página) + re-ranqueado com
                                                          frecencyScores/commonPriorities
```

Nenhuma consulta nova, nenhum listener novo, nenhuma escrita nova em nenhum ponto deste diagrama.

---

## 3. Comportamento antes e depois

| | Antes (Etapa 4) | Depois (Etapa 5) |
|---|---|---|
| Campo vazio, usuário novo | Lista vazia ou só favoritos/meus alimentos (se existentes) | 20 alimentos comuns reais (Etapa 4), disponíveis imediatamente |
| Campo vazio, usuário com histórico | Até 12 itens por contagem+recência da SEMANA já assinada | Até 20 itens por frecency real (90 dias, meia-vida 14 dias) + catálogo comum completando o restante |
| Busca "frango", usuário que registra frango com frequência | Ordem puramente textual + favoritos/recentes booleanos | Mesma ordem textual; dentro do mesmo tier, o frango mais usado sobe pela pontuação real de frecency |
| Busca "ovo", usuário novo | Ordem textual + alfabética | Ordem textual; dentro do mesmo tier, o ovo do catálogo comum (prioridade editorial) desempata primeiro |
| Pool de 40 documentos do Firestore sem um alimento comum relevante | Esse alimento simplesmente não aparecia | Se textualmente relevante, o alimento comum (Etapa 4) é injetado — só na 1ª página |
| Decisão de chamar o FatSecret | Baseada em `local.foods` (favoritos/recentes) | Idêntica — baseada em EXATAMENTE os mesmos `local.foods`, a personalização roda depois |

---

## 4. Estratégia de sugestões iniciais

Implementada em `src/nutrition/foodLog/personalizedSuggestions.ts` (`buildPersonalizedFoodLogSuggestions`), função **pura** (sem I/O), consumida por `FoodSearchScreen.tsx`:

1. Para cada `foodId` do ranking de frecency (Etapa 3, ordenado por score desc), resolve nome/nutrição via (a) a metadata já derivada do diário (`foodLogSuggestions`, prop existente, agora com `maxIds=60` em vez de 12 — mesma fonte já assinada, zero leituras novas) ou (b) o catálogo estático, quando o `foodId` coincide com um dos 40 comuns.
2. Um `foodId` do ranking sem nenhuma das duas fontes de metadata **nunca é inventado** — simplesmente não aparece nesta lista (documentado como limitação deliberada, não um bug — ver §7).
3. Completa a lista com o restante do catálogo estático (ordem editorial), até o limite.
4. Deduplica por `foodId`, determinístico, sem dependência de relógio/aleatoriedade.

**Usuário sem histórico**: `usageFrecencyRanking` chega vazio (índice local ainda sem eventos) → a lista é EXATAMENTE o catálogo estático, disponível desde o primeiro render (síncrono, zero espera pelo índice local assíncrono).

**Limite centralizado**: `INITIAL_SUGGESTIONS_LIMIT = 20` (exportado de `personalizedSuggestions.ts`), usado tanto na combinação quanto no corte de exibição — um único ponto de ajuste.

**Atualização**: o índice de frecency é recarregado toda vez que a tela fica visível novamente (`useEffect` com dependência `[visible, user, catalog]`) — cobre registro confirmado, exclusão, reconciliação e troca de conta, sem exigir reiniciar o app nem um listener dedicado (a tela nunca fica aberta DURANTE uma mutação feita por outro lugar do app).

---

## 5. Estratégia de ranking personalizado

`rankFoodLogResults` (`rank.ts`) ganhou dois novos campos opcionais em `RankContext`: `frecencyScores` (mapa `foodId → score`, numérico real) e `commonPriorities` (mapa `foodId → prioridade editorial`, 1 = mais alta). Inseridos no comparador **estritamente depois** de `tier`/intenção-de-marca/`favoriteIds`/`recentIds` e **antes** de `sourceRank`/alfabético — nunca alteram QUAL tier um alimento pertence, apenas desempatam dentro dele.

```
frecencyDiff = score(b) - score(a)      // maior score vence, numérico real
if (frecencyDiff !== 0) return frecencyDiff
priorityDiff = priority(a) - priority(b) // menor número (prioridade mais alta) vence; ausente sempre perde
```

Nenhum peso percentual, nenhuma combinação artificial — critérios hierárquicos sequenciais, exatamente como pedido.

---

## 6. Critérios hierárquicos finais de ordenação

| Ordem real no código | Critério |
|---|---|
| 1 | Intenção de marca (`hasBrandIntent`/`queryMentionsBrand`) — comportamento JÁ EXISTENTE |
| 2 | Tier de relevância textual (0-9) |
| 3 | Favoritos (`favoriteIds`) |
| 4 | Recentes booleano (`recentIds`, legado, preservado) |
| 5 | **Frecency numérica (`frecencyScores`) — NOVO** |
| 6 | **Prioridade editorial (`commonPriorities`) — NOVO** |
| 7 | Prioridade de origem (TACO/TBCA antes de marca) |
| 8 | Alfabético pt-BR |

**Incompatibilidade investigada e documentada** (conforme pedido, quando um critério conflita com uma garantia existente): o enunciado desta etapa lista a ordem como "1. tier, 2. intenção de marca, ...". O código REAL já aprovado (Etapa 2) verifica intenção de marca **antes** do tier (não depois) — confirmado por teste já existente (`'keeps a specific brand query above otherwise generic source preference'`, `rank.test.ts`). Preservei essa ordem real (marca antes de tier) em vez de inverter para bater literalmente com a lista do enunciado, porque invertê-la mudaria comportamento já testado e aprovado sem necessidade — a garantia "preservar os tiers de relevância textual existentes" venceu a ordem textual do enunciado, conforme a própria instrução manda fazer nesse caso. `frecencyScores`/`commonPriorities` foram inseridos na posição 5/6 pedida, relativa a favoritos/origem/alfabético — essa parte da hierarquia bate exatamente com o enunciado.

---

## 7. Combinação e deduplicação de candidatos

Implementada em `src/nutrition/foodLog/personalizedSearchProvider.ts` (`createPersonalizedFoodLogSearchProvider`).

**Fontes combinadas** (só na 1ª página):
1. Resultado do provedor federado existente (Firestore + FatSecret, quando acionado) — **intocado**.
2. Catálogo estático (Etapa 4), filtrado pelo MESMO mecanismo que o Firestore usa (`buildFoodLogSearchPlan` + `matchesRefineWords`, aplicado em memória sobre os 40 itens) — nunca um algoritmo de busca novo.

**Deduplicação**: reaproveita `dedupeFoodLogSearchResults` (Etapa 2, inalterada) — funciona automaticamente porque os IDs do catálogo estático são os MESMOS IDs canônicos reais (`foodLogId`) gerados pelo mesmo pipeline que popula o Firestore (Etapa 4). A ordem do merge (`[...base.foods, ...localCandidates]`) garante que, em caso de duplicata, o dado REMOTO (mais atual) vence sobre o snapshot estático — testado explicitamente.

**Escopo documentado do histórico pessoal** (o que participa e o que não):
- **Participam plenamente** da ampliação de candidatos de busca textual: alimentos cujo `foodId` no índice de uso (Etapa 3) coincide com um dos 40 alimentos do catálogo estático — dados completos e confiáveis (nome, aliases, origem, `searchPrefixes`).
- **Não participam** da ampliação de candidatos: histórico de alimentos `food_log_catalog` que NÃO estão no catálogo estático. O índice da Etapa 3 armazena apenas `itemId`/`foodId`/`source`/`localDate`/`revision` — **nenhum nome, alias ou origem detalhada** — promovê-los a candidatos de busca completos exigiria inventar esses campos, o que o enunciado proíbe explicitamente. Esses alimentos **ainda contribuem** para o ranking (via `frecencyScores`) sempre que já estão presentes no pool combinado (o caso comum: um alimento que o usuário busca repetidamente tende a já estar no pool remoto/FatSecret) — a limitação é apenas sobre INJEÇÃO de um candidato totalmente novo sem dados confiáveis.
- **Alimentos personalizados e receitas** não são tocados por este mecanismo — eles já têm sua própria seção, sempre visível, com busca e prioridade de favoritos próprias (`matchesAllQueryWords`/`sortFavoritesFirst`, Etapa 2), nunca misturada ao pool ranqueado do Firestore/FatSecret. Isso evita exatamente a "equivalência artificial entre alimentos genéricos, de marca, receitas e produtos personalizados" que o enunciado proíbe.

---

## 8. Preservação do FatSecret (requisito crítico)

`createPersonalizedFoodLogSearchProvider` **chama o provedor federado existente sem modificá-lo**, e só processa o `{foods, nextCursor}` que ele JÁ decidiu devolver. A decisão de suficiência (`isLocalResultSufficient`) acontece inteiramente DENTRO do provedor federado inalterado, usando exclusivamente `local.foods` do provedor local original — nunca vê candidatos do catálogo estático nem os novos scores.

**Testes de regressão dedicados** (`personalizedSearchProvider.test.ts`, descrição `"preservação da busca federada/FatSecret (Etapa 5 §6, regressão crítica)"`), usando o provedor federado **real** (não um stub simplificado):
- Frecency artificialmente altíssima em um resultado local irrelevante **não suprime** a chamada ao FatSecret quando ela seria necessária.
- Candidatos locais/scores **não geram** uma chamada ao FatSecret que não ocorreria no comportamento original (contagem de chamadas idêntica com e sem personalização, mesmo cenário).

---

## 9. Paginação e cursores

- `nextCursor` retornado é **sempre** exatamente o cursor do provedor base — nunca derivado de candidatos locais (testado).
- Candidatos locais só são injetados quando `!cursor` (1ª página) — "carregar mais" nunca os reconsidera (testado).
- **Decisão documentada**: a lista combinada e reordenada **não é recortada de volta** ao `pageSize` original — um candidato remoto que já estava decidido a aparecer nunca é removido pela injeção local; a 1ª página pode ficar marginalmente maior que `pageSize` quando há candidatos locais relevantes. Esta é a solução mais simples que satisfaz "não descarte silenciosamente candidatos remotos... enquanto avança o cursor" (testado).

---

## 10. Integração com cache

**Nenhuma mudança no `FoodLogSearchCache`** (`searchCache.ts`) nem em `searchFoodLogCatalog` — ambos permanecem exatamente como na Etapa 2, armazenando candidatos BRUTOS (pré-ranking), consistente com a investigação da auditoria complementar. A personalização roda inteiramente FORA do cache, na nova camada externa — um hit de cache remoto continua funcionando normalmente, e a reordenação por frecency/prioridade acontece sempre, cache-hit ou miss, sem precisar invalidar nada quando o histórico muda (mesmo padrão que `favoriteIds`/`recentIds` já usavam).

`frecencyScoreById`/`commonFoodLogPriorityById` são mantidos em memória por-sessão/por-componente (React state/module scope), nunca persistidos num cache compartilhado entre contas — isolamento coberto em §14.

---

## 11. Validação dos alimentos selecionados

**Nenhuma mudança** em `selectFoodLogResult`/`selectSuggestion`/`ensureFoodLogEntryMaterialized` (Etapa 2/9) — reaproveitados tal como estão:
- Um alimento do catálogo estático injetado na busca segue o MESMO caminho de seleção de qualquer resultado normal (`selectFoodLogResult`) — sem tratamento especial.
- Um alimento sugerido no estado vazio (seja do histórico ou do catálogo estático) segue `selectSuggestion`, que já relê o documento atual do `foodLogCatalog` antes de registrar, e já marca como indisponível (sem sugerir de novo na mesma sessão) se `status !== 'active'` — este mecanismo, já existente, cobre automaticamente qualquer alimento comum que tenha sido ocultado/depreciado desde a geração do catálogo estático.
- Valores nutricionais do catálogo estático/histórico **nunca** são usados como fonte autoritativa de registro — a leitura fresca em `selectSuggestion`/`ensureFoodLogEntryMaterialized` permanece a única fonte, exatamente como antes.

---

## 12. Alterações na interface

**Nenhuma.** Nenhum componente visual, cor, tipografia, espaçamento, ou animação foi tocado. A única mudança perceptível é a ORDEM/CONTEÚDO dos resultados — a mudança explicitamente pedida. Nenhuma pontuação, contador ou badge de personalização foi adicionado à UI.

---

## 13. Fluxos contemplados

| Fluxo | Afetado? |
|---|---|
| Diário — "+ Adicionar alimento" (`NutritionShell`) | Sim — recebe sugestões personalizadas e ranking personalizado |
| Registro de refeição (`RegisterMealScreen`) | Sim — mesmo `FoodSearchScreen` compartilhado, mesmos props |
| Busca de ingredientes em receitas (`CreateRecipeScreen`) | Sim para o ranking de busca por texto (frecency interno à tela, independente de props do chamador) e para o complemento do catálogo estático no estado vazio; **não** recebe a seção "recentes" pessoal porque `CreateRecipeScreen` nunca passou `foodLogSuggestions` (decisão pré-existente, preservada — ingredientes de receita não são "o que comi recentemente") |
| Código de barras | Inalterado — a leitura de barcode não passa por `FoodSearchScreen`; o histórico da Etapa 3 continua sendo alimentado normalmente quando um item resolvido por barcode é registrado |
| Perfil Nutricional (`catalog='generation'`) | **Inalterado** — `personalizedSuggestions`/`frecencyScoreById` só são computados quando `catalog === 'logging'`; o branch `generation` de `runCatalogSearch` nunca referencia nenhum destes novos módulos |
| Geração de dietas / prescrição | Inalterado — nenhum arquivo tocado |
| Biblioteca pessoal (`NutritionLibraryScreen`) | Inalterado — usa seu próprio mecanismo de busca local, nunca `FoodSearchScreen` |

---

## 14. Isolamento por UID

- `getFoodUsageIndexSnapshot(user.uid)` (Etapa 3, inalterada) já garante isolamento por uid — a personalização apenas CONSOME essa garantia, não cria uma nova.
- O estado `usageFrecencyRanking` (React state do componente) é recarregado toda vez que `user`/`visible`/`catalog` mudam — uma troca de conta troca `user.uid`, disparando um novo `getFoodUsageIndexSnapshot` para o NOVO uid; o `cancelled` flag garante que uma resolução pendente da conta ANTERIOR nunca aplica estado após a troca (mesmo padrão "owner tag" já usado no resto do app, AGENTS.md §2).
- `commonFoodLogPriorityById` é um Map module-scope computado uma única vez a partir do catálogo estático — não contém nenhum dado por-usuário, seguro para ser compartilhado entre contas.
- Nenhum novo cache compartilhado entre contas foi criado.

---

## 15. Investigação e correção dos tombstones (Etapa 3, §12)

**Investigação confirmada**: escrevi 3 testes direcionados (`foodUsageIndexTombstoneEviction.test.ts`) reproduzindo o cenário exato do enunciado — um item é excluído (tombstone criado); mais exclusões que o limite de tombstones acontecem (expulsando-o por FIFO); um replay tardio da confirmação original chega depois.

**Resultado**: **confirmado como falha real** — o registro é ressuscitado quando o tombstone já foi expulso. Dentro do limite (sem expulsão), o replay tardio nunca ressuscita nada (comportamento correto preservado).

**Achado adicional, que reduz o impacto real**: um registro ressuscitado cuja `localDate` já esteja fora da janela de 90 dias **nunca contribui para o ranking** — `rankFoodsByFrecency` já exclui qualquer evento com `ageInDays > windowDays`, independentemente do estado do tombstone. A classe de risco real afeta apenas um registro excluído **recentemente** (dentro da janela) cujo tombstone foi expulso.

**Correção aplicada**: `FOOD_USAGE_MAX_TOMBSTONES` elevado de 1.000 para 5.000 (igualando `FOOD_USAGE_MAX_EVENTS`) — uma única constante, em `foodUsageIndex.ts`. Preserva: idempotência (inalterada), limites de armazenamento (ainda firmemente limitado, não ilimitado), ausência de consultas remotas novas, protocolo do backend intocado, reconciliação passiva intocada.

**Limitação residual documentada**: a correção reduz a probabilidade (~5x) mas **não elimina matematicamente** a janela de risco — nenhum limite finito de tombstones consegue. Para o risco se materializar, seriam necessárias 5.000 OUTRAS exclusões confirmadas entre a exclusão original e a chegada de uma resposta de rede atrasada daquela mesma confirmação — um volume impraticável para uma única pessoa num app de dieta dentro da janela de alguns segundos/minutos em que uma resposta HTTP real poderia estar "em trânsito". Probabilidade estimada: desprezível na prática, não zero matematicamente. Impacto, se ocorrer: um alimento recentemente excluído reaparece no índice local e pode levemente influenciar o ranking (nunca o diário real, que já foi corretamente apagado no backend).

---

## 16. Arquivos criados e modificados

| Arquivo | Tipo |
|---|---|
| `src/nutrition/foodLog/personalizedSearchProvider.ts` | **Criado** |
| `src/nutrition/foodLog/personalizedSuggestions.ts` | **Criado** |
| `src/nutrition/foodLog/rank.ts` | Modificado — novos campos em `RankContext` + comparador |
| `src/nutrition/foodLog/searchProvider.ts` | Modificado — novos campos em `FoodSearchProviderOptions` |
| `src/nutrition/foodLog/foodUsageIndex.ts` | Modificado — `FOOD_USAGE_MAX_TOMBSTONES` 1000→5000 (§15) |
| `src/screens/nutrition/FoodSearchScreen.tsx` | Modificado — provider personalizado, efeito de frecency, sugestões combinadas |
| `src/screens/nutrition/NutritionShell.tsx` | Modificado — `buildFoodLogSuggestions` maxIds 12→60 |
| `src/nutrition/foodLog/__tests__/personalizedSearchProvider.ts` (testes) | **Criado** |
| `src/nutrition/foodLog/__tests__/personalizedSuggestions.test.ts` | **Criado** |
| `src/nutrition/foodLog/__tests__/rankPersonalization.test.ts` | **Criado** |
| `src/nutrition/foodLog/__tests__/foodUsageIndexTombstoneEviction.test.ts` | **Criado** |
| `src/nutrition/foodLog/__tests__/personalizedSearchProvider.benchmark.test.ts` | **Criado** |

**Nenhum arquivo de `foodLogCatalog.ts`, `federatedSearchProvider.ts`, `fatsecretProvider.ts`, `catalog/rank.ts` (generation), ou `nutritionFoods.ts` foi tocado.** `app.json` permanece intocado.

---

## 17. Resultados dos testes

```
npx tsc --noEmit    → limpo, 0 erros
npx vitest run      → 716 arquivos de teste passaram, 29 pulados (emulador opcional)
                       9.888 testes passaram, 413 pulados, 0 falharam
```

**41 testes novos** desta etapa:
- `rankPersonalization.test.ts` (11): todos os 4 exemplos do enunciado §4 comprovados contra o código real, frecency como critério numérico real, preservação de tiers/marca/favoritos, desempate determinístico sem arredondamento.
- `personalizedSuggestions.test.ts` (10): usuário novo = catálogo estático puro, histórico prioriza sobre comum, resolução via catálogo quando coincide, não-invenção de metadados ausentes, sem duplicatas, limite configurável, determinismo.
- `personalizedSearchProvider.test.ts` (11): injeção de candidato ausente do pool remoto, não-injeção de candidato irrelevante, preservação do dado mais atual em duplicata, cursor preservado, nenhuma injeção em "carregar mais", **3 testes de regressão crítica do FatSecret usando o provedor federado real**.
- `foodUsageIndexTombstoneEviction.test.ts` (3): vulnerabilidade confirmada, neutralização pela janela de 90 dias confirmada, comportamento correto dentro do limite confirmado.
- `personalizedSearchProvider.benchmark.test.ts` (6): ver §18.

Toda a suíte das Etapas 1-4 foi reexecutada e permanece verde, incluindo `rank.test.ts` (18 testes originais, intactos), `federatedSearchProvider.test.ts`, `foodUsageIndex.test.ts`, `commonFoodLogCatalog.test.ts`.

---

## 18. Resultados dos benchmarks

Execução local (Node/Vitest, AsyncStorage mockado — **não é garantia de desempenho em dispositivo físico**):

| Medição | 100 registros | 1.000 registros | 5.000 registros |
|---|---|---|---|
| Agregação do histórico (`getFoodUsageIndexSnapshot` + `rankFoodsByFrecency`) | 0,80 ms | 1,11 ms | 5,72 ms |
| Ranking final sobre o pool combinado (40 candidatos) | 0,57 ms | 0,58 ms | 0,76 ms |

**Achado central**: o custo do RANKING em si (`rankFoodLogResults`) nunca escala com o tamanho do histórico — só com o tamanho do pool de candidatos (sempre ≤ ~44, Firestore + catálogo estático), confirmando que a agregação do histórico (O(n) sobre os eventos) e a aplicação do ranking (O(pool)) são custos completamente independentes, como esperado pelo desenho (Map de score por `foodId`, O(1) por consulta no comparador).

- Combinação completa de candidatos (remoto + estático, via o provider ponta-a-ponta): 0,65 ms.
- Acesso às sugestões iniciais (Zero-Query), independente do tamanho do histórico simulado (0/100/1.000/5.000): sempre < 0,1 ms — função pura sobre dados já em memória.
- Ranking original (sem personalização, 40 candidatos): ~5,6 ms na primeira chamada (efeito de aquecimento do interpretador, não representativo de chamadas subsequentes — chamadas repetidas no mesmo processo ficam na mesma ordem de grandeza que o ranking personalizado).

**Quantificação de leituras adicionais**: zero, em todos os cenários acima — nenhum teste de benchmark faz qualquer chamada de rede; o único I/O é o AsyncStorage mockado (já contabilizado/documentado como custo da Etapa 3, não novo aqui).

---

## 19. Impacto nas operações do Firebase

**Zero novas operações remotas** introduzidas por esta etapa, confirmado por:
- Inspeção de código: `personalizedSearchProvider.ts`/`personalizedSuggestions.ts` não importam `firebase`/`firestore` em nenhuma forma.
- Os testes de regressão do FatSecret (§8) provam explicitamente que a CONTAGEM de chamadas externas é idêntica com e sem personalização.
- O catálogo estático (Etapa 4) e o índice de uso (Etapa 3) já eram 100% locais — esta etapa só os CONSOME, nunca adiciona uma nova leitura a eles.
- O único ponto onde uma leitura JÁ EXISTIA e continua existindo (inalterada) é a revalidação de disponibilidade no momento da seleção (`selectSuggestion`/`ensureFoodLogEntryMaterialized`) — não nova, não ampliada.

---

## 20. Limitações remanescentes

1. **Histórico `food_log_catalog` fora do catálogo estático não pode ser injetado como candidato novo de busca textual** — só contribui via pontuação quando já presente no pool (ver §7). Decisão deliberada para não inventar metadados.
2. **Tombstone residual (§15)** — risco reduzido, não eliminado matematicamente; probabilidade desprezível na prática.
3. **A cobertura de metadata de sugestões (`foodLogSuggestions`, maxIds=60) ainda é limitada à janela semanal já assinada** — um alimento frecente mas não registrado nessa semana, e que não é um dos 40 comuns, não aparece na lista Zero-Query (mesma limitação já documentada na Etapa 3/complementar, não alargada nem reduzida aqui).
4. **`CreateRecipeScreen` não exibe a seção "recentes" pessoal** — decisão pré-existente preservada (ingredientes de receita ≠ "comi recentemente"), não uma lacuna desta etapa.
5. Nenhum teste de renderização real do componente `FoodSearchScreen` foi executado — a suíte deste projeto roda em ambiente Node puro (`vitest.config.mts`: `environment: 'node'`, sem DOM/React Native renderer), consistente com a convenção já estabelecida do projeto (lógica de domínio extraída e testada separadamente; a integração visual não foi validada em um simulador/dispositivo real nesta etapa — recomendado antes de publicar).

---

## 21. Riscos de regressão

- **Risco mitigado por teste**: qualquer alteração futura que mexa em `rank.ts`/`personalizedSearchProvider.ts` e acidentalmente mova a checagem de frecency para ANTES do tier seria pega imediatamente pelos testes de `rankPersonalization.test.ts` e pelos 18 testes originais de `rank.test.ts` (ambos rodando na mesma suíte).
- **Risco mitigado por teste**: qualquer mudança que fizesse a personalização interferir na decisão do FatSecret seria pega pelos 3 testes de regressão crítica em `personalizedSearchProvider.test.ts`, que usam o provedor federado REAL (não um stub simplificado).
- **Risco não coberto por teste automatizado**: comportamento visual real em dispositivo (ver §20.5).

---

## 22. Decisões técnicas tomadas durante a implementação

1. **Camada de personalização como wrapper externo, não modificação do provedor federado** — a decisão arquitetural central desta etapa, necessária para satisfazer §6 sem ambiguidade.
2. **Injeção de candidatos limitada ao catálogo estático** — por não haver metadados suficientes no índice da Etapa 3 para promover histórico arbitrário com segurança (ver §7).
3. **Frecency recarregada no `visible`, não via listener/evento** — mais simples, zero mudança na Etapa 3, suficiente porque a tela nunca fica aberta durante uma mutação feita em outro lugar.
4. **Não recortar a página de volta a `pageSize` após a injeção** — evita descartar silenciosamente um candidato remoto já decidido (ver §9).
5. **`buildFoodLogSuggestions` com `maxIds` elevado para 60** — amplia a cobertura de metadados do histórico pessoal sem nenhum custo adicional (mesmos dados já assinados).
6. **Tombstones elevados para 5.000** — correção mínima, documentada, para a vulnerabilidade confirmada em §15.
7. **Ordem real "marca antes de tier" preservada** em vez de seguir literalmente a ordem do enunciado — ver §6.

---

## 23. Critérios de aceitação — status

| # | Critério | Status |
|---|---|---|
| 1 | Usuário novo recebe alimentos comuns antes de digitar | ✅ Atendido, testado |
| 2 | Usuário com histórico recebe sugestões personalizadas | ✅ Atendido, testado |
| 3 | Ordenação reflete frequência/recência reais do índice local | ✅ Atendido, testado (frecency numérica real) |
| 4 | Alimentos comuns recebem prioridade complementar | ✅ Atendido, testado |
| 5 | Relevância textual continua sendo o critério principal | ✅ Atendido, testado (regressão completa de `rank.test.ts`) |
| 6 | Alimentos históricos relevantes podem aparecer fora do pool remoto, quando há metadados locais suficientes | ✅ Atendido para o catálogo estático; documentado como limitação para histórico sem metadados (§7/§20.1) |
| 7 | Ausência de duplicidades indevidas | ✅ Atendido, testado |
| 8 | Busca federada continua funcionando corretamente | ✅ Atendido, testado com o provedor real |
| 9 | Paginação permanece íntegra | ✅ Atendido, testado |
| 10 | Registro alimentar preserva dados nutricionais autoritativos | ✅ Atendido — nenhuma validação de seleção foi alterada |
| 11 | Personalização não introduz novas operações remotas recorrentes | ✅ Atendido, confirmado por inspeção e testes |
| 12 | Design atual preservado | ✅ Atendido — nenhuma mudança visual |
| 13 | Personalização isolada por conta | ✅ Atendido |
| 14 | Perfil Nutricional inalterado | ✅ Atendido — nenhum arquivo do catálogo `generation` tocado |
| 15 | Todos os testes relevantes e typecheck aprovados | ✅ 9.888 testes, 0 falhas, typecheck limpo |

**Todos os 15 critérios de aceitação foram atendidos.** O único ponto com cobertura parcial (critério 6, para histórico sem metadados) está explicitamente documentado como limitação deliberada, não uma falha.

---

## 24. Confirmação de prontidão para a Etapa 6

A integração está funcionalmente completa, testada e documentada. **Não validada em simulador/dispositivo real** (ver §20.5) — recomendo uma passada manual (abrir a busca de alimentos, confirmar visualmente a ordem das sugestões e a ausência de qualquer regressão visual) antes de considerar esta etapa definitivamente pronta para produção, já que a suíte de testes deste projeto roda inteiramente em Node, sem renderer.

**Não avancei para nenhuma etapa seguinte — aguardando sua validação.**
