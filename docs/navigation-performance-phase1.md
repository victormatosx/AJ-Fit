# Navegação principal — Fase 1: instrumentação e baseline

Data: 2026-12-18. Escopo: observabilidade. Nenhuma otimização de navegação,
cache, listeners, prewarm, cronômetros ou segurança integra esta fase.

## Situação do baseline

**Nenhuma amostra real de latência de navegação foi coletada nesta sessão.**

| Ambiente observado | Resultado |
| --- | --- |
| Simulador | iPhone 17 Pro, iOS 26.5, iniciado |
| Android via `adb devices` | Nenhum dispositivo conectado |
| Metro em `127.0.0.1:8081/json/list` | `[]`: nenhum alvo de inspector |
| iPhone físico / release instrumentada | Não utilizados nesta sessão |
| Mediana, p95, p99 de navegação real | Pendentes; zero amostras |

O binário já em execução não comprova que esta instrumentação esteja instalada.
Não foi feita reconstrução/instalação nativa, alteração de ambiente Firebase,
criação de conta, sessão de treino ou geração para fabricar uma amostra.
Testes automatizados usam fixtures sintéticas; seus tempos não são baseline visual.

## Ativação e custo

`EXPO_PUBLIC_NAV_PERF=1` habilita a instrumentação **na geração do bundle**.
Funciona em desenvolvimento e em Release instrumentada, sem depender de
`__DEV__` ou do logger de desenvolvimento. A flag não é secreta nem remota.
Sem ela, os adaptadores retornam as funções originais do Firestore; não há
Profiler na árvore, hooks diagnósticos ativos, callbacks de toque adicionais,
timers de captura, arquivo, listener de controle ou compartilhamento.
Restam imports e chamadas no-op/checagens constantes; não se promete custo
literalmente zero de bytecode. Não habilitar essa flag em bundles de loja/OTA.

`EXPO_PUBLIC_NAV_PERF_AUTOSTART=1` inicia captura ao montar o runtime e após
uma mudança de identidade. Usar para primeira visita e prewarm. Sem autostart,
iniciar pelo controle explícito. Nenhum estado React é atualizado pelo recorder.

Na análise, `instances` conta apenas IDs vistos em commits; renders
abandonados e replays de efeito não são contados como remontagem.
`additionalInstancesInCapture` conta instâncias commitadas além da primeira
observada no run, sem presumir histórico anterior à captura.

Limites: 12.000 eventos em buffer circular, até 256 registros de assinaturas e
256 registros de loops observados, captura de até 180 segundos. Exportar
antes de esgotar o buffer. `overwritten > 0` invalida os percentis do analisador;
não é truncamento silencioso. O indicador `untrackedListeners` denuncia limite
de inventário (`untrackedLoops` faz o mesmo para loops). Fazer várias capturas
curtas em vez de elevar o limite.

A instrumentação acrescenta observação: Profiler em DEV, refs/efeitos,
duplo RAF por transição de prontidão, proxies e uma continuação de Promise
nas leituras observadas. Comparar externamente flag ligada/desligada para
estimar o efeito do próprio observador. Não há polling diagnóstico nem logs
por frame. I/O e serialização só ocorrem na exportação solicitada pelo tester,
após parar a captura.

## O que cada evento comprova

| Evento | Evidência e limite |
| --- | --- |
| `touch_start_js` | Recebimento de `onTouchStart` em JS. `nativeTimestamp` é o timestamp original informado pelo RN, sem conversão de relógio; não subtrair dele `at` |
| `press_in_js`, `press_out_js` | Callbacks do Pressable; não são prova de pixel exibido |
| `handler` | Entrada em `selectTab`, antes de chamar o setter |
| `selection_requested` | Intenção de trocar a aba; o setter continua no código original |
| `selection_commit` | Layout effect após commit do shell com o novo `tab` |
| `navbar_commit` | Layout effect após commit da Navbar; aproxima disponibilidade de feedback, não sua apresentação |
| `render_attempt` | Execução da função da tela no ponto instrumentado; pode ser abandonada/repetida pelo React |
| `screen_commit` | Layout effect da tela, com seu estado de dados e atividade lógica |
| `react_profiler` | `actualDuration` do subtree no callback React; não é duração do commit nativo nem pode ser somada indiscriminadamente |
| `mount_effect`, `unmount_effect` | Setup/cleanup de efeito. Strict Mode pode repetir ambos sem remontagem; comparar IDs locais de instância |
| `frame_opportunity_2raf` | Dois callbacks RAF após commit ativo: **aproximação**, sem prova de layout, rasterização ou apresentação nativa |
| `useful_frame_opportunity_2raf` | A mesma aproximação com os dados definidos abaixo disponíveis |
| `data_available` | Commit ativo em que a condição de dados da tela é `ready`; pode usar dados já existentes |
| `query_start/result/error` | Dispatch/resolução da função SDK observada. Não é necessariamente rede, leitura faturada ou dado fresco do servidor |
| `listener_start/existing/result/error/stop` | Ciclo da assinatura SDK e entregas; `existing` indica instalada antes desta captura |
| `callback_end` | Duração síncrona do callback entregue pelo SDK, sem contar rede ou tarefas futuras |
| `work` | Execução de callback visual instrumentado (ticks da execução e poses da geração) |
| `work_start/existing/stop` | Registro de lifetime de loop visual. Um loop registrado não prova uso de CPU/UI por frame |
| `prewarm_scheduled/dispatch/cancel` | Agendamento, execução do callback idle e cleanup do agendamento; dispatch não significa tela pronta |

Na fila atual o cleanup pode ocorrer depois do dispatch; `prewarm_cancel`
representa chamada do cancelamento/cleanup, não prova de que o callback foi impedido.

`at` usa `performance.now()` em um único relógio JS, relativo ao começo da
captura. Não há calibração de relógio nativo. `evidence` distingue
`js_observed`, `react_observed` e `approximation`. O arquivo sempre declara
`nativePresentationMeasured: false`.

Um toque cancelado pode não gerar handler. Ativação assistiva pode gerar
handler sem toque. Toque na aba atual é `same_tab`, não uma navegação de 0 ms.
Pedido substituído antes do commit é `superseded`; não atribuir a ele o frame
da próxima aba. O analisador mantém esses denominadores separados.

## Condição de dados por tela

| Tela | Condição observada de `ready` |
| --- | --- |
| Home | Snapshot de apresentação em uso ou gate inicial visual já liberado; não implica atualização autoritativa de todas as seções |
| Treino | Hub montado com o plano já recebido; não certifica frescor de agenda no servidor |
| Nutrição | Fontes obrigatórias do shell resolvidas e ausência de espera inicial pelo plano quando aplicável; geração em andamento é uma rota válida, não plano gerado |
| Evolução | Avaliações, pesos importados e projeção de cargas sem loading/erro; condição conservadora para o conjunto, mesmo que o painel atual use apenas parte |
| Perfil | Perfil disponível no contexto; não espera atualizar campos de evolução em segundo plano |
| Execução | Componente montado sob os gates existentes do shell; o observer não inicia nem altera a sessão |

O tempo até `screen_commit`/oportunidade de frame mede o shell mesmo com
loading. O tempo até `data_available` é separado. Erro e loading não são
convertidos em dado pronto. Essas condições são diagnósticas e não controlam
renderização, skeleton, permissões ou ações.

## Cobertura de dados, trabalho oculto e prewarm

Adaptadores estão nos módulos de avaliações, pesos importados, execuções,
programas, perfil/questionário, suporte, rollout nutricional, plano nutricional,
diário, geração e nas assinaturas diretas de NutritionShell. O diário pode
instalar várias assinaturas filhas: são contadas individualmente. Não se
assume uma assinatura por tela nem uma chamada por documento faturado.

`cause: focus` é usado apenas quando o dispatch ocorre **sincronamente** dentro
do callback de foco explicitamente instrumentado em Evolução. A propagação
de contexto não atravessa `await`. `cause: temporal` é correlação com a
navegação atual, não comprovação de causalidade. Callbacks tardios mantêm o
ID de origem; respostas de queries de uma captura anterior são descartadas
da telemetria. Assinaturas existentes são inventariadas no começo da captura,
sem recriá-las.

Não é um interceptador global do Firebase: transações, writes, callables,
outros módulos e serviços nativos não estão contados integralmente. Fontes
compartilhadas sem proprietário visual ficam com atividade desconhecida,
não são classificadas arbitrariamente como tela oculta. Medir faturamento
efetivo requer ferramentas próprias de Firebase, separadamente.

Há observação de commits de tabs inativas, ticks da execução minimizada,
poses/timers de geração, loop da chama e skeletons. `active` em eventos
React é atividade lógica do wrapper; não certifica exposição nativa e pode
continuar true sob overlay. Os eventos de recursos usam a seleção/foreground
e cobertura conhecidos pelo recorder. A cobertura de overlays é a informada
pelos gates existentes, não o inventário de todas as janelas do sistema.

Profiler das tabs, render/commit do shell e eventos de prewarm permitem
correlacionar picos com dispatches. Não atribuir causalidade só por sobreposição.
As telas secundárias não têm timing individual de Profiler nesta fase.
Não desligar prewarm nem mudar sua ordem no baseline desta fase.

## Segurança e isolamento

Eventos contêm enums de tela/fonte, IDs numéricos locais, tempos e contagens.
Não recebem UID, email, documentos, snapshots, caminhos, URLs de assets,
payloads de erros, fotos, tokens ou dados de treino/nutrição. O recorder não
acessa o cofre nem inicia consultas. Mudança de UID encerra/limpa a captura e
remove o arquivo temporário; os dados funcionais e seus ciclos não mudam.

O controle diagnóstico usa `ajfit://nav-perf/...`, somente em bundle opt-in,
e aceita comandos/cenários em allowlist. O parser de navegação funcional
continua ignorando esse namespace. Não há comando para executar código,
trocar usuário, navegar ou fazer requisições. Exportação abre o compartilhador
local apenas por comando explícito. O tester escolhe onde salvar o JSON.

## Build e teste em dispositivo físico

Requisitos: dependências já instaladas, ambiente local autorizado do app,
Xcode/signing ou Android SDK, dispositivo conectado e conta de teste existente.
Usar homologação já configurada ou conta de teste aprovada; não alterar
flags remotas/regras nem iniciar operações de negócio em contas reais só para
esta medição. Os comandos abaixo são instruções para o tester; não foram
executados nesta sessão para gerar/instalar binários.

Desenvolvimento, mantendo as variáveis do ambiente local do projeto:

```sh
EXPO_PUBLIC_NAV_PERF=1 EXPO_PUBLIC_NAV_PERF_AUTOSTART=1 npx --no-install expo start --dev-client --clear
```

Se o cliente de desenvolvimento compatível ainda não estiver instalado:

```sh
EXPO_PUBLIC_NAV_PERF=1 EXPO_PUBLIC_NAV_PERF_AUTOSTART=1 npx --no-install expo run:ios --device --no-install
EXPO_PUBLIC_NAV_PERF=1 EXPO_PUBLIC_NAV_PERF_AUTOSTART=1 npx --no-install expo run:android --device --no-install
```

Release local instrumentada, com bundle embutido, sem depender do Metro:

```sh
EXPO_PUBLIC_NAV_PERF=1 EXPO_PUBLIC_NAV_PERF_AUTOSTART=1 npx --no-install expo run:ios --configuration Release --device --no-install --no-bundler
EXPO_PUBLIC_NAV_PERF=1 EXPO_PUBLIC_NAV_PERF_AUTOSTART=1 npx --no-install expo run:android --variant release --device --no-install --no-bundler
```

Esses comandos podem usar/gerar projetos nativos e exigem configuração de
assinatura do ambiente. Não usar EAS Update/publicação para esta coleta.
Ao alternar flags entre binários locais, acrescentar `--no-build-cache` para
evitar reutilizar bundle embutido antigo. Uma exportação diagnóstica válida
confirma que o bundle instalado contém a instrumentação.
Não alterar native config para habilitar React Profiler: o Release normal
geralmente não emite `onRender`; os hooks de commit continuam funcionando.
Se `react_profiler` estiver ausente, reportar timing React como indisponível,
nunca como 0 ms. DEV e Release são séries separadas.

Durante a sessão, abrir um destes links no dispositivo (Safari/Notas no iOS,
ou via ADB no Android). Eles não adicionam controles visuais às telas:

```text
ajfit://nav-perf/start?scenario=warm
ajfit://nav-perf/stop
ajfit://nav-perf/export
```

```sh
adb shell am start -W -a android.intent.action.VIEW -d 'ajfit://nav-perf/start?scenario=warm' com.ajfit.mobile
adb shell am start -W -a android.intent.action.VIEW -d 'ajfit://nav-perf/export' com.ajfit.mobile
```

No iOS, com dispositivo pareado e identificado pelo Xcode:

```sh
xcrun devicectl device process launch --device UDID-DO-IPHONE --payload-url 'ajfit://nav-perf/start?scenario=warm' com.ajfit.app
xcrun devicectl device process launch --device UDID-DO-IPHONE --payload-url 'ajfit://nav-perf/export' com.ajfit.app
```

Não adicionar `--terminate-existing` a um run warm. Se o ambiente não entregar
URLs ao processo já aberto, usar Safari/Notas. Abrir outro app interfere em foreground
e no cofre: iniciar um run warm, retornar ao AJ Fit e aguardar 5 s sem toques
antes da sequência. Não incluir esse retorno na latência de Navbar. Para
cold/prewarm usar autostart e não reenviar `start` depois da entrada.

Em DEV com console conectado, há controle sem sair do app:

```js
globalThis.__AJFIT_NAV_PERF__.start('warm')
globalThis.__AJFIT_NAV_PERF__.stop()
globalThis.__AJFIT_NAV_PERF__.snapshot()
globalThis.__AJFIT_NAV_PERF__.export()
```

Antes de exportar, encerrar a sequência e aguardar 2 s para callbacks finais.
Export para a captura antes de abrir o compartilhador. Salvar o arquivo como,
por exemplo, `/private/tmp/ajfit-nav-iphone-release-warm-01.json` e executar:

```sh
node --import tsx scripts/navigationPerformanceBaseline.ts /private/tmp/ajfit-nav-iphone-release-warm-01.json --device=iPhone-modelo-iOS-versao --build=Release-identificador-local --network=wifi
```

O JSON de saída separa mediana/p95/p99 e `n` por tela, origem do evento e
métrica. Não fornece veredicto das metas visuais de 50/100 ms. Capturas em
andamento/truncadas saem com código 2. Preservar o JSON bruto e registrar
modelo, SO, refresh rate, build/commit+diff local, flags, nível térmico,
condição da bateria, rede, cenário e quantidade de amostras.

## Protocolo reproduzível

1. Usar iPhone físico e Android físico, incluindo Android de entrada. Fixar
   refresh rate quando possível e evitar bateria baixa/thermal throttling.
2. Fazer uma captura por dispositivo/build/rede/cenário; não misturar séries.
3. **Primeira abertura (`cold`):** encerrar e reabrir o processo, sem limpar
   dados de conta; visitar Home → Treino → Nutrição → Evolução → Perfil.
   Repetir por lançamentos independentes. Isso é primeira visita no processo,
   não instalação limpa nem cache de disco vazio.
4. **Warm:** visitar todas as tabs, aguardar resolução dos dados e então
   iniciar `warm`. Fazer 10 ciclos na mesma ordem, aguardando 1 s por aba.
   Fazer novos runs curtos até atingir pelo menos 100 amostras por destino.
   Para interpretar p99, preferir pelo menos 1.000 por destino; amostras
   pequenas ainda geram estatística matemática, com baixa confiança de cauda.
5. **Rapid:** mesma ordem com intervalos de 150–250 ms. Separar superseded e
   sem commit; não excluir silenciosamente falhas para melhorar percentis.
6. **Same-tab:** 20 toques na aba atual, cenário separado. Não esperar commit
   de troca nem apresentar falta dele como travamento.
7. **Treino ativo/minimizado:** usar sessão de teste já existente; minimizar
   e repetir warm, incluindo um período de descanso já em andamento.
   Conferir timestamps, retorno e estado de séries. Não concluir/descartar
   sessão apenas para produzir esta coleta.
8. **Geração:** usar job de teste já em andamento; alternar tabs e observar
   callbacks/loops ocultos. Não solicitar geração adicional nesta fase.
9. **Prewarm:** autostart, tocar nas tabs logo que a Navbar estiver liberada;
   em outro run aguardar a fila ociosa terminar. Registrar dispatches/mounts
   anteriores ao handler. É comparação observacional, não experimento com
   prewarm desligado.
10. **Rede:** repetir warm e primeira visita offline e com rede limitada no
    dispositivo (Network Link Conditioner no iOS, rede/hotspot controlado no
    Android físico). Registrar latência/banda/perda configuradas. Dados
    prontos devem ter métrica separada da apresentação do shell.

Cada run dura no máximo 180 s. Não exportar no meio de uma sequência e não
usar o tempo entre comandos ADB como latência de toque.

## Comprovação nativa e metas

Para comprovar **toque → feedback <50 ms** e **toque liberado → tela warm
útil ≤100 ms**, filmar dedo e display juntos com câmera externa de 120/240 fps,
sem dados privados no enquadramento. Identificar toque inicial, liberação,
primeiro feedback da Navbar e primeiro frame da tela útil/interativa.
Relatar resolução temporal e incerteza de identificação; 240 fps discretiza
em aproximadamente 4,17 ms por frame, 60 fps em 16,67 ms. Não tratar precisão
de callback JS como precisão óptica. Vídeo não prova sozinho interatividade:
complementar com uma ação de UI reversível na tela de destino.

No iOS, usar Instruments Time Profiler/Core Animation/Allocations sobre o
processo da build local instrumentada. No Android, usar System Trace/Perfetto
e profiler de memória quando disponíveis para o binário; um Release não
debuggable pode limitar attach. Nenhum manifest foi alterado para torná-lo
profileable nesta fase. Se a ferramenta não conseguir attach, registrar o
impedimento e continuar com vídeo; não afirmar ausência de bloqueios.

Registrar separadamente JS thread, main/UI thread, frames perdidos, memória
antes/depois de ciclos e CPU/energia em idle visível/oculto. Não alinhar
timestamps JS e traces nativos por subtração sem calibração. Correlacionar
pela sequência de ações; para causalidade temporal precisa, uma futura
instrumentação nativa/sincronização pode ser necessária.

Critérios iniciais: p95 visual <50 ms e p95 de apresentação warm ≤100 ms por
destino; reportar também mediana/p99, incompletos, superseded e n. Sem tela
branca/flicker, sem troca de usuário/cofre exposto, sem perda de sessão.
Esses critérios **ainda não foram avaliados** nesta fase.

## Interpretação e próxima decisão

Não há gargalo novo comprovado por latência real nesta entrega. Os achados
da auditoria permanecem hipóteses causais até a coleta. Leituras de código,
limites de query e testes sintéticos não estabelecem seus custos em ms.

Depois de coletar: se handler→commit for alto e houver renders ocultos,
priorizar isolamento de renderização; se o commit for rápido mas o frame
nativo demorar, investigar UI/layout/rasterização; se apenas dados demorarem,
priorizar revalidação/deduplicação sem mexer no caminho de apresentação.
Não iniciar essas alterações sem aprovação de uma nova fase.

## Arquivos e validação desta entrega

| Grupo de arquivos | Alteração e motivo |
| --- | --- |
| `src/lib/navigationPerf.ts`, `navigationPerfControl.ts`, `navigationPerfFirestore.ts`, `navigationPerfSummary.ts` | Recorder limitado, controles em allowlist, observadores transparentes e estatística separada por evidência |
| `src/components/navigation/useNavigationPerf.ts`, `NavigationPerfRuntime.tsx` | Hooks opt-in, cancelamento de RAF, exportação e limite de duração/identidade |
| `App.tsx`, `src/screens/AppShell.tsx` | Runtime sem UI, eventos de toque/seleção/Navbar, visibilidade diagnóstica e identificação das tabs |
| `HomeScreen`, `TreinoScreen`, `ProfileScreen`, `ProgressScreen`, `WorkoutScreen`, `nutrition/NutritionShell` | Estados diagnósticos de dados, render/commit/instância e callbacks visuais de execução; nenhuma condição funcional alterada |
| `PersistentScreen.tsx`, `usePrewarmQueue.ts`, `ScreenActivity.tsx` | Profiler opt-in, observação da fila existente e causa síncrona de foco; mesma política de montagem/foco/agendamento |
| `StreakFlame.tsx`, `NutritionPrimitives.tsx`, `nuGenerationMotion.ts` | Observação de loops/callbacks existentes, sem pausar ou reagendar trabalho |
| Serviços `assessments`, `healthWeightSamples`, `workoutExecutions`, `workoutPrograms`, `userProfile`, `supportCases`, `nutritionPlans`, `nutritionDiary`, `nutritionGeneration`; `nutrition/rollout.ts` | Mesmas funções SDK, com diagnóstico apenas em bundle opt-in; nenhuma query, parâmetro ou policy modificada |
| Quatro arquivos novos de testes (`navigationPerf`, `navigationPerfFirestore`, `navigationPerfSummary`, `useNavigationPerf`) | Capturas concorrentes, privacidade, transparência SDK, quantis, Strict Mode, cancelamentos e gate desligado |
| Testes existentes `workoutLogicIntact`, `restSessionContextStructure`, `workoutSessionDurationStructure`, `rollout`, `workoutLifecycleReconcileDecisionReuse` | Asserts continuam verificando relógios/cleanup; aceitam o observador nos callbacks e completam mocks dos exports SDK agora observados na importação |
| `scripts/navigationPerformanceBaseline.ts`, este documento | Análise local de JSON, identificação obrigatória do ambiente e protocolo físico |

Validação executada:

- Suíte ampla sem `*.integration.test.ts`: **682 arquivos; 9.476 testes passaram,
  17 ignorados, zero falhas**. Não usa isso como evidência de fluidez.
- Após os últimos ajustes de contagem de instâncias e replay de efeitos:
  **25 testes específicos da instrumentação passaram**, nos quatro arquivos
  novos. Esses 25 incluem testes que também participam da suíte ampla;
  os totais não devem ser somados.
- `npm run typecheck`: aprovado.
- ESLint do núcleo/runtime/hooks/testes novos/script: zero erros e warnings.
  A passagem mais ampla pelos arquivos tocados apontou zero erros e oito
  warnings em trechos existentes; não foram corrigidos nesta fase.
- `git diff --check`: aprovado. CLI de análise verificada com `--help`.
- Não foram executados testes de integração contra Firebase nem validação
  visual/nativa de binários novos em dispositivo.

As alterações locais anteriores em `MacroProgress.tsx`, `NuKit.tsx`,
`nuPanelAnimation.test.ts`, `calorieRing.ts` e `calorieRing.test.ts` foram
preservadas. Não houve alteração de dependências, configuração do app/EAS,
regras/recursos Firebase, commit, push, publicação ou deploy.

## Referências de compatibilidade

- [Expo SDK v56 exigido pelo AGENTS.md](https://docs.expo.dev/versions/v56.0.0/), consultado antes de escrever código.
- Manifesto atual: Expo 57.0.24, React 19.2.3, RN 0.86.3; APIs de File/Sharing verificadas também pelos tipos instalados.
- [React Profiler](https://react.dev/reference/react/Profiler): callback e limitação em produção normal.
- [RN 0.86 performance](https://reactnative.dev/docs/0.86/global-performance): relógio e APIs de performance.
