# Execução de treino: performance e durabilidade das séries

Implementação autorizada após a auditoria, realizada em blocos verificáveis. Nenhum commit, push, deploy, alteração de dependências, regras ou recursos de produção do Firebase foi realizado.

## 1. Referência inicial e isolamento dos blocos

Antes das alterações, foram preservados os arquivos principais e os hashes das alterações locais em `/private/tmp/ajfit-set-performance-before`. Uma cópia separada do estado anterior, em `/private/tmp/ajfit-set-performance-baseline`, permitiu executar a suíte completa sem reverter o workspace.

- Referência inicial focada: 152 testes aprovados em 17 arquivos.
- Referência completa: 9.504 testes aprovados; 412 ignorados; zero falhas.
- Bloco de apresentação: feedback dos botões, relógios separados, formulário local e celebrações não impeditivas.
- Bloco de integridade: diário persistente, aceite local, recuperação e idempotência.
- Bloco de reconciliação: rejeições permanentes, respostas antigas e barreiras de finalização, incluindo o modal de recuperação.
- Validação final: suíte completa, testes novos com falhas injetadas, tipos, lint e transação no emulador.

Não houve captura inicial ou posterior em aparelho representativo. A referência acima é funcional e estrutural; o tempo total da suíte não representa latência da interface.

## 2. Fluxo implementado

### Concluir série

O botão reage ao pressionamento e mantém seu próprio estado de ocupado durante o aceite local, sem atualizar a WorkoutScreen para esse feedback. Uma trava síncrona impede aceitar dois toques para a mesma série.

Para séries com descanso, o aplicativo congela carga, repetições e os horários absolutos do descanso, confirma o rascunho no diário local e abre o registro/descanso. O início permanece ancorado no instante da ação, não no término da escrita, animação ou resposta remota. O descanso pode ser reconstruído com o mesmo identificador e deadline após retomada.

A última série mantém a etapa existente de registro de carga, sem descanso. Séries com descanso zero vão diretamente ao aceite local da conclusão, sem montar formulário ou criar cronômetro artificial.

### Próxima série e expiração

O consumo único do descanso continua no provider. Há também uma trava por exercício/série nos caminhos manual, automático, sem descanso e de última série.

O avanço congela os valores do formulário e aguarda apenas o aceite persistente local da operação. Depois registra a sincronização na fila e avança a projeção visual. A confirmação do Firebase continua fora dessa espera. A publicação nativa da próxima ação ocorre somente depois do aceite local.

Se a gravação local falhar, a série não avança, os valores permanecem disponíveis e a interface permite tentar novamente. O formulário é preservado quando o descanso já tiver sido consumido.

## 3. Renderizações e experiência visual

- `WorkoutSessionClock` e `WorkoutRestClock` possuem seus próprios ticks, usando horários absolutos. Os dois relógios deixam de atualizar estado da WorkoutScreen.
- Os relógios deixam de atualizar quando a execução está minimizada. Ao retornar do background, reconciliam imediatamente a hora atual.
- O formulário mantém carga, repetições e texto decimal localmente. Cada alteração atualiza uma referência com os últimos valores e agenda seu checkpoint, sem executar setters de edição no componente principal.
- “Registrar” confirma a escrita local do rascunho; não conclui a série. O estado ocupado permanece no próprio formulário.
- As celebrações viram banners transparentes a toques. Mantêm os elementos visuais de recorde/conclusão e a duração de apresentação; essa duração não controla navegação ou avanço.
- Cardio é apresentado imediatamente após a última série de força, com a celebração ao lado do conteúdo. Um novo banner cancela o encerramento programado do anterior.
- A duração do resumo é congelada na transição, até estar disponível o horário definitivo persistido.

Não foram alterados os componentes da Navbar, a fila de prewarm ou os limites das telas persistentes. Os arquivos compartilhados com as otimizações anteriores foram editados incrementalmente.

## 4. Diário local e idempotência

`LocalWorkoutJournal` utiliza o AsyncStorage já instalado. Há um item por usuário e execução, com operações por coordenadas de exercício/série e rascunhos independentes. As leituras, escritas, confirmações e limpezas são serializadas por item.

O diário contém dados serializáveis, não closures. Uma série só avança depois da confirmação da escrita local. A interface diferencia “salvo neste aparelho” de sincronização remota em andamento.

Na retomada, o hook lê o diário antes de disponibilizar a execução para hidratação da tela. Operações pendentes recompõem a projeção e são reenviadas pela fila; operações rejeitadas permanentemente preservam seus valores e não são reenviadas automaticamente. Uma operação já confirmada no servidor é reconhecida sem sobrescrever seus valores.

A transação existente continua sendo a autoridade para status e dados. `recordPendingSetOnce` só registra um conjunto ainda PENDING. Repetir uma conclusão já COMPLETED preserva inclusive uma edição posterior feita pelo usuário e retorna os valores canônicos. A edição de série concluída continua no serviço específico de edição.

A remoção da pendência local acontece depois da confirmação remota. Se essa remoção falhar, uma nova tentativa é segura. Se o processo encerrar entre o commit remoto e a remoção local, a recuperação identifica a série já concluída.

Retentativas acontecem na retomada da execução, no retorno ao foreground e na barreira final. Não há polling, tarefa nova do sistema ou timer para sincronização. Nenhuma promessa de sincronização enquanto o processo estiver encerrado é feita.

## 5. Falhas e conclusão definitiva

Falhas transitórias conservam a projeção local e a operação durável. Falhas permanentes mantêm os valores rejeitados, revertem a projeção correspondente e sinalizam uma revisão explícita para reconstruir progresso e ordem. Celebrações de sucesso são removidas nesse caso.

Uma geração de transição impede que uma continuação assíncrona anterior à reconciliação ou ao descarte avance novamente a tela. Respostas de outra execução/conta não alteram o estado da sessão atual. Séries posteriores já aceitas não precisam ser repetidas quando uma série anterior for corrigida.

A conclusão definitiva aguarda os aceites locais em andamento, o flush da fila e a ausência de pendências no diário, antes de chamar o finalizador oficial. A conclusão pelo modal de recuperação também sincroniza o diário antes de calcular NORMAL/EARLY e antes de chamar o servidor. Nenhuma pendência aceita é silenciosamente convertida em série pulada por esse caminho.

## 6. Métricas e limites da evidência

| Métrica | Antes | Depois / evidência disponível |
|---|---|---|
| Toque físico → feedback apresentado | Não medido | Não medido em aparelho. Há estilo de pressionamento e estado ocupado local ao botão. |
| Handler → transição útil | Sem amostra de aparelho | Marcador `workout_action_useful_commit` após o commit React. Não comprova apresentação física do frame. |
| Renderizações causadas pelos dois relógios no componente principal | Dois relógios escreviam estado do componente | Nenhum dos dois escreve estado da WorkoutScreen; contagem real de commits ainda requer captura. |
| Edição → renderização do componente principal | Setters dos campos pertenciam à tela | Setters ficam no formulário; persistência usa referência/callback. |
| Confirmação local | Ausência de diário recuperável de séries | Marcadores `workout_draft_local_confirmed` e `workout_set_local_confirmed`; sem amostra em armazenamento nativo representativo. |
| Confirmação remota | Marcador existente de persistência | `workout_set_remote_confirmed` separado do aceite local; sem amostra de rede/dispositivo representativos. |

Foi reutilizada a instrumentação existente: `recordPerfTrace`, os logs `workout_performance`, os eventos de render/commit de `execution` e os contadores de ticks da captura de navegação. Nenhuma infraestrutura extensa de profiling foi criada.

Para a captura de desenvolvimento, usar os opt-ins já existentes `EXPO_PUBLIC_PERF_TRACE=1` e, quando necessário, `EXPO_PUBLIC_NAV_PERF=1`. Os eventos de pressionamento são observações JavaScript, não timestamps de apresentação visual. O marcador útil emite duração de handler até efeito pós-commit; confirmações local/remota são marcadores separados. Os flags não foram alterados no projeto.

**O p95 inferior a 100 ms não foi declarado atingido.** Ainda é necessário comparar os dois builds no mesmo aparelho, com amostras dos dois botões, incluindo teclado, expiração, recorde, mudança de exercício, minimização, rede lenta e offline. Um profiler nativo/registro visual deve complementar os marcadores JS para medir toque físico até frame apresentado.

## 7. Testes e riscos remanescentes

Os testes novos executam os handlers/callbacks reais extraídos do TypeScript, sem copiar sua lógica para o teste e sem adicionar renderer nativo ou dependências. Também exercitam diretamente o diário, a fila, as projeções e a regra idempotente.

Cobertura: duplo toque, armazenamento lento/cheio, aceite local antes do remoto, offline e reconexão na barreira, rejeição permanente inclusive durante retry, morte do processo antes/depois do commit, preservação de edição posterior, valores nulos, rascunhos de séries diferentes, respostas de sessão antiga, transições obsoletas, descanso zero, última série, cardio e finalização pelo modal de recuperação.

Resultados finais:

- `npm test -- --no-cache`: 9.538 testes aprovados, 413 ignorados, zero falhas; 691 arquivos aprovados e 29 ignorados.
- Foram acrescentados 34 testes executados na suíte padrão e um teste adicional de integração, ignorado nessa suíte e executado no emulador.
- Firestore Emulator, projeto isolado `ajfit-rules-test`: 93 testes de integração aprovados, incluindo replay após edição posterior. Nenhuma operação de produção foi executada.
- `npm run typecheck`: aprovado.
- ESLint nos arquivos de produção alterados e nos novos testes: zero erros; três avisos preexistentes (função não usada no AppShell, dependências do guard de montagem e uma diretiva eslint antiga).
- `git diff --check`: aprovado.

Os testes padrão ignorados incluem suítes que exigem emuladores/opt-ins próprios; o número de ignorados aumentou em um por causa do novo caso de integração.

Limitações que permanecem:

- Não houve teste de frames, teclado nativo, vídeo ou armazenamento real em iOS/Android. A aparência dos banners e o desempenho final precisam de validação nesses dispositivos.
- A retomada após cold start ainda precisa obter a execução/programa canônicos pelo fluxo existente. O diário conserva os valores aceitos enquanto offline; não transforma o bootstrap inteiro em um aplicativo offline-first.
- Um caractere recém-digitado cuja escrita local ainda não confirmou pode não sobreviver à morte imediata do processo. “Registrar” e o avanço aguardam confirmação local; não apresentam esse rascunho como durável antes dela.
- Se outra instância já encerrou a sessão antes da sincronização local, os registros que não constam como COMPLETED no servidor permanecem no diário como rejeitados. O resumo apresenta um aviso; a sessão terminal não é reaberta nem sobrescrita automaticamente. A resolução desses conflitos precisa de revisão.
- Falhas permanentes exigem correção/reconfirmação da série. Não são transformadas em sucesso ou descartadas para liberar a conclusão.
- O diário utiliza o AsyncStorage existente e a confirmação oferecida por sua API. Não houve migração de SDK Firebase ou introdução de execução em background pelo sistema operacional.

## Arquivos alterados nesta implementação

- `docs/audits/workout-set-performance-implementation.md`
- `src/components/ui/CtaButton.tsx`
- `src/components/ui/__tests__/workoutActionFeedback.test.ts`
- `src/components/workout/WorkoutClocks.tsx`
- `src/components/workoutSummary/WorkoutSummaryScreen.tsx`
- `src/i18n/resources/en/workout.json`
- `src/i18n/resources/es/workout.json`
- `src/i18n/resources/pt-BR/workout.json`
- `src/lib/__tests__/workoutExitFlow.test.ts`
- `src/lib/__tests__/workoutLogicIntact.test.ts`
- `src/loadProgress/__tests__/loadProgressWiring.test.ts`
- `src/screens/AppShell.tsx`
- `src/screens/WorkoutScreen.tsx`
- `src/screens/__tests__/restOverlayNextExerciseStructure.test.ts`
- `src/screens/__tests__/workoutDurableCompletionUi.test.ts`
- `src/screens/__tests__/workoutOptimisticSetStructure.test.ts`
- `src/screens/__tests__/workoutScreenActualReps.test.ts`
- `src/screens/__tests__/workoutScreenCardioStructure.test.ts`
- `src/screens/__tests__/workoutScreenFinishCrash.test.ts`
- `src/screens/__tests__/workoutScreenFinishStructure.test.ts`
- `src/screens/__tests__/workoutScreenHeaderLayout.test.ts`
- `src/screens/__tests__/workoutSessionDurationStructure.test.ts`
- `src/screens/__tests__/workoutSetEditorStructure.test.ts`
- `src/screens/__tests__/workoutSetTransitions.test.ts`
- `src/services/__tests__/workoutExecutions.integration.test.ts`
- `src/services/__tests__/workoutJournal.test.ts`
- `src/services/workoutExecutions.ts`
- `src/services/workoutJournal.ts`
- `src/state/RestSessionContext.tsx`
- `src/state/__tests__/restLiveActivityIntegrationStructure.test.ts`
- `src/state/__tests__/restSessionContextStructure.test.ts`
- `src/workoutExecution/__tests__/durableSetFlow.test.ts`
- `src/workoutExecution/__tests__/localJournal.test.ts`
- `src/workoutExecution/localJournal.ts`
- `src/workoutExecution/setRecording.ts`
- `src/workoutExecution/useWorkoutExecution.ts`
- `src/workoutLifecycle/mutationQueue.ts`
