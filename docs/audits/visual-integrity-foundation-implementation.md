# Etapa 2 — Fundação arquitetural de integridade visual e implementação piloto (Nutrição)

> **Registro histórico de investigação — não é documentação normativa vigente.**
> O contrato atual (o que vale hoje, para qualquer tela nova) está em
> `docs/23_navegacao_e_lifecycle.md` (navegação/lifecycle dentro do
> `AppShell`, §§1-21) e `docs/26_bootstrap_e_navegacao_raiz.md`
> (gate de navegação raiz). Este arquivo preserva o diagnóstico e as
> decisões tomadas nesta rodada específica — útil para entender POR QUE
> uma regra existe, não para decidir o que uma tela nova deve fazer.

- **Data:** 2026-12-21
- **Branch:** `main`, nenhum commit criado.
- **Escopo executado:** fundação compartilhada (`usePresentationGate`) + correção integral do caso `todayDiary` na Nutrição + testes comportamentais + documentação + matriz de adoção para as demais telas. **Nenhuma migração global foi feita.**

---

## 1. Diagnóstico revisado

A auditoria anterior (`docs/audits/visual-integrity-and-navigation-audit.md`) identificou corretamente o sintoma (anéis de macro em 0%, "próximo prato" errado) e a ausência de uma flag "carregado" para `todayDiary`. Investigação mais profunda nesta etapa encontrou **três correções ao diagnóstico anterior**, todas confirmadas por leitura direta do código (não hipóteses):

1. **Correção de causa-raiz nº1 (mais profunda do que a auditoria apontou):** `subscribeToDiaryDay` (`src/services/nutritionDiary.ts`) tem dois listeners independentes — o doc do dia e a subcoleção de refeições — sem garantia de ordem entre eles. A implementação anterior calculava `emit()` a partir de `dayData` mesmo que o listener de refeições disparasse primeiro; nesse caso, `onDay(null)` era chamado como se o dia estivesse confirmado vazio, mesmo com itens reais já presentes em memória, aguardando apenas o doc do dia. **Isto afeta os DOIS consumidores da função** — `todayDiary` (Home) e `diaryDay`/`diaryLoaded` (o modal do Diário) — não só o caso que a auditoria original relatou. Corrigido na própria função de serviço (não em cada call site), preservando a assinatura e o número de listeners/leituras.
2. **Correção de causa-raiz nº2 (bug não identificado antes):** o efeito que assina `todayDiary` calculava `today = todayLocalDate()` uma única vez na montagem e nunca mais — uma sessão aberta durante a virada da meia-noite local (ou reaberta do background no dia seguinte) continuava lendo o diário do dia ANTERIOR indefinidamente. Isto não é o mesmo bug relatado (revalidação/flash), mas pertence à mesma categoria ("integridade de contexto") e está explicitamente no escopo desta etapa ("a troca de dia invalida corretamente a apresentação anterior").
3. **Refinamento da estratégia de correção:** a auditoria anterior sugeriu adicionar `todayDiary` ao gate de tela inteira (`canRetainPresentation`). **Isto teria sido um erro** — o Etapa 2 pede explicitamente que fontes secundárias não bloqueiem a tela inteira (§5). A correção certa não é fazer `todayDiary` bloquear o `NutritionShell`; é dar à `NutritionHomeScreen` uma distinção local de três estados (pendente/vazio/com-dados) só para os widgets que dependem dele, deixando o resto do plano renderizar imediatamente. Implementado assim.

---

## 2. Evidências anteriores à implementação

- Antes de qualquer mudança de código, a etapa anterior já havia confirmado por execução real: `npx vitest run src/screens/__tests__/appShellNavigationStructure.test.ts src/screens/__tests__/appShellNutritionNavigationStructure.test.ts src/components/navigation` → **6 arquivos, 46 testes, 0 falhas**. Essa é a baseline estrutural herdada; a suíte completa (`npx vitest run`) só foi rodada integralmente DEPOIS das mudanças desta etapa (resultado em §10) — não foi capturado um número de baseline da suíte inteira antes de começar, por isso §10 reporta apenas o resultado pós-mudança mais a confirmação de que nenhum teste pré-existente passou a falhar.
- `npx tsc --noEmit` limpo antes de iniciar (herdado da etapa anterior).
- Tentativa de validação em runtime (ver §11 "Resultados de validação visual" e §18): **nenhum simulador com build instalável foi encontrado.** `xcrun simctl list devices` mostra simuladores iOS disponíveis (`iPhone 17 Pro`, `iPhone 17 Pro Max`), mas o único build existente em `DerivedData` (`AJFit-fcbrfoolqyhsteekfbqyfqjlgacg/Build/Products/Debug-iphoneos/AJFit.app`, 2026-12-05) é um build de **dispositivo físico** (`iphoneos`), incompatível com o simulador. Gerar um build de simulador exigiria `expo run:ios` completo (pod install + compilação nativa), uma operação longa e com risco de falha fora do orçamento razoável desta etapa de implementação (distinta de uma etapa de diagnóstico). **Este impedimento é concreto e foi registrado antes de qualquer tentativa de reprodução visual — nenhuma reprodução visual foi declarada.**

---

## 3. Arquitetura implementada

```
src/hooks/usePresentationGate.ts          — contrato compartilhado (novo)
src/nutrition/ui/homePresentation.ts      — derivação pura do estado de apresentação da Nutrição (novo)
src/components/nutrition/skeletonMotion.ts — decisão pura de quando animar o skeleton (novo)
src/services/nutritionDiary.ts            — subscribeToDiaryDay: corrige a corrida dia/refeições (alterado)
src/screens/nutrition/NutritionShell.tsx  — adota o gate; todayDiary ganha identidade (uid,dia) e tri-estado (alterado)
src/screens/nutrition/NutritionHomeScreen.tsx — usa deriveNutritionHomePresentation; nunca fabrica zero/próximo-prato (alterado)
src/components/nutrition/NutritionPrimitives.tsx — SkeletonBlock respeita useIsScreenActive + reduced motion (alterado)
```

Nenhuma dependência nova. Nenhuma alteração ao sistema de navegação, a `PersistentScreen`, `ScreenActivity` ou `ScreenContent` — não foi encontrado nenhum defeito concreto neles que exigisse mudança.

---

## 4. Contrato da abstração compartilhada

### `usePresentationGate(identity, canRetain): { hasUsablePresentation }`

Generaliza apenas a parte que era idêntica nas cinco implementações manuais já existentes (`useAssessments`, `useLoadProgress`, `useHealthWeightSamples`, `useWorkoutActivitySnapshot`, `NutritionShell`): um latch indexado por identidade — uma vez `true` para uma identidade, permanece `true` mesmo que a fonte volte a `false` para uma revalidação da MESMA identidade; reseta sempre que a identidade muda.

Responsabilidades e onde elas vivem (por quê cada uma é ou não compartilhada):

| Responsabilidade (pedida na Etapa 2 §4) | Onde vive | Por quê |
|---|---|---|
| 1. Identidade da apresentação | `PresentationIdentity` (objeto arbitrário de primitivos — uid, dia, plano, sessão, o que for) | Compartilhado — é só uma chave serializável, não um enum fixo |
| 2. Prontidão das fontes | Caller computa `canRetain`/`initialSourcesReady` | Domínio-específico — nº de fontes e quais são obrigatórias varia por tela |
| 3. Loading vs. vazio-legítimo | Cada fonte mantém seu próprio `[valor, loaded, error]`, resetado no efeito que resubscreve na troca de identidade | Já é um idioma estabelecido no projeto (`profileLoaded`/`planLoaded`/`diaryLoaded`); generalizar teria exigido inventar uma máquina de estados que a Etapa 2 pede para evitar |
| 4. Apresentação utilizável | `hasUsablePresentation` | Compartilhado |
| 5. Retenção durante revalidação | O latch em si | Compartilhado — é o único propósito do hook |
| 6. Invalidação de contexto | Mudança de `identity` dispara reset automático | Compartilhado |
| 7. Erros | Caller decide (`!hasError` entra no `canRetain` que o caller computa) | Domínio-específico — "erro bloqueia ou só degrada" varia |
| 8. Proteção contra resultado obsoleto | Cleanup de `useEffect`/listener já cobre isto em todo o código existente | Já resolvido pelo idioma existente; centralizar duplicaria, não substituiria |
| 9. Transições consistentes | Consequência de 1+5+6 juntos | Compartilhado |

**Quando usar:** uma fonte cujo `loaded` reseta para `false` na MESMA identidade (dirigido por um `reloadKey`/retry) e cuja tela não deve voltar a skeleton nessa revalidação.
**Quando NÃO usar:** uma fonte puramente reativa (`onSnapshot` sem `reloadKey` próprio) nunca reseta `loaded` sozinha — envolver o hook ali seria um no-op. É exatamente o caso de `todayDiary`: o hook está presente (ver §6) para proteger uma futura fonte de revalidação que ainda não existe, não porque o hoje precise dele.

Trade-off documentado: o hook usa `useRef` mutado durante o render (não `useState`) — mais simples que o padrão anterior de "setState durante o render" (que forçava um re-render extra só para estabilizar o latch); o valor já reflete a decisão no MESMO render em que `canRetain` virou verdadeiro, sem o commit extra.

---

## 5. Decisões técnicas e justificativas

| Decisão | Justificativa |
|---|---|
| `todayDiary` fica FORA do gate de tela inteira do `NutritionShell` | Etapa 2 §5 proíbe explicitamente bloquear a tela inteira por uma fonte secundária |
| `todayDiary: Doc \| null \| undefined`, `undefined` = pendente | Único jeito de distinguir "não resolvido" de "resolvido vazio" sem inventar um enum — mesmo idioma já usado em `SupportCaseDetailScreen` (`Doc \| null \| undefined`) |
| Identidade de `todayDiary` é `(uid, dia)`, não só `uid` | Pedido explícito da Etapa 2 §4/§6 — uma virada de dia deve invalidar como uma troca de usuário |
| Correção da corrida em `subscribeToDiaryDay` na própria função de serviço | Beneficia os dois consumidores (Home e modal do Diário) de uma vez, sem duplicar a correção; não muda a assinatura nem o nº de listeners |
| `deriveNutritionHomePresentation` extraída como função pura | Permite testar a distinção pendente/vazio/dados sem montar a tela (não há `react-test-renderer`/`testing-library` no projeto) |
| `usePresentationGate` usa `useRef`, não `useState` | Evita o commit extra que o padrão anterior precisava só para estabilizar o latch — mais simples, não mais complexo |
| `SkeletonBlock` ganha `useIsScreenActive`+`useReducedMotionPreference` | Reaproveita hooks já existentes no projeto (`ScreenActivity`, `lib/reducedMotion.ts`) — nenhuma dependência nova |
| Linha "próxima refeição" fica ausente (não um skeleton do mesmo tamanho) enquanto pendente | Decisão explícita, não uma omissão: reservar altura para um card que pode não existir seria fabricar um layout, não apenas um valor. O anel de macros (altura sempre fixa, sempre existe) recebe skeleton; o card condicional, não. Ver §7 para o trade-off de layout residual aceito. |

---

## 6. Alterações na Nutrição (detalhe)

### `src/services/nutritionDiary.ts` — `subscribeToDiaryDay`
Adiciona uma flag `dayReceived`; `emit()` não chama `onDay` até o doc do dia ter resolvido pelo menos uma vez — elimina a janela em que o listener de refeições, resolvendo primeiro, relatava "dia vazio" com itens reais já em memória.

### `src/screens/nutrition/NutritionShell.tsx`
- `todayDiary` agora `Doc | null | undefined`; `todayDiaryLoaded` acompanha.
- `todayKey` substitui o cálculo único de "hoje" — resincroniza em `AppState` → `'active'`, mesma idioma já usado no efeito de `initialRequest`.
- Erro na assinatura cai em `fallbackTodayDiaryOnError` (nunca reescreve um valor já resolvido; só usa `null` se nada tinha resolvido ainda).
- `presentationOwner` manual substituído por `usePresentationGate({ uid }, canRetainPresentation)` — mesmo comportamento, menos código duplicado.
- `todayDiary` NÃO entra em `canRetainPresentation` (comentário explícito no código apontando para esta decisão).

### `src/screens/nutrition/NutritionHomeScreen.tsx`
- `NutritionHomeState['plan'].todayDiary` tipado `Doc | null | undefined`.
- Toda a derivação (`consumed`/`next`/`followed`/`loggedMealCount`/linhas de refeição) delegada a `deriveNutritionHomePresentation` — nenhuma lógica duplicada entre a tela e os testes.
- Anel de macros: skeleton de 340px (altura real do componente) enquanto pendente, nunca um anel em 0%.
- Card "próxima refeição": ausente enquanto pendente (não adivinha).
- Linhas "refeições de hoje": status `'pending' | 'empty' | 'logged'` — nunca marca uma refeição pendente como vazia nem como "próxima".
- Ticker: omite consumo/proteína/contagem de refeições/seguimento do plano enquanto pendentes, em vez de mostrar zero.

### `src/components/nutrition/NutritionPrimitives.tsx` — `SkeletonBlock`
Loop pausa quando a tela não está ativa OU quando "reduzir movimento" está ligado (opacidade fixa em 1 nesse caso — sem pulso, mas também sem esconder o conteúdo).

---

## 7. Comparação de comportamento antes e depois

| Cenário | Antes | Depois |
|---|---|---|
| Plano resolve antes do diário | Anel mostra 0% real, card "próxima refeição" mostra o primeiro slot do plano, trocando sem aviso quando o diário chega | Anel mostra skeleton, nenhum card de "próxima refeição", linhas de refeição neutras — tudo aparece de uma vez quando o diário resolve |
| Diário resolve antes do plano | Sem mudança (plano já era o gate de tela inteira) | Sem mudança |
| Diário resolvido e genuinamente vazio | Idêntico ao "pendente" (ambos eram `null`) — indistinguível | Anel real em 0%, "próxima refeição" = café da manhã, linhas "vazio" — agora distinto de pendente |
| Revalidação com apresentação já válida (ex.: reload do perfil) | Comportamento correto antes e depois (gate já existia) — agora via hook compartilhado em vez de estado manual | Idêntico, código mais simples |
| Virada de dia com app aberto | `todayDiary` continuava lendo o dia anterior indefinidamente | Resincroniza no próximo retorno a foreground; identidade (uid, dia) invalida o valor antigo |
| Erro na leitura inicial do diário | Ficava pendente para sempre (nenhum tratamento de erro existia) | Cai para "resolvido vazio", nunca loading infinito |
| Erro numa revalidação do diário (já havia valor bom) | N/A (sem tratamento) | Mantém o valor já resolvido, não descarta |
| Tela de Nutrição inativa (outra aba em foco) | `SkeletonBlock` continuava animando indefinidamente (loop `Animated.loop` sem guarda) | Loop pausa; retoma ao reativar |
| Layout | Card de refeição aparecendo/desaparecendo causava salto de ~0-170px dependendo do conteúdo real | O mesmo salto ainda ocorre quando o card realmente aparece pela primeira vez (decisão documentada em §5 — reservar o espaço seria fabricar layout); a diferença é que agora ele aparece/desaparece no momento CERTO (dado real resolvido), não um momento errado seguido de correção |

**Responsividade/latência:** nenhuma leitura, listener ou consulta adicional foi introduzida — mesmos 2 listeners de `subscribeToDiaryDay` (dia + refeições), mesmo número de efeitos no `NutritionShell` (um `todayKey`/`AppState` a mais, que é só JS local, sem rede). Nenhum delay artificial foi adicionado em nenhum ponto.

---

## 8. Arquivos modificados

```
M  docs/23_navegacao_e_lifecycle.md
M  docs/nutrition/08_frontend/states_and_loading.md
M  src/components/nutrition/NutritionPrimitives.tsx
M  src/screens/__tests__/navigationOptimizationStructure.test.ts
M  src/screens/nutrition/NutritionHomeScreen.tsx
M  src/screens/nutrition/NutritionShell.tsx
M  src/screens/nutrition/__tests__/nutritionShellRegression.test.ts
M  src/services/nutritionDiary.ts
A  docs/audits/visual-integrity-and-navigation-audit.md          (etapa anterior)
A  docs/audits/visual-integrity-foundation-implementation.md     (este arquivo)
A  src/components/nutrition/__tests__/skeletonMotion.test.ts
A  src/components/nutrition/skeletonMotion.ts
A  src/hooks/__tests__/usePresentationGate.test.ts
A  src/hooks/usePresentationGate.ts
A  src/nutrition/ui/__tests__/homePresentation.test.ts
A  src/nutrition/ui/homePresentation.ts
A  src/services/__tests__/nutritionDiaryDaySubscription.test.ts
```

---

## 9. Testes adicionados

| Arquivo | Cobre |
|---|---|
| `src/hooks/__tests__/usePresentationGate.test.ts` (6 testes) | Latch não-usável até `canRetain=true`; retém através de revalidação (`canRetain=false` na mesma identidade); limpa na troca de identidade; identidade composta (uid+dia); ordem de chaves não importa |
| `src/services/__tests__/nutritionDiaryDaySubscription.test.ts` (3 testes) | **Regressão** — `onDay` nunca chamado antes do doc do dia resolver, mesmo com o listener de refeições disparando primeiro (falha no código anterior, passa no corrigido); ordem "dia primeiro" continua correta; dia ausente resolve para `null`, não pendente |
| `src/nutrition/ui/__tests__/homePresentation.test.ts` (8 testes) | Pendente (sem zero fabricado, sem próximo-prato adivinhado, toda linha neutra); resolvido-vazio (zero real, café-da-manhã é o próximo); resolvido-com-dados (consumo real, próximo correto, linha "logged"); todas as refeições registradas (sem próximo, nenhuma linha marcada); transição monotônica pendente→vazio→dados; limite de responsabilidade para resultados fora de ordem; `fallbackTodayDiaryOnError` (erro inicial vs. erro em revalidação) |
| `src/components/nutrition/__tests__/skeletonMotion.test.ts` (6 testes) | Decisão de animar/pausar cruzando tela-ativa × reduzir-movimento, e o valor de opacidade de repouso em cada caso |
| `src/screens/__tests__/navigationOptimizationStructure.test.ts` (atualizado, +1 teste) | `NutritionShell` chama o hook compartilhado com a identidade/gate corretos; `todayDiary` fica fora do gate de tela inteira |
| `src/screens/nutrition/__tests__/nutritionShellRegression.test.ts` (atualizado) | `RegisterMealScreen` recebe `todayDiary ?? null` (contrato existente preservado) |

Nenhum teste usa `sleep`/delay arbitrário — todos controlam manualmente a ordem de callbacks/promises/estados. Nenhum teste é satisfeito pela mera presença textual de `useIsScreenActive`/flags `loaded` — todos exercitam o comportamento real (função pura real, ou mock determinístico do Firestore disparando snapshots na ordem escolhida pelo teste).

---

## 10. Resultados dos testes

```
npx tsc --noEmit        → limpo
npx vitest run          → 695 arquivos, 9562 testes, 0 falhas, 413 skipped (inalterados)
npx eslint <arquivos alterados>  → 0 erros (2 warnings pré-existentes não relacionados, em NutritionShell.tsx, já presentes antes desta etapa)
npm run i18n:audit      → 0 blocking issues (nenhuma string nova precisando de tradução — '···' e strings vazias não são texto traduzível)
```

Os 46 testes de `appShellNavigationStructure`/`appShellNutritionNavigationStructure`/`navigation*` citados na auditoria anterior continuam passando, mais os novos. Dois testes de string-match (`navigationOptimizationStructure.test.ts` e `nutritionShellRegression.test.ts`) quebraram ao longo do caminho porque checavam literalmente o texto-fonte antigo (`presentationOwner.uid !== uid`, `day={todayDiary}`) — foram atualizados para refletir a nova implementação semanticamente equivalente (ou melhor: o novo teste em `navigationOptimizationStructure.test.ts` passou a checar explicitamente que `todayDiary` fica fora do gate de tela inteira, o que o teste antigo não verificava). Isso não é uma regressão; é a consequência esperada de mudar a implementação que esses testes travam.

---

## 11. Resultados de validação visual

**Nenhuma validação visual em simulador ou dispositivo real foi possível nesta etapa.** Impedimento concreto: nenhum build de simulador iOS existe no ambiente (apenas um build de dispositivo físico, incompatível); gerar um novo build de simulador exigiria uma compilação nativa completa, fora do orçamento desta etapa. Isto é uma **pendência bloqueadora para a aprovação definitiva** desta solução, conforme a própria Etapa 2 exige (§2/§11).

O que FOI verificado, e como:
- **Análise estática:** leitura completa de `NutritionShell.tsx`, `NutritionHomeScreen.tsx`, `nutritionDiary.ts` antes e depois da mudança — comportamento rastreado linha a linha.
- **Teste automatizado determinístico:** todos os cenários de §9 acima, cobrindo os estados intermediários exigidos pela Etapa 2 (pendente, vazio, com-dados, erro inicial, erro em revalidação, troca de identidade, ordem de chegada).
- **NÃO verificado:** aparência real dos pixels (skeleton vs. anel, tempo de transição percebido, comportamento em iOS vs. Android, rede lenta real, memória/CPU em dispositivo).

---

## 12. Impactos sobre performance, memória e consultas

- **Consultas/listeners Firestore:** inalterados — `subscribeToDiaryDay` continua com os mesmos 2 listeners de topo (dia + coleção de refeições) mais um por refeição com itens, exatamente como antes. Nenhuma leitura nova.
- **Memória:** `usePresentationGate` usa um `useRef` por chamada (3 instâncias no total no código atual — uma em `NutritionShell` para a tela inteira, implicitamente coberta); desprezível.
- **CPU:** `deriveNutritionHomePresentation` é uma função pura sobre no máximo ~6 refeições — mesma ordem de grandeza do código que substituiu (era inline, agora é uma chamada de função).
- **Tempo de inicialização:** sem mudança — nenhuma nova fonte de dado, nenhum novo efeito bloqueante. O único efeito novo (`AppState` → recalcular `todayKey`) não dispara leitura nenhuma por si só; só decide SE a assinatura existente deve trocar de identidade.
- **Animação:** `SkeletonBlock` agora para de animar quando a tela de Nutrição não está em foco — reduz trabalho de CPU/GPU em segundo plano (correção, não regressão).

---

## 13. Matriz individualizada das telas (inventário desta rodada)

Esta rodada reenumerou os arquivos de tela/overlay do app: **37 em `src/screens/` (excluindo o roteador `AppShell.tsx`), 18 em `src/screens/nutrition/` (excluindo o roteador `NutritionShell.tsx`), 8 em `src/screens/onboarding/`, 5 componentes de tela cheia fora de `src/screens/`** (`WorkoutSummaryScreen`, `StreakEvolveScreen`, `PhotoCompareScreen`, `QuestionStepScreen`, `EvolutionCelebration`) **= 68 telas-folha, mais os 2 roteadores (`AppShell`, `NutritionShell`) = 70 arquivos no total.** A auditoria anterior reportou 69 — a diferença de 1 é apenas critério de contagem (inclusão/exclusão dos roteadores), não uma tela nova encontrada ou perdida.

Legenda de colunas: **Conf.** = conformidade com o novo contrato (`N/A` = não precisa de contrato nenhum); **Migrar?** = precisa adotar `usePresentationGate`/o padrão pendente-vazio-dados; **Prior.** = prioridade se migrar (Alta/Média/Baixa/—).

### 13.1 Abas principais e roteadores

| Tela | Arquivo | Conf. | Migrar? | Justificativa | Risco | Prior. | Testes existentes | Validação pendente |
|---|---|---|---|---|---|---|---|---|
| NutritionShell | `screens/nutrition/NutritionShell.tsx` | ✅ Adotado nesta etapa | — | Caso piloto | Baixo (coberto por testes) | — | `navigationOptimizationStructure.test.ts`, `appShellNutritionNavigationStructure.test.ts` | Visual em dispositivo (§11) |
| NutritionHomeScreen | `screens/nutrition/NutritionHomeScreen.tsx` | ✅ Adotado nesta etapa | — | Caso piloto | Baixo | — | `homePresentation.test.ts` | Visual em dispositivo |
| AppShell (roteador) | `screens/AppShell.tsx` | N/A | Não | É o próprio mecanismo de `PersistentScreen`/`ScreenContent`; não tem fontes de dado próprias para retenção | — | — | `appShellNavigationStructure.test.ts` + 4 irmãos | Nenhuma nova |
| HomeScreen | `screens/HomeScreen.tsx` | Parcial — já tem `homeInitialReadiness`/`useHomeInitialVisualReady`, um mecanismo equivalente (não idêntico) | Opcional | Já resolve o mesmo problema à sua moda (fonte única, Home); migrar para o hook compartilhado reduziria duplicação mas não corrige nenhum bug conhecido | Baixo | Baixa | Estrutural (`AppShell` tests) | Nenhuma nova — já validado em commits anteriores (`54398aa2`) |
| TreinoScreen | `screens/TreinoScreen.tsx` | Já usa um latch próprio (`treinoHubPlanRef`) equivalente | Opcional | Mesmo raciocínio do Home | Baixo | Baixa | — | — |
| ProgressScreen | `screens/ProgressScreen.tsx` | N/A (sem fonte com revalidação própria identificada nesta rodada) | Não | — | Baixo | — | — | — |
| ProfileScreen | `screens/ProfileScreen.tsx` | N/A — tela puramente apresentacional, sem estado próprio | Não | Nenhuma complexidade a adicionar | — | — | — | — |
| WorkoutScreen | `screens/WorkoutScreen.tsx` | N/A — exceção deliberada ao keep-alive (seção 7 de `docs/23`) | Não | Remonta por design; retenção de apresentação não se aplica a uma tela que remonta a cada sessão | — | — | — | — |

### 13.2 Overlays do AppShell já "auditados" (prewarm+materialized)

| Tela | Conf. | Migrar? | Justificativa | Risco | Prior. |
|---|---|---|---|---|---|
| AssessmentScreen | N/A | Não | `useAssessments` já implementa o padrão corretamente (à mão) | Baixo | — |
| SettingsScreen | N/A | Não | Sem fontes assíncronas com revalidação | — | — |
| NotificationSettingsScreen | N/A | Não | Idem | — | — |
| SecurityScreen | N/A | Não | Idem | — | — |
| ChangePasswordScreen | N/A | Não | Ação pontual, sem estado de carregamento inicial relevante | — | — |
| DeleteAccountScreen | N/A | Não | Idem | — | — |
| EditProfileScreen | N/A | Não | Estado seedado de props, sem fetch próprio | — | — |
| SubscriptionCenterScreen | Parcial — múltiplos `ActivityIndicator` independentes (achado da auditoria anterior) | Opcional | Múltiplas seções carregando separadamente podem gerar pop-in escalonado; não confirmado visualmente | Médio | Média |
| MyPlanScreen | N/A | Não | Dados vêm do `AppShell`, sem revalidação própria identificada | — | — |
| ConsistencyScreen | N/A | Não | Sem estado nenhum | — | — |

### 13.3 Suporte

| Tela | Conf. | Migrar? | Justificativa | Risco | Prior. |
|---|---|---|---|---|---|
| HelpCenterScreen | N/A | Não | Conteúdo estático/local | — | — |
| HelpArticleScreen | Já tem latch próprio (`lastArticle`) equivalente ao hook | Opcional | Padrão já correto | Baixo | Baixa |
| SupportFormScreen | Já tem latch próprio (`lastFormRoute`) equivalente | Opcional | Idem | Baixo | Baixa |
| SupportSuccessScreen | N/A — exceção deliberada (fluxo one-shot) | Não | Nunca deveria reter nada entre aberturas | — | — |
| SupportCasesScreen | N/A — `loading &&` aditivo, não substitui a lista | Não | Padrão já seguro | — | — |
| SupportCaseDetailScreen | N/A — já usa `Doc \| null \| undefined` corretamente | Não | Já é o padrão recomendado por esta fundação | — | — |
| ConnectedAppsScreen | Tri-state (`HealthConnectionIntent \| 'loading'`) — já evita boolean-flash | Opcional | Padrão já razoável | Baixo | Baixa |
| HealthIntegrationScreen | N/A | Não | Estado de ação, não de carregamento inicial | — | — |
| AccountSettingsScreen | N/A | Não | Sem estado nenhum | — | — |

### 13.4 Overlays de celebração/revelação (remontagem total por design)

| Tela | Conf. | Migrar? | Justificativa | Risco | Prior. |
|---|---|---|---|---|---|
| EvolutionUnlockScreen | N/A | Não | Modal nativo, vida curta, sem revalidação | — | — |
| EvolutionCelebration | N/A | Não | One-shot; closures já protegidas por `onDoneRef` (correção `cd6dd0ef`) | — | — |
| NewPlanRevealScreen | N/A | Não | One-shot | — | — |
| StreakEvolveScreen | HIPÓTESE não confirmada — `motionReady` com sequenciamento em 2 efeitos | Avaliar (não migrar) | Risco é de ordenação de animação, não de retenção de apresentação — fora do escopo deste contrato | Baixo-Médio | Baixa |
| WorkoutSwapPreviewScreen | HIPÓTESE não confirmada — múltiplos `Animated.Value` | Avaliar (não migrar) | Idem | Médio | Média |
| WorkoutSummaryScreen | HIPÓTESE não confirmada — skeleton→conteúdo logo após alta emoção do usuário | **Candidata a próximo piloto** | Forma mais parecida com o caso Nutrição (skeleton/conteúdo real); ainda não confirmada visualmente | Médio-Alto | **Alta** |

### 13.5 Sub-telas de Nutrição (filhas do `NutritionShell`, não envolvidas em `PersistentScreen` individualmente)

| Tela | Conf. | Migrar? | Justificativa | Risco | Prior. |
|---|---|---|---|---|---|
| NutritionDiaryScreen | ✅ Já correto — `dayLoaded` explícito desde antes desta etapa | Não | Já é o padrão recomendado | Baixo | — |
| NutritionWeeklySummaryScreen | Duas guardas de skeleton de granularidade diferente (achado da auditoria anterior) | Avaliar | Risco de pop-in escalonado entre seções; não confirmado | Médio | Média |
| FoodSearchScreen | Fetch de alimentos próprios sem flag de loading (achado da auditoria anterior) | Avaliar | Mitigado por TTL de cache de 5 min, mas tecnicamente correto corrigir | Baixo-Médio | Baixa |
| NutritionLibraryScreen | Não investigado a fundo nesta rodada | Avaliar | — | Desconhecido | Baixa |
| NutritionProfileScreen | N/A | Não | Formulário seedado de props | — | — |
| NutritionPlanScreen | N/A | Não | Prop-driven, sem fetch próprio | — | — |
| NutritionGeneratingScreen | N/A | Não | Reflete `job`/`activeJob` já geridos pelo Shell | — | — |
| NutritionPlanHistoryScreen | N/A | Não | `loading` simples substitui conteúdo inteiro (padrão aceitável para uma lista secundária) | Baixo | — |
| MealDetailsScreen | N/A | Não | Prop-driven | — | — |
| MealFeedbackSheet | N/A | Não | Prop-driven | — | — |
| MealAlternativeResultScreen | N/A | Não | Estado de requisição simples (`loading`/`result`/`error`), não revalidação | — | — |
| RegisterMealScreen | N/A | Não | Lê `todayDiary` já resolvido pelo Shell (contrato preservado nesta etapa) | — | — |
| CreateCustomFoodScreen | N/A | Não | Formulário | — | — |
| CreateRecipeScreen | N/A | Não | Formulário | — | — |
| RecipeQuantityModal | N/A | Não | Formulário | — | — |
| FoodQuantityModal | N/A | Não | Formulário | — | — |
| BarcodeScannerModal | HIPÓTESE não confirmada — câmera + animação coordenadas (achado da auditoria anterior) | Avaliar | Risco de ordenação de animação, não de retenção de dados — fora do escopo deste contrato | Médio | Baixa |

### 13.6 Onboarding (montagem fresca por passo, por design)

| Tela | Conf. | Migrar? | Justificativa |
|---|---|---|---|
| Todas as 8 telas (`WelcomeInterstitialScreen`, `MethodologyInterstitialScreen`, `NameStepScreen`, `HealthIntegrationOnboardingScreen`, `NotificationPermissionOnboardingScreen`, `AjFitProgressInterstitialScreen`, `EvolutionInterstitialScreen`, `GuidedWorkoutInterstitialScreen`) | N/A | Não | Montagem fresca por passo é deliberada (`key={currentStepId}`); não há "revalidação" — cada passo monta uma vez e nunca mais. `MethodologyInterstitialScreen` tem uma sequência de animação própria (risco de pop-in de imagem), fora do escopo deste contrato. |

### 13.7 Root gate e demais

| Tela | Conf. | Migrar? | Justificativa | Risco | Prior. |
|---|---|---|---|---|---|
| AuthScreen | N/A | Não | Sem fetch de dados próprio | — | — |
| PaywallScreen | N/A — mas **estrutural**: 2 pontos de montagem independentes para o mesmo componente | Não (contrato), **Sim (consolidação estrutural)** | Risco de manutenção (uma correção futura aplicada em um ponto, esquecida no outro) — não é um bug de apresentação hoje | Médio (manutenção) | Média |
| OnboardingFunnelScreen | N/A | Não | Estado local síncrono | — | — |
| OnboardingScreen | Não investigada a fundo nesta rodada | Avaliar | — | Desconhecido | Baixa |
| AnalyzingScreen / PlanReadyScreen / SocialProofScreen | Não investigadas a fundo nesta rodada | Avaliar | Fora do fluxo principal desta etapa | Desconhecido | Baixa |
| ProgressPhotosScreen | N/A | Não | Bloqueio de segurança real (cofre), já documentado em `docs/23` §6.1 | — | — |
| TreinoAgendaSheet / TreinoWorkoutDetailSheet | Não investigadas a fundo nesta rodada | Avaliar | — | Desconhecido | Baixa |
| PhotoCompareScreen | Não investigada a fundo nesta rodada | Avaliar | — | Desconhecido | Baixa |
| QuestionStepScreen | N/A | Não | Remount por passo, deliberado | — | — |

**Resumo da matriz:** das 68 telas-folha, **2 adotaram o contrato nesta etapa** (NutritionShell/NutritionHomeScreen), **ao redor de 8 já implementam um padrão equivalente à mão** (Home, Treino, Assessment, HelpArticle, SupportForm, ConnectedApps, SupportCaseDetail, NutritionDiaryScreen) e não precisam de migração imediata, **~10 têm um risco levantado pela auditoria anterior mas não confirmado visualmente** (candidatas a próxima rodada, WorkoutSummaryScreen com prioridade mais alta por ser pós-treino), e a grande maioria (~48) não tem nenhuma fonte assíncrona com revalidação própria e **não deve receber complexidade nenhuma** — exatamente o que a Etapa 2 pediu para evitar.

---

## 14. Plano de adoção global (para aprovação futura, não executado)

1. **Fase A — WorkoutSummaryScreen** (prioridade mais alta da matriz): validar visualmente se o `SummarySkeleton`→conteúdo produz um salto real; se sim, aplicar o mesmo padrão desta etapa (função pura de derivação + `usePresentationGate` se houver revalidação).
2. **Fase B — Consolidar `PaywallScreen`** em um único ponto de montagem (risco estrutural, não visual).
3. **Fase C — Migrar os ~8 "já equivalentes"** (`useAssessments` etc.) para `usePresentationGate` por redução de duplicação, SEM mudar comportamento — risco baixo, benefício de manutenção.
4. **Fase D — Avaliar as "não investigadas"** (`OnboardingScreen`, `AnalyzingScreen`, `PlanReadyScreen`, `SocialProofScreen`, `TreinoAgendaSheet`, `TreinoWorkoutDetailSheet`, `PhotoCompareScreen`) com o mesmo rigor desta etapa antes de decidir se precisam de algo.

Nenhuma fase acima está aprovada — aguardam decisão após esta entrega.

---

## 15. Plano de prevenção de regressões

- O teste de regressão em `nutritionDiaryDaySubscription.test.ts` trava a ordem dia/refeições permanentemente — qualquer reversão futura da correção falha nele.
- `homePresentation.test.ts` trava a distinção pendente/vazio/dados — qualquer tela que volte a tratar `undefined` como zero quebra um teste direto, não um teste de string.
- `usePresentationGate.test.ts` é a referência de comportamento para qualquer nova tela que adote o hook.
- Checklist recomendado para novas telas (ainda não formalizado em CI — proposta para a próxima etapa): "toda fonte assíncrona tem uma flag `loaded` própria? essa fonte é obrigatória para a tela inteira ou é secundária? se secundária, o pendente dela nunca vira zero/vazio nos widgets que dependem dela? se há revalidação (reloadKey/retry), ela usa `usePresentationGate`?"

---

## 16. Documentação atualizada

- `docs/23_navegacao_e_lifecycle.md` — nova seção 18 (contrato `usePresentationGate`), matriz de rotas atualizada com a aba Nutrição.
- `docs/nutrition/08_frontend/states_and_loading.md` — nova seção 2.1 (revalidação do diário como fonte secundária).

## 17. Documentação candidata à consolidação ou remoção

Nenhuma exclusão foi feita nesta etapa (conforme restrição). Candidatos identificados para uma etapa de consolidação futura, carregados da auditoria anterior e confirmados aqui:
- `docs/33_fase5_0_estudo_latencia_server_side.md` / `docs/34_fase5_1_benchmark_cloud_controlado.md` — decisão "ainda não" já resolvida, valor puramente histórico.
- `docs/audits/nutrition-final/06-ui-ux.md` — auditoria de UI/UX anterior que não cobriu esta classe de bug; vale uma nota de rodapé apontando para este relatório, não remoção.

---

## 18. Limitações e pendências

- **Bloqueador para aprovação definitiva:** nenhuma validação visual em simulador/dispositivo real (§11/§2). Antes de considerar esta solução "pronta" no sentido da Etapa 2 §11 ("A aprovação definitiva da solução visual dependerá também de validação em runtime"), É NECESSÁRIO rodar a Nutrição em um simulador ou dispositivo real, nos cenários listados no pedido original (primeira entrada, revalidação, troca de dia, retorno de background, rede lenta).
- `SubscriptionCenterScreen`, `NutritionWeeklySummaryScreen`, `FoodSearchScreen`, `WorkoutSummaryScreen`, `WorkoutSwapPreviewScreen`, `BarcodeScannerModal`, `StreakEvolveScreen` permanecem como hipóteses não confirmadas (herdadas da auditoria anterior, não investigadas mais a fundo nesta etapa de implementação porque o escopo era o piloto da Nutrição).
- `OnboardingScreen`, `AnalyzingScreen`, `PlanReadyScreen`, `SocialProofScreen`, `TreinoAgendaSheet`, `TreinoWorkoutDetailSheet`, `PhotoCompareScreen` não foram investigadas a fundo nesta rodada — risco desconhecido, não zero.
- Nenhum teste de integração end-to-end do `NutritionShell` inteiro foi escrito (mount completo com Firestore mockado) — a cobertura desta etapa é por função pura extraída (`deriveNutritionHomePresentation`, `usePresentationGate`, `subscribeToDiaryDay`) mais os testes estruturais existentes. Um teste de integração completo exigiria mockar toda a árvore de dependências do `NutritionShell` (muito maior que o escopo do bug corrigido) ou adotar uma biblioteca de testes de componente que o projeto não usa hoje — decisão de infraestrutura fora do escopo desta etapa.

---

## 19. Estratégia de rollback

Todas as mudanças são aditivas ou locais:
- `usePresentationGate.ts`, `homePresentation.ts`, `skeletonMotion.ts` são arquivos novos — remover os imports e reverter os 4 arquivos que os usam (`NutritionShell.tsx`, `NutritionHomeScreen.tsx`, `NutritionPrimitives.tsx`) restaura o comportamento anterior exatamente.
- A correção em `subscribeToDiaryDay` é a única mudança num arquivo de serviço compartilhado; reverter apenas essas ~10 linhas (a flag `dayReceived`) desfaz a correção sem afetar mais nada na função.
- Nenhuma migração de dados, nenhuma mudança de schema do Firestore, nenhuma dependência nova — rollback por `git revert` de qualquer arquivo individual é seguro e independente dos demais.

---

## 20. Estado final do Git

```
Branch: main
Nenhum commit criado nesta etapa.

Modificados:
  docs/23_navegacao_e_lifecycle.md
  docs/nutrition/08_frontend/states_and_loading.md
  src/components/nutrition/NutritionPrimitives.tsx
  src/screens/__tests__/navigationOptimizationStructure.test.ts
  src/screens/nutrition/NutritionHomeScreen.tsx
  src/screens/nutrition/NutritionShell.tsx
  src/screens/nutrition/__tests__/nutritionShellRegression.test.ts
  src/services/nutritionDiary.ts

Novos (não rastreados):
  docs/audits/visual-integrity-and-navigation-audit.md
  docs/audits/visual-integrity-foundation-implementation.md
  src/components/nutrition/__tests__/skeletonMotion.test.ts
  src/components/nutrition/skeletonMotion.ts
  src/hooks/__tests__/usePresentationGate.test.ts
  src/hooks/usePresentationGate.ts
  src/nutrition/ui/__tests__/homePresentation.test.ts
  src/nutrition/ui/homePresentation.ts
  src/services/__tests__/nutritionDiaryDaySubscription.test.ts
```

**Aguardando aprovação explícita antes de qualquer migração global, commit, push ou deploy.**
