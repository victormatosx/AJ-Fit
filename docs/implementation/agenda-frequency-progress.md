# Agenda — Frequência x Rotação — Progresso

## Contexto
Iniciativa incremental para corrigir achados de um audit do fluxo de
agenda/progressão. Cada etapa é escopo fechado, aprovada individualmente.

## Baseline (HEAD, estável desde a Etapa 1A até a Etapa 5)
Branch `main`, commit `0623b1a8` (nenhum commit feito durante toda a
iniciativa). 59 arquivos modificados + 17 não rastreados (6 da Etapa 1A + 2
docs não relacionados + 9 testes novos das etapas 1B–4) preservados
byte-a-byte (`git status` + hashes reverificados a cada etapa).

## Etapas concluídas (resumo)
- **1B (A2)**: não-determinismo temporal na progressão.
- **1C**: contrato NO_WINDOW/RESOLVED/AMBIGUOUS e `null`/`truncated` =
  "indisponível", reutilizado desde então.
- **2A (A4)**: ADAPT previa sempre pelo pipeline legado. Corrigido com
  `generationVersionForActiveProgram`.
- **2B (A5)**: `sessionCount` da rotação usava a frequência, não a
  quantidade real de sessões. Corrigido com `prescribedSessionCount`.
- **2C (A12)**: Agenda oferecia frequências que a população do perfil não
  suporta no catálogo ativo. Corrigido com `maxSupportedWeeklyDays`.
- **3 (A7, A9, A10)**: treinos concluídos não somem mais após um ADAPT
  (`classifyDayStatus`); `useWorkoutPrescription` recarrega no foreground
  (mesmo padrão de `useWorkoutSchedule`); leitura de histórico incompleta
  nunca mais é tratada como progresso/janela completa
  (`useFrequencyWindow`, `loadCycleInstances`).
- **4 (A3, A11)**: redesign funcional da Agenda — seletor explícito de
  frequência em ambos os modos, rascunho preservado ao alternar fixo/livre,
  dias da semana só no modo fixo.
- **Ajuste pontual (pós-4, homologado no iPhone)**: toque na faixa semanal
  durante um treino em andamento agora mostra o `InAppNotificationBanner`
  ("Finalize seu treino para acessar a agenda.") em vez de não fazer nada;
  o bloqueio real da Agenda (`AppShell.tsx`) não foi alterado.

## Etapa 5 — Homologação integrada final
**Diff acumulado**: 59 arquivos modificados + 17 não rastreados, todos
dentro do domínio esperado (schedule/progression/prescription/Agenda +
espelhos em `functions/`). Nenhum arquivo de catálogo, infraestrutura
(`firebase.json`, `package.json`, tsconfigs) ou regra de negócio fora do
escopo das etapas foi tocado. `firestore.rules`'s diff é inteiramente da
Etapa 1A (já homologada antes desta sessão), confirmado inalterado.

**Suítes completas (executadas uma vez cada)**:
- App unit: 9036 passed / 382 skipped — **1 falha** (ver achado abaixo).
- Functions unit: 2282 passed / 641 skipped — idêntico à baseline, 0 regressões.
- App integration (`test:integration`): 1400 passed — 1 falha PRÉ-EXISTENTE
  e já conhecida (`workoutLifecycleLongRun` — `MOTIVATIONAL_RENEWAL_AVAILABLE`
  vs `LEVEL_PROMOTION_ELIGIBLE`), confirmada idêntica em todas as etapas
  anteriores, nunca causada por este trabalho.
- Functions integration (domínio workoutLifecycle, 13 arquivos incl. os
  modificados): 218 passed, 0 falhas.
- Firestore + Storage Rules: 724 + 93 = 817 passed, 0 falhas.
- `tsc --noEmit` (app e functions): limpo.
- `eslint`: 0 erros/avisos nos arquivos desta iniciativa. 46 erros
  pré-existentes encontrados ao lintar o app inteiro, todos em 8 arquivos
  nunca tocados por esta iniciativa (`react-hooks/immutability` em escritas
  `.value =` do Reanimated — falso positivo de tooling, não código).

**Achado da Etapa 5 — RESOLVIDO nesta revisão**: `treinoHubStructure.test.ts`
("blocks reposition and calendar/frequency mutation during an execution")
ainda continha a asserção textual `disabled={workoutInProgress}`, obsoleta
desde o ajuste pontual pós-Etapa-4 ("Finalize seu treino"). Atualizado para
verificar o mecanismo real: `handleWeekStripPress` nunca chama
`onOpenAgendaEditor()` quando `workoutInProgress` é verdadeiro, e
`<InAppNotificationBanner>`/`agenda.lockedNoticeBody` são exibidos nesse
caso — a mesma garantia comportamental (Agenda nunca abre durante
execução), nenhuma verificação enfraquecida. 6/6 testes do arquivo
passando; `treinoWeekStripLockedNotice.test.ts` (sibling) 5/5. `tsc`/`eslint`
limpos no arquivo. Suítes completas não repetidas (apenas os testes
diretamente relacionados, por instrução).

**Achados pendentes — backlog (não bloqueiam `main`)**:
- `prescriptionEvolution.ts:138`: mesma classe do A4, mitigada pelo backend
  ser autoridade final.
- Falha pré-existente de `workoutLifecycleLongRun` (renovação motivacional
  vs. promoção de nível): defeito real, mas pré-existente a TODA esta
  iniciativa — já estava em `main` antes da Etapa 1B, não causado nem
  agravado por este trabalho.
- A6, A8: nunca detalhados para mim nesta sessão — não posso avaliar
  severidade real; sem evidência de que sejam causados por este trabalho.

**Impedimentos para publicação em produção (não para `main`)**:
1. Resolver a falha de renovação motivacional/promoção
   (`workoutLifecycleLongRun`) antes de um rollout amplo.
2. Resolver (ou mitigar formalmente) o achado de `prescriptionEvolution.ts`
   para contas legadas em promoção/renovação/evolução de ciclo.
3. Obter e triar o conteúdo de A6/A8 com o dono do produto — conteúdo
   nunca compartilhado nesta sessão.
Nenhum dos três é um impedimento para integrar este código à `main`.

**Impacto de leituras acumulado**: líquido neutro a levemente positivo. 2A
removeu uma leitura redundante de template por ADAPT v1.27. A9 é o único
acréscimo real — uma leitura adicional de `loadActiveWorkoutProgram` por
transição real de foreground (mesma classe já aceita de
`useWorkoutSchedule`). Nenhuma leitura nova recorrente, nenhum listener
permanente novo, nenhuma coleção/índice/Function nova em toda a iniciativa.

## Estado final
Working tree preservado integralmente (`git status` + hashes). Nenhum
commit/push/merge/build/deploy realizado. Código avaliado como seguro para
integração à `main` — ver relatório da Etapa 5 para o parecer completo;
restam apenas os 3 impedimentos de PRODUÇÃO listados acima, que não afetam
a integração à `main`.
