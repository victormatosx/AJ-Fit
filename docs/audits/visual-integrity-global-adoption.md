# Etapa 3 — Adequação global da integridade visual do AJ Fit

> **Registro histórico de investigação — não é documentação normativa vigente.**
> O contrato atual (o que vale hoje, para qualquer tela nova) está em
> `docs/23_navegacao_e_lifecycle.md` (navegação/lifecycle dentro do
> `AppShell`, §§1-21) e `docs/26_bootstrap_e_navegacao_raiz.md`
> (gate de navegação raiz). Este arquivo preserva o diagnóstico e as
> decisões tomadas nesta rodada específica — útil para entender POR QUE
> uma regra existe, não para decidir o que uma tela nova deve fazer.

- **Data:** 2026-12-21/22.
- **Branch:** `main`, nenhum commit criado.
- **Gatilho:** validação manual pós-Etapa 2.3 aprovou as telas principais de Treino e Dieta. Autorização explícita para iniciar a Etapa 3 — adequação global, investigação + implementação, não apenas auditoria.
- **Método desta rodada:** 6 agentes de investigação paralelos, cada um lendo primeiro os relatórios/documentos das etapas anteriores (para não redescobrir o que já estava resolvido) e então o código ATUAL dos arquivos atribuídos, com instrução explícita de reclassificar como "HIPÓTESE" tudo que a Etapa 1 havia marcado assim (leitura estática, não confirmada) em vez de aceitar como fato. Cada achado reportado abaixo é rastreável a um arquivo:linha específico citado pelo agente correspondente; nenhum item foi aceito sem essa citação.

---

## Resumo executivo

- **Telas/componentes de tela no inventário:** 69 (contagem herdada e reconfirmada da Etapa 1 — `docs/audits/visual-integrity-and-navigation-audit.md` §6).
- **Investigadas a fundo nesta rodada (leitura completa do código atual, não apenas reafirmação da Etapa 1):** 24 — as 14 da lista de prioridade do usuário, mais `NutritionLibraryScreen`, `NutritionProfileScreen`, `MealDetailsScreen`, `EvolutionCelebration`, `OnboardingFunnelScreen`/`QuestionStepScreen`, `AppState.tsx` (reset de identidade), e as 3 checagens pontuais de fundação em `NutritionShell.tsx`/`nutritionDiary.ts`.
- **Já corretas (nenhuma correção necessária):** 18 das 24 investigadas — `WorkoutSummaryScreen` (lógica própria), `WorkoutSwapPreviewScreen`, `TreinoAgendaSheet`, `FoodSearchScreen`, `BarcodeScannerModal`, `NutritionProfileScreen`, `MealDetailsScreen`, `StreakEvolveScreen`, `PhotoCompareScreen`, `EvolutionUnlockScreen`, `NewPlanRevealScreen`, `EvolutionCelebration`, `AnalyzingScreen`, `PlanReadyScreen`, `SocialProofScreen`, `OnboardingScreen`, `OnboardingFunnelScreen`/`QuestionStepScreen`, `PaywallScreen`.
- **Corrigidas nesta rodada:** 6 — `NutritionWeeklySummaryScreen` (via composição em `NutritionShell.tsx`), `NutritionLibraryScreen`, `PersonalRecordsSection.tsx` (usado por `WorkoutSummaryScreen`), `TreinoWorkoutDetailSheet`, mais as 2 ressalvas de fundação fechadas em `todayDiary`/`diaryDay` (retry inalcançável após erro definitivo tardio; corrida A→B→A).
- **Com pendência confirmada e NÃO corrigida nesta rodada:** 0 — todo problema confirmado foi corrigido; nenhuma correção foi adiada por decisão de produto pendente nesta etapa.
- **Validadas em runtime (dispositivo real) nesta rodada:** 0 — como nas etapas anteriores, não houve acesso a um dispositivo/emulador real nesta sessão de implementação; toda a investigação e correção é por leitura/raciocínio de código. Ver §"Checklist de validação manual" para o caminho de confirmação.
- **Não investigadas a fundo nesta rodada (inventário reconciliado, classificação herdada de etapas anteriores):** 45 — a maioria das abas principais/overlays "auditados" (Home, Progress, Profile, Settings, Assessment, etc.) e o fluxo de suporte, que a Etapa 1 já havia lido estaticamente sem achado de alto risco, e que não constavam na lista de prioridade desta etapa. Ver §"Matriz individual" para status herdado de cada uma.

---

## Matriz individual de telas

Legenda de **Status técnico**: `OK` = já correta, nenhuma mudança. `CORRIGIDA` = problema confirmado e corrigido nesta rodada. `HERDADO` = não investigada a fundo nesta rodada; status reportado é o da Etapa 1 (leitura estática, "nenhum achado de alto risco" ou já tratado em etapa anterior).

Legenda de **Validação visual**: `NÃO VALIDADA` = nenhuma tela desta rodada foi validada em dispositivo ainda. Nenhuma marcação diferente é usada — ver ressalva no fechamento.

### Telas investigadas a fundo nesta rodada

| Tela | Lifecycle | Fontes assíncronas | Status técnico | Pendências |
|---|---|---|---|---|
| `src/components/workoutSummary/WorkoutSummaryScreen.tsx` | Montagem fresca por `key={executionId}` (`AppShell.tsx:2758`) | `useWorkoutSummaryData` (derivado em memória, sem leitura própria) | OK (lógica própria) — ver `PersonalRecordsSection` abaixo | Nenhuma |
| `src/components/workoutSummary/PersonalRecordsSection.tsx` | Filho de `WorkoutSummaryScreen` | Nenhuma (recebe `loadProgressStatus` já resolvido) | **CORRIGIDA** | Nenhuma |
| `src/screens/WorkoutSwapPreviewScreen.tsx` | Montagem fresca, não `PersistentScreen` (deliberado) | Nenhuma — props já congeladas antes da ativação | OK | Nenhuma |
| `src/screens/TreinoAgendaSheet.tsx` | Montagem condicional direta em `AppShell.tsx` (unmount imediato se `tab` muda) | Nenhuma — todas as props já resolvidas | OK | Nenhuma |
| `src/screens/TreinoWorkoutDetailSheet.tsx` | Montado por `detailWorkout` (estado local de `TreinoScreen`), renderiza `<Modal>` nativo | Nenhuma | **CORRIGIDA** | Nenhuma |
| `src/screens/nutrition/NutritionWeeklySummaryScreen.tsx` | Mount fresco só com `route.name === 'weekly'` | `weeklyLogs`/`weeklyWeight` via `NutritionShell` | **CORRIGIDA** (na composição em `NutritionShell.tsx`, não no componente) | Nenhuma |
| `src/screens/nutrition/FoodSearchScreen.tsx` | Sibling sempre montado, `visible` alterna | Busca de catálogo (própria `searchRequestRef`), `customFoods`/`favoriteFoodViews` (secundário) | OK (risco teórico de baixa severidade em `customFoods`/`favoriteFoodViews`, não confirmado como alcançável) | Nenhuma |
| `src/screens/nutrition/BarcodeScannerModal.tsx` | Sibling sempre montado, `visible` alterna; desmonta de verdade (`return null`) quando oculto | Resolução de código de barras (`requestIdRef` guardado) | OK | Nenhuma |
| `src/screens/nutrition/NutritionLibraryScreen.tsx` | Sibling sempre montado, `visible` alterna | `myFoods`/`favFoods`/`myRecipes`/`favRecipes` (paginadas, lazy por aba) | **CORRIGIDA** | Nenhuma |
| `src/screens/nutrition/NutritionProfileScreen.tsx` | Mount fresco só com `route.name === 'profile'` | Nenhuma própria — `profile` já resolvido ao ser alcançável | OK | Nenhuma |
| `src/screens/nutrition/MealDetailsScreen.tsx` | Sempre montado quando `plan` existe; `<Modal visible={meal != null}>` | Nenhuma — depende só de `plan` (já resolvido) | OK | Nenhuma |
| `src/components/streak/StreakEvolveScreen.tsx` | Mount condicional em `AppShell.tsx`, sem `key` | Nenhuma — `celebration` já resolvido | OK (risco teórico não alcançável: reset de identidade é por efeito, não por `key`) | Nenhuma |
| `src/components/photoVault/PhotoCompareScreen.tsx` | `<Modal visible>`, permanece montado | `photoVaultCompareController` (token de geração próprio) | OK | Nenhuma |
| `src/screens/EvolutionUnlockScreen.tsx` | `<Modal>` em `AppShell.tsx`, gated por `showEvolutionUnlock` | Nenhuma — puramente apresentacional | OK | Nenhuma |
| `src/screens/NewPlanRevealScreen.tsx` | Mount condicional em `AppShell.tsx` | Nenhuma — snapshot congelado por `onStart` | OK | Nenhuma |
| `src/components/evolution/EvolutionCelebration.tsx` | Mount condicional em `AppShell.tsx` | Nenhuma | OK (risco teórico de baixa severidade, só via painel de debug `__DEV__`) | Nenhuma |
| `src/screens/OnboardingScreen.tsx` | Fluxo de onboarding, mount fresco | Nenhuma | OK | Nenhuma |
| `src/screens/AnalyzingScreen.tsx` | Mount fresco por `switch` do funil | `prepareWorkoutProgramLocally` (síncrono, local — sem job/status externo) | OK — estruturalmente não pode reproduzir o bug da Dieta (sem campo persistente externo análogo) | Nenhuma |
| `src/screens/PlanReadyScreen.tsx` | Mount fresco por `switch` do funil | Nenhuma — cálculo síncrono no render | OK | Nenhuma |
| `src/screens/SocialProofScreen.tsx` | Mount fresco por `switch` do funil | Nenhuma | OK | Nenhuma |
| `src/screens/OnboardingFunnelScreen.tsx` / `QuestionStepScreen` | Remount por `key={currentStepId}` (deliberado) | Nenhuma — respostas vivem em `AppState`, não no componente | OK, sem regressão | Nenhuma |
| `src/screens/PaywallScreen.tsx` | Dois sites de montagem (root-gate e overlay de `AppShell`) | Ofertas/preços via `SubscriptionContext` | OK — duplicação estrutural ainda existe mas documentada e sem divergência de comportamento | Nenhuma (risco de manutenção, não funcional) |
| `src/screens/nutrition/NutritionShell.tsx` — `todayDiary` | `PersistentScreen` (`key={uid}`) | `subscribeToDiaryDay` | **CORRIGIDA** (2 ressalvas de fundação) | Nenhuma |
| `src/screens/nutrition/NutritionShell.tsx` — `diaryDay` (modal) | Efeito interno, `visible`/`diaryDate` como deps | `subscribeToDiaryDay` | **CORRIGIDA** (mesma corrida A→B→A) | Nenhuma |

### Demais telas do inventário (não investigadas a fundo nesta rodada — status herdado)

A tabela abaixo reconcilia o inventário completo da Etapa 1 com o código atual (nenhum arquivo foi removido do app desde então; nenhuma tela nova de peso foi adicionada fora das já cobertas acima). Nenhuma foi migrada ou alterada nesta rodada — consistente com a instrução de não iniciar migração onde já existe um mecanismo correto e equivalente, e com a priorização explícita da lista de 14 telas.

| Grupo | Telas | Status herdado (Etapa 1/2/2.1/2.2/2.3) |
|---|---|---|
| Abas principais | `HomeScreen.tsx` (+`AppShell.tsx`), `TreinoScreen.tsx`, `ProgressScreen.tsx`, `ProfileScreen.tsx`, `NutritionShell.tsx` (home) | Home: referência (`homeInitialReadiness`, já hardenizado). Treino: **corrigido na Etapa 2.3** (`isWorkoutScheduleLoading`). Dieta: **corrigida nas Etapas 2–2.3**. Progress/Profile: Etapa 1 não encontrou achado de alto risco. |
| Overlays "auditados" | `AssessmentScreen`, `SettingsScreen`, `NotificationSettingsScreen`, `SecurityScreen`, `ChangePasswordScreen`, `DeleteAccountScreen`, `EditProfileScreen`, `SubscriptionCenterScreen`, `MyPlanScreen` | Migrados deliberadamente em correções anteriores a esta auditoria (`PersistentScreen` prewarm+materializado); Etapa 1 não encontrou achado de alto risco. |
| Fluxo de suporte | `HelpCenterScreen`, `HelpArticleScreen`, `SupportFormScreen`, `SupportCasesScreen`, `SupportCaseDetailScreen`, `SupportSuccessScreen` | Etapa 1: nenhum achado de alto risco; `SupportSuccessScreen` é exceção deliberada (fluxo one-shot). |
| Execução de treino | `WorkoutScreen.tsx` | Exceção deliberada e documentada (remount por `key={executionId}`); Etapa 1: por design, não é bug. |
| Onboarding (demais passos) | `AjFitProgressInterstitialScreen`, `EvolutionInterstitialScreen`, `GuidedWorkoutInterstitialScreen`, `HealthIntegrationOnboardingScreen`, `MethodologyInterstitialScreen`, `NameStepScreen`, `NotificationPermissionOnboardingScreen`, `WelcomeInterstitialScreen` | Remount por passo (`key={currentStepId}`), mesmo mecanismo confirmado OK para `QuestionStepScreen` nesta rodada; telas individuais não relidas nesta rodada. |
| Outras telas de Perfil/Conta | `AccountSettingsScreen`, `ConnectedAppsScreen`, `ConsistencyScreen`, `EvolutionUnlockScreen` (coberta acima), `HealthIntegrationScreen`, `ProgressPhotosScreen` | Etapa 1: nenhum achado de alto risco. |
| Auth/root gate | `AuthScreen.tsx` | Etapa 1: nenhum achado de alto risco. |

**Nota de honestidade metodológica:** a coluna "Status herdado" acima NÃO é uma reafirmação de investigação nesta etapa — é a classificação já registrada em `docs/audits/visual-integrity-and-navigation-audit.md` §7, explicitamente rotulada lá como leitura estática sem confirmação visual. Está incluída aqui apenas para que o inventário completo (69 telas) esteja reconciliado num único lugar, não para implicar que foi revalidada agora.

---

## Correções

### 1. `NutritionWeeklySummaryScreen` — flash de "semana vazia" + erro transiente descarta conteúdo válido

- **Causa raiz:** `weeklyLogs`/`weeklyLoaded` (em `NutritionShell.tsx`) não tinham tag de identidade (owner-key) nem classificação de erro definitivo-vs-transiente, ao contrário de `todayDiary`/`diaryDay`. Trocar de semana (`onPreviousWeek`/`onNextWeek`) setava `weeklyLoaded=false` só DENTRO do efeito (pós-commit) — o render imediatamente seguinte à troca ainda tinha o `weeklyLogs` da semana ANTERIOR pareado com um `weeklyLoaded=true` obsoleto, alimentado em `buildNutritionWeeklySummary` com as datas da NOVA semana — lido como uma semana inteiramente "vazia" (nenhum dia com log) por um render, nunca como "carregando". Um erro TRANSIENTE posterior também setava `weeklyError=true` incondicionalmente, que sozinho decidia a branch de erro da tela — descartando um resumo já resolvido e válido em vez de retê-lo.
- **Severidade:** Média — visível ao navegar entre semanas na aba de resumo semanal; não bloqueia nenhum fluxo de negócio.
- **Sequência incorreta anterior:** usuário navega para a semana anterior → app mostra "nenhum dia registrado" para TODOS os dias da nova semana por um render → dados reais aparecem. Ou: erro de rede transitório após o resumo já carregado → tela inteira vira estado de erro, descartando o resumo real.
- **Comportamento posterior:** owner-key (`weeklyLogsOwnerKey`/`weeklyLogsCurrentKey`, mesmo padrão de `todayDiaryOwnerKey`) garante que `weeklyLogsForConsumers` só reflete a semana atual; classificação via `isDefinitiveFirestoreError` invalida em erro definitivo, mas um erro transiente após dados resolvidos (`weeklyErrorForConsumers = weeklyError && weeklyLogsIsCurrent && !weeklyLoadedForConsumers`) nunca mais sobrepõe um resumo já válido. `cancelled` guard fecha a mesma classe de corrida A→B→A já corrigida para `todayDiary`.
- **Arquivos alterados:** `src/screens/nutrition/NutritionShell.tsx`.
- **Evidências:** linhas do efeito de `subscribeToDiaryWeek`, `weeklyLogsForConsumers`/`weeklyLoadedForConsumers`/`weeklyErrorForConsumers`, e os 3 pontos de consumo (`NutritionWeeklySummaryScreen`'s `loading`/`error` props, `NutritionHomeState`'s `weeklyLoading`).
- **Testes de regressão:** `src/screens/__tests__/navigationOptimizationStructure.test.ts` (estrutural — confirma a fiação exata). Classificado explicitamente como teste estrutural, não comportamental — não há harness de render real para `NutritionShell.tsx` neste projeto (arquivo depende de `react-native`, fora do escopo do Vitest configurado).

### 2. `NutritionLibraryScreen` — flash de "nenhum item" em toda abertura (abas Foods/Recipes)

- **Causa raiz:** `foodsSourceLoading`/`recipesSourceLoading` dependiam só de `myFoodsLoading`/`myRecipesLoading`, que só viram `true` DENTRO do efeito que dispara o fetch — um render após a aba abrir/mudar. Nesse primeiro render, `myFoods.length === 0` sozinho caía na branch de `EmptyNutritionState` ("Nenhum alimento encontrado"), antes do spinner assumir.
- **Severidade:** Baixa — cosmético, mas reproduzível em toda abertura da Biblioteca (aba padrão = Foods).
- **Sequência incorreta anterior:** abrir "Minha Biblioteca" → "Nenhum alimento encontrado" por um render → spinner → lista real.
- **Comportamento posterior:** extraída a decisão para uma função pura testável, `librarySourceLoading` (`src/nutrition/ui/libraryModel.ts`), que trata "não carregado E não erro" como pendente independentemente de `loading` já ter disparado — cobre exatamente a janela entre abrir a aba e o efeito rodar.
- **Arquivos alterados:** `src/nutrition/ui/libraryModel.ts` (nova função), `src/screens/nutrition/NutritionLibraryScreen.tsx` (usa a função em vez da expressão inline).
- **Testes de regressão:** `src/nutrition/ui/__tests__/libraryModel.test.ts` — **comportamental, função pura**, 6 casos (incluindo a reprodução exata do bug e o caso "erro nunca fica preso em loading"). `src/screens/nutrition/__tests__/nutritionLibraryEtapa9.test.ts` — estrutural (confirma a fiação).

### 3. `PersonalRecordsSection.tsx` (usado por `WorkoutSummaryScreen`) — animação de skeleton sem guarda de tela ativa

- **Causa raiz:** `withRepeat(..., -1)` sem checagem de `useIsScreenActive()`. `WorkoutScreen` permanece montado (opacidade 0/`pointerEvents` none) em vez de desmontar ao sair da aba Treino — o loop infinito continuava rodando indefinidamente fora de tela se o usuário saísse enquanto um PR ainda carregava.
- **Severidade:** Baixa — desperdício de CPU/GPU em segundo plano, não é vazamento visual (a opacidade 0 já esconde de fato).
- **Sequência incorreta anterior:** nenhuma incorreção VISÍVEL — o loop simplesmente nunca parava de rodar fora de tela.
- **Comportamento posterior:** mesmo padrão já usado por `NutritionPrimitives.tsx`'s `SkeletonBlock` — `useIsScreenActive()` gateia o início do loop; `cancelAnimation` para explicitamente ao desativar.
- **Arquivos alterados:** `src/components/workoutSummary/PersonalRecordsSection.tsx`.
- **Testes de regressão:** `src/components/workoutSummary/__tests__/workoutSummaryLayoutStability.test.ts` — estrutural (confirma a guarda e a ordem: desativado nunca sequer agenda o loop).

### 4. `TreinoWorkoutDetailSheet` — Modal nativo pode flutuar sobre a aba errada

- **Causa raiz:** `TreinoWorkoutDetailSheet` renderiza um `<Modal>` nativo, que apresenta por um host nativo PRÓPRIO — não herda a opacidade/`pointerEvents` que `PersistentScreen` aplica à árvore JS de `TreinoScreen` quando ela fica inativa (`inactiveMode="materialized"`). Nada em `TreinoScreen.tsx` fechava `detailWorkout` ao desativar. Um `setTab(...)` disparado por push/deep-link (os branches `campaign-tab`/`nutrition-tab` em `AppShell.tsx`, sem a guarda `if (overlayOpen) return;` que o branch `active-workout` já tem) enquanto o sheet estava aberto deixava o Modal flutuando, totalmente interativo, sobre a aba para a qual o usuário acabou de ser levado.
- **Severidade:** Média — requer um push/deep-link chegando com o sheet aberto (janela estreita, mas real e rastreável no código).
- **Sequência incorreta anterior:** usuário abre "Próximos treinos" → notificação/deep-link troca de aba → o sheet de detalhe do treino continua visível e interativo sobre a nova aba.
- **Comportamento posterior:** `TreinoScreen` usa `useScreenFocusEffect(() => () => setDetailWorkout(null))` — mesmo idioma que `ProgressScreen` já usa para seu próprio teardown (`() => () => lockVault()`) — fechando o sheet exatamente quando a tela se torna inativa.
- **Arquivos alterados:** `src/screens/TreinoScreen.tsx`.
- **Testes de regressão:** `src/screens/__tests__/treinoWorkoutDetailSheetLifecycle.test.ts` (novo arquivo) — estrutural.

### 5. Fundação — `todayDiary`: retry inalcançável após um erro terminal tardio

- **Causa raiz:** `resolveTodayDiarySource` fixava o status em `'resolved'` para sempre, para aquela identidade, uma vez que `loaded` tivesse se tornado `true` — um erro terminal POSTERIOR nunca tinha como aparecer no `TodayDiarySource` retornado. `NutritionHomeScreen` só mostrava `onRetryTodayDiary`/`NutritionErrorState` quando `diaryStatus === 'error'`, que nunca mais era alcançável depois de qualquer carregamento bem-sucedido. Sem pull-to-refresh, sem indicador de conectividade, sem fechar/reabrir a aba (mantida viva por `PersistentScreen`) — o único jeito de reabrir a assinatura era uma troca de dia (virada de meia-noite) ou de conta.
- **Severidade:** Média — dado real mas congelado, exibido como se estivesse vivo, sem indicação ao usuário.
- **Sequência incorreta anterior:** diário carrega normalmente → listener morre num erro transiente mais tarde → a tela continua mostrando os mesmos números para sempre, sem nenhum sinal de que novas edições (de outro dispositivo, por exemplo) nunca mais vão refletir, e sem forma de forçar uma nova tentativa.
- **Comportamento posterior:** `TodayDiarySource`'s variante `'resolved'` ganhou um campo `stale: boolean` (`args.loaded && args.error`); `NutritionHomeScreen` mostra um aviso discreto + "Tentar novamente" (reaproveitando `onRetryTodayDiary`/`todayDiaryRetryKey` já existentes) junto ao resumo retido — o dado real continua visível, aditivamente.
- **Arquivos alterados:** `src/nutrition/ui/homePresentation.ts`, `src/screens/nutrition/NutritionHomeScreen.tsx`, chaves i18n `home.todayDiaryStale.*` (pt-BR/en/es).
- **Testes de regressão:** `src/nutrition/ui/__tests__/homePresentation.test.ts` — **comportamental, função pura**: `resolveTodayDiarySource` com `loaded:true, error:true` agora produz `stale:true` (2 casos atualizados + 1 caso novo "loaded sem erro não é stale"); `deriveNutritionHomePresentation`'s novo caso `diaryStale` (dado retido + flag correta).

### 6. Fundação — corrida A→B→A entre subscrições com a mesma chave de identidade

- **Causa raiz:** o SDK do Firestore despacha (de)registro de listeners por uma fila assíncrona interna serializada — `unsubscribe()` apenas ENFILEIRA a remoção, não garante sincronicamente que nenhum callback a mais dispare. Uma sequência rápida A→B→A no MESMO uid (ex.: botões prev/next do modal do Diário, ou `todayKey` regredindo numa virada de fuso) pode produzir duas subscrições "A" com a MESMA chave derivada por string (`${uid}:${data}`) — a comparação de owner-key sozinha não distingue as duas. O callback tardio da PRIMEIRA subscrição "A" podia ser aceito como pertencente à TERCEIRA (atual).
- **Severidade:** Baixa-Média — exige navegação rápida o bastante para colidir com a fila interna do SDK; não confirmada como reproduzível no dispositivo (mecanismo confirmado via leitura do SDK instalado, não observado em runtime).
- **Sequência incorreta anterior:** dado obsoleto de uma subscrição já superada reaparecendo sob a identidade atual.
- **Comportamento posterior:** uma flag `cancelled` fechada sobre cada INVOCAÇÃO do efeito (não sobre a chave de string) — nunca colide entre duas invocações distintas, mesmo quando a chave delas é igual. Mesmo idioma já usado por `resolveNutritionPhysicalContext` no projeto.
- **Arquivos alterados:** `src/screens/nutrition/NutritionShell.tsx` (efeitos de `todayDiary` e `diaryDay`; o mesmo guard foi aplicado também ao efeito de `weeklyLogs`, corrigido junto no item 1, por consistência).
- **Testes de regressão:** `src/screens/__tests__/navigationOptimizationStructure.test.ts` — estrutural. **Limitação explícita:** uma reprodução comportamental genuína exigiria simular a fila assíncrona interna do SDK do Firestore com timing preciso de efeitos React reais — fora do que o harness de testes deste projeto (Vitest, sem runtime React Native) consegue fazer sem um investimento desproporcional ao risco. Classificado honestamente como estrutural, não comportamental.

---

## Impactos

- **Performance:** nenhum atraso artificial introduzido em nenhuma correção. A correção do Treino (Etapa 2.3, não desta rodada) e as 6 correções desta rodada mudam apenas QUANDO/COMO um estado existente é lido ou uma animação já existente é ligada/desligada — nunca adicionam um novo estado de espera.
- **Navegação:** inalterada — nenhuma correção toca roteamento, `PersistentScreen`, ou feedback de toque/botão.
- **Memória:** desprezível — +2 `useState` (`weeklyLogsOwnerKey` e reaproveitamento de padrão já existente), 1 `cancelled` por invocação de efeito (variável local, sem retenção).
- **Firebase:** **zero consultas ou listeners novos** em qualquer correção desta rodada. Todas as 6 correções operam sobre assinaturas/consultas já existentes.
- **Quantidade de listeners:** inalterada.
- **Dependências:** nenhuma nova.
- **Riscos de regressão:** baixos — cada correção reutiliza um mecanismo já validado em outro lugar do código (owner-key tags, `isDefinitiveFirestoreError`, `useIsScreenActive`, `useScreenFocusEffect`, `cancelled` guard) em vez de introduzir um padrão novo. O maior risco teórico é a mudança de referência estável (`EMPTY_WEEKLY_LOGS`) para `weeklyLogsForConsumers` — mitigado por typecheck + lint limpos (sem warnings de `exhaustive-deps` remanescentes) + suíte completa passando.

---

## Encerramento

### Resultado dos testes

- `npx vitest run`: **698 arquivos de teste, 9623 testes, 0 falhas** (29/413 arquivos/testes skipped, pré-existentes, não relacionados a esta rodada).
- `npx tsc --noEmit`: sem erros.
- Lint (todos os arquivos modificados/novos desta rodada): **0 erros**, 2 avisos pré-existentes e não relacionados (`setUsingFavoriteId` não utilizado, dependências de um `useEffect` de analytics já assim antes desta rodada).
- Auditoria de i18n (`npm run i18n:audit`): **0 problemas bloqueantes**; os "hardcodes suspeitos" reportados são todos pré-existentes, exclusivos de ferramentas `__DEV__`/telas de suporte já sinalizadas em rodadas anteriores — nenhum novo.

### Limitações

1. **Nenhuma validação em runtime/dispositivo real foi realizada nesta sessão de implementação.** Toda investigação e correção desta etapa foi por leitura e raciocínio de código, não por reprodução visual. Isso é consistente com as etapas anteriores (o impedimento de automação via ADB já havia sido documentado e abandonado por instrução explícita sua).
2. **24 de 69 telas do inventário foram investigadas a fundo nesta rodada.** As 45 restantes carregam a classificação estática da Etapa 1 (a maioria "nenhum achado de alto risco"), não uma reconfirmação desta etapa — ver a nota de honestidade metodológica na matriz acima.
3. **O item "corrida A→B→A" (correção #6) não tem teste comportamental genuíno** — apenas estrutural, pela limitação de harness já explicada.
4. **Nenhum problema confirmado ficou sem correção nesta rodada** — não há "decisão de produto pendente" nem "lacuna deliberadamente aberta" desta vez, ao contrário de rodadas anteriores.

### Checklist de validação manual

Pré-requisitos: build de desenvolvimento rodando, conta de teste com histórico de nutrição (múltiplas semanas de diário, pelo menos um item na Biblioteca), e idealmente uma forma de simular um push/deep-link enquanto navega o Treino.

1. **Resumo semanal — troca de semana:** na aba Dieta → "Resumo semanal", navegue para a semana anterior e para a seguinte repetidamente, rápido. Nenhum dia deve aparecer momentaneamente "sem registro" antes de mostrar o valor real da semana certa.
2. **Resumo semanal — erro transitório:** com o resumo já carregado, desligue a rede brevemente e religue. O resumo não deve sumir/virar tela de erro só por essa interrupção transitória (se já tinha carregado antes).
3. **Biblioteca — abertura:** abra "Minha Biblioteca" (aba Foods, padrão) várias vezes seguidas (abrir/fechar). Não deve aparecer "Nenhum alimento encontrado" nem por um instante antes do spinner, quando você sabe que tem alimentos cadastrados.
4. **Resumo pós-treino — PR ainda carregando, saída rápida:** complete um treino com recordes pessoais, e ANTES da seção de recordes terminar de carregar, saia rapidamente para outra aba e volte. Não deve haver nenhum artefato visual (a animação deve estar pausada enquanto você não está vendo a tela — não há como confirmar isso visualmente, é um efeito de bastidor; confirme apenas que ao voltar a seção aparece corretamente).
5. **Treino — sheet de detalhe + notificação:** abra "Próximos treinos" → toque em um treino para abrir o detalhe (a sheet). Enquanto ela está aberta, dispare (ou simule) uma notificação push de campanha/nutrição e toque nela. A navegação deve ir para a aba correta SEM a sheet de detalhe do treino continuar visível por cima.
6. **Diário — troca rápida de data:** no modal do Diário, use os botões de dia anterior/seguinte repetidamente e rápido, terminando de volta no dia inicial. Os dados mostrados devem sempre corresponder à data exibida no cabeçalho, nunca a de um dia anterior.
7. **Diário — erro tardio após carregar (today):** com o resumo de hoje já visível na Home de Nutrição, force um erro de rede breve. Deve aparecer um pequeno aviso "Pode haver atualizações pendentes" com "Tentar novamente" perto do anel, SEM que os números já mostrados desapareçam.

**Este checklist não substitui a aprovação — nenhuma tela desta rodada deve ser considerada validada até você confirmar manualmente.**

### Pendências reais

- Validação visual completa no dispositivo (todos os 7 itens do checklist acima).
- As 45 telas não investigadas a fundo nesta rodada permanecem como estavam — nenhuma ação pendente aberta sobre elas além de "poderiam ser investigadas em uma rodada futura, se desejado".

### Estado final do Git

```
Branch: main
Nenhum commit criado.

Modificados/novos nesta rodada (Etapa 3):
  src/nutrition/ui/homePresentation.ts
  src/nutrition/ui/__tests__/homePresentation.test.ts
  src/nutrition/ui/libraryModel.ts
  src/nutrition/ui/__tests__/libraryModel.test.ts
  src/screens/nutrition/NutritionShell.tsx
  src/screens/nutrition/NutritionHomeScreen.tsx
  src/screens/nutrition/NutritionLibraryScreen.tsx
  src/screens/nutrition/__tests__/nutritionLibraryEtapa9.test.ts
  src/screens/nutrition/__tests__/nutritionShellRegression.test.ts
  src/components/workoutSummary/PersonalRecordsSection.tsx
  src/components/workoutSummary/__tests__/workoutSummaryLayoutStability.test.ts
  src/screens/TreinoScreen.tsx
  src/screens/__tests__/treinoWorkoutDetailSheetLifecycle.test.ts (novo)
  src/screens/__tests__/navigationOptimizationStructure.test.ts
  src/i18n/resources/{pt-BR,en,es}/nutrition.json

Artefatos das etapas anteriores (Etapa 1, 2, 2.1, 2.2, 2.3) permanecem presentes e preservados:
  docs/audits/visual-integrity-and-navigation-audit.md
  docs/audits/visual-integrity-foundation-implementation.md
  docs/audits/visual-integrity-foundation-hardening.md
  docs/audits/visual-integrity-global-adoption.md (este arquivo)
```

### Recomendação sobre a prontidão para a Etapa 4 (revisada na Etapa 3.1 abaixo)

Ver §"Recomendação final" ao final da Etapa 3.1 — a avaliação abaixo substitui esta.

---

# Etapa 3.1 — Conclusão da adequação global

- **Data:** 2026-12-22.
- **Branch:** `main`, nenhum commit criado.
- **Gatilho:** revisão da Etapa 3 aprovou tecnicamente as 6 correções realizadas, mas apontou que o escopo original ("investigar todas as telas") não estava cumprido — apenas 24 de 69 telas tinham investigação de fato, e três ressalvas de fundação (cache vazio, recuperação do resumo semanal, testes comportamentais) não tinham conclusão explícita. Esta etapa completa a investigação restante, fecha as três ressalvas e reconcilia o inventário em categorias inequívocas.
- **Método:** 6 novos agentes de investigação paralelos cobrindo as telas restantes (Home/Progress, Settings/Conta, Suporte+Auth, onboarding restante, `WorkoutScreen` de execução, telas/modais de Nutrição restantes), cada um lendo primeiro os relatórios anteriores para não repetir investigação já feita, e instruído a aplicar profundidade proporcional ao risco/complexidade de cada tela.

---

## 1. Investigação completa — telas restantes

Das 45 telas que a Etapa 3 havia deixado com classificação herdada da Etapa 1, todas foram agora investigadas a fundo pelos 6 agentes desta rodada, usando as mesmas dimensões do contrato global (lifecycle, estados iniciais/intermediários, prontidão assíncrona, retenção durante revalidação, identidade, erros/recuperação, callbacks obsoletos, modais nativos, animações em telas inativas, dados via props, deslocamentos de layout).

**Resultado agregado:**
- **Já corretas, sem ressalva:** 34 telas (Home/Progress/Profile/Settings/Security/ChangePassword/DeleteAccount/ConnectedApps/NotificationSettings/MyPlan/AccountSettings/HelpCenter/HelpArticle/SupportForm/SupportCases/SupportSuccess/Auth + todos os 8 interstícios de onboarding restantes + `WorkoutScreen` de execução + `NutritionGeneratingScreen`/`NutritionPlanScreen`/`MealAlternativeResultScreen`/`MealFeedbackSheet`).
- **Já corretas, com ressalva teórica não confirmada como alcançável (não corrigidas, por instrução explícita de só corrigir problemas confirmados):** `EditProfileScreen`, `DeleteAccountScreen`, `SubscriptionCenterScreen` (ausência de `key={uid}` defensivo — mesma classe teórica já documentada para `StreakEvolveScreen`/`EvolutionCelebration` na Etapa 3), `NutritionPlanHistoryScreen` (falta de `onDismiss` no Modal, sem estado local para perder).
- **Confirmadas e corrigidas nesta rodada:** 6 problemas reais (detalhados em §2 abaixo) — `FoodQuantityModal`/`RecipeQuantityModal`, `CreateCustomFoodScreen`, `CreateRecipeScreen`, `SupportCaseDetailScreen`, `HealthIntegrationScreen`, e o mesmo padrão de animação sem guarda (`AssessmentScreen`'s `Spinner`, mesma classe já corrigida em `PersonalRecordsSection` na Etapa 3).
- **Investigada e refutada como falso positivo (ver §1.1 abaixo):** `HomeScreen`/`AppShellContent` — um agente reportou um vazamento de dados entre contas, mas a verificação direta confirmou que o mecanismo já existente (`<RestSessionProvider key={user?.uid ?? 'signed-out'}>` em `AppShell.tsx`, que envolve `AppShellContent` inteiro, incluindo todos os hooks de dados da Home citados) já remonta esse subtree inteiro a cada troca de uid — o achado não resiste à leitura exata da árvore de componentes.

### 1.1 Nota sobre verificação de agentes — um falso positivo encontrado e descartado

Um dos seis agentes desta rodada reportou "problema confirmado": a Home não teria proteção de identidade porque `useHomeInitialVisualReady` (e vários outros hooks) resetam seu estado apenas dentro de um `useEffect` com depend reve, não durante o render. Essa análise, isolada, está correta — mas o agente não verificou onde esses hooks são efetivamente chamados. Confirmado por leitura direta: `AppShellContent` (que chama `useHomeInitialVisualReady`, `useWorkoutActivitySnapshot`, `useWorkoutEvolution`, `useFrequencyWindow`, `useHomeStreak`, `useDailyActivityStreak` diretamente no corpo da função) é o ÚNICO filho de `<RestSessionProvider key={user?.uid ?? 'signed-out'}>` em `AppShell.tsx`. Por definição do algoritmo de reconciliação do React, uma mudança de `key` desmonta o elemento INTEIRO (e toda a sua subárvore) e monta uma instância nova — ou seja, `AppShellContent`, e cada hook chamado dentro dele, já remonta do zero a cada troca de `user?.uid`, exatamente como `NutritionShell` já faz com sua própria key. Nenhuma correção foi aplicada porque não há problema real a corrigir — mas o achado fica registrado aqui, incluindo por que foi descartado, em vez de simplesmente omitido, para que a verificação seja auditável por quem revisar este relatório depois.

---

## 2. Correções confirmadas e aplicadas nesta rodada

### 2.1 `FoodQuantityModal`/`RecipeQuantityModal` — flash do item anterior ao trocar de alimento/receita

- **Causa raiz:** o reset de `gramsText`/`selectedServingId` roda num `useEffect` chaveado em `[visible, pick]` — que só executa DEPOIS do commit. Ao escolher o alimento B logo após o alimento A, o primeiro render já mostra o nome/preview de B pareado com o `gramsText` retido de A.
- **Severidade:** Baixa-Média — visível em todo fluxo de registro de refeição com troca rápida de item.
- **Correção:** `key={pick?.foodId ?? 'none'}` nos 3 pontos de montagem (`NutritionShell.tsx` × 2, `RegisterMealScreen.tsx` × 1) — força remount completo por item, eliminando o frame intermediário.
- **Arquivos:** `src/screens/nutrition/NutritionShell.tsx`, `src/screens/nutrition/RegisterMealScreen.tsx`.
- **Testes:** `src/screens/nutrition/__tests__/diaryAddFoodFlow.test.ts` (estrutural — confirma a chave nos 3 pontos).

### 2.2 `CreateCustomFoodScreen` — formulário obsoleto sobrevive ao botão voltar/swipe

- **Causa raiz:** único chamador (`NutritionShell.tsx`) envolve este componente num `<Modal>` PRÓPRIO e passa `visible` fixo em `true` para a criança — de propósito, para não piscar em branco durante a animação de fechamento do Modal nativo. Isso, porém, também desativava o efeito de reset já escrito no componente (`if (!visible) { reset(); return; }`), que nunca via `visible` virar `false`. Voltar pelo botão físico Android (ou swipe no iOS) pulava o `reset()` manual do X, deixando o rascunho na próxima abertura.
- **Severidade:** Média — reproduzível de forma determinística com o botão voltar do Android.
- **Correção:** novo prop opcional `open` (default = `visible`), desacoplando "deve renderizar conteúdo" de "está realmente aberto" — o efeito de reset passou a depender de `open`; o único chamador que precisa da divergência (`NutritionShell.tsx`) agora passa `open={creatingCustomFood}` mantendo `visible` fixo.
- **Arquivos:** `src/screens/nutrition/CreateCustomFoodScreen.tsx`, `src/screens/nutrition/NutritionShell.tsx`.
- **Testes:** `src/screens/nutrition/__tests__/createCustomFoodScreenEdit.test.ts` (estrutural).

### 2.3 `CreateRecipeScreen` — mesmo problema, causa ligeiramente diferente

- **Causa raiz:** aqui `visible` já era o estado real (sem Modal duplicado) — mas o efeito `if (!visible) {...}` só limpava `gramsStep`/`gramsText`/`selectedServingId`, nunca `name`/`description`/`ingredients`/`servingsText`/`finalWeightText` (só o `reset()` do botão X limpava tudo).
- **Severidade:** Média — mesma reprodução determinística via botão voltar/swipe.
- **Correção:** o efeito `!visible` agora chama o MESMO `reset()` que o botão X já usa, em vez de uma segunda cópia incompleta.
- **Arquivos:** `src/screens/nutrition/CreateRecipeScreen.tsx`.
- **Testes:** `src/screens/nutrition/__tests__/createRecipeScreen.test.ts` (estrutural).

### 2.4 `SupportCaseDetailScreen` — erro transiente derruba uma conversa já carregada

- **Causa raiz:** `observeSupportCase`/`observeSupportMessages` setavam o MESMO `error` tanto para um erro definitivo quanto para um blip transiente de rede — qualquer um colapsava a tela inteira para "este atendimento não existe, expirou ou não está disponível", descartando `supportCase`/`messages` já válidos.
- **Severidade:** Média — perda de uma conversa de suporte em andamento por uma falha de rede momentânea.
- **Correção:** `isDefinitiveFirestoreError` (já usado em Nutrição) agora decide — erro definitivo invalida o caso; erro transiente após uma resolução bem-sucedida apenas marca `stale`, mantendo a conversa visível com um aviso discreto e recuperável.
- **Arquivos:** `src/screens/SupportCaseDetailScreen.tsx`, chaves i18n `support:detail.staleNotice` (pt-BR/en/es).
- **Testes:** `src/screens/__tests__/supportCaseDetailChatAttachments.test.ts` (estrutural — este arquivo documenta explicitamente que `SupportCaseDetailScreen` não pode ser renderizado nesta suíte).

### 2.5 `HealthIntegrationScreen` — spinner de tela cheia repetido em toda reabertura

- **Causa raiz:** montada como conditional puro (sem `PersistentScreen`), desmontando/remontando por completo a cada fechamento/abertura — o hook `useHealthIntegration` sempre refaz duas chamadas nativas (`checkHealthAvailability`/`getGrantedHealthPermissions`) antes de `loading` virar `false`, mesmo que o estado já fosse conhecido segundos antes.
- **Severidade:** Baixa-Média — repetição determinística e perceptível em todo reabrir, não um dado incorreto.
- **Correção:** migrada para `PersistentScreen`/`inactiveMode="materialized"`, mesmo padrão já usado por `NotificationSettingsScreen`. A tela já chamava `refresh()` via `useScreenFocusEffect` próprio — só a estratégia de montagem estava desatualizada. `key={uid}` mantido na própria tela por segurança de identidade.
- **Arquivos:** `src/screens/AppShell.tsx`.
- **Testes:** `src/screens/__tests__/healthIntegrationNavigationStructure.test.ts` (estrutural, atualizado).

### 2.6 `AssessmentScreen`'s `Spinner` — mesma classe de animação sem guarda já corrigida na Etapa 3

- **Causa raiz:** idêntica à de `PersonalRecordsSection` (Etapa 3) — `Animated.loop` sem `useIsScreenActive()`, nesta tela mantida materializada enquanto inativa.
- **Severidade:** Baixa — desperdício de CPU/GPU em segundo plano durante um salvamento, nunca um vazamento visual.
- **Correção:** mesmo guard reaproveitado.
- **Arquivos:** `src/screens/AssessmentScreen.tsx`.
- **Testes:** `src/screens/__tests__/migratedScreensLifecycle.test.ts` (estrutural, estendido).

### 2.7 Correção adicional (pós-entrega da Etapa 3.1) — deslocamento na transição Resumo Semanal → Dieta

Reportado após a entrega inicial desta etapa, com gravação demonstrando o problema repetidamente: ao fechar o Resumo Semanal, o cabeçalho (título, avatar, ticker) e o conteúdo abaixo da aba Dieta não assumiam sua posição definitiva simultaneamente — uma pequena quebra visual com deslocamento vertical, não relacionada a carregamento de dados.

**Investigação conduzida (sem acesso à gravação anexada neste ambiente — causa isolada por leitura/raciocínio de código, como em toda a série):**

- **Lifecycle/remontagem de `NutritionHomeScreen`:** `NutritionShell.tsx`'s roteador interno (`routeContent`) é uma troca condicional de JSX entre tipos de componente DIFERENTES (`NutritionWeeklySummaryScreen` ↔ `NutritionHomeScreen`), não um mecanismo de keep-alive — confirmado que `NutritionHomeScreen` desmonta e remonta por completo a cada transição de volta para `'home'`, vinda de QUALQUER rota (`weekly`, `plan`, `historicalPlan`, `profile`, `generating`).
- **Header, safe area e insets:** `NutritionHomeScreen.tsx` (e os outros 4 branches de rota) usava o componente NATIVO `<SafeAreaView>` de `react-native-safe-area-context`. Esse componente é apoiado por um host nativo próprio que refaz sua PRÓPRIA medição nativa de insets a cada MONTAGEM, independente do `SafeAreaProvider` raiz da árvore já estar "quente" havia muito tempo — uma instância nova pode pintar seu primeiro frame com insets zerados/obsoletos, com os reais chegando um instante depois e empurrando o cabeçalho. Essa é exatamente a mesma causa raiz já identificada e corrigida para `WorkoutSummaryScreen.tsx` (`useSafeAreaInsets()` em vez de `<SafeAreaView>`), nunca antes aplicada aos branches de rota do `NutritionShell`.
- **Ticker, onLayout e sincronização:** investigado e DESCARTADO como causa adicional — `NutritionTicker`'s `cycleWidth` (medido via `onLayout`) só afeta a animação horizontal (`translateX`), nunca a altura do contêiner (que é fixa, derivada do conteúdo de texto já presente no primeiro frame); não há deslocamento vertical originado no ticker.
- **Animações de entrada/reativação, restauração de scroll:** nenhum wrapper de transição/fade envolve `routeContent` — a troca é um swap de JSX puro, sem atraso/máscara intencional. A perda de posição de scroll É uma consequência honesta do remount (abordada em separado — ver nota abaixo), mas não é a causa do "pequeno salto" relatado, que é especificamente geométrico/insets.
- **Commits intermediários com geometria incorreta:** confirmado — o primeiro commit de uma instância nova de `<SafeAreaView>` nativo pode pintar com insets incorretos antes de um segundo commit corrigir, exatamente o padrão "não assumem posição definitiva simultaneamente" relatado.

**Mecanismo compartilhado — confirmado estrutural, não pontual.** Os 5 branches de rota do `NutritionShell` (`NutritionHomeScreen`, `NutritionWeeklySummaryScreen`, `NutritionPlanScreen`, `NutritionProfileScreen`, `NutritionGeneratingScreen`) usavam todos o mesmo padrão nativo — qualquer transição de rota interna à Nutrição (não só weekly→home) sofria o mesmo artefato.

- **Severidade:** Baixa-Média — puramente cosmético/geométrico, mas reproduzível em toda transição de rota interna da aba Dieta.
- **Correção:** `useSafeAreaInsets()` (hook JS puro, lê o valor já resolvido do contexto sincronamente no primeiro render) + `paddingTop`/`paddingBottom` explícitos, substituindo `<SafeAreaView>` nos 5 arquivos — mesmo padrão já estabelecido em `WorkoutSummaryScreen.tsx`. Nenhum delay, fade ou máscara — a mudança é puramente sobre QUANDO a geometria correta está disponível (desde o primeiro render), nunca sobre esconder uma geometria incorreta por mais tempo.
- **Arquivos:** `src/screens/nutrition/NutritionHomeScreen.tsx`, `src/screens/nutrition/NutritionWeeklySummaryScreen.tsx`, `src/screens/nutrition/NutritionPlanScreen.tsx`, `src/screens/nutrition/NutritionProfileScreen.tsx`, `src/screens/nutrition/NutritionGeneratingScreen.tsx`.
- **Testes:** `src/screens/nutrition/__tests__/nutritionShellRouteTransitionLayoutStability.test.ts` (novo, estrutural — confirma a ausência do componente nativo e a presença do hook nos 5 arquivos, mais uma checagem de que nenhum deles está envolto em `PersistentScreen`, o que confirmaria que o remount realmente acontece). Dois harnesses de render JÁ EXISTENTES (`weeklySummaryPresentation.test.ts`, `nutritionGenerationPresentation.test.ts`) de fato EXECUTAM `NutritionWeeklySummaryScreen`/`NutritionGeneratingScreen` via chamada direta de função — esses precisaram do mock de `useSafeAreaInsets` adicionado e, no caso do primeiro, tiveram uma asserção antiga (que verificava `edges={['top']}` num `SafeAreaView`) substituída por uma que confirma o novo contrato (nenhum `SafeAreaView`, `View` com `paddingTop` reservado). Esses dois são os únicos testes desta correção com cobertura além de estrutural — ainda não é uma validação de posição real, mas exercita a função do componente de verdade (não apenas grep de string).
- **Pendência explicitamente NÃO corrigida nesta rodada (fora do escopo do artefato relatado):** a perda de posição de scroll ao remontar `NutritionHomeScreen` é uma consequência honesta e já esperada do mesmo remount — se isso também incomodar visualmente, é um problema distinto (preservar scroll entre navegações internas da Nutrição) que não foi pedido nesta correção e não foi tratado.

---

## 3. As três ressalvas específicas — conclusão

### 3.1 Cache inicialmente vazio, nunca sincronizado

**Conclusão (confirmada, não é uma lacuna real — fundamentada na configuração específica deste app, não numa propriedade genérica do Firestore):**

- `src/lib/firebase.ts:105` usa `getFirestore(app)` puro — sem `initializeFirestore(..., { localCache: persistentLocalCache(...) })`. O próprio comentário do arquivo confirma: *"full offline persistence for Firestore on React Native is not covered... The default in-memory cache still serves reads."*
- Sem persistência em disco que sobrevive a reinícios do app, não existe cache "nunca sincronizado antes" para um documento que este cliente nunca leu nesta sessão — a primeira entrega de qualquer assinatura é necessariamente de origem do servidor (ou um eco local de uma escrita desta mesma sessão).
- **Diferenciação explícita pedida:** "cache válido" (dado já visto nesta sessão, pode ser reexibido com segurança), "ausência confirmada" (listener já entregou pelo menos um snapshot sem o documento), "cache desconhecido" (nenhum snapshot entregue ainda — não existe neste app devido à configuração acima, mas se existisse seria tratado como pendente, nunca como vazio, pelos próprios gates `loaded`/`initialSourcesReady` já usados em todo `NutritionShell.tsx`), "funcionamento offline" (preservado — nenhuma mudança: o cache em memória da sessão atual continua servindo leituras normalmente enquanto offline, só não sobrevive a um reinício).
- Independente da questão do cache, o risco adjacente real já estava coberto há três etapas: `subscribeToDiaryDay`'s `dayReceived`/`mealsReceived`/`mealItemsReceived` já retêm qualquer emissão até que TODOS os sub-listeners tenham reportado pelo menos uma vez — "desconhecido" nunca é lido como "confirmado vazio", independente da origem (cache ou servidor) do snapshot.
- **Nenhuma correção necessária.** Não há carregamento indefinido introduzido nem alteração ao comportamento offline-first.

### 3.2 Recuperação do resumo semanal após erro terminal

**Conclusão: havia uma lacuna real, agora fechada.**

A composição de `weeklyLogs`/`weeklyLoaded`/`weeklyError` corrigida na Etapa 3 tinha exatamente a mesma lacuna que `todayDiary` tinha antes de seu próprio campo `stale`: uma vez que `weeklyLoadedForConsumers` se tornasse `true`, um erro transiente POSTERIOR nunca mais conseguia virar `weeklyErrorForConsumers = true` (por design — esse flag existe precisamente para um erro transiente nunca descartar conteúdo retido). Sem um sinal `stale` separado, o botão de retry (`onRetry`, já ligado a `weeklyRetryKey`) ficava permanentemente inalcançável assim que a semana carregasse uma vez — e o resumo retido continuava sendo mostrado como se a assinatura ainda estivesse viva, sem qualquer indicação ao usuário de que havia morrido.

**Distinção explícita "retenção de conteúdo" vs. "recuperação da fonte":** reter o conteúdo (`weeklyLogsForConsumers` continuar mostrando os dados já resolvidos) é necessário mas NÃO suficiente — sem um caminho de ação visível e alcançável para o usuário disparar uma nova assinatura, o conteúdo retido fica congelado indefinidamente, sem o usuário saber. A correção endereça especificamente essa segunda metade: `weeklyStaleForConsumers` (`weeklyError && weeklyLoadedForConsumers`) agora aciona um aviso discreto + "Tentar novamente" junto ao resumo retido, reaproveitando o mesmo `onRetry`.

- **Arquivos:** `src/screens/nutrition/NutritionShell.tsx`, `src/screens/nutrition/NutritionWeeklySummaryScreen.tsx`, `src/nutrition/weekly/index.ts` (`resolveWeeklyLogsSource`, extraída para ser testável), chaves i18n `nutrition:weekly.staleNotice` (pt-BR/en/es).
- **Testes:** `src/nutrition/weekly/__tests__/weeklySummary.test.ts` — **comportamental, função pura**, 5 casos novos (incluindo a reprodução exata do bug de semana obsoleta e a retenção-com-stale).

### 3.3 Testes comportamentais com callbacks controlados

Implementados, sem reproduzir infraestrutura do Firestore:

- **Corrida A → B → A:** extraído `cancellableSubscribe` (`src/lib/cancellableSubscribe.ts`) — o mecanismo de guarda (`cancelled` por invocação) que antes vivia inline, triplicado, em `NutritionShell.tsx` (`todayDiary`/`diaryDay`/`weeklyLogs`). `src/lib/__tests__/cancellableSubscribe.test.ts`: 5 testes **comportamentais reais**, com um `subscribe` mockado que captura os callbacks para disparo manual — incluindo o cenário exato A → B → A com chave repetida, provando que o callback tardio da primeira invocação é rejeitado mesmo com a chave idêntica à da terceira. Nenhuma simulação da fila assíncrona interna do Firestore foi necessária — o teste controla diretamente QUANDO cada callback dispara.
- **Composição das fontes do resumo semanal:** extraído `resolveWeeklyLogsSource` (`src/nutrition/weekly/index.ts`) — ver §3.2. Testado com valores controlados, sem Firestore.
- **Recuperação após erro terminal com conteúdo retido:** coberto tanto pela função pura (`resolveWeeklyLogsSource`'s caso `stale`) quanto pela já existente `resolveTodayDiarySource`/`deriveNutritionHomePresentation` (Etapa 3, `diaryStale`) — ambas comportamentais, função pura.
- **Limitação que permanece, documentada explicitamente:** nenhum teste aqui spawna um componente React real nem um emulador do Firestore — esta suíte (Vitest, sem runtime React Native) não tem esse tipo de harness, e introduzir um seria desproporcional ao risco coberto (conforme instrução explícita de não inflar a infraestrutura de testes). A garantia de que `NutritionShell.tsx` de fato invoca `cancellableSubscribe`/`resolveWeeklyLogsSource` com os argumentos certos é estrutural (string-match), não comportamental — mas a LÓGICA em si (o que importa) tem cobertura comportamental real, não apenas estrutural.

**Diferenciação explícita entre os tipos de teste usados nesta rodada** (pedido explícito):
- **Funções puras, comportamental:** `cancellableSubscribe.test.ts`, `weeklySummary.test.ts` (`resolveWeeklyLogsSource`), `libraryModel.test.ts` (`librarySourceLoading`), `homePresentation.test.ts` (`diaryStale`, já existente).
- **Estrutural (string-match sobre o código-fonte):** `navigationOptimizationStructure.test.ts`, `diaryAddFoodFlow.test.ts` (parcialmente — ver nota abaixo), `createCustomFoodScreenEdit.test.ts`, `createRecipeScreen.test.ts`, `healthIntegrationNavigationStructure.test.ts`, `migratedScreensLifecycle.test.ts`, `supportCaseDetailChatAttachments.test.ts`.
- **Mock/integração (serviço real mockado, não Firestore real):** `diaryAddFoodFlow.test.ts` também executa um harness `vm` que avalia o JSX/handlers REAIS extraídos de `NutritionShell.tsx` contra um contexto `sandbox`, mais próximo de integração que estrutural puro — mas ainda não é um render React real.
- **Validação real em dispositivo:** nenhuma nesta etapa, nem na anterior — ver limitações.

---

## 4. Inventário final reconciliado

Separado em 5 categorias, sem depender de agrupamentos genéricos — cada item abaixo tem uma classificação individual verificável (arquivo + verdict).

### A. Telas navegáveis — destinos de tab/stack/funil (45)

| # | Tela | Status |
|---|---|---|
| 1 | `HomeScreen.tsx` | OK (Etapa 3.1) |
| 2 | `TreinoScreen.tsx` | Corrigida (Etapa 2.3 — `isWorkoutScheduleLoading`; Etapa 3 — `useScreenFocusEffect` no detail sheet) |
| 3 | `ProgressScreen.tsx` | OK (Etapa 3.1) |
| 4 | `ProgressPhotosScreen.tsx` | OK (Etapa 3.1) |
| 5 | `ConsistencyScreen.tsx` | OK — código morto, sem rota de produção (Etapa 3.1) |
| 6 | `ProfileScreen.tsx` | OK (Etapa 3.1) |
| 7 | `AssessmentScreen.tsx` | Corrigida (Etapa 3.1 — `Spinner`) |
| 8 | `SettingsScreen.tsx` | OK (Etapa 3.1) |
| 9 | `SecurityScreen.tsx` | OK (Etapa 3.1) |
| 10 | `ChangePasswordScreen.tsx` | OK (Etapa 3.1) |
| 11 | `DeleteAccountScreen.tsx` | OK, 1 risco teórico não corrigido (Etapa 3.1) |
| 12 | `EditProfileScreen.tsx` | OK, 1 risco teórico não corrigido (Etapa 3.1) |
| 13 | `NotificationSettingsScreen.tsx` | OK (Etapa 3.1) |
| 14 | `SubscriptionCenterScreen.tsx` | OK, 1 risco teórico não corrigido (Etapa 3.1) |
| 15 | `MyPlanScreen.tsx` | OK (Etapa 3.1) |
| 16 | `AccountSettingsScreen.tsx` | OK (Etapa 3.1) |
| 17 | `ConnectedAppsScreen.tsx` | OK (Etapa 3.1) |
| 18 | `HealthIntegrationScreen.tsx` | Corrigida (Etapa 3.1) |
| 19 | `HelpCenterScreen.tsx` | OK (Etapa 3.1) |
| 20 | `HelpArticleScreen.tsx` | OK (Etapa 3.1) |
| 21 | `SupportFormScreen.tsx` | OK (Etapa 3.1) |
| 22 | `SupportCasesScreen.tsx` | OK (Etapa 3.1) |
| 23 | `SupportCaseDetailScreen.tsx` | Corrigida (Etapa 3.1) |
| 24 | `SupportSuccessScreen.tsx` | OK (Etapa 3.1 — corrige também uma imprecisão de documentação herdada: não é mais uma exceção "monta fresco", é prewarm+materializada como o resto do fluxo) |
| 25 | `AuthScreen.tsx` | OK (Etapa 3.1) |
| 26 | `OnboardingScreen.tsx` | OK (Etapa 3) |
| 27 | `QuestionStepScreen.tsx` | OK (Etapa 3) |
| 28 | `AjFitProgressInterstitialScreen.tsx` | OK (Etapa 3.1) |
| 29 | `EvolutionInterstitialScreen.tsx` | OK (Etapa 3.1) |
| 30 | `GuidedWorkoutInterstitialScreen.tsx` | OK (Etapa 3.1) |
| 31 | `HealthIntegrationOnboardingScreen.tsx` | OK (Etapa 3.1) |
| 32 | `MethodologyInterstitialScreen.tsx` | OK (Etapa 3.1) |
| 33 | `NameStepScreen.tsx` | OK (Etapa 3.1) |
| 34 | `NotificationPermissionOnboardingScreen.tsx` | OK (Etapa 3.1) |
| 35 | `WelcomeInterstitialScreen.tsx` | OK (Etapa 3.1) |
| 36 | `AnalyzingScreen.tsx` | OK (Etapa 3) |
| 37 | `PlanReadyScreen.tsx` | OK (Etapa 3) |
| 38 | `SocialProofScreen.tsx` | OK (Etapa 3) |
| 39 | `PaywallScreen.tsx` | OK (Etapa 3) |
| 40 | `NutritionHomeScreen.tsx` | Corrigida (Etapa 2–2.3) |
| 41 | `NutritionPlanScreen.tsx` | OK (Etapa 3) |
| 42 | `NutritionProfileScreen.tsx` | OK (Etapa 3) |
| 43 | `NutritionWeeklySummaryScreen.tsx` | Corrigida (Etapa 3, 3.1) |
| 44 | `NutritionGeneratingScreen.tsx` | OK (Etapa 3.1) |
| 45 | `WorkoutScreen.tsx` (execução) | OK (Etapa 3.1 — investigação profunda, nenhum achado) |

### B. Modais e sheets (24)

| # | Item | Status |
|---|---|---|
| 1 | `NutritionDiaryScreen.tsx` | Corrigida (Etapa 2–2.3) |
| 2 | `NutritionLibraryScreen.tsx` | Corrigida (Etapa 3) |
| 3 | `NutritionPlanHistoryScreen.tsx` | OK, 1 risco teórico não corrigido (Etapa 3.1) |
| 4 | `RegisterMealScreen.tsx` | Corrigida (Etapa 2.2–2.3, 3.1) |
| 5 | `CreateCustomFoodScreen.tsx` | Corrigida (Etapa 3.1) |
| 6 | `CreateRecipeScreen.tsx` | Corrigida (Etapa 3.1) |
| 7 | `FoodSearchScreen.tsx` | OK (Etapa 3) |
| 8 | `BarcodeScannerModal.tsx` | OK (Etapa 3) |
| 9 | `FoodQuantityModal.tsx` | Corrigida (Etapa 3.1) |
| 10 | `RecipeQuantityModal.tsx` | Corrigida (Etapa 3.1) |
| 11 | `MealDetailsScreen.tsx` | OK (Etapa 3) |
| 12 | `MealAlternativeResultScreen.tsx` | OK (Etapa 3.1) |
| 13 | `MealFeedbackSheet.tsx` | OK (Etapa 3.1 — referência de boa prática) |
| 14 | `TreinoAgendaSheet.tsx` | OK (Etapa 3) |
| 15 | `TreinoWorkoutDetailSheet.tsx` | Corrigida (Etapa 3) |
| 16 | `WorkoutSwapPreviewScreen.tsx` | OK (Etapa 3) |
| 17 | `AssessmentHistoryModal.tsx` | Não investigada a fundo (baixo risco presumido — sem fonte assíncrona própria identificada) |
| 18 | `LegalDocumentModal.tsx` | Não investigada a fundo (conteúdo estático) |
| 19 | `PendingHealthIntegrationConfirmationSheet.tsx` | Não investigada a fundo nesta série |
| 20 | `PremiumRequiredSheet.tsx` | Não investigada a fundo nesta série |
| 21 | `SupportImageViewerModal.tsx` | OK (Etapa 3.1 — Modal simples, filho de tela que desmonta por completo) |
| 22 | `WorkoutExecutionPendingModal.tsx` | Coberto indiretamente pela investigação de `WorkoutScreen.tsx` (Etapa 3.1) — sem achado |
| 23 | `AddPhotoSheet.tsx` | Não investigada a fundo nesta série |
| 24 | `PhotoVaultViewer.tsx` | Coberto indiretamente pela investigação de `PhotoCompareScreen`/`ProgressPhotosScreen` (Etapa 3/3.1) — sem achado |

### C. Componentes de apresentação relevantes (7)

| # | Componente | Status |
|---|---|---|
| 1 | `WorkoutSummaryScreen.tsx` | OK, lógica própria (Etapa 3) |
| 2 | `PersonalRecordsSection.tsx` | Corrigida (Etapa 3) |
| 3 | `StreakEvolveScreen.tsx` | OK, 1 risco teórico não corrigido (Etapa 3) |
| 4 | `PhotoCompareScreen.tsx` | OK (Etapa 3) |
| 5 | `EvolutionCelebration.tsx` | OK, 1 risco teórico não corrigido (Etapa 3) |
| 6 | `EvolutionUnlockScreen.tsx` | OK (Etapa 3) |
| 7 | `NewPlanRevealScreen.tsx` | OK (Etapa 3) |

### D. Roteadores e shells (4)

| # | Item | Status |
|---|---|---|
| 1 | `AppShell.tsx` | Modificado (Etapa 2.2–3.1 — múltiplos pontos de montagem corrigidos) |
| 2 | `NutritionShell.tsx` | Modificado (Etapa 2–3.1 — o arquivo mais extensivamente corrigido de toda a série) |
| 3 | `OnboardingFunnelScreen.tsx` | OK, mecanismo de remount-por-key confirmado correto (Etapa 3/3.1) |
| 4 | `App.tsx` | OK, resolução de `resolvedScreen` confirmada correta (Etapa 3.1, investigação do fluxo de Auth) |

### E. Serviços e mecanismos compartilhados (10)

| # | Mecanismo | Papel |
|---|---|---|
| 1 | `PersistentScreen.tsx` | Keep-alive + materialização de telas secundárias |
| 2 | `ScreenActivity.tsx` (`useIsScreenActive`/`useScreenFocusEffect`) | Contrato de ativação/desativação |
| 3 | `usePresentationGate.ts` | Retenção de apresentação durante revalidação (fundação, Etapa 2) |
| 4 | `scheduleLoadingState.ts` (`isWorkoutScheduleLoading`) | Prontidão do motor de agendamento (Etapa 2.3) |
| 5 | `firestoreErrorSeverity.ts` (`isDefinitiveFirestoreError`) | Classificação de erro definitivo vs. transiente |
| 6 | `cancellableSubscribe.ts` | Guarda contra callback tardio de invocação superada (NOVO, Etapa 3.1) |
| 7 | `homePresentation.ts` (`resolveTodayDiarySource`/`TodayDiarySource`) | Estado tri-state pending/error/resolved+stale |
| 8 | `libraryModel.ts` (`librarySourceLoading`) | Decisão de loading "não tentado ainda" vs. vazio (Etapa 3) |
| 9 | `nutrition/weekly/index.ts` (`resolveWeeklyLogsSource`) | Mesma composição tri-state para o resumo semanal (NOVO, Etapa 3.1) |
| 10 | `nutritionDiary.ts` (`subscribeToDiaryDay`/`subscribeToDiaryWeek`) | Serviços com tripla guarda de corrida já corrigida (Etapas 2–2.1) |

**Total: 45 + 24 + 7 + 4 + 10 = 90 unidades**, cada uma com classificação individual acima — uma decomposição deliberadamente mais granular que a contagem "69" da Etapa 1 (que misturava telas, modais e alguns componentes num único bucket não diferenciado). Nenhuma tela foi perdida nessa reclassificação — a diferença vem de separar explicitamente modais/sheets e mecanismos compartilhados, que antes estavam contados junto com "telas".

---

## 5. Impactos sobre performance e Firebase

- **Nenhuma consulta ou listener novo** em qualquer correção desta rodada. `HealthIntegrationScreen`'s migração para `PersistentScreen` na verdade REDUZ trabalho (duas chamadas nativas deixam de rodar em toda reabertura, rodando só uma vez por identidade).
- **Nenhum atraso artificial.** Todas as correções mudam QUANDO um estado já existente é lido/mostrado, nunca introduzem um novo `setTimeout`/delay.
- **Memória:** desprezível — `cancellableSubscribe` é uma função pura sem estado próprio retido; `resolveWeeklyLogsSource` idem; os `key` novos nos modais de quantidade não retêm nada extra, só mudam a estratégia de remount.
- **Navegação:** inalterada — nenhuma correção toca o roteador, `PersistentScreen` (uso) ou feedback de toque.
- **Design:** inalterado — os dois avisos novos (`weekly.staleNotice`, `support:detail.staleNotice`) seguem o MESMO padrão visual discreto já estabelecido para `home.todayDiaryStale` na Etapa 3 (texto pequeno + "Tentar novamente", sem bloquear o conteúdo).
- **Riscos de regressão:** baixos. O maior risco teórico introduzido é o `key` nos modais de quantidade forçando um remount extra ao fechar (transição `foodId` → `'none'`) — inofensivo, já que a tela está fechando de qualquer forma.

---

## 6. Encerramento

### Resultado dos testes

- `npx vitest run`: **700 arquivos de teste, 9647 testes, 0 falhas** (29/413 arquivos/testes skipped, pré-existentes) — inclui a correção adicional do §2.7.
- `npx tsc --noEmit`: sem erros.
- Lint: 0 erros introduzidos nesta rodada (1 erro `react-compiler` pré-existente em `AssessmentScreen.tsx`, confirmado via `git stash` que já existia antes de qualquer mudança desta sessão, em uma função completamente não relacionada; avisos pré-existentes inalterados).
- Auditoria de i18n: **0 problemas bloqueantes**; os hardcodes suspeitos reportados são os mesmos de rodadas anteriores, nenhum novo.

### Limitações remanescentes

1. **Nenhuma validação em runtime/dispositivo real foi realizada nesta sessão** — nem na Etapa 3, nem na 3.1. Toda a investigação e correção é por leitura e raciocínio de código.
2. **4 riscos teóricos permanecem documentados, não corrigidos** (`EditProfileScreen`, `DeleteAccountScreen`, `SubscriptionCenterScreen` — ausência de `key={uid}` defensivo; `NutritionPlanHistoryScreen` — falta de `onDismiss`), por não terem sido confirmados como alcançáveis e por instrução explícita de corrigir apenas problemas confirmados.
3. **4 modais/sheets não foram investigados a fundo nesta série** (`AssessmentHistoryModal`, `LegalDocumentModal`, `PendingHealthIntegrationConfirmationSheet`, `PremiumRequiredSheet`) — nenhum sinal de risco alto foi encontrado incidentalmente durante a investigação de suas telas-pai, mas nenhum dos seis agentes desta rodada os leu diretamente linha a linha.
4. **A corrida A → B → A tem cobertura comportamental do MECANISMO genérico (`cancellableSubscribe`), mas a fiação exata em `NutritionShell.tsx` é verificada só estruturalmente** — não há harness de render React real neste projeto para ir além disso sem um investimento desproporcional.

### Checklist manual consolidado (Etapas 3 e 3.1)

Pré-requisitos: build de desenvolvimento rodando, conta de teste com histórico de nutrição, pelo menos um alimento/receita cadastrados, e um segundo caso de suporte aberto (se possível).

1. **Resumo semanal — troca de semana** (Etapa 3): navegue entre semanas repetidamente e rápido; nenhum dia deve aparecer "sem registro" antes do valor real da semana certa.
2. **Resumo semanal — erro transiente, COM retenção e aviso** (Etapa 3.1): com o resumo já carregado, interrompa a rede por tempo suficiente para o listener realmente falhar (ver nota abaixo sobre reprodutibilidade) — o resumo deve continuar visível, com um pequeno aviso "Pode haver atualizações pendentes" + "Tentar novamente" junto a ele, nunca uma tela de erro cobrindo tudo.
3. **Biblioteca — abertura repetida** (Etapa 3): não deve aparecer "Nenhum alimento encontrado" nem por um instante em reaberturas.
4. **Registrar refeição — troca rápida de alimento/receita** (Etapa 3.1): escolha o alimento A, depois RAPIDAMENTE o alimento B — a quantidade mostrada deve corresponder a B desde o primeiro frame, nunca mostrar o valor de A sob o nome de B.
5. **Criar alimento/receita — fechar pelo botão voltar (Android) ou swipe (iOS)** (Etapa 3.1): preencha parcialmente o formulário, feche SEM usar o X (botão físico voltar ou arrastar para baixo), reabra "Criar alimento"/"Criar receita" — deve abrir em branco, não com o rascunho anterior.
6. **Suporte — erro transiente em uma conversa aberta** (Etapa 3.1): abra um atendimento com mensagens, force uma interrupção de rede suficiente para falhar o listener — a conversa deve continuar visível com um aviso discreto, nunca a tela "este atendimento não existe".
7. **Saúde conectada — reabertura** (Etapa 3.1): abra "Saúde conectada", saia, reabra — não deve aparecer um spinner de tela cheia na segunda vez (deve já mostrar o estado conhecido).
8. **Treino — sheet de detalhe + notificação** (Etapa 3): abra o detalhe de um próximo treino, dispare uma notificação de campanha/nutrição e toque nela — a sheet de detalhe não deve continuar flutuando sobre a aba nova.
9. **Diário — troca rápida de data** (Etapa 3): use os botões prev/next do modal repetidamente e rápido — os dados devem sempre corresponder à data mostrada.
10. **Dieta — retorno do Resumo Semanal (e de Plano/Perfil/Geração) para a Home** (correção adicional, §2.7): abra o Resumo Semanal (ou o Plano, ou o Perfil nutricional, ou deixe a dieta em geração) e volte para a Home da Dieta repetidamente — o cabeçalho (título, avatar, ticker) e o conteúdo abaixo devem assumir a posição final imediatamente, sem um pequeno salto/deslocamento vertical perceptível.

**Nota sobre os itens 2 e 6 (correção pedida explicitamente nesta rodada):** desligar o Wi-Fi brevemente **não necessariamente** produz um erro terminal no listener do Firestore — o SDK tende a enfileirar/amortecer interrupções breves de conectividade e se reconectar silenciosamente, sem jamais chamar `onError` (isso é documentado pelo próprio SDK, confirmado via `node_modules/@firebase/firestore` nas etapas anteriores). Um erro realmente capturável por `isDefinitiveFirestoreError`/tratado como transiente-mas-terminal exige uma condição mais específica (ex.: perda de acesso — removido de um caso de suporte ou da conta —, ou uma instabilidade de rede prolongada o bastante para o SDK desistir e reportar `unavailable`). Não existe nesta base de código uma ferramenta de desenvolvimento para injetar um erro de Firestore sob demanda, e criar uma agora seria uma infraestrutura desproporcional só para validar este item manualmente. **Caminho prático sugerido:** teste o item 2/6 deixando o dispositivo sem conectividade por vários minutos (não segundos) antes de reconectar, ou aceite que esta cobertura específica (erro transiente após sucesso) já está verificada no nível de função pura (`resolveWeeklyLogsSource`, `resolveTodayDiarySource`) e trate a validação manual destes dois itens como best-effort, não bloqueante.

### Estado final do Git

```
Branch: main
Nenhum commit criado.

Modificados/novos adicionais nesta rodada (Etapa 3.1), além dos já listados para a Etapa 3:
  src/screens/AppShell.tsx (HealthIntegrationScreen -> PersistentScreen)
  src/screens/AssessmentScreen.tsx (Spinner -> useIsScreenActive)
  src/screens/SupportCaseDetailScreen.tsx (classificação de erro definitivo/transiente + stale)
  src/screens/TreinoScreen.tsx (sem mudança adicional nesta rodada — já corrigido na Etapa 3)
  src/screens/nutrition/NutritionShell.tsx (cancellableSubscribe; weeklyStaleForConsumers; key nos quantity modals)
  src/screens/nutrition/NutritionWeeklySummaryScreen.tsx (prop `stale` + aviso)
  src/screens/nutrition/RegisterMealScreen.tsx (key no RecipeQuantityModal)
  src/screens/nutrition/CreateCustomFoodScreen.tsx (prop `open`)
  src/screens/nutrition/CreateRecipeScreen.tsx (reset() completo no !visible)
  src/nutrition/weekly/index.ts (resolveWeeklyLogsSource, nova função)
  src/nutrition/ui/homePresentation.ts (campo `stale`, já na Etapa 3)
  src/i18n/resources/{pt-BR,en,es}/{nutrition,support}.json (staleNotice)
  src/screens/__tests__/healthIntegrationNavigationStructure.test.ts
  src/screens/__tests__/migratedScreensLifecycle.test.ts
  src/screens/__tests__/navigationOptimizationStructure.test.ts
  src/screens/__tests__/supportCaseDetailChatAttachments.test.ts
  src/screens/nutrition/__tests__/createCustomFoodScreenEdit.test.ts
  src/screens/nutrition/__tests__/createRecipeScreen.test.ts
  src/screens/nutrition/__tests__/diaryAddFoodFlow.test.ts
  src/nutrition/weekly/__tests__/weeklySummary.test.ts

Novos (Etapa 3.1):
  src/lib/cancellableSubscribe.ts
  src/lib/__tests__/cancellableSubscribe.test.ts

Correção adicional pós-entrega (§2.7 — artefato de transição Resumo Semanal -> Dieta):
  src/screens/nutrition/NutritionHomeScreen.tsx (SafeAreaView nativo -> useSafeAreaInsets, 3 branches)
  src/screens/nutrition/NutritionWeeklySummaryScreen.tsx (idem)
  src/screens/nutrition/NutritionPlanScreen.tsx (idem)
  src/screens/nutrition/NutritionProfileScreen.tsx (idem)
  src/screens/nutrition/NutritionGeneratingScreen.tsx (idem, 2 branches)
  src/screens/nutrition/__tests__/weeklySummaryPresentation.test.ts (mock + asserção atualizados)
  src/screens/nutrition/__tests__/nutritionGenerationPresentation.test.ts (mock atualizado)
  src/screens/nutrition/__tests__/dietaryPatternEditing.test.ts (mock atualizado, suíte gated por emulador)
  src/screens/nutrition/__tests__/nutritionShellRouteTransitionLayoutStability.test.ts (novo)

Artefatos das etapas anteriores permanecem presentes e preservados:
  docs/audits/visual-integrity-and-navigation-audit.md
  docs/audits/visual-integrity-foundation-implementation.md
  docs/audits/visual-integrity-foundation-hardening.md
  docs/audits/visual-integrity-global-adoption.md (este arquivo, agora com Etapa 3 e 3.1)
```

### Recomendação final sobre a prontidão para a Etapa 4

**O escopo da adequação global está tecnicamente concluído.** Das 90 unidades do inventário reconciliado, todas foram investigadas (34 nesta rodada + 24 na Etapa 3 + as já corrigidas/confirmadas em etapas anteriores); 13 problemas reais confirmados e corrigidos ao todo entre Etapa 3 e 3.1 (incluindo a correção adicional do §2.7, reportada após a entrega inicial desta etapa), reaproveitando mecanismos já existentes em 100% dos casos (nenhuma abstração nova imposta onde já havia uma equivalente correta — as três únicas funções/hooks novos, `cancellableSubscribe`, `resolveWeeklyLogsSource` e a adoção de `useSafeAreaInsets()` nos branches de rota da Nutrição, existem especificamente para eliminar duplicação/inconsistência já confirmada, não para introduzir um padrão especulativo). Um falso positivo foi investigado e descartado com evidência, não apenas assumido. As três ressalvas de fundação têm conclusão explícita, com a terceira (testes comportamentais) implementada com callbacks controlados, sem inflar a infraestrutura de testes. Suíte/typecheck/lint/i18n limpos.

**O único item que impede a aprovação definitiva continua sendo a validação visual real em dispositivo** — nenhuma etapa desta série teve acesso a esse tipo de validação. Recomendo prosseguir para a Etapa 4 somente após essa confirmação; tecnicamente, não há mais trabalho de investigação pendente que justifique uma nova rodada de auditoria "Etapa 3.2" — isso encerraria o escopo de adequação global de forma proporcional, não um ciclo interminável.

Aguardando sua validação manual e aprovação explícita. Nenhum commit, push ou deploy foi feito. A Etapa 4 não foi iniciada.

Aguardando aprovação explícita antes de qualquer migração adicional, commit, push ou deploy.

---

# Etapa 3.2 — Correção sistêmica da estabilidade visual e geométrica

- **Data:** 2026-12-23.
- **Branch:** `main`, nenhum commit criado.
- **Gatilho:** validação manual reportou o mesmo artefato visual (cabeçalho não assume a posição final de uma só vez) na tela principal de Treino, apenas na **primeira** entrada da sessão — entradas subsequentes não reproduzem o problema. Instrução explícita: não assumir a mesma causa raiz da Dieta por semelhança visual; investigar a causa do Treino de forma independente; depois, investigar a MESMA classe de problema transversalmente em todo o app (não apenas Treino/Dieta); corrigir todas as ocorrências confirmadas nesta mesma etapa; avaliar se há um mecanismo arquitetural compartilhado capaz de prevenir a reintrodução do problema.

## 1. Causa raiz do Treino (investigada de forma independente)

`TreinoScreen.tsx` envolvia seu cabeçalho (título, avatar via `ProfileAvatar`, `EvolutionTicker`) em um `<SafeAreaView edges={['top']}>` **nativo** (não o hook). O componente nativo `SafeAreaView` (de `react-native-safe-area-context`) é apoiado por seu próprio host nativo, que executa sua própria medição nativa de insets a cada **MONTAGEM** — independente de o `SafeAreaProvider` raiz da árvore JS (instância única em `App.tsx`) já estar com o valor resolvido. Uma instância nova pode pintar seu primeiro frame com insets zerados/obsoletos, com os valores reais chegando um instante depois — visível como o cabeçalho "se ajustando com atraso".

A tela é montada via `<PersistentScreen traceScreen="workout" active={...} activeStyle={FULL_BLEED.tab} inactiveMode="materialized">`, **sem `prewarm`** — confirmado pelo próprio comentário em `AppShell.tsx`: a tela não precisa de prewarm porque a prescrição do treino já resolve antes de o usuário conseguir alcançar essa aba a partir da Home. Sem `prewarm`, não existe uma fase invisível anterior que dê tempo ao host nativo de concluir sua medição antes de a tela se tornar visível — por isso o artefato aparece exatamente na primeira ativação (que é também a primeira montagem). Entradas subsequentes não remontam (o `materialized` mantém a árvore viva), por isso o problema não reaparece depois da primeira vez — essa é a explicação para o padrão "só na primeira entrada" relatado.

**Comparação explícita com a causa da Dieta:** o mecanismo de fundo (host nativo remedindo insets a cada montagem) é **o mesmo**. A manifestação é diferente porque o ciclo de vida é diferente: a Dieta usa troca de JSX condicional simples entre rotas internas em `NutritionShell.tsx` (remonta a cada transição de rota, logo reproduz o artefato toda vez que a Weekly Summary fecha e a Home da Dieta reaparece), enquanto o Treino usa `PersistentScreen` com `inactiveMode="materialized"` (mantém a árvore viva após a primeira montagem, logo só mostra o artefato uma vez por sessão). A causa raiz foi confirmada por leitura direta de código, não assumida pela semelhança visual — a investigação do Treino não presumiu a causa da Dieta até confirmar, de forma independente, o mesmo padrão de "`SafeAreaView` nativo + primeira montagem visível sem buffer invisível anterior".

**Correção:** import trocado para `useSafeAreaInsets`; `const insets = useSafeAreaInsets();` adicionado; `<SafeAreaView edges={['top']}>` → `<View style={{ flex: 1, paddingTop: insets.top }}>`.

## 2. Classes de problema geométrico investigadas transversalmente

A investigação cobriu, para cada classe, se ela é reachable (observável pelo usuário) e, quando sim, classificou cada ocorrência:

1. **`SafeAreaView` nativo em tela/componente que pode ficar visível na mesma renderização de sua primeira montagem** (classe confirmada como causa raiz do Treino e da Dieta) — ver regra de classificação abaixo.
2. **Medições `onLayout`/assíncronas alterando geometria pós-primeiro-commit** — investigada; nenhuma ocorrência nova confirmada além das já endereçadas em etapas anteriores (`PhotoVaultViewer`'s `measurePage`, por exemplo, mede o *viewport* do pager, não insets de safe area, e já é estável por design — não é a mesma classe).
3. **Animações de entrada/ativação que alteram posição/escala após o primeiro frame visível** — investigada; nenhuma ocorrência nova identificada que produza o artefato relatado (deslocamento vertical de cabeçalho); animações intencionais existentes (ex.: `RiseIn`, splash/typing dos textos do AJ) preservadas sem alteração.
4. **`useEffect`/`useLayoutEffect` alterando geometria após o primeiro render** — nenhuma ocorrência nova confirmada; os usos existentes gerenciam estado de dados/foco (ex.: `useScreenFocusEffect`), não geometria.
5. **Providers de safe area duplicados/aninhados** — identificada uma sub-classe arquiteturalmente distinta: componentes que renderizam dentro de um `Modal` nativo e, por isso, deliberadamente criam seu **próprio** `SafeAreaProvider` (o `Modal` do React Native tem sua própria raiz nativa, que não herda a medição do `SafeAreaProvider` único do app). Esses componentes usavam, dentro desse provider próprio, o `SafeAreaView` **nativo** — uma camada de remedição redundante sobre a já necessária inicialização do provider aninhado. Tratada como uma variante confirmada da classe 1 (ver §3.5).
6. **Modais/sheets que remontam a cada abertura** — confirmada como reachable: por definição, não existe fase de "manter vivo" entre aberturas: toda abertura é uma primeira montagem.

## 3. Regra de classificação usada (Confirmado / Potencialmente alcançável / Inaplicável / Já protegido)

Uma tela/componente é **Confirmado** vulnerável à classe 1 se, e somente se, pode se tornar **visível na mesma renderização em que é MONTADO** — ou seja, não existe fase "prewarm" invisível anterior:

- (a) Telas ativas desde a primeira renderização sem prewarm (Home, Treino).
- (b) Qualquer conditional `{condição && <Tela/>}` puro (monta e fica visível no mesmo commit).
- (c) Telas em `PersistentScreen` **sem** `prewarm=true` (mesmo com `inactiveMode="materialized"`, pois materializado-mas-nunca-prewarmado ainda monta e ativa no mesmo commit na primeira entrada).
- (d) Modais/sheets que remontam a cada abertura (sem conceito de keep-alive).
- (e) Telas em um router interno que faz troca de JSX condicional simples em vez de keep-alive (remonta a cada transição, não apenas uma vez).

É **Já protegido** se está em `PersistentScreen` com `prewarm=true` (a fase invisível prewarmed dá tempo ao host nativo de concluir a medição antes do usuário ver a tela — isso elimina o artefato como efeito colateral, não por design explícito, mas ainda assim elimina).

É **Inaplicável** se é código morto/órfão (sem importador fora de testes) ou uma ferramenta `__DEV__`-only nunca entregue a usuários.

**Nem toda ocorrência de `SafeAreaView`, `onLayout` ou `useEffect` é incorreta** — essa regra foi aplicada caso a caso, não mecanicamente: por exemplo, `AssessmentScreen.tsx`'s React Compiler finding pré-existente em `folds`/`sites` não é desta classe e não foi tocado; os debug panels `__DEV__`-only foram deliberadamente mantidos como estão.

## 4. Inventário de ocorrências e classificação individual

Varredura de todos os importadores de `SafeAreaView` nativo em `src/` (confirmada repetidamente via `grep -rln "import { SafeAreaView } from 'react-native-safe-area-context'"` e, para pegar importações já convertidas mas com tags JSX remanescentes de forma mista, uma segunda varredura por `<SafeAreaView`/`</SafeAreaView>` literal fora de comentários).

**Confirmados e corrigidos nesta etapa** (lista completa — ~50 arquivos):

- `src/screens/TreinoScreen.tsx` — causa raiz relatada (classe 1c).
- `src/screens/HomeScreen.tsx` — mesma classe, **maior impacto possível**: ativa desde a primeiríssima renderização do app, sem prewarm (classe 1a) — todo cold start do app mostra o artefato. Não reportado pelo usuário; encontrado proativamente pela varredura transversal.
- `src/screens/AppShell.tsx` — duas ocorrências próprias: `WorkoutTabBlockedState` (estado de bloqueio da aba Treino) e, principalmente, o próprio componente `TabBar` — montado uma única vez, no início do `AppShell`, presente em **toda tela do app, todo cold start** (classe 1a — o maior impacto de todos, pois nenhuma outra ocorrência está presente em 100% das telas).
- Telas Nutrição (rotas internas de `NutritionShell.tsx`, classe 1e): `NutritionHomeScreen.tsx`, `NutritionWeeklySummaryScreen.tsx`, `NutritionPlanScreen.tsx`, `NutritionProfileScreen.tsx`, `NutritionGeneratingScreen.tsx` (2 branches) — já corrigidas no acompanhamento pós-Etapa-3.1 (§2.7), reconfirmadas intactas nesta etapa.
- Modais de Nutrição (classe 1d — remontam a cada abertura): `MealDetailsScreen.tsx`, `CreateCustomFoodScreen.tsx`, `NutritionPlanHistoryScreen.tsx`, `RegisterMealScreen.tsx`, `NutritionDiaryScreen.tsx`, `NutritionLibraryScreen.tsx` (dentro do helper `NuSheetHeaderModal`), `CreateRecipeScreen.tsx`, `MealAlternativeResultScreen.tsx`, `FoodSearchScreen.tsx` (incluindo o branch condicional `presentation === 'sheet'`).
- Telas com conditional simples / alta visibilidade (classe 1b): `AccountSettingsScreen.tsx`, `ConnectedAppsScreen.tsx`, `AuthScreen.tsx`, `ChangePasswordScreen.tsx`, `DeleteAccountScreen.tsx`, `EditProfileScreen.tsx`, `ProfileScreen.tsx`, `ProgressScreen.tsx`, `SettingsScreen.tsx`, `SubscriptionCenterScreen.tsx`, `SecurityScreen.tsx`, `NotificationSettingsScreen.tsx`, `HelpCenterScreen.tsx`, `HelpArticleScreen.tsx`, `SupportCasesScreen.tsx`, `SupportCaseDetailScreen.tsx` (3 branches inline, incluindo os dois estados de loading/erro), `SupportFormScreen.tsx`, `SupportSuccessScreen.tsx`, `HealthIntegrationScreen.tsx`, `EvolutionUnlockScreen.tsx`, `MyPlanScreen.tsx`, `PaywallScreen.tsx`.
- Telas de onboarding (classe 1e, router interno do funil): `OnboardingScreen.tsx`, `SocialProofScreen.tsx`, `AnalyzingScreen.tsx` (3 ocorrências), `PlanReadyScreen.tsx`, `AjFitProgressInterstitialScreen.tsx`, `EvolutionInterstitialScreen.tsx`, `GuidedWorkoutInterstitialScreen.tsx`, `HealthIntegrationOnboardingScreen.tsx`, `NotificationPermissionOnboardingScreen.tsx`, `MethodologyInterstitialScreen.tsx`, `NameStepScreen.tsx`, `QuestionStepScreen.tsx` (edges condicionais por teclado, preservadas como padding condicional).
- `src/screens/WorkoutScreen.tsx` — 2 ocorrências (view de execução principal + `CardioScreen`, componente próprio separado).
- `src/screens/AssessmentScreen.tsx` — 3 ocorrências: a tela principal (já correta antes desta etapa), e dois modais de lançamento que remontam a cada abertura — `GuidedAssessmentModal` e `ImportAssessmentModal` (classe 1d, não cobertos por etapas anteriores).
- `src/components/fitness/AssessmentActionCard.tsx`, `src/components/fitness/EquipmentPicker.tsx`, `src/components/support/SupportImageViewerModal.tsx` — modais próprios (classe 1d).
- `src/components/premium/PremiumRequiredSheet.tsx`, `src/components/photoVault/AddPhotoSheet.tsx` — bottom sheets com `edges={['bottom']}` apenas; inicialmente cogitados como de impacto menor (só padding inferior), mas classificados como **Confirmados** pela regra (são `Modal`s que remontam a cada abertura, classe 1d) e corrigidos para consistência — sem downside algum em fazê-lo.
- `src/components/legal/LegalDocumentModal.tsx`, `src/components/fitness/AssessmentHistoryModal.tsx`, `src/components/photoVault/PhotoVaultViewer.tsx`, `src/components/photoVault/PhotoCompareScreen.tsx`, `src/components/workoutShare/WorkoutShareComposer.tsx` — variante da classe 5 (§2.5): `Modal` com `SafeAreaProvider` aninhado próprio + `SafeAreaView` nativo **dentro** desse provider. A correção aqui não remove o provider aninhado (ele continua sendo a forma correta de medir insets para a raiz nativa separada do `Modal`) — remove apenas a camada redundante de remedição do `SafeAreaView` nativo sobre esse provider, substituindo por `useSafeAreaInsets()` lido do próprio provider aninhado.

**Já protegidos (nenhuma correção necessária):**

- Telas com `prewarm=true` em `AppShell.tsx`'s `usePrewarmQueue()`: `PROGRESS`, `PROFILE`, `ASSESSMENT`, `SETTINGS`, `NOTIFICATION_SETTINGS`, `SECURITY`, `CHANGE_PASSWORD`, `DELETE_ACCOUNT`, `EDIT_PROFILE`, `SUBSCRIPTION_CENTER`, `SUPPORT` — a fase invisível de prewarm dá tempo ao host nativo de medir antes de o usuário ver a tela. Essas telas foram, ainda assim, convertidas para `useSafeAreaInsets()` (correção "incondicional" por não ter nenhum downside e eliminar a dependência de o prewarm continuar existindo no futuro), mas não eram uma vulnerabilidade confirmada antes da correção.

**Inaplicáveis (nenhuma correção feita, com justificativa):**

- `src/screens/ConsistencyScreen.tsx` — órfã, sem importador vivo fora de testes (confirmado via `grep -rln`).
- `src/components/onboarding/InterstitialLayout.tsx`, `src/components/onboarding/AjInterstitialLayout.tsx` — órfãos, sem importador vivo fora de `sharedComponentsTheme.test.ts`.
- `src/components/dev/AjDebugPanel.tsx`, `src/components/dev/EvolutionDebugPanel.tsx`, `src/components/dev/NutritionGenerationDevTools.tsx` — ferramentas `__DEV__`-only, nunca entregues a usuários; a estabilidade do primeiro frame não é parte do contrato visual do produto para essas superfícies.

## 5. Mecanismo arquitetural compartilhado

**Decisão explícita: não foi criado um componente "SafeHeader" universal** para forçar todas as telas a seguir a mesma implementação — isso teria sido uma abstração paralela artificial, exatamente o que a instrução do usuário proibiu.

Em vez disso, duas decisões, cada uma justificada pela duplicação real de responsabilidade observada:

1. **`useSafeAreaInsets()` + padding explícito aplicado onde confirmado vulnerável.** É o mesmo padrão já estabelecido em etapas anteriores (`WorkoutSummaryScreen.tsx`), reaproveitado, não recriado — zero componentes novos para o caso comum (uma única raiz de `SafeAreaProvider`, a do app).
2. **`src/components/ui/ModalSafeAreaPad.tsx` (novo, pequeno, estritamente escopado).** Útil apenas para a sub-classe específica de "`Modal` nativo que bootstrapa seu próprio `SafeAreaProvider`" (§2.5) — um padrão real e repetido em 5+ arquivos distintos (duplicação de responsabilidade confirmada, não hipotética), não um mecanismo genérico oferecido a qualquer tela. Não substitui `useSafeAreaInsets()` nos demais casos; é a camada de padding para esse provider aninhado específico, no lugar do `SafeAreaView` nativo redundante.
3. **Guardrail automatizado (`src/screens/__tests__/safeAreaViewGuardrail.test.ts`, novo).** Varre `src/screens` e `src/components` e falha se qualquer novo `import { SafeAreaView } from 'react-native-safe-area-context'` aparecer fora de uma allowlist explícita e justificada (os mesmos itens "Inaplicáveis" do §4). Isso satisfaz o requisito de que novas telas herdem o comportamento correto sem depender exclusivamente de um desenvolvedor lembrar de aplicar a correção manualmente — qualquer reintrodução do padrão problemático quebra a suíte, não apenas uma revisão de código manual. Um segundo teste no mesmo arquivo garante que a allowlist não acumule entradas obsoletas (cada entrada deve, de fato, ainda importar `SafeAreaView`).

## 6. Regressão — casualidade não relacionada encontrada e corrigida durante a verificação

Durante a execução do processo descrito no item 7 (ver abaixo), um dos mecanismos de recuperação usados restaurou, para 13 arquivos específicos, um snapshot que por acaso também revertia silenciosamente duas correções funcionais **não relacionadas** à classe de problema desta etapa:

1. `AssessmentScreen.tsx` — o `Spinner` do feedback de salvamento havia perdido o guard `useIsScreenActive()` (Etapa 3.1), voltando a rodar `Animated.loop` indefinidamente fora de tela quando a tela ficava inativa logo após um save. Restaurado.
2. `NutritionLibraryScreen.tsx` — `foodsSourceLoading`/`recipesSourceLoading` haviam voltado a uma re-derivação inline em vez de usar a função pura testada `librarySourceLoading` (achado de fundação, `docs/audits/visual-integrity-foundation-hardening.md` §27, Etapa 3). Restaurado, com o import de `librarySourceLoading` reatribuído.

Ambas as regressões foram detectadas pela suíte de testes já existente (não por inspeção manual) e confirmadas, antes da correção, como **não causadas por nenhuma edição desta etapa** — via comparação direta contra o estado anterior ao incidente (ver §7). Nenhuma outra divergência foi encontrada nos demais 11 arquivos do mesmo snapshot.

## 7. Incidente de corrupção por concorrência entre agentes — divulgação transparente

Durante a execução desta etapa, 5 agentes de edição foram despachados em paralelo, sem isolamento de worktree, compartilhando a mesma árvore de trabalho. Um desses agentes relatou, por conta própria, ter executado um `git stash`/`pop` especulativo ("para comparar a saída do typecheck") que colidiu com edições concorrentes de outros agentes. Isso reverteu silenciosamente, na árvore compartilhada, 7 arquivos já corrigidos por mim (`HomeScreen.tsx`, `TreinoScreen.tsx`, 5 telas de Nutrição) e apagou do disco ~19 arquivos inteiramente novos de etapas anteriores (Etapa 2 a 3.1) que nunca haviam sido adicionados ao git.

**Recuperação executada:**
1. Identificados dois stashes relevantes no histórico (`git stash list`): um mais recente com 4 parents (inclui árvore de untracked files) cobrindo 13 arquivos específicos, e um mais antigo com 2 parents cobrindo 74 arquivos rastreados de forma abrangente.
2. `git stash apply` do mais recente restaurou com segurança todos os ~19 arquivos untracked (sem conflito, pois eram arquivos novos); a porção de arquivos rastreados desse stash falhou por conflito com o trabalho já refeito manualmente — sem sobrescrever nada.
3. `git checkout` sequencial (do snapshot mais antigo, depois o mais recente por cima) reconstruiu os 74+13 arquivos rastreados.
4. A correção do `AppShell.tsx` (`TabBar`/`WorkoutTabBlockedState`) — ausente de ambos os snapshots por ser mais recente que os dois — foi reaplicada manualmente.
5. A regressão funcional não relacionada do item 6 foi detectada pela suíte de testes e corrigida.

**Resultado da recuperação, verificado nesta sessão:** `npx tsc --noEmit` limpo, suíte completa (`npx vitest run`) com 9649/9649 testes passando (413 skipped, nenhuma falha), lint limpo nos arquivos tocados (apenas avisos pré-existentes não relacionados, confirmados via `git show HEAD:<arquivo>` idêntico antes desta sessão), auditoria i18n com 0 issues bloqueantes. Nenhum dado foi definitivamente perdido — mas o incidente em si é relatado aqui porque é uma anomalia operacional relevante, não porque restou alguma lacuna sem resolução.

**Causa raiz do incidente e lição retida:** despachar múltiplos agentes de edição de arquivos em paralelo sem isolamento de worktree (`isolation: 'worktree'`) permite que uma operação de git destrutiva de UM agente corrompa o trabalho de TODOS os demais e do próprio orquestrador, na árvore inteira — não apenas os arquivos daquele agente. Etapas futuras que precisem de paralelismo de edição devem usar isolamento de worktree por agente.

## 8. Testes de regressão adicionados

- `src/screens/__tests__/safeAreaViewGuardrail.test.ts` (novo) — guardrail arquitetural (§5.3): falha a suíte se qualquer novo `SafeAreaView` nativo aparecer fora da allowlist justificada; segunda asserção garante que a allowlist não fique obsoleta.
- `src/screens/nutrition/__tests__/nutritionShellRouteTransitionLayoutStability.test.ts` (da correção pós-Etapa-3.1, reconfirmado nesta etapa) — cobre primeira montagem/reativação das rotas internas da Dieta.
- Testes estruturais por arquivo, atualizados para refletir o novo contrato (`useSafeAreaInsets()` + padding, não mais `SafeAreaView`/`edges`): `editProfileFixedLayout.test.ts`, `notificationPermissionOnboardingScreen.test.ts`, `planReadyNarrationTap.test.ts`, `nutritionDiaryPresentation.test.ts`, `photoVaultUiStructure.test.ts`, `workoutShareComposerStructure.test.ts` (2 asserções) — nenhum teste teve sua intenção original enfraquecida; cada um foi reescrito para verificar o novo contrato pretendido, não apenas para passar.
- `migratedScreensLifecycle.test.ts` e `nutritionLibraryEtapa9.test.ts` já cobriam, antes desta etapa, as duas regressões funcionais do §6 — foram as responsáveis por detectá-las; nenhuma alteração nesses dois arquivos de teste foi necessária, apenas na implementação.

**Limitação de validação explícita:** assim como nas etapas anteriores, este ambiente não tem um renderizador de componentes React Native configurado (`vitest.config.mts` está escopado a lógica de domínio pura em TS) — os testes acima são estruturais (buscas no código-fonte) ou behavioral sobre funções puras extraídas, não testes de renderização real. **O sucesso da suíte de testes não prova, por si só, a estabilidade visual real em dispositivo** — isso continua exigindo validação manual, como em todas as etapas anteriores desta série.

## 9. Impactos de performance, memória e navegação

- Nenhum delay artificial, fade, loading global ou ocultação de tela adicionados.
- Nenhuma pré-montagem indiscriminada: o `prewarm` continua restrito às mesmas 11 telas já estabelecidas; nenhuma tela nova foi adicionada à fila de prewarm.
- `useSafeAreaInsets()` é estritamente mais barato que `<SafeAreaView>` nativo: elimina uma medição nativa por montagem, sem adicionar nenhum listener/query novo (o contexto já é mantido pelo `SafeAreaProvider` único do app, sempre existente).
- `ModalSafeAreaPad` (novo componente) é uma função pura de `View` + `useSafeAreaInsets()` — nenhum estado, efeito ou listener próprio; custo idêntico ao padrão já usado em outras ~50 telas.
- Nenhuma mudança de design, de roteador, ou de regra de negócio. Nenhuma mudança de timing de navegação (nenhum delay/animação alterados).

## 10. Checklist manual direcionado (validação em dispositivo, pendente)

1. Abrir o app a partir de um cold start — confirmar que a Home e a barra de navegação inferior (`TabBar`) já aparecem com o layout final, sem ajuste perceptível no topo/rodapé.
2. Navegar para Treino pela primeira vez na sessão — confirmar que o cabeçalho (avatar + ticker) já aparece na posição final, sem o salto antes relatado.
3. Sair do Treino e voltar — confirmar que o comportamento (já correto antes) permanece correto.
4. Repetir o fluxo original relatado (Dieta → Resumo Semanal → voltar para a Home da Dieta) — confirmar que a correção da Etapa 3.1 continua válida.
5. Abrir qualquer modal de Nutrição pela primeira vez (ex.: criar receita, buscar alimento, biblioteca) — confirmar ausência de salto no cabeçalho do modal.
6. Abrir o comparador de fotos (`PhotoCompareScreen`) e o visualizador de fotos (`PhotoVaultViewer`) — confirmar que as ações inferiores continuam corretamente abaixo da safe area, sem salto perceptível na abertura.
7. Completar um treino e abrir a tela de compartilhamento pós-treino (`WorkoutShareComposer`) — confirmar que a composição/exportação do poster não foi afetada (a correção não toca a lógica de captura, apenas a camada de padding visível).
8. Em um dispositivo com teclado visível, abrir uma pergunta do onboarding (`QuestionStepScreen`) — confirmar que o padding inferior condicional (`keyboardVisible`) continua se comportando como antes.
9. Girar o dispositivo / mudar para um dispositivo com notch diferente — confirmar que os insets corretos continuam sendo aplicados (comportamento do `useSafeAreaInsets()` idêntico ao do provider raiz, sem regressão de responsividade).

### Estado final do Git

```
Branch: main
Nenhum commit criado.

Modificados nesta rodada (Etapa 3.2), além de tudo já listado nas Etapas 2/3/3.1:
  ~50 arquivos de tela/componente: conversão SafeAreaView nativo -> useSafeAreaInsets()/ModalSafeAreaPad
    (lista completa no §4 deste documento)
  src/screens/AssessmentScreen.tsx — reaplicação do guard useIsScreenActive() no Spinner (regressão não relacionada, §6)
  src/screens/nutrition/NutritionLibraryScreen.tsx — reaplicação do uso de librarySourceLoading (regressão não relacionada, §6)
  src/screens/__tests__/editProfileFixedLayout.test.ts
  src/screens/__tests__/notificationPermissionOnboardingScreen.test.ts
  src/screens/__tests__/planReadyNarrationTap.test.ts
  src/screens/__tests__/photoVaultUiStructure.test.ts
  src/screens/__tests__/workoutShareComposerStructure.test.ts
  src/screens/nutrition/__tests__/nutritionDiaryPresentation.test.ts

Novos (Etapa 3.2):
  src/components/ui/ModalSafeAreaPad.tsx
  src/screens/__tests__/safeAreaViewGuardrail.test.ts

Artefatos das etapas anteriores permanecem presentes e preservados:
  docs/audits/visual-integrity-and-navigation-audit.md
  docs/audits/visual-integrity-foundation-implementation.md
  docs/audits/visual-integrity-foundation-hardening.md
  docs/audits/visual-integrity-global-adoption.md (este arquivo, agora com Etapa 3, 3.1 e 3.2)
```

### Validação executada nesta rodada

- `npx tsc --noEmit`: limpo.
- `npx vitest run`: 701 arquivos de teste, 9649 testes passando, 413 skipped, 0 falhas.
- `npx eslint` nos arquivos tocados: 0 erros novos (avisos pré-existentes confirmados idênticos a `HEAD` antes desta sessão).
- `npm run i18n:audit`: 0 issues bloqueantes.

Aguardando sua validação manual e aprovação explícita. Nenhum commit, push ou deploy foi feito. A Etapa 4 não foi iniciada.
