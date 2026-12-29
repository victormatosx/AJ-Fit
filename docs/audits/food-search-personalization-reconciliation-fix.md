# Correção crítica — Reconciliação passiva removendo registros válidos do índice de personalização alimentar

- **Data:** 2026-12-29
- **Tipo:** Investigação + correção direcionada, com evidências reais de runtime (logs de dispositivo). Escopo estritamente delimitado pelo incidente relatado — nenhuma auditoria genérica repetida.

---

## 1. Resumo executivo

A causa raiz foi confirmada: uma reconciliação passiva (`reconcileFoodUsageForCompleteDay`), disparada por um snapshot do Firestore que é **autoritativo** (`fromCache: false`, `hasPendingWrites: false`) mas **causalmente obsoleto** em relação a uma mutação que este mesmo dispositivo acabara de confirmar, remove o evento recém-criado do índice local e cria um tombstone — sem distinguir "o Firestore confirma que este snapshot não está em cache/pendente" de "este snapshot reflete um estado posterior à minha própria escrita". Esse tombstone, por não ter proveniência diferenciada (correção da Etapa 7), bloqueava permanentemente qualquer reconciliação futura que tentasse restaurar o item — mesmo quando essa reconciliação posterior já mostrava o item corretamente presente.

A correção implementada tem duas partes, exatamente como exigido:

1. **Prevenção**: um item cuja confirmação foi recebida por ESTE dispositivo recentemente fica protegido contra remoção por até `PENDING_CONFIRMATION_GRACE_STRIKES` (3) reconciliações consecutivas que não o contenham — um limite por CONTAGEM, não por tempo, conforme exigido.
2. **Recuperação**: tombstones criados por reconciliação (evidência ambígua — "ausência", não "exclusão confirmada") agora carregam uma proveniência (`reconciliation_absence`) que os torna **restauráveis** pela próxima reconciliação autoritativa que reafirme o item — tanto para o bug daqui para frente quanto para o histórico de contas **já afetadas**, sem exigir nenhuma ação do usuário.

Tombstones criados por uma exclusão explicitamente confirmada (`recordFoodUsageRemoved`, `source: 'confirmed_removal'`) permanecem **absolutos**, exatamente como antes — nenhuma proteção contra replay/exclusão legítima foi enfraquecida.

---

## 2. Sequência exata da falha observada em runtime

Reproduzida byte a byte em teste automatizado (`foodUsageIndexReconciliationRace.test.ts`) usando o identificador real dos logs (`flc_taco_7_5123888b67dc9871`):

1. `recordFoodUsageMetadata` — metadados capturados na seleção (correto).
2. `recordFoodUsageConfirmed` — evento confirmado, `events: 1` (correto).
3. `FoodSearchScreen refreshed from index` — `score: 1`, aveia no topo (correto).
4. `personalizedSuggestions recomputed` — aveia na primeira posição (correto).
5. **`reconcileFoodUsageForCompleteDay` chamada DUAS VEZES com `itemCount: 0`** — ambas removem o evento e, na primeira, criam um tombstone.
6. `FoodSearchScreen refreshed from index` — `rankingSize: 0` — a personalização desaparece.
7. `reconcileFoodUsageForCompleteDay` chamada repetidamente, agora com `itemCount: 1` (o item correto) — mas o evento nunca é recuperado, porque o tombstone do passo 5 bloqueia incondicionalmente qualquer `upsertEvent` para esse `itemId`.

---

## 3. Causa raiz identificada no código

### 3.1 — A falha de origem

`src/services/nutritionDiary.ts`'s `snapshotIsAuthoritative` (introduzida na Etapa 7):

```ts
function snapshotIsAuthoritative(snap) {
  return !snap.metadata.fromCache && !snap.metadata.hasPendingWrites;
}
```

Esta função prova corretamente que um snapshot **não é um eco local otimista nem uma leitura de cache** — mas, como o próprio pedido desta etapa aponta (§8), isso **não prova** que o snapshot é causalmente posterior a uma mutação que este dispositivo acabou de confirmar. Um snapshot pode ser genuinamente "confirmado pelo servidor" e ainda assim representar um instante **anterior** à escrita recém-concluída, se a entrega desse snapshot específico (via `onSnapshot`) estiver atrasada em relação à resolução da própria transação de escrita (round-trip de rede independente, sem nenhuma garantia de ordenação relativa no protocolo do Firestore entre "a escrita retornou" e "este listener específico recebeu o eco dessa escrita").

### 3.2 — Origem das reconciliações vazias (§4 do round brief)

**Mecanismo mais provável, com evidência de código (não comprovado por log de rede, mas estruturalmente consistente com o observado):** `subscribeToDiaryDay` (`src/services/nutritionDiary.ts:179-310`) mantém **dois listeners independentes do Firestore** (documento do dia + coleção de refeições), cada um registrado com `{ includeMetadataChanges: true }` — mudança feita na própria Etapa 7, necessária para capturar a transição cache→servidor. Isso significa que CADA listener pode entregar múltiplos snapshots para o MESMO conteúdo lógico: um `fromCache: true` (quase instantâneo) seguido de um `fromCache: false` (após round-trip real ao servidor). Como os dois listeners (dia + refeições) evoluem de forma independente, é possível que a transição cache→servidor de UM deles aconteça enquanto o OUTRO ainda não recebeu o eco da escrita recém-confirmada — produzindo uma combinação `dayAuthoritative && mealsAuthoritative === true` com conteúdo **ainda não atualizado**. Isso explica exatamente a métrica "duas chamadas com `itemCount: 0`": duas transições cache→servidor, cada uma gerando uma reemissão de `emit()` nesse estado.

A `RegisterMealScreen` do app usa a assinatura `subscribeToDiaryDay(uid, todayKey, ...)` (`src/screens/nutrition/NutritionShell.tsx:480`) — ativa continuamente desde que o usuário entra na aba Nutrição, exatamente o cenário onde esse tipo de corrida tem mais chance de se manifestar (o listener já está "aquecendo" quando a confirmação chega).

**Não foi possível comprovar com 100% de certeza qual dos dois listeners (dia ou refeições) produziu especificamente cada uma das duas chamadas vazias** sem instrumentação adicional em um dispositivo real — isso é declarado explicitamente como não comprovado (§12).

### 3.3 — Por que os tombstones bloqueavam a recuperação

`upsertEvent` (pré-correção): `if (index.tombstones.some((t) => t.itemId === incoming.itemId)) return index;` — qualquer tombstone, **sem distinção de origem**, bloqueava incondicionalmente qualquer tentativa de reconstituir o evento, mesmo vinda de uma reconciliação **autoritativa e correta**. Esse é o segundo defeito: mesmo que a primeira remoção fosse aceitável como erro transitório, a ARQUITETURA não tinha como se autocorrigir.

---

## 4. Estratégia de proteção causal (§9)

Implementada em `src/nutrition/foodLog/foodUsageIndex.ts`, inteiramente local, sem nenhuma leitura remota nova:

- **`pendingConfirmationStrikesByUid`** — mapa efêmero (não persistido) por uid: quando `recordFoodUsageConfirmed` confirma um item, ele ganha `PENDING_CONFIRMATION_GRACE_STRIKES` (3) "tentativas de graça".
- Dentro de `reconcileFoodUsageForCompleteDay`, antes de remover um item ausente do escopo: se ele ainda tem tentativas de graça, a remoção é **pulada** (consumindo uma tentativa) — o item nem é removido, nem ganha tombstone algum.
- Uma reconciliação autoritativa que **reafirma** o item (presente no escopo) limpa a proteção imediatamente — corroboração total, sem mais necessidade de graça.
- Depois de esgotadas as tentativas, a remoção prossegue normalmente — mas com a proveniência fraca (`reconciliation_absence`), habilitando a recuperação (§5).

Isto satisfaz todos os requisitos explícitos do §9:
- Um registro confirmado não é removido por um carregamento causalmente anterior (protegido pelas tentativas de graça).
- Reconciliações fora de ordem não revertem o estado mais recente (mesma proteção, testada em `causal-13-14`).
- Uma exclusão confirmada continua removendo imediatamente (`recordFoodUsageRemoved` nunca passa pelas tentativas de graça).
- Uma exclusão autoritativa legítima continua sendo reconciliável (testada em `recovery-27-28`).
- A solução funciona independentemente de a tela permanecer aberta (vive inteiramente em `foodUsageIndex.ts`, não em nenhum componente React).
- A idempotência é preservada (nenhuma duplicação possível — `upsertEvent` continua chaveado por `itemId`).

**Não foi usada nenhuma janela de tempo arbitrária.** O limite é por NÚMERO de reconciliações consecutivas sem corroboração — escolhido para exceder com folga as duas chamadas vazias observadas no incidente real.

---

## 5. Nova política de tombstones (§10)

Novo campo `source: 'confirmed_removal' | 'reconciliation_absence'` em `FoodUsageTombstoneRecord`:

| Origem | Criado por | Força da evidência | Pode ser sobrescrito? |
|---|---|---|---|
| `confirmed_removal` | `recordFoodUsageRemoved` (exclusão confirmada pelo backend) | Forte, inequívoca | **Nunca** — nem por reconciliação, nem por replay |
| `reconciliation_absence` | `reconcileFoodUsageForCompleteDay` (ausência inferida, após esgotar as tentativas de graça) | Fraca, ambígua | **Sim** — apenas por uma reconciliação autoritativa posterior que reafirme o item (`upsertEvent`'s `allowOverrideReconciliationTombstone`, usado SOMENTE por `reconcileFoodUsageForCompleteDay`, nunca por `recordFoodUsageConfirmed`) |

Proteções preservadas integralmente (nenhuma regressão):
- Replay antigo de um ADD nunca ressuscita nada — `recordFoodUsageConfirmed` nunca usa a opção de sobrescrita, bloqueado por QUALQUER tombstone, de qualquer proveniência (idêntico ao comportamento anterior).
- Registros realmente excluídos permanecem excluídos — `confirmed_removal` nunca é sobrescrito.
- Snapshot obsoleto mostrando um item excluído presente nunca o resgata (`recovery-27-28`).

Eviction (`addTombstone`) foi estendida de 2 para 3 bandas de prioridade: fora-da-janela (sempre a primeira a ser sacrificada, como antes) → `reconciliation_absence` dentro da janela → `confirmed_removal` dentro da janela (a mais protegida). O limite de 5.000 tombstones permanece inalterado.

---

## 6. Estratégia de recuperação dos históricos afetados (§11)

**Sem exigir nenhuma ação do usuário** (sem excluir conta, reinstalar, limpar dados ou registrar tudo de novo):

1. Migração `upgradeV2ToV3`: todo tombstone de uma conta já afetada (schemaVersion 2, sem o campo `source`) é reclassificado como `reconciliation_absence` — a escolha **conservadora habilitadora de recuperação**: como o schema anterior nunca registrou proveniência, não há como provar se cada tombstone antigo era uma exclusão legítima ou um efeito deste bug; classificá-los todos como "fracos" os torna recuperáveis pela via normal (§5), ao custo do mesmo risco residual já aceito desde a Etapa 7 (um tombstone genuinamente legítimo, em tese, também passa a ser restaurável por um snapshot obsoleto futuro — risco já documentado, não uma regressão nova).
2. A recuperação em si acontece **automaticamente**, pela mesma via que corrigiu o bug daqui para frente: assim que o dia afetado for reconciliado de novo com o item presente (reabrir o diário daquele dia, navegar pela semana, etc.) — exatamente o requisito "reaproveitar carregamentos normais do diário... recuperação progressiva quando os respectivos dias forem carregados naturalmente".
3. **Nenhuma varredura dos 90 dias foi adicionada** — dias nunca revisitados continuam com o tombstone até serem naturalmente reconciliados (comprovado pelo teste `recovery-30`, "recuperação progressiva").
4. Metadados históricos (dicionário F-04) nunca são tocados pela migração — preservados integralmente (teste `metadata-preserved`).

---

## 7. Motivo pelo qual os testes anteriores não detectaram o problema (§14)

- **Nenhum teste anterior exercitava uma reconciliação vazia chegando DEPOIS de uma confirmação, na mesma sessão, para o MESMO itemId.** Os testes de reconciliação da Etapa 3/7 (`foodUsageIndex.test.ts`) sempre testam reconciliação e confirmação em ORDENS que já correspondiam ao caso feliz (confirmar, depois reconciliar com o item presente, ou reconciliar vazio ANTES de qualquer confirmação).
- Os testes de segurança da reconciliação passiva (Etapa 7, "`snapshotIsAuthoritative`") validavam corretamente que um snapshot de CACHE ou com ESCRITAS PENDENTES é ignorado — mas nunca testavam um snapshot que É autoritativo (`fromCache:false`, `hasPendingWrites:false`) e, mesmo assim, causalmente obsoleto. Essa distinção (completude/autoridade vs. atualidade causal) é exatamente a lacuna conceitual apontada no pedido desta etapa — nenhum teste anterior a modelava, porque a arquitetura em si não tinha um conceito para isso até agora.
- A falha ocorreu em uma conta **completamente nova** — nenhum teste de integração anterior simulava precisamente "primeira confirmação de todas para este uid, seguida imediatamente por uma reconciliação vazia" (os testes de integração da Etapa 7 sempre aguardavam o índice estabilizar via `vi.waitFor` antes de prosseguir para o próximo passo, nunca intercalando uma reconciliação adversa no meio).
- O mecanismo reativo (Etapa 8) **tornou o sintoma visível mais rápido e de forma mais consistente** (a UI agora reflete QUALQUER mudança do índice quase instantaneamente) — mas não criou o bug; ele sempre existiu desde a Etapa 7 introduziu a reconciliação com gating de autoridade. Antes da Etapa 8, o sintoma dependia de a tela ser fechada/reaberta no momento certo para ser percebido, tornando-o muito mais difícil de notar.

---

## 8. Teste de regressão reproduzindo o incidente real

`src/nutrition/foodLog/__tests__/foodUsageIndexReconciliationRace.test.ts` — usa exclusivamente os módulos reais (`foodUsageIndex.ts`), mocka apenas o AsyncStorage, reproduz a sequência EXATA dos logs (metadados → confirmação → DUAS reconciliações vazias → reconciliação correta repetida), com o identificador real do incidente.

### 8.1 — Evidência: falha ANTES da correção

```
 ❯ ANTES/DEPOIS: registro confirmado -> duas reconciliações vazias obsoletas -> ...
AssertionError: expected [] to deeply equal [ 'item-aveia' ]
- Expected: [ "item-aveia" ]
+ Received: []
```

### 8.2 — Evidência: aprovação DEPOIS da correção

```
✓ src/nutrition/foodLog/__tests__/foodUsageIndexReconciliationRace.test.ts (1 test) 4ms
Test Files  1 passed (1)
     Tests  1 passed (1)
```

---

## 9. Arquivos criados e modificados

### Modificados
- `src/nutrition/foodLog/foodUsageIndex.ts` — schema v3 (tombstone com proveniência), proteção por tentativas de graça, eviction de 3 bandas, instrumentação de diagnóstico estendida.
- `src/services/nutritionDiary.ts` — origem (`origin`) propagada a cada chamada de `reconcileFoodUsageForCompleteDay`, log `reconciliation_skipped_stale_snapshot` nos pontos de gating.
- `src/services/__tests__/nutritionDiaryFoodUsageIndexWiring.test.ts` — assinaturas de `toHaveBeenCalledWith` atualizadas para incluir o novo argumento `origin` (nenhuma cobertura removida).
- `src/nutrition/foodLog/__tests__/foodUsageIndexTombstoneEviction.test.ts` — o teste "BACKSTOP DE RECONCILIAÇÃO AUTORITATIVA" atualizado para refletir que a correção agora exige até `PENDING_CONFIRMATION_GRACE_STRIKES` reconciliações (troca deliberada, documentada no próprio teste).
- `src/services/__tests__/nutritionDiaryFoodUsageIndexIntegration.test.ts` — expectativa de `schemaVersion` atualizada de 2 para 3 no teste de migração.

### Criados
- `src/nutrition/foodLog/__tests__/foodUsageIndexReconciliationRace.test.ts` — reprodução exata do incidente.
- `src/nutrition/foodLog/__tests__/foodUsageIndexReconciliationProtection.test.ts` — Grupos B/C/D do round brief (12 testes).
- `docs/audits/food-search-personalization-reconciliation-fix.md` — este relatório.

### Preservados integralmente (confirmado por `git status`)
Todas as correções recentes de autenticação (Google Auth, `singleFlight.ts`, `identityOperationCoordinator.ts`, `authAttemptEpoch.ts`, etc.), `app.json`, o catálogo estático, a fórmula de frecency, o mecanismo reativo (Etapa 8), e todos os relatórios anteriores.

---

## 10. Impacto nas operações remotas

**Zero novas operações remotas.** A correção inteira é local: um mapa em memória (`pendingConfirmationStrikesByUid`), um campo adicional (`source`) nos registros já persistidos localmente, e uma migração lazy que só roda na próxima leitura natural do AsyncStorage (sem nenhuma nova leitura/escrita do Firestore). Nenhum listener novo, nenhum polling, nenhuma varredura de histórico.

## 11. Impacto no armazenamento

- Tombstones ganham um campo (`source`, string curta) — acréscimo desprezível (~35 bytes por tombstone, ~175KB no limite de 5.000).
- Limites preservados: 5.000 eventos, 5.000 tombstones, 500 registros de metadados, janela de 90 dias, meia-vida de 14 dias — nenhum alterado.
- Novo mapa efêmero (`pendingConfirmationStrikesByUid`) nunca persiste — vive só enquanto o processo roda, tamanho limitado ao número de itens recentemente confirmados (tipicamente baixíssimo).

## 12. Resultados dos testes

```
npx tsc --noEmit                                              → limpo, 0 erros
npx tsx scripts/nutrition/buildCommonFoodLogCatalog.ts --check → "up to date (40 foods, 39.512 bytes)"
npx vitest run (suíte completa)                               → 9.970 testes aprovados, 0 falhas, 413 pulados
```

- Referência anterior: 9.957 testes aprovados.
- Novos: 14 (1 reprodução do incidente + 12 testes de proteção/causalidade/recuperação + 1 ajuste do backstop pré-existente que passou a precisar de mais chamadas, contabilizado dentro do mesmo arquivo).
- Nenhum teste existente foi removido, desabilitado ou enfraquecido — dois testes pré-existentes tiveram suas EXPECTATIVAS atualizadas para refletir mudanças de schema (v2→v3) e de política (backstop agora leva até N reconciliações) deliberadas e documentadas nesta própria etapa, nunca para mascarar uma falha.
- Falha intermitente conhecida e não relacionada (`google.native.test.ts`, já documentada em etapas anteriores como flakiness de execução paralela) — passa 100% em execução isolada, confirmado novamente nesta etapa.

## 13. Limitações restantes

1. **A origem EXATA (qual dos dois listeners do Firestore) de cada uma das duas reconciliações vazias não foi comprovada por log de rede real** — a explicação em §3.2 é a mais provável, suportada por leitura de código, mas não confirmada por instrumentação em dispositivo real. Isso não compromete a correção (que é robusta independentemente do mecanismo exato), mas é declarado honestamente.
2. **O limite de 3 tentativas de graça é um valor escolhido com folga sobre o observado (2), não uma prova matemática de suficiência.** Uma sequência pathológica de mais de 3 reconciliações vazias consecutivas para o MESMO item, antes de qualquer reconciliação correta, ainda resultaria em remoção real — mitigada pela recuperação automática (§6), nunca permanente.
3. **Contas já afetadas só se recuperam quando o dia/período afetado for naturalmente reconciliado de novo** — não há garantia de que isso aconteça imediatamente após a atualização do app; dias muito antigos, nunca mais revisitados, permanecem com o tombstone (documentado, não escondido).
4. **A validação prática em dispositivo real ainda não foi feita por você** — ver instruções abaixo.

## 14. Instruções de validação prática

1. Reinstale/recarregue o app com um reload completo (não apenas Fast Refresh).
2. Repita exatamente o cenário relatado: conta nova → aba Nutrição → "Registrar refeição" → selecionar uma aveia já recomendada → registrar 30g → observar as recomendações novamente.
3. **Esperado agora**: a aveia permanece (ou volta a aparecer, no pior caso, dentro de 1-2 reconciliações) no topo das recomendações, sem regredir permanentemente para a ordem editorial.
4. Repita fechando e reabrindo o app completamente (cold start real, não apenas minimizar) — o histórico deve persistir.
5. Se você tiver uma conta de teste já afetada por essa falha (histórico zerado anteriormente), basta reabrir o diário do dia em que o alimento foi registrado — a recuperação deve acontecer automaticamente, sem nenhuma ação adicional.
6. Caso algo ainda não se comporte como esperado, colete os logs `[food-usage-index]` a partir do momento do registro — eles agora incluem `reconciliation_skipped_stale_snapshot`, `reconciliation_protected_confirmed_item`, `reconciliation_applied_authoritative_removal`, `reconciliation_restored_valid_item` e `reconciliation_decision_summary`, que mostram exatamente qual decisão foi tomada e por quê.

## 15. Parecer

**Pronta para validação prática.** Não declaro o problema definitivamente resolvido em produção até sua confirmação manual no dispositivo real, conforme exigido. Aguardando sua validação antes de qualquer commit, push ou integração à main.
