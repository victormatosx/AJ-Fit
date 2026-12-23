# Expo HAS CHANGED

Read the exact versioned docs at https://docs.expo.dev/versions/v56.0.0/ before writing any code.

# Regras obrigatórias para agentes (Claude, Codex, e qualquer outro)

Estas regras valem para qualquer agente que edite código neste repositório.
Elas consolidam o conhecimento adquirido no projeto de integridade visual e
arquitetural (Etapas 1-4, `docs/23_navegacao_e_lifecycle.md`,
`docs/26_bootstrap_e_navegacao_raiz.md`, `docs/audits/visual-integrity-*.md`).
Não duplicam o conteúdo desses documentos — leia-os antes de tocar em
navegação, lifecycle de tela, ou qualquer fonte assíncrona de dados.

## 1. Antes de criar ou modificar uma tela

1. Leia `docs/23_navegacao_e_lifecycle.md` (navegação dentro do `AppShell`)
   e, se a mudança envolver login/bootstrap/troca de conta,
   `docs/26_bootstrap_e_navegacao_raiz.md`.
2. Classifique a tela nova/alterada: lifecycle visual (`materialized` vs.
   `ephemeral`), lifecycle funcional (o que precisa revalidar a cada
   ativação, e por qual mecanismo), e lifecycle de estado sensível (segredo,
   sessão de segurança, estado transacional) — checklist completo em
   `docs/23_navegacao_e_lifecycle.md` §15.
3. **Reutilize o mecanismo existente antes de criar um novo**:
   `PersistentScreen` para montagem/materialização, `useScreenFocusEffect`/
   `useIsScreenActive` (`src/state/ScreenActivity.tsx`) para
   ativação/desativação, `usePresentationGate` (`src/hooks/usePresentationGate.ts`)
   para retenção de apresentação durante revalidação,
   `useSafeAreaInsets()` (nunca `<SafeAreaView>` nativo — seção 5 abaixo)
   para geometria de safe area. Criar uma abstração nova para um problema que
   um desses já resolve é regressão de arquitetura, não melhoria.
4. Não force padrões universais onde a diferença de lifecycle é legítima —
   nem toda tela deve ser persistente, nem todo formulário deve resetar do
   mesmo jeito (`docs/23_navegacao_e_lifecycle.md` §6, §10, §15.6).

## 2. Estados visuais e dados — o que nunca fazer

* Não introduza um estado visual intermediário semanticamente incorreto
  (ex.: mostrar "0 consumido" enquanto uma fonte secundária ainda está
  `pending` — isso é diferente de "consumo real é zero"). Use um estado
  neutro/skeleton explícito para "ainda não sei", nunca um valor fabricado.
* Não confunda ausência de dado com dado ainda desconhecido. Um
  `[valor, loaded, error]` por fonte (ou o padrão `TodayDiarySource`
  `pending`/`error`/`resolved` de `src/nutrition/ui/homePresentation.ts`)
  é o jeito certo de distinguir os dois — nunca inferir "vazio" de um valor
  que simplesmente ainda não chegou.
* Não descarte conteúdo válido já renderizado só porque uma revalidação
  resetou `loaded` para `false` momentaneamente. Use `usePresentationGate`
  (ou o padrão que ele generaliza) para reter a apresentação por identidade.
* Não exiba dado pertencente a outra identidade (usuário, dia, UID). Toda
  fonte assíncrona precisa de proteção de identidade — por `key={identidade}`
  no componente (invalidação estrutural via unmount/remount), ou por uma tag
  de "owner" atribuída dentro do callback assíncrono e comparada contra a
  identidade atual no momento de aplicar o resultado (nunca um hook de
  "acabou de mudar" com `setState` durante o render —
  `docs/23_navegacao_e_lifecycle.md` §18.2 explica por que essa variante é
  estruturalmente inválida).
* Não trate todo erro como definitivo nem todo erro como transiente — use a
  classificação real do código do SDK (`isDefinitiveFirestoreError`,
  `src/lib/firestoreErrorSeverity.ts`, ou equivalente para outro SDK) antes
  de decidir se invalida conteúdo retido ou só marca um aviso não-bloqueante.
* Composição de múltiplas fontes assíncronas (vários listeners formando um
  único valor): segure a emissão até TODAS as fontes conhecidas entregarem
  seu primeiro snapshot — um listener que resolve antes de outro não pode
  produzir um valor parcial/incorreto visível.

## 3. Estabilidade geométrica

* Nunca use `<SafeAreaView>` nativo (de `react-native-safe-area-context`)
  numa tela/componente que pode ficar visível na mesma renderização da sua
  primeira montagem (sem uma fase de prewarm invisível antes). Use
  `useSafeAreaInsets()` + padding explícito — contrato completo e regra de
  alcançabilidade em `docs/23_navegacao_e_lifecycle.md` §20.
* Um `Modal` que precisa de seu próprio `SafeAreaProvider` (raiz nativa
  separada) continua correto — o que não pode é usar `<SafeAreaView>` nativo
  **dentro** desse provider; use `src/components/ui/ModalSafeAreaPad.tsx`
  (§20.4 do mesmo documento).
* `src/screens/__tests__/safeAreaViewGuardrail.test.ts` falha a build se um
  `<SafeAreaView>` nativo novo aparecer fora de uma allowlist explícita e
  justificada — não adicione uma exceção à allowlist sem justificativa real
  e verificável (dev-tool nunca entregue a usuários, ou código comprovadamente
  morto).
* Não introduza deslocamento geométrico indevido depois do primeiro frame
  visível — isso inclui `onLayout`/medições que alteram `padding`/posição de
  um elemento já visível. Mudanças legítimas de layout/orientação/conteúdo
  continuam permitidas; o que é proibido é uma tela assentar numa posição
  incorreta e só corrigir um instante depois.

## 4. Restrições permanentes

* Não use delays artificiais, fades, ou loaders globais para mascarar um
  problema arquitetural — corrija a causa.
* Não introduza consultas, listeners, animações ou pré-montagens (`prewarm`)
  desnecessárias. Adicionar uma rota a `PREWARM_ROUTE_IDS`
  (`src/lib/prewarmRoutes.ts`) exige justificativa — nunca pré-monte tudo
  "por segurança".
* Preserve a responsividade das interações — nenhuma correção de
  estabilidade visual pode tornar a navegação mais lenta.
* Adicione testes proporcionais à mudança. Prefira testar comportamento
  real (função pura extraída, contrato de componente) a testar apenas
  strings no código-fonte quando uma alternativa comportamental de custo
  comparável existir — mas testes estruturais continuam legítimos quando são
  a única forma viável de travar uma decisão arquitetural neste ambiente
  (sem renderer de React Native — `vitest.config.mts` é Node-only).

## 5. A regra mais importante: causa raiz é uma classe, não uma tela

**Toda correção de um problema estrutural deve investigar a classe de
problema correspondente em todo o código relevante, e não somente a tela em
que o sintoma foi reportado.** Corrigir só a tela reportada e esperar que o
próximo sintoma apareça em outra tela é proibido.

Quando uma causa raiz for identificada:

1. **Identifique o mecanismo responsável** — não assuma que é o mesmo de um
   bug visualmente parecido anterior; confirme por leitura de código.
2. **Busque ocorrências equivalentes** em todo o código relevante (grep
   amplo, não só no diretório da tela reportada — inclua componentes
   compartilhados, wrappers, modais).
3. **Classifique cada ocorrência**: confirmada / potencialmente alcançável
   mas não confirmada / inaplicável / já protegida por um mecanismo
   existente. Documente o critério de classificação, não só o resultado.
4. **Corrija todas as ocorrências confirmadas** na mesma rodada — não crie
   um backlog de "corrigir depois" para ocorrências já confirmadas.
5. **Avalie a necessidade de um mecanismo compartilhado** — só centralize
   quando houver duplicação real de responsabilidade (o mesmo padrão
   repetido em múltiplos arquivos), nunca crie uma abstração universal só
   para forçar uniformidade.
6. **Crie proteção contra reincidência quando viável** — um guardrail
   automatizado (teste estrutural ou comportamental) que falha se o padrão
   problemático reaparecer. Ver `docs/23_navegacao_e_lifecycle.md` §21 para
   o inventário de guardrails existentes e o que cada um cobre/não cobre.

Não execute esse processo com substituições mecânicas indiscriminadas — nem
toda ocorrência de um padrão (`SafeAreaView`, `onLayout`, `useEffect`) é
necessariamente incorreta. Classifique antes de corrigir.

## 6. Segurança operacional de Git e de múltiplos agentes

Lições incorporadas depois de um incidente real (Etapa 3.2): 5 agentes de
edição despachados em paralelo sem isolamento de worktree, um deles rodou um
`git stash`/`pop` especulativo que corrompeu o trabalho de todos os outros
na árvore compartilhada.

* Agentes de **investigação/leitura** podem trabalhar em paralelo livremente.
* Agentes que **editam arquivos** em paralelo devem usar worktrees isoladas
  (`isolation: 'worktree'` ou equivalente) ou outro mecanismo comprovadamente
  seguro contra colisão de escrita.
* Sem isolamento disponível, edições concorrentes devem ser **sequenciais**,
  nunca paralelas na mesma working tree.
* Nenhum agente pode executar uma operação Git que altere o estado de uma
  working tree compartilhada (`stash`, `pop`, `reset`, `checkout`
  restaurador, `clean`) enquanto outro agente tem edições em andamento na
  mesma árvore — mesmo que a intenção seja só "comparar" ou "testar algo
  rapidamente". Isso nunca é seguro em uma árvore compartilhada.
* Identifique e preserve alterações locais preexistentes antes de qualquer
  operação ampla — rode `git status`/`git diff` antes de iniciar, não só
  depois.
* Operações potencialmente destrutivas (`reset --hard`, `clean -f`,
  `checkout --` sobre arquivos modificados, `push --force`, remoção de
  stash) exigem autorização explícita do usuário antes de executar — nunca
  como parte de uma "limpeza" automática.
* Nunca descarte arquivos untracked sem confirmar que não representam
  trabalho em andamento.
* Nunca sobrescreva silenciosamente as alterações de outro agente.
* Nunca remova um stash ou snapshot de recuperação sem autorização explícita.
* Confira o estado do Git (`git status`, `git stash list`) antes e depois de
  qualquer implementação que envolva múltiplos agentes ou operações amplas.

### Procedimento de recuperação em caso de incidente

1. Pare toda edição concorrente imediatamente.
2. Rode `git status`, `git stash list`, `git log --format="%H %P" -1` nos
   stashes suspeitos para identificar parents/escopo de cada um, sem aplicar
   nada ainda.
3. Identifique, por `git show <stash>:<arquivo>` (sem aplicar), qual stash
   tem o conteúdo mais completo/recente para cada arquivo afetado — podem
   ser stashes diferentes para arquivos diferentes.
4. Prefira `git checkout <stash> -- <arquivo>` (restauração arquivo-a-arquivo,
   verificável um a um) a `git stash pop`/`apply` quando o estado atual da
   árvore já tiver edições próprias que não podem ser perdidas.
5. Depois de restaurar, rode uma verificação de integridade completa por
   comparação de conteúdo (diff arquivo a arquivo contra cada snapshot
   disponível) — **nunca considere a suíte de testes passando como prova
   suficiente de recuperação integral**; testes provam ausência de regressão
   comportamental coberta por teste, não ausência de perda de conteúdo.
6. Preserve os stashes usados na recuperação até o usuário confirmar
   explicitamente que não são mais necessários.
7. Reporte o incidente ao usuário de forma transparente, incluindo causa
   raiz, o que foi perdido, e como foi recuperado — antes de prosseguir para
   qualquer outra tarefa.
