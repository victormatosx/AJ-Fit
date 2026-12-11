# Minha Biblioteca — integridade referencial: ordem de deploy, rollback e kill switch

Implementação local. Não houve deploy, commit, push, publicação de build nem acesso a dados reais de usuários nesta etapa.

**Etapa 10 (auditoria final) — atualização importante.** As duas pendências obrigatórias da seção 8 (fail-closed do kill switch, e a proibição de restaurar Rules legadas) foram **verificadas e fechadas por código + teste** nesta etapa. A semântica do kill switch também MUDOU (seção 3) — leia antes de operar.

## 1. O que mudou, e onde

| Camada | Arquivo | Mudança |
|---|---|---|
| Cloud Functions (novas) | `functions/src/nutrition/library/{recipes,foods}.ts` | Único caminho de escrita para criar/editar/excluir receita e excluir alimento personalizado. |
| Firestore Rules | `firestore.rules` | `nutritionRecipes`: `allow create, update, delete: if false` (qualquer cliente). `nutritionFoods`: `allow delete: if false`; criar/editar continuam diretos (sem implicação de integridade cruzada). |
| Kill switch | `functions/src/nutrition/library/rolloutLock.ts` | Lido como a PRIMEIRA leitura da transação de cada uma das 4 operações críticas — ver seção 3 (semântica fail-closed, etapa 10). |
| Validação de ingredientes (etapa 10) | `functions/src/nutrition/library/recipes.ts` (`verifyIngredientsExist`) | `custom_`, `nf_` (catálogo de geração) e `flc_` (catálogo de registro, com `status === 'active'`) agora têm existência real verificada antes de salvar — não só o formato do id. |

Nenhum contador é mantido em `nutritionFoods` — a dependência "este alimento está em uso?" é recomputada sob demanda, direto de `ingredients`, dentro da própria transação de exclusão.

## 2. O risco que a ordem de deploy por si só NÃO elimina

Reproduzido em `functions/src/nutrition/library/__tests__/recipesAndFoods.integration.test.ts` ("CENÁRIO EXATO REPRODUZIDO"):

1. Um cliente antigo seleciona um alimento para excluir.
2. `deleteCustomFoodV1` verifica dependências (nenhuma receita o usa ainda) e exclui o alimento — a transação conclui com sucesso.
3. **Depois** da conclusão dessa transação, o mesmo cliente antigo (ou outro dispositivo da mesma conta, ainda sob as Rules legadas) grava uma receita **diretamente**, referenciando o alimento que acabou de ser excluído.

Nenhuma verificação dentro de `deleteCustomFoodV1` pode impedir o passo 3: ela só pode examinar o que existe no momento em que roda, nunca uma escrita futura. A única forma real de fechar esta janela é garantir que a exclusão **nunca aconteça** enquanto uma escrita direta como a do passo 3 ainda for possível — ou seja, a exclusão via Cloud Function e a permissividade das Rules antigas não podem coexistir, em nenhum momento, mesmo que seja só a exclusão (não a leitura/edição/criação).

## 3. Kill switch: `nutritionRolloutConfig/libraryIntegrityLock` — **FAIL-CLOSED (etapa 10)**

Um único documento, reaproveitando a coleção já existente para flags de rollout da Nutrição (`requireNutritionRollout`, `functions/src/nutrition/generation/rollout.ts`) e o mesmo padrão já usado por `workoutExecutionProtocolConfig` (`firestore.rules`): documento global, `Admin SDK`-write-only (`firestore.rules` já nega qualquer escrita de cliente em `nutritionRolloutConfig/{configId}`, sem exceção por id — nenhuma mudança de Rules foi necessária).

**Semântica invertida na etapa 10** (antes: "ausente ou `locked !== true` = liberado" — um kill switch de segurança nunca deveria tratar um estado incerto como "liberado por padrão"). Agora:

- **Campo**: `{ locked: boolean }`.
- **AUTORIZA a operação SOMENTE quando**: o documento EXISTE **e** `locked === false` (booleano estrito, nunca truthy/string/number).
- **BLOQUEIA a operação em QUALQUER outro estado**: documento ausente, campo `locked` ausente/de outro tipo, `locked === true`, ou a própria leitura do documento falhando (timeout, indisponibilidade transitória do Firestore). Todos os casos lançam o mesmo erro (`unavailable`/`NUTRITION_LIBRARY_WRITES_LOCKED`), antes de qualquer outra leitura ou escrita da transação.
- **⚠️ CONSEQUÊNCIA OPERACIONAL DIRETA**: o documento `nutritionRolloutConfig/libraryIntegrityLock` **DEVE ser semeado com `{ locked: false }` como parte do deploy inicial**, antes de qualquer cliente tentar usar as 4 operações. Sem esse seed, `createNutritionRecipeV1`, `updateNutritionRecipeV1`, `deleteNutritionRecipeV1` e `deleteCustomFoodV1` ficam **bloqueadas por padrão, deliberadamente** — ver passo 0 da ordem de deploy (seção 4).
- **Lido**: uma vez, como a PRIMEIRA operação da transação de cada uma das 4 Cloud Functions — antes mesmo das leituras de conta/alimento/receita. Um bloqueio nunca paga o custo das leituras seguintes.
- **Ativação/desativação**: uma única escrita Firestore (console, script administrativo, ou Admin SDK) — segundos, sem novo deploy.

**Verificado por teste** (etapa 10): `functions/src/nutrition/library/__tests__/rolloutLock.test.ts` (unitário puro, sem Emulador — cobre especificamente a pendência "falha de leitura do kill switch", mockando `Transaction.get` rejeitando) + `recipesAndFoods.integration.test.ts` (Emulador real — ausência do documento, valor mal-formado, `locked: true`, `locked: false`, e concorrência com o switch ativo, todos provando zero escritas indevidas).

## 4. Ordem segura de deploy

0. **Semear `nutritionRolloutConfig/libraryIntegrityLock` com `{ locked: false }`** — PASSO NOVO, OBRIGATÓRIO (etapa 10). Sem este documento, as 4 operações ficam bloqueadas por padrão a partir do momento em que as Cloud Functions entrarem em produção (fail-closed deliberado).
1. **Firestore Rules** — publicar (nega escrita direta em `nutritionRecipes`/exclusão de `nutritionFoods` para todo cliente, antigo ou novo).
2. **Cloud Functions** (as 4 novas) — publicar em seguida ou junto (mesmo comando `firebase deploy`). Elas ficam disponíveis mas não há tráfego real até o app atualizado ser distribuído.
3. **Build do app (cliente)** — publicar/distribuir por último.

Diferente de uma mudança puramente aditiva, aqui a ordem 0→3 é obrigatória: publicar as Cloud Functions ou o app antes das Rules deixaria uma janela em que um cliente atualizado já poderia excluir um alimento via `deleteCustomFoodV1` enquanto as Rules antigas ainda permitem a um cliente não atualizado criar a referência pendurada do cenário da seção 2. Publicando as Rules primeiro, nenhum cliente — atualizado ou não — consegue mais escrever diretamente em `nutritionRecipes`/excluir `nutritionFoods` antes mesmo de a primeira exclusão via função acontecer.

Se, por qualquer motivo operacional, as Functions precisarem ir ao ar antes das Rules (ordem invertida), **ative o kill switch (`locked: true`) antes desse deploy** e só desative (`locked: false` explícito) depois de confirmar que as Rules corrigidas já estão publicadas.

## 5. Ordem segura de rollback

Rollback de **app** isoladamente: sempre seguro. Um binário anterior nunca chama as 4 Cloud Functions; volta a usar os caminhos antigos sob as Rules que estiverem publicadas no momento.

Rollback de **Cloud Functions** isoladamente: **nunca fazer enquanto as Rules novas (que negam escrita direta) ainda estiverem publicadas** — removeria o único caminho de escrita, bloqueando toda criação/edição/exclusão de receita e toda exclusão de alimento para todos os clientes, sem alternativa. Falha segura (nenhuma integridade é comprometida), mas é uma indisponibilidade total e evitável dessas operações.

### Rollback de Firestore Rules para a versão legada — ⚠️ PROIBIDO após qualquer exclusão definitiva real

**O kill switch ativo (`locked: true`) é uma condição NECESSÁRIA, mas NUNCA SUFICIENTE, para autorizar este rollback.** Ativar o lock impede novas exclusões/criações/edições enquanto o rollback está em andamento (fecha a janela da seção 2) — mas **não desfaz, nem pode desfazer, o fato de que o contador legado (`recipeReferenceCount`) parou de ser mantido a partir do momento em que a primeira exclusão real aconteceu sob a arquitetura nova.**

Regra explícita: **se QUALQUER exclusão real (`deleteCustomFoodV1`) ou criação/edição de receita (`createNutritionRecipeV1`/`updateNutritionRecipeV1`) já ocorreu em produção sob esta arquitetura, o rollback de Rules para a versão legada (baseada em contador) está PROIBIDO — não existe uma sequência de passos, com ou sem o lock, que o torne seguro.** Qualquer documento criado/alterado pela arquitetura nova tem um `recipeReferenceCount` ausente ou desatualizado; as Rules legadas confiariam nesse valor para decidir se uma exclusão é segura, e estariam erradas. O caminho de rollback desta funcionalidade é — e só pode ser — o kill switch (seção 3) e a reversão das 4 Cloud Functions/Rules **novas** para um estado anterior que ainda pertença à MESMA arquitetura (sem contador), nunca um retorno às Rules anteriores à etapa 6.

**Checklist de rollback de Rules — só aplicável ANTES da primeira exclusão/criação/edição real em produção:**
1. Confirmar, por log/auditoria, que NENHUMA exclusão/criação/edição real aconteceu ainda sob a arquitetura nova. Se houver qualquer dúvida, **não prossiga** — trate como proibido.
2. `nutritionRolloutConfig/libraryIntegrityLock` → `{ locked: true }`.
3. Confirmar (manualmente ou via log) que as 4 funções passaram a recusar chamadas com `NUTRITION_LIBRARY_WRITES_LOCKED`.
4. Prosseguir com o rollback das Rules.
5. Após corrigir e republicar as Rules definitivas (as que negam escrita direta), reverter o lock para `{ locked: false }` — nunca apagar o documento (apagá-lo bloquearia por padrão, pela nova semântica fail-closed da seção 3).

## 6. Reconciliação de dados legados

Nenhuma migração é necessária em nenhum sentido (deploy ou rollback): a dependência é sempre recomputada a partir de `ingredients`, nunca de um campo armazenado. Um documento com campos da geração anterior (`recipeReferenceCount`, `countersApplied`) continua legível e operável normalmente; esses campos são descartados automaticamente na primeira escrita por uma das 4 Cloud Functions (`tx.set`, nunca `update`/merge).

## 7. Riscos residuais

- O kill switch é uma camada **operacional** (requer que alguém o acione no momento certo de um rollback de Rules) — não substitui a disciplina de ordem de deploy da seção 4, que continua sendo a defesa primária. Não há, hoje, automação que force a sequência "lock antes de reverter Rules" — é um processo manual documentado na seção 5. Considerar, como melhoria futura (não bloqueador), um script único que execute os passos 2-5 do checklist atomicamente.
- Enquanto o switch estiver ativo, usuários veem erro ao tentar criar/editar/excluir receita ou excluir alimento personalizado (leitura, diário e favoritos continuam funcionando). Esperado e temporário, durante o próprio rollback.
- **Novo risco introduzido pela semântica fail-closed (etapa 10)**: se o documento de configuração for apagado acidentalmente (ou nunca semeado em um ambiente novo — ex. um segundo projeto Firebase de staging), as 4 operações ficam indisponíveis por padrão até alguém notar e semear `{ locked: false }`. Este é o comportamento INTENCIONAL (fail-closed > fail-open), mas precisa estar documentado nos runbooks de setup de ambiente para não ser confundido com um bug em produção.

## 8. Pendências obrigatórias pré-deploy — ✅ VERIFICADAS E FECHADAS NA ETAPA 10

Histórico (etapa 7): estes dois itens foram registrados como pendência, não verificados. Na etapa 10 (auditoria final), ambos foram verificados por código e teste, e a semântica foi corrigida onde necessário.

1. **Comportamento fail-closed do kill switch sob falha de leitura — ✅ RESOLVIDO.** `assertLibraryWritesUnlocked` agora envolve sua própria leitura (`tx.get`) em um `try/catch` dedicado — qualquer erro na leitura (timeout, indisponibilidade transitória) lança o MESMO erro controlado (`unavailable`/`NUTRITION_LIBRARY_WRITES_LOCKED`) que qualquer outro estado bloqueado, nunca deixa o erro original se propagar, e nunca prossegue para a escrita. Comprovado por teste unitário puro (`rolloutLock.test.ts`, mock de `Transaction.get` rejeitando) — não depende do Emulador ter uma forma de injetar falha de rede real.
2. **Impossibilidade de restaurar Rules legadas inseguras após exclusões definitivas — ✅ RESOLVIDO (documentação + processo).** Reescrito como regra explícita na seção 5 acima: o rollback de Rules legadas está PROIBIDO a partir da primeira exclusão/criação/edição real, e o kill switch ativo NUNCA é, por si só, suficiente para autorizá-lo — apenas para fechar a janela de concorrência DURANTE um rollback que já teria que ser proibido de qualquer forma após esse ponto. Esta é uma regra de PROCESSO/aceite organizacional (não há verificação automática possível de "isto já aconteceu em produção" dentro do código da função) — deve ser lida e aceita formalmente pela equipe operacional antes do primeiro deploy.
