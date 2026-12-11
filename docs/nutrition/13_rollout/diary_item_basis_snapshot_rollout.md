# Diário — snapshotPer100g: ordem de deploy, rollback e riscos residuais

Implementação local. Não houve deploy, commit, push, publicação de build nem acesso a dados reais de usuários nesta etapa.

## 1. O que mudou, e onde

| Camada | Arquivo | Mudança |
|---|---|---|
| Tipos (compartilhado) | `src/types/nutrition.ts` | Campo opcional `snapshotPer100g` em `NutritionCatalogLoggedFoodItem`. |
| Matemática pura (compartilhado) | `src/nutrition/catalog/math.ts` | `per100gFromLoggedAmount`, `rescaleLoggedNutrition`. |
| Cliente — caminho legado (pré-matrícula) | `src/services/nutritionDiary.ts` | `buildLoggedItem` (criação) grava `snapshotPer100g`; `updateDiaryEntryGrams` deixou de reler o alimento/receita e passou a reescalar a partir do item existente (`rescaleExistingItem`). |
| Cloud Function — protocolo transacional | `functions/src/nutrition/diary/mutate.ts` | Ação `add` grava `snapshotPer100g`; ação `edit` deixou de chamar `manualNutrition` e passou a reescalar a partir do próprio item. |
| Firestore Rules | `firestore.rules` | `nutritionLogItemValid` aceita o campo opcional; `nutritionLogItemBasisValid` (forma/faixa) e `nutritionLogItemBasisConsistent` (consistência matemática `snapshot` × `snapshotPer100g` × `grams`, com tolerância de arredondamento) — aplicadas apenas quando o campo está presente. |

Nenhuma Cloud Function nova, nenhuma migração em massa, nenhuma consulta adicional. O campo é aditivo e opcional em todas as camadas.

## 2. Ordem segura de deploy

A única dependência real de ordenação está nas Firestore Rules: `nutritionLogItemValid` usa `hasOnly([...])` (conjunto fechado de chaves). Se um cliente atualizado enviar `snapshotPer100g` antes das Rules que o reconhecem estarem publicadas, a escrita no caminho legado é rejeitada (`permission-denied`) até as Rules alcançarem o mesmo estado.

A Cloud Function não depende das Rules (Admin SDK ignora Rules sempre) — pode ser publicada em qualquer ordem relativa a elas. Ainda assim, para manter uma release coerente:

1. **Firestore Rules** — publicar primeiro. Mudança puramente aditiva (campo opcional, validado só quando presente); todo documento existente permanece válido sem alteração.
2. **Cloud Functions** (`mutateNutritionDiaryV1`) — publicar em seguida. Não depende de nenhum cliente atualizado; contas já matriculadas no protocolo transacional passam a se beneficiar imediatamente da correção, independente da versão do app em uso.
3. **Build do app (cliente)** — publicar/distribuir por último. Só a partir daqui o caminho legado (contas não matriculadas) passa a gravar e a reescalar a partir de `snapshotPer100g`.

Nunca inverter a ordem 1→3: publicar o app antes das Rules quebraria toda gravação no caminho legado para quem já atualizou, até as Rules alcançarem o mesmo estado.

## 3. Ordem segura de rollback

Rollback de **app** isoladamente: **sempre seguro**. Um binário anterior nunca envia `snapshotPer100g`; o item resultante fica no formato antigo (sem o campo) até ser editado de novo por um cliente atualizado — sem erro, sem perda de dados, só adia o benefício para aquele item.

Rollback de **Cloud Function** isoladamente: **seguro**. Reintroduz o bug original (edição volta a reler a fonte) para contas matriculadas, mas não quebra nada — nenhuma escrita passa a ser rejeitada.

Rollback de **Firestore Rules** isoladamente: **inseguro se algum cliente atualizado ainda estiver ativo**. Reverter as Rules para a versão sem `snapshotPer100g` no `hasOnly` faz toda escrita de um cliente atualizado (que sempre envia o campo) ser rejeitada no caminho legado — não apenas itens novos, mas qualquer edição de um item que já tenha o campo. **Regra prática: nunca reverter as Rules sem reverter o app antes (ou confirmar que nenhum cliente atualizado está em uso).**

## 4. Coexistência de clientes antigos e novos durante o rollout

Lançamento de app é gradual (app stores, adoção do usuário); Rules e Cloud Functions são atômicas. Durante a janela de coexistência:

- Um dispositivo com app **antigo** editando um item que um dispositivo **novo** da mesma conta já gravou com `snapshotPer100g`: o app antigo faz `.set()` completo do documento sem conhecer o campo novo — o campo é descartado silenciosamente nessa única edição (sem erro, sem corrupção). O item volta a se beneficiar da correção na próxima edição feita por um cliente atualizado. **Comportamento esperado e já coberto por design, não uma falha.**
- O benefício da correção no caminho **transacional** (Cloud Function) é imediato para contas já matriculadas, independente da versão do app. O benefício no caminho **legado** depende da adoção do app pelos usuários ainda não matriculados.

## 5. Riscos residuais do caminho legado (documentados, não corrigidos nesta etapa)

1. **Perda da autocorreção implícita.** Antes desta correção, toda edição relia a fonte autoritativa, autocorrigindo qualquer `snapshot` incorreto na próxima edição. Agora a edição escala a partir do que já está armazenado. A nova validação de consistência (`nutritionLogItemBasisConsistent`, §6) cobre a aritmética interna (`snapshot` × `snapshotPer100g` × `grams`), mas **não é, e não pretende ser, uma validação de autoridade nutricional** — ela não impede um `snapshot`/`snapshotPer100g` consistente entre si mas nutricionalmente errado (ex.: usuário digitando um valor plausível porém falso ao cadastrar um alimento próprio). Essa é uma limitação estrutural do caminho legado desde antes desta mudança, não introduzida por ela.
2. **Item legado com razão grams/snapshot fora da faixa `[0, 100000]`** (dado histórico corrompido): passa a falhar a edição de forma permanente (`DIARY_INCONSISTENT`/erro), em vez de se autocorrigir silenciosamente como antes. Falha de forma fechada e segura, mas é uma mudança real de comportamento para esse caso extremo específico.
3. **Ruído de ponto flutuante cosmético.** O `per100g` derivado na promoção de um item legado não é arredondado; pode conter ruído (`120.00000000000001`). Não afeta o valor exibido (`snapshot` sempre passa por arredondamento), é só um detalhe de higiene de dados.
4. **Assimetria pré-existente em `food_log_catalog`, descoberta durante os testes desta etapa (não corrigida — fora de escopo):** o caminho legado do cliente (`resolveAuthoritativeFoodNutrition`/`loadFoodLogEntry`) nunca verificou `status` ao **adicionar** um item — diferente da Cloud Function, que rejeita `status !== 'active'` em `manualNutrition`. Ou seja, hoje já é possível, pelo caminho legado, registrar pela primeira vez um alimento do catálogo amplo marcado como `hidden`/`deprecated`. Isso é anterior e independente desta correção (nunca tocamos `resolveAuthoritativeFoodNutrition`); só ficou evidente ao testar a origem `food_log_catalog` nesta etapa. Registrado aqui para rastreabilidade — nenhuma alteração foi feita.

## 6. Validação de consistência implementada — o que ela é e o que não é

`nutritionLogItemBasisConsistent` (Rules) verifica que, para cada nutriente, `snapshot ≈ snapshotPer100g × grams / 100`, com tolerância de ±0,05 (10x a margem de `roundNutrition`, que arredonda em passos de 0,01) — suficiente para absorver arredondamento e ruído de ponto flutuante legítimos, mas insuficiente para deixar passar uma inconsistência grosseira (adulteração ou corrupção). Aplica-se **somente quando `snapshotPer100g` está presente** — nenhum documento existente é afetado, nenhuma migração é necessária.

**O que a validação garante:** o item é matematicamente coerente consigo mesmo.
**O que a validação não garante, e nunca vai garantir dentro das Rules:** que os valores nutricionais declarados correspondem à realidade do alimento. Isso seria autoridade nutricional, não consistência — e está, por desenho, fora do que Firestore Rules pode (ou deve) verificar.

## 7. Falha pré-existente no harness de testes (documentada, não corrigida — fora de escopo)

O teste `planSnapshotDiary.integration.test.ts > blocks a legacy writer that captured stale items before the account cutover` falha de forma determinística e reproduzível, **inclusive com o `firestore.rules` original, sem qualquer alteração desta etapa** (confirmado revertendo o arquivo temporariamente e reexecutando). A causa raiz, isolada com um script de diagnóstico isolado fora do repositório: um contexto criado por `initializeTestEnvironment()` (biblioteca `@firebase/rules-unit-testing`) não observa um documento escrito momentos antes pelo Admin SDK no mesmo projeto/emulador — fazendo `legacyDiaryClientWriterAllowed()` avaliar como se a conta nunca tivesse sido matriculada no protocolo transacional.

Adicionalmente, nesta etapa foi observado que **arquivos de teste de diário que usam `initializeTestEnvironment()` (`nutritionDiaryManualConcurrency.integration.test.ts`, `nutritionDiaryRevisionRecovery.integration.test.ts`) produzem falhas adicionais quando executados JUNTOS na mesma invocação do `vitest`** (mesmo com `--no-file-parallelism`, que só impede execução concorrente de arquivos, não isolamento de estado entre `initializeTestEnvironment()` de arquivos diferentes no mesmo processo/emulador) — e que essas falhas **também ocorrem com o `firestore.rules` original**, confirmando que é a mesma classe de artefato de harness, não uma regressão. Cada um desses arquivos passa integralmente quando executado isoladamente (confirmado nesta etapa).

**Risco real para produção: nenhum.** Em produção existe um único banco Firestore real, sem a duplicação de "visões" entre Admin SDK e um contexto de teste recém-criado. O invariante que o teste tenta provar (bloqueio de escrita legada após matrícula no protocolo) é validado independentemente por outros testes da mesma suíte que passam, e pelos testes desta e da etapa anterior.

**Nenhuma correção foi aplicada** — registrar aqui como pendência de infraestrutura de teste, para investigação futura da versão de `@firebase/rules-unit-testing`/`firebase-tools`, e como instrução operacional: **sempre executar os arquivos de teste de diário baseados em `initializeTestEnvironment()` um por vez** (cada um em sua própria invocação do `firebase emulators:exec`/`vitest run`), nunca combinados na mesma chamada.
