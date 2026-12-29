# Auditoria de falha em runtime — personalização da busca de alimentos não se reflete no app real

- **Data:** 2026-12-25
- **Tipo:** Investigação exclusiva (nenhuma correção implementada). Nenhum código-fonte, teste ou catálogo foi alterado. Único artefato criado: este relatório.
- **Gatilho:** usuário reproduziu, em dispositivo/app real, 4 cenários (A-D) em que a personalização da busca de alimentos (Etapas 3-7) aparenta não ter efeito algum, apesar de 9.915 testes automatizados aprovados.

---

## 1. Causa raiz confirmada

**Confirmada, com evidência direta de código — não é uma hipótese.**

O efeito React responsável por recarregar o histórico de frecency e o dicionário de metadados históricos (`FoodSearchScreen.tsx`, Etapa 5/7) só é reexecutado quando a prop `visible` do componente **transiciona de `false` para `true`**. Esse desenho presume que a tela de busca é **fechada e reaberta** entre uma seleção/registro e a próxima consulta — premissa explicitada no próprio comentário do código (§3 abaixo) e que é verdadeira para UM dos dois pontos de entrada do app (o "+" por refeição do Diário), mas **falsa** para o outro, mais usado para registrar uma refeição do início ao fim: a tela dedicada `RegisterMealScreen`.

Em `RegisterMealScreen.tsx`, o `<FoodSearchScreen>` embutido (`presentation="inline"`) recebe a prop `visible` **diretamente igual à prop `visible` da própria `RegisterMealScreen`** — ou seja, o valor fica fixo em `true` durante toda a sessão em que o usuário mantém a tela de registro aberta: abrir a tela → buscar "aveia" → selecionar → confirmar quantidade → (tela permanece aberta) → buscar de novo / olhar as sugestões de novo. Nenhuma dessas ações internas gera uma transição `false→true` de `visible`, então o efeito que recarrega `usageFrecencyRanking`/`historicalMetadataById` **nunca reexecuta durante essa sessão** — ele rodou exatamente uma vez, no instante em que a tela abriu, quando o alimento recém-registrado ainda não existia no índice.

Isso explica integralmente os Cenários A, B e D relatados (ver §5). O Cenário C (reinício completo do app) tem uma explicação mais provável porém não 100% confirmada sem acesso ao dispositivo — ver §5.3 e §10.

---

## 2. Evidências concretas no código

### 2.1 — O ponto de entrada QUEBRADO: `RegisterMealScreen.tsx`

```tsx
// src/screens/nutrition/RegisterMealScreen.tsx:329-331
<FoodSearchScreen
  visible={visible}
  presentation="inline"
  ...
```

`visible` aqui é a MESMA prop de nível superior da própria `RegisterMealScreen` (`src/screens/nutrition/RegisterMealScreen.tsx:64-68`, `export function RegisterMealScreen({ visible, ... })`), controlada pelo `Modal` raiz da tela (linha 267: `<Modal visible={visible} ...>`). Enquanto o usuário mantiver essa tela aberta, `visible` permanece `true` ininterruptamente — a busca embutida nunca "fecha" de verdade entre uma seleção e a próxima, mesmo que o usuário registre vários alimentos em sequência ou role a tela para olhar as sugestões de novo.

### 2.2 — O efeito que depende dessa transição: `FoodSearchScreen.tsx`

```tsx
// src/screens/nutrition/FoodSearchScreen.tsx:306-328
/**
 * Etapa 5 — loads the local usage-frecency ranking (Etapa 3's
 * `foodUsageIndex.ts`, AsyncStorage) on open/account change. ...
 * Re-runs every time the screen becomes visible again, so
 * a confirmed registration/deletion/reconciliation that happened while
 * the screen was closed is reflected the next time it opens — no live
 * subscription needed for that (the screen is never open WHILE those
 * mutations are being made from somewhere else). ...
 */
useEffect(() => {
  if (!visible || !user || catalog !== 'logging') { setUsageFrecencyRanking([]); setHistoricalMetadataById(new Map()); return; }
  let cancelled = false;
  getFoodUsageIndexSnapshot(user.uid)
    .then((index) => {
      if (cancelled) return;
      setUsageFrecencyRanking(rankFoodsByFrecency(index, { now: new Date() }));
      setHistoricalMetadataById(new Map(Object.entries(index?.metadataByFoodId ?? {})));
    })
    .catch(() => { if (!cancelled) { setUsageFrecencyRanking([]); setHistoricalMetadataById(new Map()); } });
  return () => { cancelled = true; };
}, [visible, user, catalog]);
```

O comentário do próprio código (escrito na Etapa 5) afirma explicitamente a premissa que o bug viola: **"the screen is never open WHILE those mutations are being made from somewhere else"**. Essa premissa é verdadeira para o fluxo do "+" por refeição (ver §2.3) mas **é falsa por desenho** para `RegisterMealScreen`, cujo propósito documentado é justamente permitir registrar vários alimentos SEM fechar a tela entre um e outro (`src/screens/nutrition/RegisterMealScreen.tsx:44-58`, comentário: *"ONE screen for... registrar refeição manualmente: ... all on one surface, no wizard steps"*).

### 2.3 — O OUTRO ponto de entrada (Diário, "+"), que NÃO tem esse problema

```tsx
// src/screens/nutrition/NutritionShell.tsx:1244-1245
<FoodSearchScreen
  visible={diaryFoodTarget != null}
  ...
// src/screens/nutrition/NutritionShell.tsx:713-723
const openDiaryFoodSearch = (slot) => { setDiaryFoodTarget(slot); };
const closeDiaryFoodSearch = () => {
  Keyboard.dismiss();
  setDiaryFoodTarget(null);
  ...
};
// src/screens/nutrition/NutritionShell.tsx:1320-1334 — FoodQuantityModal.onConfirm
void addDiaryFood(uid, diaryDate, diaryFoodTarget, source, foodQuantityPick.foodId, grams, loggedUnit)
  .then(() => { ...; closeDiaryFoodSearch(); })
```

Aqui, `visible` é derivado de `diaryFoodTarget != null`, e `closeDiaryFoodSearch()` (que zera `diaryFoodTarget`, levando `visible` a `false`) é chamado **após cada confirmação bem-sucedida**. Reabrir o "+" de uma refeição (`openDiaryFoodSearch`) gera uma nova transição `false→true`, o que reexecuta corretamente o efeito da §2.2 com o índice já atualizado. **Este fluxo específico está correto** pela leitura do código — mas não foi confirmado em dispositivo real nesta investigação (ver §10).

### 2.4 — Confirmação de que a escrita no índice, em si, está correta

Rastreado ponta a ponta sem encontrar nenhuma falha:

- `RegisterMealScreen.tsx`'s `onAddFood` → `NutritionShell.tsx:734-740` (`handleRegisterMealAdd`) → `addDiaryFood(uid, todayLocalDate(), slot, source, foodId, grams, loggedUnit)`.
- `source` é derivado de `foodPickOriginToDiarySource(origin)` (`src/nutrition/ui/diaryModel.ts:96-101`) — para uma seleção da busca ampla (`origin: 'food_log'`), mapeia corretamente para `'food_log_catalog'`, que está em `FOOD_USAGE_ELIGIBLE_SOURCES` (`foodUsageIndex.ts:49`).
- Para uma conta nova (sem o documento `nutritionDiaryProtocol/current`), `usesTransactionalDiary(uid)` retorna `false` (`src/services/nutritionDiaryProtocol.ts:10-15`) — confirma que o caminho **legado** é o executado, não o transacional.
- No caminho legado (`src/services/nutritionDiary.ts:566-571`), `result.itemIds = [item.id]` (um único id, `newItemId()`) — passa pelo guard da Etapa 7 sem bloqueio (`recordConfirmedFoodUsage`, `src/services/nutritionDiary.ts:535-544`: `if (result.itemIds.length > 1) return;` nunca é acionado aqui, pois o array tem exatamente 1 elemento).
- `recordFoodUsageConfirmed` (`foodUsageIndex.ts:501-511`) é chamado com `itemId`/`foodId`/`source`/`localDate`/`revision` corretos; `isFoodUsageEligibleSource('food_log_catalog')` é `true`; `isLocalDateString(localDate)` é `true` para `todayLocalDate()`.
- `mutate()`/`upsertEvent()`/`enforceSerializedBudget()` para um índice novo/pequeno não lançam exceção em nenhum ramo lido — nenhuma condição de borda encontrada que descartaria esse evento especificamente.
- A captura de metadados (`captureFoodUsageMetadata`, `FoodSearchScreen.tsx:487-495`, chamada por `selectFoodLogResult`) também foi rastreada sem falha: `recordFoodUsageMetadata` → `mergeMetadata` → persiste corretamente para um alimento novo.

**Conclusão desta seção:** a ESCRITA no índice local (evento de frecency + metadados históricos) está correta e deveria ter ocorrido com sucesso. O problema está exclusivamente na LEITURA/REEXIBIÇÃO — especificamente em QUANDO a tela decide reler o índice.

---

## 3. Arquivos e linhas responsáveis

| Arquivo | Linha(s) | Papel no problema |
|---|---|---|
| `src/screens/nutrition/RegisterMealScreen.tsx` | 329-331 | Prop `visible` do `<FoodSearchScreen>` embutido amarrada à visibilidade da tela inteira, não a um ciclo de busca — **causa raiz** |
| `src/screens/nutrition/FoodSearchScreen.tsx` | 306-328 | Efeito que recarrega `usageFrecencyRanking`/`historicalMetadataById`, dependente de `visible` — a premissa documentada no comentário (linha ~311-314) é violada por `RegisterMealScreen` |
| `src/screens/nutrition/FoodSearchScreen.tsx` | 279-290, 297-304 | Mesma classe de problema (dependência em `visible`) nos efeitos de alimentos personalizados/receitas e de favoritos — não é o sintoma relatado, mas é a MESMA causa estrutural (AGENTS.md §5: investigar a classe, não só a tela) |
| `src/screens/nutrition/NutritionShell.tsx` | 713-723, 1244-1245, 1320-1334 | Fluxo do "+" por refeição — correto por leitura de código (transições reais de `visible`) |

---

## 4. Fluxo esperado versus fluxo efetivamente executado

**Esperado** (o que a Etapa 5/7 presumiu):
```
Tela de busca FECHADA
  → usuário abre a busca (visible: false→true)
      → efeito recarrega o índice (pode estar desatualizado, tudo bem, é a primeira vez)
  → usuário seleciona/registra um alimento
  → tela de busca FECHA (visible: true→false)
  → usuário reabre a busca (visible: false→true)
      → efeito recarrega o índice (agora JÁ reflete o registro anterior)
```

**Efetivamente executado dentro de `RegisterMealScreen`:**
```
Tela de registro ABERTA (visible: true, permanece true o tempo todo)
  → efeito recarrega o índice UMA VEZ, no mount (índice ainda vazio/desatualizado)
  → usuário seleciona "aveia", confirma quantidade
      → addDiaryFood grava no Firestore E no índice local (escrita correta, confirmada)
  → tela de registro CONTINUA ABERTA — visible nunca muda
  → usuário busca "aveia" de novo / olha as sugestões de novo
      → efeito NÃO reexecuta (sua dependência, visible, não mudou)
      → usageFrecencyRanking/historicalMetadataById permanecem exatamente como estavam no mount
      → nenhuma reordenação, nenhum novo candidato histórico aparece
```

---

## 5. Explicação dos quatro cenários observados

### 5.1 — Cenário A (aveia fora das recomendações, buscada e registrada, não aparece depois)
`historicalMetadataById` foi escrito corretamente no índice (pela seleção via busca textual, que SEMPRE captura metadados — `captureFoodUsageMetadata`), mas o estado React que alimenta `buildPersonalizedFoodLogSuggestions`/`personalizedSearchProvider` nunca foi atualizado, porque o efeito que o faria não reexecutou. O alimento nunca aparece porque, do ponto de vista da UI aberta, ele continua "inexistente" no histórico.

### 5.2 — Cenário B (aveia do catálogo comum, registrada, não muda de posição)
`usageFrecencyRanking` permanece `[]` (vazio, do momento do mount). Em `buildPersonalizedFoodLogSuggestions`, o primeiro laço (que daria prioridade ao histórico real) não tem nada para processar; o resultado cai inteiramente no segundo laço (`getTopCommonFoodLogFoods`), que reproduz a ordem editorial estática — exatamente "permaneceu exatamente na mesma posição".

### 5.3 — Cenário C (reinício completo do app)
Não totalmente explicado pela mesma causa SEM confirmação adicional — mas é a explicação mais provável, por dois motivos:
1. É comum, tanto em iOS quanto em Android, que "fechar o app" (deslizar para fora da lista de apps recentes) **não destrua o processo JavaScript imediatamente** — o sistema operacional pode suspender o app em segundo plano e o runtime React Native é retomado do MESMO estado ao reabrir, sem um "cold start" real. Se foi esse o caso, o componente nunca desmontou e o mesmo estado obsoleto (`usageFrecencyRanking` vazio) persiste — mesma causa raiz de A/B/D.
2. Caso tenha sido de fato um reinício frio (processo JS novo), o efeito rodaria do zero e DEVERIA recuperar o índice persistido corretamente do AsyncStorage (a escrita já teria tido tempo de sobra para ser persistida, dado o tempo entre o registro e o fechamento completo do app) — nesse caso, a ausência de personalização apontaria para uma causa DIFERENTE e ainda não identificada (falha de persistência real). **Esta segunda possibilidade não pode ser descartada nem confirmada sem um log do dispositivo real** (ver §9).

### 5.4 — Cenário D (busca textual por "aveia" sem mudança de ordenação)
`frecencyScoreById` (`useMemo` derivado de `usageFrecencyRanking`) permanece um mapa vazio pelo mesmo motivo de 5.2 — `rankFoodLogResults` nunca recebe uma pontuação de frecency real para desempatar a favor da aveia recém-registrada.

---

## 6. Identificadores e elegibilidade (investigação solicitada em §6 do pedido)

Rastreados ponta a ponta sem encontrar nenhuma divergência:
- `CatalogSearchResult.id` (busca) = `FoodLogEntry.id` (resolvido) = `NutritionFoodPick.foodId` (`trackedSelect`) = `foodQuantityPick.foodId` (`addDiaryFood` argumento) = `item.foodId` no documento do diário = `FoodUsageEventRecord.foodId` no índice = chave em `metadataByFoodId` = chave em `frecencyScores`/`historicalFoodMetadata`. Mesmo identificador (`flc_...`), nenhuma transformação/renomeação em nenhum ponto da cadeia.
- `isFoodUsageEligibleSource('food_log_catalog')` é `true` — a origem usada por uma seleção da busca ampla é elegível.
- Nenhuma equivalência artificial foi necessária ou encontrada — a causa não está em identificadores, e sim no ciclo de vida do componente React que os consome.

---

## 7. Pontuação de frecency (investigação solicitada em §7 do pedido)

A fórmula/cálculo em si (`computeFoodFrecencyScore`/`rankFoodsByFrecency`) não foi alterada nesta etapa e permanece coberta por testes unitários extensivos e corretos (confirmado por leitura: um registro de hoje recebe `score = 2**0 = 1`; `daysBetweenLocalDates` usa `Date.UTC`, imune a fuso horário). **O cálculo em si nunca chega a rodar com os dados certos no cenário relatado** — não porque esteja incorreto, mas porque o `index` passado para `rankFoodsByFrecency` (dentro do efeito da §2.2) é obtido de uma chamada que nunca se repete durante a sessão de `RegisterMealScreen`. Ou seja: **o mapa de frecency que de fato chega à interface está sempre vazio nesse fluxo**, não por um erro de cálculo, mas por nunca ser recalculado a tempo.

---

## 8. Sugestões iniciais — rastreamento até a interface (investigação solicitada em §8)

Confirmado por leitura de código (não por renderização real — ver limitação em §10):

```
getFoodUsageIndexSnapshot(user.uid)         [FoodSearchScreen.tsx:322 — roda 1x por transição de `visible`]
  → setUsageFrecencyRanking(...)             [state React]
  → setHistoricalMetadataById(...)           [state React]
      ↓
usageFrecencyRanking, historicalMetadataById [FoodSearchScreen.tsx:270-272]
      ↓
frecencyScoreById = useMemo(...)             [FoodSearchScreen.tsx:376]
historicalSuggestionMetadata = useMemo(...)  [FoodSearchScreen.tsx:~693]
      ↓
personalizedSuggestions = useMemo(...)       [FoodSearchScreen.tsx:~697-700 — chama buildPersonalizedFoodLogSuggestions]
      ↓
visibleSuggestions = personalizedSuggestions.filter(...)
      ↓
browseSuggestions(...) → <FoodRow .../>      [renderização real]
```

A cadeia de dependências do React está correta — CADA `useMemo` depende corretamente do anterior, e o componente final (`FoodRow`) de fato consome `visibleSuggestions`. O problema não está em nenhum ponto INTERMEDIÁRIO dessa cadeia (nenhum "estado estático sobrescrevendo o personalizado", nenhuma closure obsoleta dentro dos `useMemo`) — está exclusivamente na ORIGEM: o primeiro `useState`/`useEffect` da cadeia nunca é realimentado. O limite de 20 sugestões (`INITIAL_SUGGESTIONS_LIMIT`) é aplicado DEPOIS da personalização (dentro de `buildPersonalizedFoodLogSuggestions`, não antes) — correto, não é a causa.

**Ressalva importante:** esta seção comprova a cadeia por LEITURA do código-fonte, não por um teste de renderização real (ver §10 — limitação de ambiente). Não há evidência direta de execução comprovando que `<FoodRow>` de fato recebe os valores esperados; a leitura estática dá alta confiança, mas não é prova de execução.

---

## 9. Metadados históricos — aveia selecionada por busca textual (investigação solicitada em §9)

Especificamente para a aveia FORA do catálogo comum (Cenário A):
- A seleção por busca textual (`selectFoodLogResult`, `FoodSearchScreen.tsx:511+`) sempre chama `captureFoodUsageMetadata(resolved)` após uma resolução bem-sucedida — tanto no ramo normal (`ensureFoodLogEntryMaterialized`) quanto no ramo de revalidação (F-01). Não há código que pule essa chamada para um resultado de busca textual comum.
- `captureFoodUsageMetadata` grava `foodId`, `name`, `nutritionPer100g`, `aliases`, `sourceType`, `sourceId`, `sourceName`, `category` — todos os campos exigidos por `toHistoricalSearchCandidate` para promover o alimento a candidato de busca. Nenhuma poda (`pruneMetadata`, limite de 500 registros) seria acionada para o PRIMEIRO alimento histórico de uma conta nova.
- Portanto, **os metadados muito provavelmente FORAM persistidos corretamente no índice** (nenhuma falha encontrada nesse caminho específico) — o problema é que `historicalMetadataById` (o espelho em estado React desses metadados) nunca foi atualizado para refletir essa escrita, pela mesma causa raiz da §1.
- A limitação já documentada (alimentos conhecidos só por código de barras/nome via reconciliação) de fato não se aplica aqui, como o usuário corretamente observou — mas não é a limitação relevante; o bug é anterior a essa limitação na cadeia de causas.

---

## 10. Por que os testes anteriores não detectaram a falha

**Causa direta:** nenhum teste desta funcionalidade (Etapas 3-7) executa `FoodSearchScreen`/`RegisterMealScreen` como COMPONENTES REACT reais. O ambiente de testes é `environment: 'node'` (`vitest.config.mts`), sem DOM nem renderer de React Native — fato já documentado repetidamente em todos os relatórios anteriores como limitação conhecida, mas cuja CONSEQUÊNCIA PRÁTICA (um bug de wiring entre props/efeitos de dois componentes nunca seria detectado) não havia se concretizado em um sintoma real até agora.

Detalhamento por categoria, conforme pedido:
- **Testes de função pura** (`rankFoodsByFrecency`, `buildPersonalizedFoodLogSuggestions`, `personalizedSearchProvider`, `personalizedSuggestions`): todos constroem o `index`/`usageFrecencyRanking`/`historicalFoodMetadata` MANUALMENTE como argumento direto da função, nunca através do ciclo de vida de um componente React. Portanto, mesmo um teste que "parece de integração" (como os novos testes de `personalizedSearchProvider.test.ts`) nunca exercitou a pergunta "quando, na vida real do componente, esse mapa é recalculado?" — ele simplesmente assume que o mapa certo chegará como argumento.
- **Teste de integração real da Etapa 7** (`nutritionDiaryFoodUsageIndexIntegration.test.ts`): deliberadamente testa `nutritionDiary.ts` + `foodUsageIndex.ts` SEM NENHUM componente React envolvido — exatamente o par de módulos corretos para validar a ESCRITA (que está correta), mas estruturalmente incapaz de alcançar o bug, que vive inteiramente na camada de UI/efeitos acima desses dois módulos.
- **Nenhum teste de lifecycle de componente existe** para `FoodSearchScreen` — confirmado: não há nenhum arquivo de teste que monte o componente e simule a prop `visible` permanecendo `true` através de múltiplas seleções (o cenário exato do bug).
- **Diferença entre chamada direta de serviço e chamada originada pela UI**: todos os testes de serviço (`addDiaryFood`, `foodUsageIndex.ts`) chamam as funções diretamente — nunca através de um `onPress`/`onConfirm` de um componente montado, então o wiring de props entre `RegisterMealScreen` e `FoodSearchScreen` nunca foi exercitado por teste algum.
- **Diferenças entre fixtures e dados reais**: não é o fator determinante aqui — o bug se manifesta mesmo com dados perfeitamente válidos; é puramente estrutural (o estado nunca é recarregado), não um problema de forma/conteúdo dos dados.
- **Mocks que eliminam condições relevantes**: não aplicável — o problema não está escondido atrás de um mock, está ausente de todo o conjunto de testes (nenhum teste experimenta este caminho).

### Teste de regressão proposto (capaz de falhar hoje e passar só após a correção)

Como não há renderer de React Native disponível neste projeto, um teste de componente tradicional (`render`, `fireEvent`) não é viável sem adicionar uma nova dependência (proibido nesta etapa, e também seria uma mudança de infraestrutura além do escopo de uma investigação). A alternativa, no mesmo espírito dos testes estruturais já aceitos no projeto (`AGENTS.md` §4, "testes estruturais continuam legítimos quando são a única forma viável"), é:

1. **Teste estrutural direcionado** (rápido de implementar, no mesmo padrão já usado em `foodQuantityModalRegression.test.ts`): ler o código-fonte de `RegisterMealScreen.tsx` e afirmar que a prop `visible` passada ao `<FoodSearchScreen presentation="inline">` embutido **não** é literalmente a mesma prop de nível superior da tela — i.e., que existe alguma forma de toggle/chave que mude entre ciclos de busca (por exemplo, comparando se o valor passado é idêntico, por regex/AST, ao parâmetro `visible` desestruturado da própria função). Esse teste FALHARIA hoje (a prop é literalmente a mesma) e passaria após uma correção que introduza qualquer mecanismo de refresh independente da visibilidade do contêiner.
2. **Teste funcional da função de composição** (mais robusto, não depende de regex sobre código-fonte): extrair a lógica de "quando devo recarregar o histórico" para uma função pura testável (ex. `shouldRefreshPersonalization(prevProps, nextProps)` ou um hook customizado testável via `@testing-library/react-hooks`-like sem precisar de DOM completo) que simule explicitamente a sequência "tela aberta → seleção → tela permanece aberta → nova consulta" e comprove que o histórico É recarregado mesmo sem uma transição de `visible`. Isto exigiria uma pequena refatoração da camada de efeito (fora do escopo desta investigação, pendente de aprovação).

Ambas as opções são apresentadas para aprovação — nenhuma foi implementada.

---

## 11. Necessidade de instrumentação em runtime

A leitura estática do código foi suficiente para confirmar a causa raiz estrutural (§1-§8) com alta confiança. **Instrumentação em runtime NÃO é estritamente necessária para confirmar a causa primária**, mas SERIA necessária para:
1. Confirmar definitivamente a natureza do Cenário C (§5.3) — distinguir "backgrounding sem kill real" de "falha de persistência real".
2. Confirmar que o bundle executado no dispositivo do usuário de fato contém as mudanças da Etapa 7 (não posso verificar isso remotamente — ver §12, hipótese não comprovada).

### Instrumentação proposta (NÃO implementada — aguardando aprovação)

Caso você aprove, os seguintes arquivos precisariam de logs temporários, e exatamente estas informações (nenhum dado pessoal, nenhuma credencial):

| Arquivo | O que logar | Por quê |
|---|---|---|
| `src/services/nutritionDiary.ts` (`recordConfirmedFoodUsage`) | `{foodId, source, eligible: boolean, itemIdsLength}` | Confirma que a chamada ocorre e passa pelo guard da Etapa 7 |
| `src/nutrition/foodLog/foodUsageIndex.ts` (`recordFoodUsageConfirmed`, `recordFoodUsageMetadata`) | `{foodId, success: boolean, eventsCountAfter, metadataCountAfter}` | Confirma que a escrita persiste e quantos registros existem depois |
| `src/screens/nutrition/FoodSearchScreen.tsx` (efeito da §2.2) | `{visible, trigger: 'mount'|'visible-change', rankingSize, metadataSize}` a cada execução do efeito | Confirma QUANTAS VEZES o efeito roda durante uma sessão de uso real, e com qual tamanho de dados |
| `src/screens/nutrition/RegisterMealScreen.tsx` | `{visible}` a cada render | Confirma que `visible` de fato nunca muda durante a sessão relatada |

Nenhum log permanente seria deixado no código — a proposta é temporária, removida após a confirmação, e nenhuma mudança seria feita sem sua aprovação explícita.

---

## 12. Hipóteses ainda não comprovadas

1. **Se o bundle em execução no dispositivo do usuário realmente contém as mudanças locais das Etapas 3-7.** Todas as mudanças estão presentes no working tree local (`git status` confirma arquivos modificados/não commitados, nenhum commit perdido) e o typecheck/testes passam contra esse mesmo código — mas não há como confirmar remotamente se o Metro/Expo em execução no dispositivo do usuário já recarregou (Fast Refresh ou reload completo) após essas mudanças serem salvas. Se o dispositivo estiver rodando um bundle anterior à Etapa 5 (sem personalização alguma) ou anterior à Etapa 7 (sem a captura de metadados do F-04), os sintomas observados também seriam consistentes com isso.
2. **A natureza exata do Cenário C** — backgrounding vs. cold start real (ver §5.3) — não pode ser resolvida sem uma confirmação explícita do usuário sobre como o app foi fechado, ou sem instrumentação (§11).
3. **Se o usuário usou exclusivamente `RegisterMealScreen` ou também o "+" por refeição do Diário** — o relato é compatível com ambos os cenários terem sido tentados, mas o fluxo do "+" aparenta estar correto por leitura de código; não foi possível confirmar isso sem acesso ao dispositivo.
4. **Se existe alguma condição adicional, não identificada por leitura estática, que também impede o recarregamento no fluxo do "+" do Diário** — considerado de baixa probabilidade (o código desse caminho está correto), mas não confirmado por execução real.

---

## 13. Correção mínima recomendada (NÃO implementada)

A correção estrutural mínima, coerente com "causa raiz é uma classe, não uma tela" (AGENTS.md §5): o efeito de recarregamento de personalização em `FoodSearchScreen.tsx` não deveria depender SOMENTE de `visible` — deveria também reexecutar sempre que uma seleção bem-sucedida ocorrer DENTRO da mesma sessão de visibilidade. Duas abordagens possíveis, ambas pendentes de aprovação e SEM necessidade de nova leitura remota (a releitura continuaria sendo 100% local, de `getFoodUsageIndexSnapshot`):

- **Opção A (mínima, local a `FoodSearchScreen`)**: após uma seleção bem-sucedida (`trackedSelect`/`captureFoodUsageMetadata`), recarregar `usageFrecencyRanking`/`historicalMetadataById` diretamente in-process (já se tem o `FoodUsageMetadataRecord`/evento recém-gravado em mãos — poderia até ser aplicado de forma otimista ao estado local, sem nem precisar reler do zero).
- **Opção B (mais geral)**: introduzir um contador de "versão do índice" incrementado a cada escrita confirmada (`recordFoodUsageConfirmed`/`recordFoodUsageMetadata`), e fazer o efeito depender desse contador em vez de (ou além de) `visible` — resolve o mesmo problema para QUALQUER tela que incorpore `FoodSearchScreen` de forma persistente no futuro, não só `RegisterMealScreen`.

Nenhuma das duas foi implementada nesta etapa.

---

## 14. Testes de regressão necessários

Ver §10 para as duas abordagens propostas. Complementarmente, após a correção, seria recomendável também:
- Verificar que o fluxo do "+" por refeição do Diário continua funcionando (não regressivo) com qualquer que seja a nova condição de recarregamento.
- Verificar explicitamente que registrar DOIS alimentos em sequência, sem fechar `RegisterMealScreen` entre eles, faz o segundo registro refletir corretamente a frecency do primeiro.

---

## 15. Impacto da correção proposta

- **Arquitetura**: localizado a `FoodSearchScreen.tsx` (e opcionalmente `foodUsageIndex.ts` para a Opção B/contador de versão) — não exige mudança em `nutritionDiary.ts`, backend, Firestore Rules, ou no catálogo estático.
- **Performance**: a Opção A é estritamente mais barata que uma releitura completa (aplica o evento/metadado já em mãos ao estado local); a Opção B adiciona uma releitura local (AsyncStorage já em cache de processo) a cada escrita confirmada — ainda assim 100% local, sem nova operação remota.
- **Custos de Firebase**: nenhum impacto — a correção não introduz nenhuma leitura/escrita remota nova; o problema e a correção são inteiramente client-side/React.

---

## 16. Resumo direto

- **Causa raiz confirmada**: `RegisterMealScreen.tsx:330` passa sua própria prop `visible` (constante `true` durante toda a sessão de uso) para o `FoodSearchScreen` embutido, cujo efeito de recarregamento de frecency/metadados históricos (`FoodSearchScreen.tsx:319-327`) só reexecuta numa transição `false→true` dessa prop — transição que nunca ocorre dentro de uma sessão de `RegisterMealScreen`.
- **Evidência**: leitura direta de código, rastreamento completo da escrita (correta) e da leitura (nunca re-disparada).
- **Correção recomendada**: desacoplar o recarregamento da personalização da visibilidade do contêiner — aplicar a escrita recém-confirmada diretamente ao estado local (mínimo) ou usar um contador de versão do índice (mais geral).
- **Informação adicional necessária**: confirmação do usuário sobre qual tela foi usada (Diário "+" vs. "Registrar refeição") e se o Cenário C foi um reinício frio genuíno ou apenas um backgrounding — idealmente via a instrumentação temporária proposta em §11, mediante sua aprovação.

Aguardando aprovação antes de implementar qualquer correção.
