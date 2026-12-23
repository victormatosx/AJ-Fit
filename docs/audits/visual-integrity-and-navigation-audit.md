# Auditoria estrutural de navegação, renderização e fluidez visual — AJ Fit

> **Registro histórico de investigação — não é documentação normativa vigente.**
> O contrato atual (o que vale hoje, para qualquer tela nova) está em
> `docs/23_navegacao_e_lifecycle.md` (navegação/lifecycle dentro do
> `AppShell`, §§1-21) e `docs/26_bootstrap_e_navegacao_raiz.md`
> (gate de navegação raiz). Este arquivo preserva o diagnóstico e as
> decisões tomadas nesta rodada específica — útil para entender POR QUE
> uma regra existe, não para decidir o que uma tela nova deve fazer.

- **Data:** 2026-12-21
- **Tipo:** Auditoria/diagnóstico apenas — nenhuma alteração funcional foi feita no app.
- **Branch:** `main` (estado limpo, nenhum commit criado por esta auditoria).

---

## 1. Resumo executivo

O AJ Fit resolveu, de forma real e documentada, a classe de bug mais óbvia de instabilidade visual: o remount completo de telas por trocas de aba (`tab === 'x' && <Screen/>`). Isso foi corrigido em **agosto/2026** (`f80e32ba`) com a introdução de `PersistentScreen`/`ScreenActivity`, e reforçado em **dezembro/2026** (`e6c0ff53`, `bc132e53`) com memoização de conteúdo (`ScreenContent`), latch de montagem durante o render, e redução de leituras sequenciais no cold start da Evolução (17→5).

Apesar disso, o problema **continua ocorrendo**, e a investigação mostra por quê: a arquitetura resolveu o nível "montagem/desmontagem de aba", mas **nunca generalizou a solução para o nível "estado de apresentação dentro de uma tela já montada"**. Cada tela reimplementa, manualmente, o padrão "não mostrar loading se já havia conteúdo bom" — e faz isso com qualidade desigual. A tela de Dieta (Nutrição) é o exemplo mais recente e mais concreto: o `NutritionShell` tem um mecanismo de retenção de apresentação (`presentationOwner`/`canRetainPresentation`) que cobre perfil, plano, matrícula e geração — mas **não cobre o diário do dia (`todayDiary`)**, que não tem nenhuma flag de "carregado" e não participa do gate de retenção. Resultado: a tela de Dieta pode pintar com `plano` resolvido e `todayDiary = null`, mostrando anéis de macro em 0%, um "próximo prato" errado, e então, um instante depois, saltar sem animação para os valores reais — com possível mudança de altura de layout (o card de refeição condicional aparece/desaparece).

Esse padrão — "mecanismo de retenção de apresentação implementado manualmente, tela a tela, com cobertura incompleta" — é a causa-raiz estrutural compartilhada entre a maioria das ocorrências históricas encontradas (Home, Evolução, Nutrição). O projeto já possui **duas soluções validadas e documentadas** para esse problema (`docs/35`, `docs/37` — rendering progressivo e `EvolutionSummaryPresentationCache`), mas nunca as generalizou em uma abstração compartilhada; cada novo caso (Nutrição) repetiu o padrão do zero, com lacunas.

A segunda causa-raiz é de **verificação**: os testes existentes (`appShellNavigationStructure.test.ts` e irmãos) são, por desenho e por admissão do próprio código, comparações de texto-fonte (`readFileSync` + `toContain`/regex) — eles travam *decisões arquiteturais* (ex.: "este componente está envolto em `PersistentScreen`"), mas **não podem detectar um flash de um frame**, uma troca de valor sem animação, ou um `Animated.loop` sem guarda de `useIsScreenActive`. O próprio arquivo de teste e a doc `docs/23` dizem isso explicitamente. Não há, hoje, nenhum mecanismo automatizado capaz de pegar a classe exata de bug que motivou esta auditoria.

**Veredito direto:** a arquitetura de montagem de telas está sólida e bem mantida; o problema recorrente mora na camada de *apresentação de dados dentro de uma tela já montada* (loading vs. dado parcial vs. revalidação) e na *ausência de um verificador automatizado para o sintoma visual em si*, não na navegação em si.

---

## 2. Escopo e metodologia

Esta etapa foi exclusivamente investigativa:
- Nenhum código de produto foi alterado.
- Nenhum commit, push ou deploy foi feito.
- Suítes de teste existentes foram **executadas sem modificação** (read-only) para confirmar comportamento atual: `npx vitest run src/screens/__tests__/appShellNavigationStructure.test.ts src/screens/__tests__/appShellNutritionNavigationStructure.test.ts src/components/navigation` → **6 arquivos, 46 testes, todos passando** (135ms). Isso confirma que o estado atual do código ainda satisfaz as invariantes *estruturais* já codificadas — e, por extensão, confirma que essas invariantes não cobrem o bug relatado (ver §9).

Método de investigação:
1. Levantamento de estrutura do repositório (`src/`, `docs/`, contagem de commits: **508** commits no histórico; **340** arquivos `.md` em `docs/`).
2. Quatro frentes de investigação em paralelo (pesquisa, não implementação):
   - Linha do tempo histórica via `git log`/`git show` em commits candidatos (termos PT/EN de flicker, remount, loading, cache, navbar, etc.).
   - Auditoria da arquitetura atual de navegação/ciclo de vida (`AppShell.tsx`, `ScreenActivity.tsx`, `PersistentScreen.tsx`, `tabLifecycle.ts`) comparada à documentação (`docs/23`, `docs/26`).
   - Inventário completo de todas as telas/rotas do app (69 componentes de tela identificados).
   - Auditoria da documentação existente relacionada ao tema + mergulho profundo e específico na tela de Dieta/Nutrição (o caso relatado).
3. Verificação cruzada de reivindicações de cada frente contra o código atual (leitura direta de arquivos/linhas, não apenas confiança nas mensagens de commit).

### Limitações desta etapa (ver também §26)
- **Não houve reprodução visual em simulador/dispositivo real.** Um simulador iOS está disponível no ambiente (`iPhone 17 Pro`, `iPhone 17 Pro Max`, via `xcrun simctl`), mas um build nativo completo (prebuild + Xcode build + boot) está fora do orçamento razoável desta etapa de auditoria e não foi executado. **Nenhuma medição de FPS, tempo de toque-a-pixel, ou gravação de tela foi feita.** Todas as conclusões abaixo marcadas como "confirmado" são confirmadas por **leitura direta do código-fonte e por execução de testes estáticos existentes**, não por observação visual em runtime. Onde a investigação apoia uma hipótese mas não pôde confirmá-la visualmente, isso é marcado explicitamente como `HIPÓTESE`.
- A investigação de histórico de commits (§4/§5) cobriu os ~40 commits mais relevantes identificados por busca de palavras-chave, não os 508 commits integralmente um a um.
- Backend/Cloud Functions (`functions/src`) não foram auditados — fora do escopo ("renderização e navegação").

---

## 3. Estado atual da arquitetura

A arquitetura de navegação é centralizada e, em geral, bem documentada:

- **Estado de aba único:** `tab: TabId` (`src/state/AppState.tsx`), `TabId = 'home' | 'workout' | 'progress' | 'profile' | 'nutrition'`. Tanto `AppShell.tsx` (conteúdo) quanto a `TabBar` leem exatamente o mesmo valor no mesmo render — não há cópia derivada que possa dessincronizar.
- **Montagem/persistência de telas:** `src/components/navigation/PersistentScreen.tsx` + `src/lib/tabLifecycle.ts` (`computeShouldMount`, contrato: `previouslyMounted || active || prewarm`, monotônico). O "latch" de montagem acontece **durante o render**, não em um `useEffect` (correção de dezembro/2026, ver §4).
- **Ciclo de vida/foco:** `src/state/ScreenActivity.tsx` (`useIsScreenActive`, `useScreenFocusEffect`) — equivalente a focus/blur de um React Navigation, construído sob medida porque o app usa um roteador próprio.
- **Memoização de conteúdo:** `src/components/navigation/ScreenContent.tsx` — `memo` com comparação de props por identidade (criado em dezembro/2026) para impedir que closures recriadas no `AppShell` (um componente de ~4038 linhas com múltiplos listeners/timers independentes) disparem reinicializações de efeitos/animações em telas filhas.
- **Exceção documentada e deliberada:** `WorkoutScreen` (execução de treino) **não** usa `PersistentScreen` — monta/desmonta a cada entrada, com `key={execution.execution.executionId}` forçando remount em nova sessão. Isso é intencional (timers ao vivo, integridade de dados de sessão), documentado em `docs/23` §7.
- **Gate raiz:** `App.tsx`/`RootNavigator` decide entre `auth`/`paywall`/`onboardingFunnel`/`app`, com uma tela de splash (`WordmarkSplash`) que absorve deliberadamente o boot assíncrono — ver `docs/26`.

A documentação (`docs/23_navegacao_e_lifecycle.md`, `docs/26_bootstrap_e_navegacao_raiz.md`) corresponde, em alto grau, ao código real — mas com uma lacuna importante: **a aba de Nutrição nunca foi incluída na auditoria por-aba de `docs/23`** (o doc fala em "4 abas principais", mas `TabId` já tem 5 há tempo). Essa lacuna documental tem uma consequência prática direta (§9.3).

---

## 4. Linha do tempo das correções anteriores

(Ordem cronológica; hash curto — data — resumo.)

| Commit | Data | Problema | Causa-raiz (à época) | Solução | Ainda presente? |
|---|---|---|---|---|---|
| `f80e32ba` | 2026-08-14 | "Artefato na transição entre páginas" | Telas montavam/desmontavam a cada troca de aba (`tab==='x' && <Screen/>`), perdendo estado e re-executando `useEffect([])` como se fosse montagem nova | Criação de `ScreenActivity.tsx` + `PersistentScreen.tsx` (`PERSISTENT_TAB_IDS` inicial: home/progress/profile) | **Sim** — mecanismo raiz ainda em uso |
| `b6f753eb` | 2026-10-10 | Nutrição sem keep-alive | — | `PERSISTENT_TAB_IDS` ganha `'nutrition'` | Sim |
| `408a8a56` | 2026-10-08 | Matemática de dimensionamento e cor morta no `FrequencyHeatmap` | Restyle anterior não revisado introduziu drift de `GAP`/colunas | Unificação de constantes de grid | Sim |
| `c0feabee`/`cd6dd0ef` | 2026-10-08 | Timers de `EvolutionCelebration` reiniciando em re-renders do `AppShell` | `useEffect` dependia de uma closure (`onDone`) recriada a cada render do `AppShell` | `onDoneRef` + efeito dependente só de `[reduceMotion]` | Sim — mas é um **patch pontual**, não a solução geral que `ScreenContent.tsx` viria a prover dois meses depois |
| `2690b966` | 2026-10-08 | Props mortas / margem negativa obsoleta no `HomeEvoTicker` | Drift de restyle | Remoção | Sim |
| `7bcab577`/`8b83b9b8` | 2026-09-21 | Tela de loading intermediária duplicada no cold start | `App.tsx` tinha um branch de loading "com dados de cache" seguido de um loading genérico — dois flashes de loading em sequência | Unificação em um único `FullScreenLoading` neutro | Sim |
| `54398aa2` | 2026-09-22 | Home ficava interativa/visível antes de todas as fontes de dados assentarem | Nenhum gate único agregando "está tudo pronto para mostrar" — cada seção tratava seu próprio loading isoladamente | `homeInitialReadiness.ts` + `useHomeInitialVisualReady.ts`, gate de pointer-events/overlay até `homeInitialVisualReady` | Sim — é o antecessor direto do mecanismo que a Nutrição deveria ter replicado integralmente e não replicou (§9.3) |
| `9d3a56ba` | 2026 (pós-set/2026) | Selo visual no handoff splash→app | — | `WordmarkSplash` + `wordmarkMotion.ts`, substitui `SplashScreen.tsx` | Sim |
| `bcd98471`/`bc132e53` | 2026-12-18 | Cold start da Evolução gated em 17 leituras sequenciais | Reconcile incondicional + avaliação de progressão duplicada | `reconcilePlan.ts` (regras puras) + `loadEvolutionState.ts` (leitura paralela única) — 17→5 passos | Sim — mas o evento de observabilidade `lifecycle_reconcile_*` deixou de disparar no caminho normal (trade-off aceito e documentado) |
| `e6c0ff53` | 2026-12-18 | Maior commit (96 arquivos): lag visual da Navbar, flash de montagem em `PersistentScreen`, closures reconstruídas corrompendo filhos, revalidação derrubando apresentação válida (Home **e** Nutrição) | Ver detalhamento abaixo | Múltiplas correções, ver abaixo | Sim — é o HEAD atual |

### Detalhamento de `e6c0ff53` (o commit mais relevante para esta auditoria)

Este commit é, em si, uma remediação direta e documentada (`docs/navigation-performance-optimization.md`, tabela "Antes/Agora") da MESMA classe de bug que esta auditoria está investigando — o que é uma evidência direta de recorrência:

1. **Lag de feedback visual na Navbar:** antes, a aparência da Navbar só mudava em sincronia com a confirmação global de aba. Corrigido: `Pressable` usa estado local imediato para o feedback de toque; a navegação real acontece em `onPress`.
2. **"Monta-então-pisca-então-materializa":** a causa-raiz exata estava em `PersistentScreen.tsx` — a primeira ativação de um wrapper já existente podia commitar `null`, esperar um efeito, e só então montar — um commit extra "vazio" antes do conteúdo real (flash de um frame em branco na primeira ativação de aba). Corrigido: o latch de montagem agora ocorre **durante o render**, não depois de um commit vazio.
3. **Telas persistentes recebendo JSX/closures reconstruídas pelo shell pai:** `ScreenContent.tsx` (novo) — `memo` que compara tipo, key e **cada prop, incluindo identidade de callback**. É a generalização, no nível de arquitetura, do patch pontual que `cd6dd0ef` havia feito dois meses antes só para `EvolutionCelebration`.
4. **Projeções de frequência/meta recriadas a cada troca de aba:** memoizadas com `useMemo` no `AppShell.tsx`.
5. **Loader de prescrição podia substituir um Home com plano válido por um loading durante revalidação** — corrigido retendo o plano resolvido.
6. **Revalidação da Nutrição podia substituir toda a apresentação resolvida por um skeleton** — corrigido via `presentationOwner`/`canRetainPresentation` em `NutritionShell.tsx`. **Este é exatamente o mecanismo cuja lacuna (não cobrir `todayDiary`) está descrita em §9.3 — ou seja, o bug foi corrigido parcialmente, não integralmente, na própria correção.**
7. **`useHealthWeightSamples`** reexecutava carga inicial por mudança de identidade de callback — corrigido.
8. **Corrida de queries obsoletas** — token de sequência + uid dono + cleanup agora rejeitam resultados fora de ordem.
9. **Workout sem plano ativo podia deixar um slot vazio** — agora reaproveita o loading existente.

**Ressalva que o próprio commit/doc admite:** todas as medições de "antes/depois" são contagens de ciclos de renderização via `react-test-renderer` (API depreciada) em um harness local — **não** são medições reais de toque-a-pixel/FPS/latência em dispositivo. A validação prática em dispositivo real ficou explicitamente como pendência ("Validação prática restante") no momento do commit.

### Padrões recorrentes identificados na linha do tempo

1. **O mesmo bug de "monta-após-efeito" apareceu duas vezes na mesma peça de código**: introduzido implicitamente pela própria arquitetura criada para resolver remount (`f80e32ba`, `useEffect`-based `setMounted`), e só corrigido quatro meses depois (`e6c0ff53`) movendo o latch para dentro do render.
2. **Closures injetadas em filhos reiniciando efeitos/animações**: visto em `cd6dd0ef` (patch pontual) e generalizado por `ScreenContent.tsx`. Mas overlays que renderizam como filhos diretos do `AppShell` **fora** de `PersistentScreen`/`ScreenContent` (`EvolutionCelebration`, `WorkoutSessionRecoveryModal`, `MissedSessionDecisionModal`) continuam expostos à mesma classe de bug — não foram auditados individualmente.
3. **"Revalidação derruba apresentação resolvida" reaparece em subsistemas diferentes** (Home: loader de prescrição; Nutrição: `NutritionShell`) e foi corrigido, nos dois casos, com **latches locais reinventados independentemente** — não há um hook/primitivo compartilhado "retenha a última apresentação boa durante revalidação". Isso é a causa-raiz estrutural central desta auditoria (§7).
4. **Commits de restyle introduzindo drift silencioso de layout**, corrigidos em commits de revisão no mesmo dia ou no dia seguinte (`408a8a56`, `2690b966`) — sugere que os PRs do redesenho de Home (outubro/2026) foram mesclados antes de revisão completa.
5. **Nenhum teste de regressão sistemático para o sintoma visual em si** — todos os testes estruturais encontrados (`appShellNavigationStructure.test.ts` e irmãos) testam o *mecanismo* (igualdade de props, presença de wrappers), nunca uma sequência real de renders.

---

## 5. Análise dos commits relevantes

Ver tabela em §4; os commits mais importantes para o diagnóstico final são `f80e32ba` (origem do `PersistentScreen`), `54398aa2` (origem do padrão "readiness agregada" para Home), `7bcab577`/`8b83b9b8` (remoção de loading duplicado), e `e6c0ff53` (a remediação mais recente e mais abrangente — e, ironicamente, a prova mais direta de que o padrão se repete, porque ela mesma teve que "reinventar" para Nutrição o que já existia para Home).

---

## 6. Inventário completo das telas

**Total de telas/componentes de tela identificados: 69** (37 em `src/screens/`, 16 em `src/screens/nutrition/`, 8 em `src/screens/onboarding/`, 5 componentes de tela cheia vivendo em `src/components/`, com os 3 destinos do gate raiz — `AuthScreen`/`PaywallScreen`/`OnboardingFunnelScreen` — já contados nos 37).

- **Auditadas estaticamente (leitura de código):** todas as 69.
- **Verificadas em execução (runtime/visual):** **0** — nenhuma reprodução em simulador/dispositivo foi feita nesta etapa (ver §2/§26).

### Famílias de telas por estratégia de montagem

| Grupo | Estratégia | Exemplos | Observação |
|---|---|---|---|
| Abas principais | `PersistentScreen` lazy-mount + keep-alive materializado | Home, Workout-hub (`TreinoScreen`), Progress, Profile, Nutrition (`NutritionShell`) | Mecanismo raiz, bem mantido, coberto por testes estruturais |
| Overlays secundários "auditados" (comentário explícito no código) | `PersistentScreen` prewarm+materializado | `AssessmentScreen`, `SettingsScreen`, `NotificationSettingsScreen`, `SecurityScreen`, `ChangePasswordScreen`, `DeleteAccountScreen`, `EditProfileScreen`, `SubscriptionCenterScreen`, `MyPlanScreen` | Migrados deliberadamente para matar o flicker original |
| Fluxo de suporte | Mistura: a maioria prewarmed+materializada, com latch de "último item visto" para telas de detalhe (`HelpArticleScreen`, `SupportFormScreen`) | `HelpCenterScreen`, `HelpArticleScreen`, `SupportFormScreen`, `SupportCasesScreen`, `SupportCaseDetailScreen` | `SupportSuccessScreen` é exceção deliberada (fluxo "one-shot", deve montar fresco) |
| Overlays de celebração/revelação | Montagem/remontagem total por evento | `EvolutionUnlockScreen` (Modal nativo), `EvolutionCelebration`, `NewPlanRevealScreen`, `StreakEvolveScreen`, `WorkoutSwapPreviewScreen` | Aceitável para eventos one-shot; `StreakEvolveScreen`/`WorkoutSwapPreviewScreen` têm sequenciamento de múltiplos `Animated.Value`/`useEffect` — risco de ordenação implícita |
| Execução de treino | **Não** é `PersistentScreen** — remonta por `key={executionId}` | `WorkoutScreen` | Exceção documentada e intencional |
| Sub-rotas de Nutrição | Filhas controladas por estado do `NutritionShell` (não `PersistentScreen` individualmente) | `NutritionHomeScreen`, `NutritionDiaryScreen`, `NutritionWeeklySummaryScreen`, `FoodSearchScreen`, `BarcodeScannerModal`, `NutritionLibraryScreen`, `NutritionProfileScreen` | Maior concentração de flags `xLoaded` independentes de todo o app |
| Onboarding | Montagem fresca por passo, `key={currentStepId}` | `QuestionStepScreen` e as 7 telas de interstício | Remount por passo é deliberado |
| Resumo pós-treino | Montagem fresca por sessão | `WorkoutSummaryScreen` | Skeleton→conteúdo logo após o momento de maior carga emocional do usuário — risco alto se houver descompasso de forma |

A tabela completa (arquivo, rota, estratégia, estado inicial, dependências assíncronas, padrão de risco, severidade) por tela individual está registrada no material de pesquisa desta auditoria e resumida na matriz de riscos abaixo (§7). Os 69 arquivos específicos, com caminho completo, podem ser re-derivados a qualquer momento via `Glob` em `src/screens/**`, `src/screens/nutrition/**`, `src/screens/onboarding/**` mais os 5 componentes de tela cheia em `src/components/` (`WorkoutSummaryScreen`, `StreakEvolveScreen`, `PhotoCompareScreen`, `QuestionStepScreen`, `EvolutionCelebration`) — não reproduzidos aqui linha a linha para manter o relatório navegável.

---

## 7. Matriz de riscos por tela (consolidada)

| Tela | Causa suspeita/confirmada | Gravidade | Evidência | Status de validação |
|---|---|---|---|---|
| `NutritionHomeScreen.tsx` (via `NutritionShell.tsx`) | **CONFIRMADO (estático):** `todayDiary` sem flag de "carregado", fora do gate `canRetainPresentation`; anéis de macro pulam sem animação; `MealCard`/padding condicionais causam layout shift | **Alta** | `NutritionShell.tsx:364-368,713-722`; `NutritionHomeScreen.tsx:159-160,236,240`; `nutritionDiary.ts:110-124` | Não verificado visualmente nesta etapa |
| `src/components/nutrition/NutritionPrimitives.tsx` (`SkeletonBlock`) | **CONFIRMADO (estático):** `Animated.loop` sem guarda `useIsScreenActive()`, inconsistente com `NutritionTicker` no mesmo arquivo | Baixa-Média | `NutritionPrimitives.tsx:119-134` vs. `NutritionHomeScreen.tsx:408-434` | Não verificado |
| `WorkoutSummaryScreen.tsx` | **HIPÓTESE:** `SummarySkeleton` → conteúdo é o padrão clássico `loading ? skeleton : content`, no momento de maior atenção do usuário (logo após terminar o treino) | Média-Alta (por momento, não por mecanismo) | `WorkoutSummaryScreen.tsx:170,436` | Não verificado |
| `NutritionWeeklySummaryScreen.tsx` | **HIPÓTESE:** duas guardas de skeleton de granularidade diferente no mesmo arquivo (tela inteira vs. uma seção) — risco de pop-in escalonado | Média | linhas 75 e 234 | Não verificado |
| `FoodSearchScreen.tsx` | **HIPÓTESE:** fetch de alimentos/receitas próprios sem flag de loading nenhuma (lista pode aparecer vazia e depois popular) | Baixa-Média | linhas 280-289 | Não verificado |
| `WorkoutSwapPreviewScreen.tsx` / `BarcodeScannerModal.tsx` / `MethodologyInterstitialScreen.tsx` | **HIPÓTESE:** múltiplos `Animated.Value` coordenados por 2-3 `useEffect`s cada, ordenação implícita entre medição de layout e início de animação | Média | Múltiplas linhas, ver inventário | Não verificado |
| `PaywallScreen.tsx` | **CONFIRMADO (estático), não é bug de flicker em si:** dois pontos de montagem independentes (destino de root gate E overlay do `AppShell`) para o mesmo componente — risco de uma correção futura (de loading/animação) ser aplicada em um site e esquecida no outro | Média (estrutural/manutenção) | `AppShell.tsx` (`showPremium`) + `App.tsx` (`resolvedScreen==='paywall'`) | N/A — risco de manutenção, não sintoma atual |
| `HomeScreen.tsx` (via `AppShell.tsx`) | **CONFIRMADO (por design, não é bug):** fast-path de snapshot em cache pode mostrar "ainda atualizando" (frequência/streak) antes do dado autoritativo chegar e trocar silenciosamente sob o usuário | Média (aceito deliberadamente) | `AppShell.tsx:809,820,821-828,853-857` | Comportamento documentado no próprio código |
| Demais abas principais e overlays "auditados" (Progress, Profile, Settings, Assessment, etc.) | Nenhum achado confirmado de alto risco nesta etapa | Baixa | Ver inventário | Não verificado |
| `WorkoutScreen.tsx` (execução) | Exceção deliberada e documentada ao keep-alive; remount por `key={executionId}` é correto para integridade de dados | Baixa (por design) | `AppShell.tsx:2720-2819` | N/A |

**Classificação de severidade usada:** Alta = sintoma visual provável e recorrente num ponto de alto valor (tela de Dieta, pós-treino); Média = padrão de risco real mas não confirmado visualmente, ou efeito aceito deliberadamente; Baixa = padrão correto ou risco teórico sem evidência concreta de materialização.

---

## 8. Evidências dos problemas encontrados

Resumo das evidências de código (linhas exatas, não paráfrases) que sustentam o achado principal (Dieta/Nutrição):

1. `NutritionShell.tsx:364-368` — assinatura de `todayDiary` via `subscribeToDiaryDay(uid, today, setTodayDiary)`, sem flag de "carregado" companheira.
2. `src/services/nutritionDiary.ts:110-124` — `subscribeToDiaryDay`/`emit()` chama `onDay(null)` sempre que `dayData` ainda não chegou — ou seja, `null` é o valor inicial garantido, não um estado de erro.
3. `NutritionShell.tsx:713-722` — `initialSourcesReady`/`canRetainPresentation`/`presentationOwner` — o gate de retenção de apresentação, que **não** inclui `todayDiary` na sua lista de fontes (`baseLoaded`, `profileLoaded`, `enrollmentLoaded`, `activeJobLoaded`, `generationEnabled`, `planLoaded`).
4. `NutritionHomeScreen.tsx:159-160` — `consumed = todayDiary?.totals ?? {kcal:0,...}` e `next = nextPlanMeal(plan, todayDiary)` — ambos derivam diretamente do valor potencialmente `null`.
5. `NutritionHomeScreen.tsx:236,240` — `paddingBottom: next ? 0 : 20` e renderização condicional do `MealCard` — ambos dependentes de `next`, logo sujeitos a um segundo recalculo (e novo layout) quando `todayDiary` chega de verdade.
6. `src/components/nutrition/NutritionPrimitives.tsx:119-134` (`SkeletonBlock`) — `Animated.loop` sem checagem de `useIsScreenActive()`, comparado com `NutritionTicker` (`NutritionHomeScreen.tsx:403-434`), que faz a checagem corretamente no mesmo arquivo.
7. Nenhum `Animated`/transição encontrada em `MacroProgress.tsx` (anéis de macro) — a troca de 0% para o valor real é instantânea, sem suavização.
8. Contraste correto no mesmo componente: `NutritionDiaryScreen.tsx` tem `dayLoaded` (`NutritionShell.tsx:371-375`) como flag explícita, reforçando que a ausência de flag para `todayDiary` no Home é uma omissão específica, não uma limitação de arquitetura.

Essas evidências foram obtidas por leitura direta dos arquivos citados nesta sessão de auditoria (não são inferências de mensagens de commit).

---

## 9. Resultados das reproduções e medições

**Reproduzido e confirmado por execução:** os 6 arquivos de teste estruturais relacionados a `AppShell`/navegação/Nutrição passam integralmente no estado atual do código (`46/46` testes, `npx vitest run ...`, 135ms). Isso **não** é uma confirmação visual do bug — é uma confirmação de que as invariantes estáticas já codificadas continuam satisfeitas, o que por si só demonstra a lacuna: essas invariantes nunca tiveram a ambição de pegar o bug relatado.

**Comprovado por análise estática (não executado visualmente):** os 8 pontos de evidência em §8.

**Hipóteses tecnicamente fundamentadas (não confirmadas):** os itens marcados `HIPÓTESE` em §7 (`WorkoutSummaryScreen`, `NutritionWeeklySummaryScreen`, `FoodSearchScreen`, telas com múltiplos `Animated.Value` coordenados).

**Cenários não validados nesta etapa (ver §26):** primeira entrada fria real em dispositivo, alternância rápida entre abas em runtime, retorno de background, iOS vs. Android, condição de rede lenta/offline, qualquer medição de FPS ou tempo de toque-a-pixel.

---

## 10. Causas-raiz confirmadas

1. **Ausência de uma abstração compartilhada de "retenção de apresentação durante revalidação".** O padrão existe, correto, em pelo menos três lugares (`useAssessments.ts`, `useLoadProgress.ts`, `useHealthWeightSamples.ts`, `useWorkoutActivitySnapshot.ts` — todos com `resolvedUidRef`/`fetchSeq`/"não regrida o estado visual") e em `NutritionShell.tsx` (`presentationOwner`) — mas é **reimplementado independentemente** em cada hook/tela, sem um primitivo comum. Isso tem duas consequências: (a) qualidade desigual — a implementação da Nutrição esqueceu uma fonte de dado (`todayDiary`); (b) nada impede que a próxima tela nova reintroduza o bug do zero, porque não há nada para "simplesmente usar".
2. **Testes que travam decisão arquitetural, não sintoma visual.** `appShellNavigationStructure.test.ts` e irmãos são comparações de string sobre o código-fonte (`readFileSync` + `toContain`/regex). Eles impedem reverter para `tab==='x' && <Screen/>` ou remover um `prewarm=`, mas não podem — por desenho, auto-admitido no próprio arquivo de teste e em `docs/23` — detectar um frame intermediário inválido, uma troca de valor sem transição, ou um loop de animação sem guarda de foco.
3. **Documentação por-aba não acompanhou a adição de uma 5ª aba.** `docs/23_navegacao_e_lifecycle.md` audita explicitamente timers/animações/listeners por aba migrada, mas nunca incluiu Nutrição nessa varredura (ainda fala em "4 abas principais"). A lacuna do `SkeletonBlock` sem guarda de foco (achado #6 em §8) é exatamente o tipo de problema que essa varredura, se tivesse sido refeita, teria pego — porque é a mesma checklist já aplicada com sucesso às outras 12 telas migradas.

## 11. Hipóteses ainda não confirmadas

- Que o salto de valor/layout em `NutritionHomeScreen` é de fato perceptível ao usuário real (plausível por análise estática, mas magnitude/percepção não medida em dispositivo).
- Que `WorkoutSummaryScreen`, `NutritionWeeklySummaryScreen` e as telas com múltiplos `Animated.Value` coordenados (`WorkoutSwapPreviewScreen`, `BarcodeScannerModal`, `MethodologyInterstitialScreen`) de fato produzem artefatos visuais em execução — o padrão de código é de risco, mas não foi observado em runtime.
- Que overlays fora de `PersistentScreen`/`ScreenContent` (`EvolutionCelebration`, `WorkoutSessionRecoveryModal`, `MissedSessionDecisionModal`) realmente sofrem reinícios de efeito hoje — o mecanismo de risco (closures recriadas pelo `AppShell`) existe estruturalmente, mas não foi testado após `e6c0ff53`.

## 12. Explicação da recorrência dos problemas

O problema reaparece porque a arquitetura resolveu bem um nível (montagem/desmontagem de tela por navegação) e nunca formalizou o nível seguinte (apresentação de dado parcial/revalidação dentro de uma tela já montada). Cada vez que uma tela nova precisa desse segundo padrão, alguém o reimplementa manualmente — às vezes completo (Home, pós-`54398aa2`), às vezes incompleto (Nutrição, pós-`e6c0ff53`, faltando `todayDiary`). Sem um teste capaz de flagrar isso e sem uma função/hook compartilhado para simplesmente chamar, a qualidade da implementação depende inteiramente da disciplina de quem escreveu aquela tela especificamente — exatamente o modo de falha que a seção 9 do pedido original pede para evitar.

## 13. Avaliação das soluções anteriores

| Solução | Resolveu a causa ou só o sintoma? | Nota |
|---|---|---|
| `PersistentScreen`/`ScreenActivity` (`f80e32ba`) | **Causa**, no nível de montagem/desmontagem | Sólida, ainda a base de tudo |
| `homeInitialReadiness`/`useHomeInitialVisualReady` (`54398aa2`) | **Causa**, no nível de "pronto para revelar", mas só para Home | Correta, não generalizada |
| `ScreenContent.tsx` memo (`e6c0ff53`) | **Causa**, no nível de closures/props instáveis entre pai e filho | Correta, mas só cobre filhos de `PersistentScreen` — não overlays diretos do `AppShell` |
| `presentationOwner`/`canRetainPresentation` em `NutritionShell` (`e6c0ff53`) | **Parcialmente a causa** — cobre a maioria das fontes de dado da Nutrição, mas não `todayDiary` | Incompleta — exatamente o achado principal desta auditoria |
| `EvolutionSummaryPresentationCache` (`docs/37`) | **Causa** (cache de apresentação local, write-through pós-confirmação) | O padrão mais maduro do projeto para este problema; nunca generalizado nem aplicado à Nutrição |
| Testes `appShellNavigationStructure.test.ts` e irmãos | **Sintoma estrutural**, não o sintoma visual | Travam decisão de wiring, não flicker |

## 14. Alternativas arquiteturais (avaliadas, não decididas)

| Alternativa | Robustez | Complexidade | Risco de regressão | Observação |
|---|---|---|---|---|
| **A. Extrair um hook compartilhado de "retenção de apresentação"** generalizando o padrão já usado em `useAssessments`/`useLoadProgress`/`NutritionShell` (uma função que recebe `uid` + lista de fontes + seus "loaded" e devolve `hasUsablePresentation`) | Alta | Baixa-Média (o padrão já existe, é extração, não invenção) | Baixo — é um refactor interno de hooks já corretos na maioria dos casos | Resolve a causa-raiz #1 diretamente; não exige nova dependência |
| **B. Generalizar `EvolutionSummaryPresentationCache` como um cache de apresentação genérico** (AsyncStorage-backed, por uid+contexto) e aplicá-lo à Nutrição | Alta | Média | Baixo-Médio — precisa de disciplina de invalidação por tela | Já validado em produção para Home/Evolução; mais pesado que a Alternativa A para o caso específico do `todayDiary` |
| **C. Adicionar teste de regressão visual/E2E que capture frames intermediários** (ex.: Detox/Maestro + captura de sequência de renders, não só estado final) | Alta (para o sintoma certo) | Alta (infraestrutura nova) | Médio (nova dependência, manutenção de CI) | É a única alternativa que ataca a causa-raiz #2 (ausência de verificação); não substitui A/B, complementa |
| **D. Lint/regra estática exigindo "loaded" companheiro para todo `useState` assíncrono exposto a uma tela persistente** | Média | Média | Baixo | Preventivo, mas não pega o caso já existente (Nutrição) nem a composição com layout shift |
| **E. Reescrever toda a camada de dados com uma lib de data-fetching (React Query/SWR)** | Alta (em teoria) | Muito alta | Alto — reescrita ampla, incompatível com a restrição de "não trocar dependências sem justificativa explícita" | **Não recomendada** sem justificativa muito mais forte; o app já tem o padrão correto em vários lugares, só não compartilhado |

**Recomendação preliminar (sujeita a aprovação, não uma decisão):** combinar **A** (extrair o hook de retenção de apresentação, consertando `todayDiary` como primeiro caso de uso real) com **C**, em escopo reduzido (um teste determinístico, não necessariamente Detox completo, que force uma sequência de resoluções assíncronas fora de ordem e afirme sobre o conteúdo renderizado em cada passo intermediário — isso é viável com `@testing-library/react-native` e controle manual de promises, sem infraestrutura nova de E2E). **B** fica como evolução futura caso A não seja suficiente para o caso do `todayDiary` (ele provavelmente é suficiente, porque o problema não é "falta de cache", é "falta de uma fonte gating a revelação").

## 15. Arquitetura recomendada e justificativa

Não recomendado: nova camada de navegação, nova lib de data-fetching, ou reescrita de componentes. O recomendado é **extrair e generalizar o que já existe e já funciona em 4-5 lugares do próprio código**, em vez de criar algo novo:

1. Um hook compartilhado, no espírito de `useAssessments`'s `isInitialLoad`/`resolvedUidRef`, mas genérico o suficiente para compor múltiplas fontes de "loaded" + decidir `hasUsablePresentation` — o mesmo contrato que `NutritionShell.tsx:713-722` já implementa à mão.
2. Aplicar esse hook para consertar `todayDiary` em `NutritionShell`/`NutritionHomeScreen` como primeiro caso real de uso (não como exercício teórico).
3. Auditar (sem reescrever) os overlays diretos do `AppShell` que ficam fora de `PersistentScreen`/`ScreenContent` (`EvolutionCelebration`, `WorkoutSessionRecoveryModal`, `MissedSessionDecisionModal`) contra a mesma classe de bug que `cd6dd0ef` consertou pontualmente — decidir se cabem em `ScreenContent` ou se precisam do mesmo padrão `onDoneRef`.
4. Atualizar `docs/23_navegacao_e_lifecycle.md` para incluir formalmente a aba de Nutrição na varredura por-aba (timers, `Animated.loop`, guardas de `useIsScreenActive`) — isso teria pego o `SkeletonBlock` sem guarda.

Esta recomendação é propositalmente conservadora: não introduz dependências, não muda o modelo de navegação, e usa o próprio vocabulário de padrões que o time já validou (Home, Evolução).

## 16. Contrato de integridade visual proposto

Proposta de invariantes verificáveis (classificadas por como podem ser garantidas):

| Invariante | Garantível pela arquitetura? | Precisa de teste? | Precisa de validação visual? |
|---|---|---|---|
| Uma tela persistente nunca deve regredir de "conteúdo resolvido" para "loading/skeleton" por causa de uma revalidação em segundo plano, **a menos que a identidade do usuário/contexto mude** | Sim, se toda fonte assíncrona passar pelo hook compartilhado (§15.1) | Sim — teste determinístico de resolução fora de ordem | Recomendado para os casos de alto valor (Dieta, pós-treino) |
| Toda fonte de dado assíncrona consumida por uma tela deve ter uma flag "loaded" explícita antes de participar de qualquer cálculo condicional de layout/conteúdo | Parcialmente — pode virar regra de lint (Alternativa D) | Sim | Não necessariamente |
| Todo `Animated.loop` deve respeitar `useIsScreenActive()` | Sim — já é regra documentada em `docs/23`, só não aplicada uniformemente | Sim — extensível ao mesmo padrão dos testes `appShellNavigationStructure.test.ts` (checagem de string: "se há `Animated.loop`, deve haver `useIsScreenActive` no mesmo arquivo") | Não |
| Conteúdo pertencente a outro usuário/contexto nunca deve ser reaproveitado | Sim — já garantido pelas chaves `key={user?.uid}` e pelos `resolvedUidRef` nos hooks auditados | Já coberto pelos testes existentes para os casos auditados | Não |
| Nenhuma tela deve depender de `onLayout` para posicionamento que afete o primeiro frame visível (medição síncrona de viewport é preferível) | Parcialmente — já é o padrão em `FrequencyHeatmap` pós-correção; não é regra geral | Não facilmente | Sim, caso a caso |

## 17. Estratégia de prevenção de regressões

1. **Estender a extração de string-match existente** (mesmo mecanismo de `appShellNavigationStructure.test.ts`) para checar: (a) presença de `useIsScreenActive` em qualquer arquivo com `Animated.loop`; (b) que toda fonte usada em `NutritionShell`/hooks equivalentes tenha uma flag `xLoaded` companheira antes de ser referenciada em `canRetainPresentation`-like logic. Isso é barato e já é o padrão aceito pelo projeto.
2. **Teste determinístico de resolução assíncrona fora de ordem** (não E2E pesado): usar `@testing-library/react-native` com promises controladas manualmente (resolver `plan` antes de `todayDiary`, depois o inverso) e afirmar sobre o conteúdo renderizado em cada etapa intermediária — isso ataca diretamente a causa-raiz #2 sem exigir infraestrutura de device farm.
3. **Checklist obrigatório de PR para telas novas/modificadas** (curto, objetivo): "toda fonte assíncrona tem flag loaded? ela participa do gate de retenção de apresentação? toda animação em loop respeita foco? há mudança de altura condicionada a um estado que resolve de forma assíncrona?" — isso formaliza o que `docs/23` §11/§15.8 já pede, mas nunca foi reaplicado à Nutrição.
4. **CI:** os testes acima (itens 1-2) devem rodar no mesmo pipeline que já roda `appShellNavigationStructure.test.ts` — não é uma suíte nova, é extensão da existente.
5. Evitar depender de delays fixos — os testes de ordenação assíncrona devem controlar promises manualmente (resolve/reject explícitos), não `setTimeout`/`sleep`.

## 18. Auditoria da documentação existente

| Documento | Classificação | Motivo |
|---|---|---|
| `docs/23_navegacao_e_lifecycle.md` | Parcialmente desatualizado | Arquitetura descrita é real e atual; inventário de abas está desatualizado (fala em 4 abas, há 5; Nutrição nunca foi incluída na auditoria por-aba) |
| `docs/26_bootstrap_e_navegacao_raiz.md` | Atual e válido | Gate raiz corresponde ao código; regras (não usar `setTimeout`/delay artificial, não promover boolean via `useEffect`) continuam sendo a doutrina correta e deveriam se aplicar também à correção recomendada |
| `docs/19_design_system.md` | Atual e válido, com débito reconhecido | Débito visual de estilos inline não tokenizados já é auto-admitido no próprio doc (§12); a Nutrição é uma instância desse débito, não uma contradição |
| `docs/35_fase5_2_progressive_rendering.md` | Histórico mas relevante | Precedente direto e validado do padrão que falta na Nutrição |
| `docs/36_fase5_2_validacao_real_runtime.md` | Histórico mas relevante | Bom modelo de como escopar e admitir lacunas de validação (deveria ser o modelo para a próxima etapa desta auditoria) |
| `docs/37_fase5_3_evolution_presentation_cache.md` | Atual e válido (para Home/Evolução) | O padrão mais maduro do projeto para "reter apresentação boa"; nunca generalizado |
| `docs/33`/`docs/34` | Histórico, não diretamente relevante | Estudo de latência server-side, decisão "ainda não" |
| `docs/22_photo_vault_performance.md` | Parcialmente desatualizado/histórico | Benchmarks nunca preenchidos; fora do escopo de navegação |
| `docs/audits/final-pre-publication-audit.md` | Histórico | Sem conteúdo de rendering/nutrição relevante |
| `docs/audits/workout-set-performance-implementation.md` | Histórico, não relevante | Módulo diferente |
| `docs/audits/nutrition-final/*.md` (00-07) | Histórico | O round "06-ui-ux.md" não tem nenhum hit de flicker/skeleton/stale — ou seja, uma auditoria de UI/UX dedicada já existiu para esta tela e não pegou esta classe de problema |
| `docs/nutrition/08_frontend/states_and_loading.md` | Atual como spec, mas incompleto | Define requisitos de skeleton corretamente, mas é silencioso sobre comportamento de revalidação — a lacuna de código e a lacuna de spec coincidem |
| `docs/00_orientacao_agentes.md` | Atual, processual | Define protocolo de divergência/validação humana — relevante para como a próxima etapa deve ser conduzida |
| `docs/08_log_de_evolucao.md` | Redundante/não aplicável para Nutrição | Zero menções a "nutri" em 3873 linhas — não existe um log de evolução equivalente para a Nutrição |

## 19. Plano de consolidação documental

- **Atualizar** `docs/23_navegacao_e_lifecycle.md`: incluir a aba Nutrição na auditoria por-aba (timers, `Animated.loop`, listeners), atualizar a contagem de abas de 4 para 5.
- **Criar** uma seção (ou documento curto e único, não um novo arquivo por tela) formalizando o "contrato de retenção de apresentação" (§16/§17) como extensão natural de `docs/26` e `docs/37` — evitar duplicar regras já escritas em `docs/26`.
- **Não remover** nenhum documento nesta etapa (conforme restrição). Candidatos a arquivamento futuro, após confirmação humana: `docs/33`/`docs/34` (decisão "ainda não" já resolvida, valor puramente histórico) e os benchmarks vazios de `docs/22`.
- **Registrar** esta auditoria como o documento de referência para a próxima etapa de implementação, evitando que o fix do `todayDiary` vire, de novo, um patch isolado sem atualização de doc.

## 20. Plano de implementação dividido em fases (proposto — não executar sem aprovação)

1. **Fase 0 (validação):** reproduzir visualmente o salto de `todayDiary` em simulador/dispositivo real; medir se é perceptível; confirmar hipóteses da §11 (WorkoutSummaryScreen, telas com múltiplos Animated.Value).
2. **Fase 1 (fix pontual, baixo risco):** adicionar flag `diaryLoaded`-equivalente para `todayDiary` em `NutritionShell.tsx`, incluí-la em `canRetainPresentation`; adicionar guarda `useIsScreenActive()` ao `SkeletonBlock`.
3. **Fase 2 (generalização):** extrair o hook compartilhado de retenção de apresentação (§15.1) a partir do padrão já usado em `useAssessments`/`NutritionShell`; não reescrever os hooks existentes que já funcionam, apenas oferecer o hook para os próximos casos e, oportunisticamente, migrar `NutritionShell`.
4. **Fase 3 (prevenção):** testes determinísticos de ordenação assíncrona (§17.2) + extensão dos testes de string-match (§17.1) + checklist de PR (§17.3).
5. **Fase 4 (documentação):** atualizações descritas em §19.

## 21. Arquivos e módulos previstos para alteração (quando a implementação for aprovada)

- `src/screens/nutrition/NutritionShell.tsx` (gate de retenção de apresentação)
- `src/screens/nutrition/NutritionHomeScreen.tsx` (consumo de `todayDiary`)
- `src/components/nutrition/NutritionPrimitives.tsx` (`SkeletonBlock`)
- Novo hook compartilhado (local a definir — ex.: `src/hooks/usePresentationRetention.ts`), sem substituir os hooks existentes que já funcionam corretamente
- `docs/23_navegacao_e_lifecycle.md`, `docs/nutrition/08_frontend/states_and_loading.md`
- Novos arquivos de teste em `src/screens/nutrition/__tests__/` seguindo a convenção existente

## 22. Dependências e riscos de implementação

- Baixo risco técnico — o padrão já existe e funciona em outros lugares; é extensão, não invenção.
- Risco principal: **não quebrar** o comportamento correto já existente para `profile`/`plan`/`enrollment` ao introduzir `todayDiary` no mesmo gate — exige teste de regressão antes de generalizar.
- Nenhuma dependência nova de pacote esperada para as Fases 1-2. Fase 3 pode exigir `@testing-library/react-native` se ainda não estiver instalado (verificar antes).

## 23. Critérios objetivos de aceitação (para a fase de implementação)

- `todayDiary` participa do gate de retenção de apresentação (`canRetainPresentation`) do mesmo modo que `profile`/`plan`.
- `SkeletonBlock` pausa sua animação quando a tela não está ativa (`useIsScreenActive() === false`).
- Teste determinístico que resolve `plan` antes de `todayDiary` (e vice-versa) não observa uma transição de "conteúdo completo" → "conteúdo parcial" → "conteúdo completo" — apenas uma progressão monotônica.
- Nenhum teste existente (os 46 atuais) regride.

## 24. Estratégia de validação final

- Repetir a suíte de testes existente + os novos testes determinísticos.
- Validação manual em simulador real (iOS, dado que há simuladores disponíveis no ambiente) comparando a tela de Dieta antes/depois do fix, em cold start e em revalidação (retorno de background, troca de dia).
- Gravação de tela recomendada para registrar a correção (não apenas screenshot pós-estabilização, conforme restrição §10 do pedido original).

## 25. Estratégia de rollback

- Toda mudança de Fase 1 é local a `NutritionShell`/`NutritionHomeScreen`/`SkeletonBlock` — revert por arquivo é trivial via git.
- O hook compartilhado da Fase 2 deve ser introduzido como **adição**, não substituição imediata dos hooks existentes — permite reverter a migração de qualquer tela individualmente sem afetar as demais.
- Nenhuma mudança de dependência externa prevista, logo nenhum risco de rollback de schema/dado.

## 26. Limitações da auditoria e pendências

- **Nenhuma reprodução visual real foi feita** (simulador disponível, mas build nativo completo não foi executado nesta etapa — custo/tempo desproporcional a uma etapa de diagnóstico). Todas as conclusões sobre a tela de Dieta são baseadas em leitura de código, não em observação.
- Não foram medidos: tempo de toque-a-pixel, FPS, número de renders/commits em runtime, frames perdidos, impacto em memória/rede/custos de Firebase.
- Não foi feita varredura completa linha-a-linha dos 508 commits — apenas dos ~40 commits identificados por palavras-chave como mais prováveis.
- Hipóteses da §11 (WorkoutSummaryScreen, telas com múltiplos `Animated.Value`) permanecem não confirmadas e deveriam ser o primeiro alvo de uma eventual Fase 0 de validação visual.
- Backend/Cloud Functions não auditados (fora de escopo).
- Esta auditoria não analisou diferenças iOS vs. Android, tema claro/escuro, nem idiomas — mencionados no pedido original como cenários a cobrir, mas não abordados por falta de ambiente de execução nesta etapa.

---

**Aguardando aprovação explícita antes de iniciar qualquer implementação.**
