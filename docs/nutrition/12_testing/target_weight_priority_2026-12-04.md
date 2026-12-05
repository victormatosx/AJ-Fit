# Prioridade do peso alvo — implementação e validação local

Data: 2026-12-04. Escopo autorizado: somente implementação e testes locais.
Não houve deploy, commit, push, publicação de Rules, migração ou operação em produção.
Documentação Expo v56 exigida pelo AGENTS.md lida antes da implementação.

## Comportamento implementado

- `resolveEnergyAdjustment`, no motor puro, compara alvo e o peso atual já resolvido.
- Alvo menor: déficit; maior: superávit; diferença dentro de ±0,1 kg inclusive: manutenção.
- Normalização da diferença em nove casas elimina ruído de ponto flutuante sem arredondar os pesos físicos.
- Alvo ausente (null/omitido): mesmas fórmulas, resultados e erros anteriores.
- Alvo inválido é rejeitado pelo motor. Não há fallback para ausência.
- Ritmo ausente usa gradual exclusivamente no caminho com alvo válido, quando necessário.
- Recomposição com alvo inferior mantém déficit fixo de 10%.
- Categoria original continua definindo proteína; gordura, carboidrato e fibra seguem suas fórmulas com as novas calorias.
- Pisos, tolerâncias, restrições e erros de inviabilidade permanecem ativos, sem endurecimento de validadores.
- Substituições usam `engineSnapshot.output.mealTargets` em todos os planos suportados, inclusive versões antigas 1.0.0/2.0.0 e planos de catálogo. Snapshot necessário inválido ou ausente gera erro controlado, sem recalcular.
- Dietas existentes não são alteradas nem recalculadas; restauração conserva snapshots.
- Prompts receberam somente instruções de autoridade das metas frente ao objetivo/alvo conflitante.

## Versões e rastreabilidade

Motor e regras energéticas: 2.0.0. Macros e distribuição: 1.0.0, preservadas.
Prompt criador: nutrition-full-plan-v4.3.0. Revisor: nutrition-independent-review-v2.
Schema da resposta, modelos, orçamento e limites de chamadas/tentativas não mudaram.

O trace mantém os campos anteriores e registra origem, alvo, diferença, tolerância,
direção solicitada, categoria energética, ritmo efetivo/origem, calorias antes do piso
e direção efetiva após o piso. O worker já persiste esse trace no mesmo snapshot;
nenhum documento, leitura ou escrita adicional foi introduzido.

## Arquivos alterados

- `docs/nutrition/03_nutrition_engine/goals_and_adjustments.md`
- `docs/nutrition/03_nutrition_engine/nutrition_engine_contract.md`
- `docs/nutrition/canonical/nutrition_rules.json`
- `functions/src/nutrition/__tests__/mealAlternative.test.ts`
- `functions/src/nutrition/__tests__/mealAlternativeAndRestore.integration.test.ts`
- `functions/src/nutrition/__tests__/prompt.test.ts`
- `functions/src/nutrition/ai/config.ts`
- `functions/src/nutrition/ai/prompt.ts`
- `functions/src/nutrition/ai/review.ts`
- `functions/src/nutrition/generation/mealAlternativeRequest.ts`
- `functions/src/nutrition/generation/mealAlternativeShared.ts`
- `functions/src/nutrition/shared/nutrition/engine/calculateEnergyTarget.ts` — cópia gerada pelo sincronizador existente, ignorada pelo Git.
- `functions/src/nutrition/shared/nutrition/engine/constants.ts` — cópia gerada pelo sincronizador existente, ignorada pelo Git.
- `functions/src/nutrition/shared/nutrition/engine/errors.ts` — cópia gerada pelo sincronizador existente, ignorada pelo Git.
- `functions/src/nutrition/shared/nutrition/engine/index.ts` — cópia gerada pelo sincronizador existente, ignorada pelo Git.
- `functions/src/nutrition/shared/nutrition/engine/validateInput.ts` — cópia gerada pelo sincronizador existente, ignorada pelo Git.
- `src/nutrition/engine/__tests__/constants.test.ts`
- `src/nutrition/engine/__tests__/index.test.ts`
- `src/nutrition/engine/calculateEnergyTarget.ts`
- `src/nutrition/engine/constants.ts`
- `src/nutrition/engine/errors.ts`
- `src/nutrition/engine/index.ts`
- `src/nutrition/engine/validateInput.ts`
- `src/nutrition/engine/__tests__/targetWeight.test.ts`
- `functions/src/nutrition/__tests__/targetWeight.integration.test.ts`
- `docs/nutrition/12_testing/target_weight_priority_2026-12-04.md`

As alterações de implementação se restringem ao motor, seleção/validação de metas
salvas nas alternativas, instruções e versões dos prompts. Os demais arquivos são
testes, documentação e cópias geradas. Nenhum arquivo que já estava modificado
pelo usuário foi alterado por esta tarefa (conferência por hashes do estado inicial).
O log rastreado do Firestore, limpo na entrada, foi restaurado após os testes;
a saída do emulador foi preservada em /private/tmp.

## Testes executados

| Verificação | Resultado |
|---|---|
| Nutrição do app, serviços, onboarding relacionado, telas/componentes nutricionais e tipos | 858 aprovados, 21 ignorados por gates de integração |
| Backend nutricional no emulador Firestore, sem testes de IA real/manuais | 439 aprovados em 32 arquivos |
| Integrações do cliente: handoff habilitado, recuperação e jornada | 9 aprovados, 1 falha preexistente; nenhum ignorado |
| TypeScript app (`node_modules/.bin/tsc --noEmit`) | Aprovado |
| TypeScript Functions (`functions/node_modules/.bin/tsc --noEmit`) | Aprovado |
| `node scripts/syncNutritionToFunctions.cjs --check` | Aprovado; zero fontes desatualizadas |
| `git diff --check` | Aprovado após remoção dos efeitos do log do emulador |
| Suíte geral do app | 8.404 aprovados, 24 falhas preexistentes, 261 ignorados |

As contagens são de execuções separadas e não devem ser somadas.
A suíte geral ocorreu antes de dois testes adicionais de preview/política, ambos
incluídos e aprovados na rodada final do escopo nutricional (858).

Os testes novos cobrem os três ritmos, objetivos conflitantes, igualdade e suas
fronteiras, conversão kg/lb, ultrapassagem do alvo, fallback, recomposição, alvo/ritmo
inválidos, objetivos ambíguos, pisos, inviabilidade e determinismo. A comparação
sem alvo cobre 12 objetivos atuais/legados, 3 ritmos, null/undefined e os dois sexos,
com igualdade exata de energia, macros e metas por refeição frente à orquestração anterior.

As integrações verificam peso da avaliação acima do questionário, trace persistido,
proteína original, um par criador/revisor simulado, rejeição de perfil obsoleto,
substituições de planos antigos/atuais/catálogo após mudança do perfil, restauração,
concorrência, correção e revisão pelos testes existentes. Snapshot corrupto/ausente
é coberto também por testes unitários do seletor de metas.

## Falhas preexistentes, fora do escopo

As mesmas 24 falhas da suíte geral foram reproduzidas em cópia isolada com os
cinco arquivos de implementação do motor restaurados ao conteúdo anterior.
As assinaturas completas das falhas coincidiram. Arquivos afetados:

- `src/components/aj/__tests__/ajMomentStructure.test.ts`
- `src/lib/__tests__/iosRestActivityStructure.test.ts`
- `src/lib/__tests__/premiumEntitlementPrecedence.test.ts`
- `src/lib/__tests__/workoutLogicIntact.test.ts`
- `src/loadProgress/__tests__/loadProgressWiring.test.ts`
- `src/screens/__tests__/editProfileFixedLayout.test.ts`
- `src/screens/__tests__/healthIntegrationScreenStructure.test.ts`
- `src/screens/__tests__/migratedScreensLifecycle.test.ts`
- `src/screens/__tests__/paywallDevOverride.test.ts`
- `src/screens/__tests__/paywallRedesignStructure.test.ts`
- `src/screens/__tests__/premiumCommercialContextFase6.test.ts`
- `src/screens/__tests__/restOverlayNextExerciseStructure.test.ts`
- `src/state/__tests__/restLiveActivityIntegrationStructure.test.ts`

A integração `nutritionClientJourney.emulator.integration.test.ts` falha com
`PERMISSION_DENIED` nas regras existentes do fluxo de diário/favoritos (linhas
1472/1515/1550 das Rules). A mesma falha foi reproduzida na cópia com o motor
anterior: 9 aprovados e 1 falha em ambas. Não alteramos Rules nem esse fluxo.
A suíte completa do repositório, portanto, não está inteiramente verde; o escopo
implementado e as 439 verificações do backend nutricional estão aprovados.

## Comparação prática

Exemplo determinístico: homem, 80 kg, 180 cm, 30 anos, sedentário, zero treinos,
ritmo moderado. RMR=1.780 kcal; TDEE=2.136 kcal em todas as linhas.

| Objetivo / alvo | Antes | Depois | Proteína depois |
|---|---:|---:|---:|
| Hipertrofia / 75 kg | 2.349,6 kcal | 1.815,6 kcal | 144 g |
| Hipertrofia / 80 kg | 2.349,6 kcal | 2.136 kcal | 144 g |
| Hipertrofia / 85 kg | 2.349,6 kcal | 2.349,6 kcal | 144 g |
| Hipertrofia / sem alvo | 2.349,6 kcal | 2.349,6 kcal | 144 g |
| Emagrecimento / 85 kg | 1.815,6 kcal | 2.349,6 kcal | 160 g |

## Custos, performance e consistência

A decisão energética é O(1) em tempo e memória; usa somente informações já carregadas.
RMR/TDEE e fórmulas nutricionais não mudaram. Não há novas Functions, dependências,
serviços, chamadas de IA, consultas ou operações de escrita. As alternativas usam
metas já lidas na transação existente. Há apenas alguns campos extras no snapshot
existente e um pequeno acréscimo textual nas instruções dos prompts.

Os limites de chamadas/tokens/modelos permanecem iguais. Isso evita custo fixo de
infraestrutura adicional, mas não garante custo médio idêntico: metas diferentes
podem afetar viabilidade e retries. Nenhuma medição de IA real foi realizada.
Os mecanismos atuais de leases, idempotência e verificação de updatedAt do perfil
foram preservados. Mudanças de avaliação durante uma geração continuam sujeitas
à consistência atual do contexto físico, sem novas leituras de revalidação.

## Riscos residuais e próxima etapa

- Pisos se aplicam à meta; tolerâncias alimentares atuais podem admitir totais inferiores
  ao piso ou ligeiramente fora da direção nominal. Limitação preexistente, preservada por decisão explícita.
- O piso pode impedir déficit/manutenção; trace registra a exceção.
- Macros inviáveis continuam retornando erro, sem ajuste silencioso de estratégia.
- Metas salvas ausentes/corruptas impedem substituição; não há reparação ou migração automática.
- Uma nova geração pode inverter direção após ultrapassar o alvo; não há histerese persistida.
- Clientes antigos podem mostrar preview anterior até atualização coordenada de app/backend.
- Comportamento probabilístico dos prompts não foi homologado com IA paga; testes usam mocks e validadores reais.
- Há as falhas preexistentes de testes documentadas acima; não foram corrigidas fora do escopo.

Não publicar automaticamente. Uma etapa posterior autorizada deve coordenar app/backend,
observar sucesso/retries/custos nos mecanismos existentes e preparar rollback energético
que mantenha a seleção de alternativas pelos snapshots. Dietas já geradas devem continuar
imutáveis. Código local pronto para revisão, sem qualquer publicação.

## Evidências locais

- /private/tmp/ajfit-target-app-scope-tests.log
- /private/tmp/ajfit-target-emulator-final.log (439 verificações backend aprovadas)
- /private/tmp/ajfit-target-client-emulator-comparison.log
- /private/tmp/ajfit-target-client-current.log
- /private/tmp/ajfit-target-client-baseline.log
- /private/tmp/ajfit-target-app-all-tests.log
- /private/tmp/ajfit-target-prechange-failures.log
- /private/tmp/ajfit-target-app-typecheck-final.log
- /private/tmp/ajfit-target-functions-typecheck-final.log
- /private/tmp/ajfit-target-weight-baseline.json (hashes iniciais)
