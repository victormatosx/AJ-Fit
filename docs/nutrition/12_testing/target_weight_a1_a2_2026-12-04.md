# Correção pontual e reauditoria de A1/A2 — prioridade do peso alvo

Data: 2026-12-04. Parecer: **aprovado para homologação controlada do escopo nutricional**.
A1 e A2 resolvidos nas verificações locais. Não é autorização para publicação.
Não houve deploy, commit, push, migração, alteração de Rules, produção ou IA paga.

## Alterações e justificativas

| Arquivo | Alteração |
|---|---|
| `functions/src/nutrition/generation/context.ts` | Extrai o carregamento existente para `loadNutritionContext`, conservando as consultas e validações de perfil, contexto físico e programa. `loadGenerationContext` reutiliza esse único carregador e continua exigindo o motor. A causa de erros do motor é preservada como código fechado em `HttpsError.details.reason`. O classificador `nutritionContextFailureReason` aceita somente causas conhecidas. |
| `functions/src/nutrition/generation/mealAlternativeRequest.ts` | Usa `loadNutritionContext`, sem executar o motor. A meta continua vindo exclusivamente de `storedMealTarget`. Registra falhas determinísticas como `INVALID_NUTRITION_CONTEXT`, com `lastFailureReason` fechado na atualização de orçamento já existente. |
| `functions/src/nutrition/generation/mealAlternativeShared.ts` | Snapshot inválido lança erro controlado `failed-precondition / INVALID_NUTRITION_CONTEXT`, com causa `INVALID_MEAL_TARGET_SNAPSHOT`, sem recálculo. |
| `functions/src/nutrition/generation/request.ts` | O log de falha já existente passa a preservar a causa fechada, inclusive inviabilidade de macros antes de enfileirar. |
| `functions/src/nutrition/generation/worker.ts` | Falhas de contexto recebem código determinístico e causa nas atualizações/logs existentes; não são atribuídas ao provider. Geração completa continua rejeitando contextos inviáveis. |
| `functions/src/nutrition/__tests__/contextLoading.test.ts` | Testes unitários de classificação, causas conhecidas e filtragem de dados arbitrários. |
| `functions/src/nutrition/__tests__/snapshotContextIndependence.integration.test.ts` | Regressão exata de A1, snapshots históricos/atuais/catálogo, idempotência, snapshots inválidos, geração inviável, diagnósticos e validações de segurança/contexto. |
| Este relatório | Evidências, contagens e reauditoria específica. |

A extração não cria dois carregadores paralelos: há um carregador de dados compartilhado,
e uma função curta que acrescenta o cálculo somente onde ele é necessário.
Não se usa flag global, fallback de calorias ou tratamento que ignore inviabilidade na geração.

## Elementos preservados

Não foram alterados motor, prioridade do alvo, comparação de pesos, fallback de ritmo,
macronutrientes, fórmulas, pisos, tolerâncias, prompts, modelos, versões energéticas,
schema da IA, limites, tentativas, dependências, Functions, Rules ou interface.
A3 permanece intencionalmente fora do escopo.

As verificações de conta, rollout, ownership, perfil e contexto físico/programa continuam
no mesmo fluxo. Perfil atual, alergias, restrições e contexto físico continuam sendo
encaminhados ao gerador/revisor. Evidências, corretores, leases, deduplicação, controle
de perfil obsoleto, status do plano e transações finais não foram removidos.
Somente a viabilidade de uma nova prescrição deixa de ser pré-condição de uma substituição.

Nenhuma dieta histórica é escrita pelo fluxo de substituição; os testes comparam o
plano antes/depois integralmente. Não há recálculo silencioso de snapshot inválido.

## Reprodução exata de A1

Homem, 70 anos, 140 cm, 150 kg atuais, alvo 140 kg, hipertrofia, ritmo acelerado,
sedentário e zero treinos. TDEE 2436 kcal; nova meta 1948,8 kcal; proteína e gordura
preservadas exigem 2160 kcal. A nova geração deve falhar.

O snapshot prévio em superávit possui meta válida de 2801,4 kcal; a meta salva de
almoço utilizada no teste é 1400,7 kcal. Esse mesmo superávit também pode ter sido
gerado pela regra nova com alvo anterior superior (160 kg).

| Verificação | Antes da correção | Depois |
|---|---|---|
| Nova dieta com contexto inviável | Rejeitada | Continua rejeitada |
| Substituição do snapshot válido | Bloqueada pelo motor atual | Concluída usando a meta salva |
| Plano original | Inalterado | Inalterado |
| Snapshot ausente/inválido | Erro; diagnóstico de provider incorreto | Erro controlado com causa de snapshot |
| Repetição do mesmo requestId | Deduplicada quando concluído | Continua deduplicada, sem repetir creator/reviewer |

O teste de geração cobre tanto o handler antes da fila quanto um job já enfileirado.
O job falha com `errorCode` e `lastFailureCode = INVALID_NUTRITION_CONTEXT`,
`lastFailureReason = MACRO_ALLOCATION_INFEASIBLE` e `aiCallCount = 0`.

## Reauditoria independente

Além dos testes novos, foi reaproveitado o probe adversarial externo da auditoria,
com os handlers reais da cópia auditada anterior e da cópia posterior à correção.
Ele usa Firestore em memória e providers simulados, sem rede ou chamadas pagas.
O script não importa os novos arquivos de teste nem depende dos seus asserts.

Resultados em `/private/tmp/ajfit-a1-a2-fix-20261204/independent-handler-results.json`:

| Caminho | Antes: leituras / escritas / creator+reviewer | Depois |
|---|---|---|
| Contexto atual viável, snapshot válido | 27 / 14 / 1+1 | 27 / 14 / 1+1 |
| Contexto atual inviável, snapshot válido | 16 / 4 / 0+0; bloqueado | 27 / 14 / 1+1; concluído |
| Contexto viável, snapshot ausente | 16 / 4 / 0+0 | 16 / 4 / 0+0 |

São operações lógicas instrumentadas no adaptador, não uma medição de leituras
faturadas em produção. A execução que antes abortava agora percorre as operações
normais de sucesso; por isso não deve ser comparada como se ambas concluíssem.
Não foi acrescentada consulta, escrita ou etapa de IA ao caminho equivalente.

No caso do snapshot ausente, o registro anterior era `AI_PROVIDER_ERROR`, com zero
chamadas. Após a correção é `INVALID_NUTRITION_CONTEXT`, com causa
`INVALID_MEAL_TARGET_SNAPSHOT`, igualmente com zero chamadas. Isso confirma A2
independentemente da suíte adicionada.

A inspeção do diff específico, salvo em `scoped-fix.diff`, confirma:

- Mesmas consultas e transações, sem duplicação de carregamento.
- Geração completa ainda executa `calculateNutritionTargets`.
- Substituição não chama o motor, diretamente ou por seu carregador.
- Nenhuma alteração em contratos/limites/modelos/prompts ou no motor puro.
- Diagnósticos limitados a enums/códigos conhecidos; mensagens com valores físicos
  e detalhes arbitrários não são copiados para os novos campos.
- Nenhuma remoção de verificação de segurança ou de propriedade/concorrência.

## Testes e verificações locais

| Verificação | Resultado |
|---|---|
| Backend nutricional com emulador Firestore | 457 aprovados em 34 arquivos |
| Rodada focada final A1/A2, incluindo versão histórica interna 1.0.0 | 18 aprovados em 2 arquivos |
| Backend nutricional sem emulador | 351 aprovados; 106 ignorados por gates de integração |
| Escopo nutricional do aplicativo, serviços, onboarding relacionado e telas/componentes | 858 aprovados; 21 ignorados por gates de integração |
| TypeScript app, `tsc --noEmit` | Aprovado |
| TypeScript Functions, `tsc --noEmit` | Aprovado |
| Sincronização `syncNutritionToFunctions.cjs --check` | Aprovada, zero fontes desatualizadas |
| `git diff --check` | Aprovado |

Contagens de rodadas separadas; não devem ser somadas. A rodada focada repete os
casos novos, com um refinamento final no fixture para representar versões históricas
internas, sem mudança do código de implementação após a suíte de 457 testes.

Casos novos verificados:

- Plano legado, atual e de catálogo substituídos com cálculo energético atual inviável.
- Nova geração rejeitada antes da fila; worker rejeitado antes de qualquer IA.
- Snapshots ausentes, intervalos inválidos, slot ausente e slot duplicado rejeitados.
- Perfil inválido, contexto físico inválido e programa inexistente continuam bloqueados.
- Bloqueio permanente por alergia não especificada continua anterior à chamada do creator.
- Replay não repete chamadas, e o plano permanece integralmente igual.
- Causas de contexto/snapshot não são classificadas como falha do provider.
- Detalhes arbitrários como texto de peso são filtrados pelo classificador.

A suíte existente de 457 verificações também cobre validação alimentar, evidências,
correção, revisão, restauração, concorrência, ownership e perfil obsoleto.
Providers foram simulados; testes manuais e de IA real foram explicitamente excluídos.

## Custos, performance e consistência

O caminho de substituição remove cálculo/allocação desnecessários. Carregamento e
validações permanecem compartilhados. Não há nova invocação, serviço, dependência,
consulta, escrita ou chamada de IA. Metadados de causa entram em operações já existentes.
A classificação usa vocabulário fixo, com custo O(1); a regra energética não mudou.

Uma operação anteriormente bloqueada agora pode completar o par de IA e a persistência
normais, respeitando o mesmo orçamento. Isso recupera funcionalidade; não significa
que o custo agregado seja idêntico ao de um fluxo que abortava antes de gerar.
Não foram feitas medições com IA real, nem promessas de custo médio em produção.

## Preservação de alterações e riscos residuais

Comparação de hashes de 2867 arquivos existentes na entrada: somente os cinco arquivos
de implementação listados foram alterados nesta tarefa. Foram adicionados os dois
testes e este relatório. Alterações preexistentes nos outros arquivos foram preservadas.
O log rastreado produzido pelo emulador foi restaurado ao conteúdo inicial, previamente
verificado como limpo; a saída dos testes foi preservada em /private/tmp.

A3, as limitações previamente aprovadas dos pisos/tolerâncias, snapshots corrompidos e
as falhas gerais preexistentes permanecem fora do escopo. A suíte geral do aplicativo
não foi reexecutada nesta correção; suas 24 falhas e a falha de permissão do cliente
haviam sido reproduzidas independentemente na auditoria anterior e não foram corrigidas.
A aprovação é específica para homologar o escopo nutricional corrigido, não uma
certificação de que todo o repositório está verde ou uma autorização de deploy.

Classificações genéricas de erros de outros estágios, após chamadas de IA, não foram
refatoradas. Por exemplo, a falha preexistente de perfil obsoleto após revisão continua
com seu tratamento anterior. A2 foi corrigido para as causas determinísticas de
contexto e snapshot identificadas na auditoria, sem ampliar o classificador de tentativas.

## Evidências

Diretório `/private/tmp/ajfit-a1-a2-fix-20261204/`:

- `emulator.log`: suíte nutricional completa no emulador.
- `emulator-focused.log`: 18 verificações finais A1/A2.
- `functions-unit.log` e `app-scope.log`: regressões locais.
- `app-types-final.log` e `functions-types-final.log`: TypeScript.
- `independent-handler-probe.ts` e `independent-handler-results.json`: reauditoria externa.
- `scoped-fix.diff`: alterações de implementação relativas ao início desta correção.
- `before-hashes.json` e `preservation-check.json`: preservação do workspace.

**Parecer final:** A1 e A2 resolvidos; aprovado para homologação controlada. Aguardar
aprovação do usuário para qualquer etapa posterior. Nenhuma publicação foi realizada.
