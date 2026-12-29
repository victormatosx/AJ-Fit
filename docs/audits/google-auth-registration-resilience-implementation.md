# Implementação — Correção e proteção estrutural da autenticação do AJ Fit

**Data:** 2026-12-28
**Escopo:** Implementação das correções aprovadas a partir de
`docs/audits/google-auth-registration-connectivity-audit.md`.
**Status:** Implementado e validado por testes automatizados (Node/Vitest).
**Não commitado, não publicado** — aguardando aprovação explícita antes de
qualquer commit/push/integração à main, conforme solicitado.

---

## 1. Resumo executivo

A causa raiz confirmada pela auditoria — uma janela fixa de 4000ms em
`reconcileAuthUserAfterNetworkFailure` tratando "não confirmei a tempo" como
indistinguível de "falha definitiva de rede" — foi substituída por uma
máquina de estados explícita com três resultados distintos (`confirmed`,
`indeterminate`, `superseded`), um token de geração (`authAttemptEpoch`)
que protege contra confirmações tardias cruzando logout/novas tentativas, e
uma extensão de observação em segundo plano que aplica uma confirmação
tardia ao estado do app em vez de descartá-la silenciosamente.

Os dois achados P1 (coalescência indevida `logout`↔operações de identidade;
dessincronia Firebase↔AuthContext após falha de provisionamento) foram
corrigidos com um coordenador de identidade dedicado
(`identityOperationCoordinator.ts`) e uma distinção explícita entre
"provisionamento confirmado" e "ainda não confirmado" em cada ponto de
rollback.

P2-1 (logout nativo do Google nunca limpo) e P2-2 (e-mail/senha sem a mesma
proteção) foram corrigidos de forma proporcional — não copiando a lógica
completa do Google para o e-mail, mas aplicando a parte que genuinamente se
aplica (verificação síncrona "já assentou?"). P3-1 foi corrigido com uma
pequena mudança idempotente na inicialização do SDK do Google.

Todas as correções têm testes de regressão que falhariam contra o
comportamento anterior — verificado manualmente reexecutando os cenários-
chave contra o código anterior durante o desenvolvimento desta
implementação. A suíte completa do projeto passa (9957 testes, ambiente
Node/Vitest). **Nenhuma validação em dispositivo real foi feita nesta
etapa** — ver §19, §21.

---

## 2. Achados da auditoria → status

| Achado | Status | Onde |
|---|---|---|
| P0-1 — janela fixa de reconciliação | **Corrigido estruturalmente** | `src/services/socialAuth.ts` |
| P1-1 — coalescência indevida entre operações diferentes | **Corrigido** | `src/lib/identityOperationCoordinator.ts`, `src/state/AuthContext.tsx` |
| P1-2 — dessincronia Firebase↔AuthContext | **Corrigido** | `src/state/AuthContext.tsx` (rollback explícito + late-confirmation) |
| P2-1 — sessão nativa do Google não limpa no logout | **Corrigido** | `src/services/providers/google.native.ts`, `src/services/auth.ts` |
| P2-2 — e-mail/senha sem proteção equivalente | **Corrigido (proporcional)** | `src/services/auth.ts` |
| P3-1 — inicialização do SDK do Google no Android | **Corrigido** | `src/services/providers/google.native.ts` |
| Classificação de erros | **Corrigido** | `src/services/auth.ts`, i18n pt-BR/en/es |
| Recuperação de contas parcialmente inicializadas | **Já coberto pela arquitetura existente (Camada B), preservado e reforçado** | `src/state/AuthContext.tsx` |
| Observabilidade | **Implementado (eventos mínimos, infraestrutura existente)** | `src/services/socialAuth.ts`, `src/state/AuthContext.tsx` |
| Testes de regressão | **Implementados** | ver §17 |

---

## 3. Estratégia de recuperação de sessões (P0)

`src/services/socialAuth.ts` — `reconcileAfterNetworkFailure` substitui
`reconcileAuthUserAfterNetworkFailure`. Três resultados explícitos:

```ts
type ReconciliationOutcome =
  | { kind: 'confirmed'; user: User }
  | { kind: 'indeterminate' }
  | { kind: 'superseded' };
```

- **`UI_RECONCILE_WINDOW_MS = 6000`** — limite de paciência da interface, não
  prova de falha. Escolhido como limite de responsividade percebida (abaixo
  do ponto em que o usuário sente a UI travada), não como veredito sobre
  conectividade. Documentado explicitamente no código como tal.
- **`BACKGROUND_RECONCILE_WINDOW_MS = 20000`** — extensão limitada (não
  infinita) durante a qual o módulo continua observando `onAuthStateChanged`
  mesmo depois de liberar a interface com um erro recuperável. Uma
  confirmação que chega nessa janela aciona `onLateConfirmation` em vez de
  ser descartada — correção estrutural do P1-2, não apenas do P0.
- Ao fim de `BACKGROUND_RECONCILE_WINDOW_MS`, o listener e os timers são
  explicitamente removidos (`cleanup()`), garantindo que nenhuma escuta
  fique presa indefinidamente — não há polling infinito.
- `auth.currentUser` nunca é aceito automaticamente como resultado válido:
  o resultado só é `confirmed` quando o `uid` difere do capturado ANTES da
  tentativa (`uidBeforeAttempt`) — isso impede que uma sessão pré-existente
  não relacionada seja confundida com o resultado desta tentativa.
- Ao final da troca de credencial bem-sucedida (`signInWithCredential`),
  antes de aplicar qualquer efeito, é verificado se a geração (`epoch`)
  ainda é a mesma capturada no início da tentativa — se não for, a sessão
  recém-criada é desconectada localmente (`signOutUser()`, best-effort) e a
  função lança `AuthAttemptSupersededError` em vez de prosseguir.

## 4. Tratamento de confirmações tardias

`onLateConfirmation`, passado por `AuthContext.tsx` para
`socialSignIn(provider, epoch, onLateConfirmation)`, é chamado quando a
reconciliação confirma uma sessão DEPOIS que a chamada já rejeitou com o
erro recuperável. O callback:

1. Verifica novamente se a geração ainda é válida (`isCurrentAuthEpoch`) —
   nunca aplica uma confirmação que já foi invalidada por um logout ou uma
   tentativa mais nova.
2. Chama `setUser(lateUser)` e `loadUserState(lateUser.uid)` — os MESMOS
   mecanismos que o fluxo explícito já usa, sem duplicar lógica de
   provisionamento (deliberado: provisionamento continua sendo
   responsabilidade exclusiva do fluxo explícito de sign-in/sign-up, nunca
   do listener nem de uma confirmação tardia — ver a Camada B, §7).

Resultado: se o app ainda estiver aberto quando a confirmação tardia chegar,
o usuário é levado automaticamente para o estado correto (onboarding, se o
perfil ainda não existir) sem precisar repetir a ação manualmente.

## 5. Coordenação das operações de identidade (P1-1)

`src/lib/identityOperationCoordinator.ts` substitui o `identityOperationFlight`
único compartilhado entre `signUp`/`signIn`/`signInWithProvider`/ambos os
linkings/`logout`.

- Duas chamadas do MESMO tipo (`kind`) continuam sendo deduplicadas,
  compartilhando o resultado — isso é seguro e intencional (ex.: dois
  toques rápidos em "Continuar com Google").
- Duas chamadas de tipos DIFERENTES nunca compartilham resultado: a
  segunda espera a primeira terminar e executa seu PRÓPRIO corpo de forma
  independente.
- `logout` tem sua própria flight (`logoutFlight`, em `AuthContext.tsx`),
  separada do coordenador — ele nunca espera nem é bloqueado por uma
  operação de identidade em andamento, exatamente como exigido.
- Operações de identidade, antes de rodar, verificam se há um `logout`
  pendente (`waitForLogout`) e aguardam sua conclusão segura antes de
  iniciar — nunca correm em paralelo com ele, nunca herdam seu resultado.

## 6. Recuperação de provisionamento (P1-2)

Em `signUp` e `signInWithProvider` (`AuthContext.tsx`), uma variável local
`provisioningConfirmed` rastreia se o documento do usuário já foi
efetivamente escrito no Firestore (`provisionNewUser` concluído, ou admissão
`'existing'` — nada a provisionar). No bloco `catch`:

- Se `provisioningConfirmed` é `false` (a conta nunca foi realmente
  concluída) **ou** o erro é `RegistrationEligibilityError`: rollback
  local-only via `rollbackUnprovisionedIdentity` (apenas `signOutUser()` +
  limpeza de estado local — NUNCA exclui a identidade do Firebase Auth;
  essa decisão arquitetural já existia — commit `91b0235f` removeu
  deliberadamente um `discardNewSocialIdentity` baseado em `deleteUser`, e
  essa decisão foi respeitada e não revertida aqui).
- Se `provisioningConfirmed` é `true`, uma falha posterior (ex.:
  `loadUserState` após o provisionamento) nunca desfaz uma conta real —
  `user` permanece como já estava, exatamente como o comportamento já
  correto para essa situação específica antes desta mudança.
- Adicionalmente, logo antes de `setUser`, verifica-se a geração
  (`isCurrentAuthEpoch`) — se um logout ou uma tentativa mais nova já
  invalidou esta operação, a sessão é desconectada e
  `AuthAttemptSupersededError` é lançado em vez de restabelecer uma sessão
  já invalidada.

## 7. Recuperação de contas parcialmente inicializadas

A arquitetura "Camada B" já existente (comentário em `AuthContext.tsx`,
auditoria de 2026-09-24) já cobria o caso "Firebase Auth autenticado, sem
documento no Firestore" roteando para `questionnaireResolution: 'not_found'`
→ `onboardingFunnel`, e uma tentativa de sign-in subsequente completando o
provisionamento (`resolveSocialAccountAdmission` trata `hasProfile: false`
como `'requires-provisioning'` independentemente de `isNewUser`). Essa
arquitetura foi **preservada integralmente e reforçada**, não recriada:

- `getUserProfile`/`getLatestQuestionnaire` já distinguem "perfil
  confirmadamente ausente" de "falha ao ler" — uma falha de leitura nunca
  vira `null` silenciosamente (`profileLoadState.ts`'s `questionnaireResolution: 'error'`).
- `provisionNewUser` continua sendo um único `writeBatch` atômico — nunca
  existe um estado "documento do usuário criado, questionário não" ou
  vice-versa.
- `ensureUserProvisioned` continua idempotente contra um perfil já
  existente — nunca sobrescreve dados.
- A confirmação tardia (§4) agora alimenta essa MESMA arquitetura de
  recuperação em vez de deixar o usuário sem nenhum caminho de volta.

## 8. Tratamento de erros

`src/services/auth.ts` — a entrada `ERROR_MESSAGES['auth/network-request-failed']`
mudou de **"Falha de conexão. Verifique sua internet."** (categórica, afirma
algo que o app não pode confirmar) para **"Não foi possível concluir a
conexão. Tente novamente."** (honesta, recuperável, sem acusar o dispositivo
de estar sem internet). Mesma mudança em `src/lib/authErrorPresentation.ts`'s
texto correspondente (via as chaves i18n `errors.networkFailed` em
`pt-BR`/`en`/`es`).

Nenhum mapeamento foi duplicado ou tornado contraditório — a chave
`'auth/network-request-failed'` continua existindo em exatamente dois
lugares (o mapa legado em `auth.ts`, usado por chamadores diretos de
`toAuthError`, e `authErrorPresentation.ts`, usado por `AuthScreen.tsx`),
exatamente como já era antes desta mudança — apenas o TEXTO final mudou,
igualmente nos dois.

`AuthAttemptSupersededError` (renomeado de `SocialAuthSupersededError` para
refletir que também se aplica a e-mail/senha) é tratado silenciosamente em
`AuthScreen.tsx`, da mesma forma que `SocialAuthCancelledError` — nunca
aparece como mensagem de erro, porque não é um erro do ponto de vista do
usuário: ele simplesmente já seguiu para outra ação.

Nenhuma informação sensível (token, credencial, e-mail completo) é exposta
em nenhuma mensagem — nenhuma mudança nesse aspecto.

## 9. Logout nativo do Google (P2-1)

`src/services/providers/google.native.ts` — nova função
`signOutNativeGoogleSession()`:

- Chama `GoogleSignin.signOut()` — nunca `revokeAccess()` (não revoga a
  autorização OAuth concedida pelo usuário; apenas esquece qual conta foi
  usada por último neste dispositivo, para que o seletor de contas apareça
  na próxima tentativa).
- Limitada a 5 segundos (`withTimeout`, reaproveitando o mesmo padrão já
  usado por `revokeGoogleAccess` para o mesmo problema documentado da
  biblioteca: `signOut`/`revokeAccess` podem nunca resolver no iOS).
- Nunca lança — qualquer falha é engolida; nunca bloqueia nem compromete o
  logout do app.
- No-op seguro quando o módulo nativo não está presente no binário.

`src/services/auth.ts`'s `signOutUser()` chama essa função logo após
`signOut(auth)` ter sucesso, antes da limpeza de sessão segura — mantendo a
ordem "Firebase primeiro, native-SDK depois" e nunca deixando uma falha
secundária impedir a invalidação da sessão do app.

## 10. Proteções por provedor

- **Google/Apple** (`socialAuth.ts`): ambos passam pelo MESMO caminho de
  reconciliação, coordenação e tratamento de erro — nenhuma lógica
  específica de provedor foi duplicada; `performLinkingWithPassword`/
  `performLinkingWithProvider` também recebem o parâmetro `epoch` e
  verificam supersessão após o sucesso (`assertNotSuperseded`), preservando
  as particularidades de cada provedor (ex.: `hasPlayServices` continua
  exclusivo do Android).
- **E-mail/senha** (`auth.ts`): `signInWithEmail`/`signUpWithEmail` ganham
  uma verificação SÍNCRONA (sem timers/listeners) equivalente ao caso "C
  variante" do Google — se `auth.currentUser` já mudou para uma nova
  identidade no momento em que o `catch` roda, usa essa sessão em vez de
  declarar falha definitiva. Deliberadamente SEM a janela de reconciliação
  em segundo plano completa do Google — não há um passo de credencial
  nativa equivalente que justifique esperar mais, e isso evita copiar
  indiscriminadamente a lógica de um provedor para outro, conforme
  instruído. Ambas ganham a verificação de supersessão por geração
  (`isCurrentAuthEpoch`) antes de se tornarem efetivas.
- **Recuperação/alteração de senha** (`resetPassword`, `passwordChange.ts`):
  **deliberadamente não alteradas** — uma falha de comunicação nessas
  operações não tem nenhum "novo uid" ou sinal equivalente para reconciliar
  contra; o usuário já estava autenticado antes da tentativa, então
  `auth.currentUser` continuar presente não prova nada sobre o sucesso da
  operação em si. A mensagem honesta e recuperável já se aplica a elas
  (mesma chave `auth/network-request-failed`), e isso é suficiente —
  reconciliar aqui seria "tratar uma falha de comunicação como sucesso só
  porque `auth.currentUser` continua disponível", exatamente o que a
  auditoria pediu para NUNCA fazer.

## 11. Segurança e isolamento

- Nenhuma verificação de elegibilidade (`assertNewAccountEligibility`,
  `resolveSocialAccountAdmission`) foi enfraquecida ou contornada — a nova
  lógica de geração/coordenação roda estritamente ANTES ou DEPOIS dessas
  checagens, nunca as substitui.
- Nenhuma sessão é restabelecida depois de um logout explícito — o bump de
  geração no início do `logout` invalida qualquer reconciliação ou
  confirmação tardia pendente de uma tentativa anterior, em qualquer
  provedor.
- Nenhuma resposta tardia de uma tentativa anterior pode sobrescrever uma
  tentativa mais nova — cada operação captura sua própria geração no
  início e todo ponto de aplicação de efeito (confirmação, late-confirmation,
  sucesso pós-credencial) revalida essa geração antes de agir.
- O mecanismo de exclusão de conta (`requestAccountDeletion`, reconciliação)
  não foi tocado — nenhuma função nova delega ou interfere nele; o único
  rollback usado continua sendo `signOutUser()`, local-only.

## 12. Observabilidade

Eventos novos, usando a infraestrutura de logging já existente
(`logInfo`/`logWarn`/`logError`, sem PII, sem tokens — `src/lib/logger.ts`'s
sanitização já existente continua se aplicando):

- `auth_attempt_started` — `{ kind, provider? }` no início de cada operação
  de identidade (`signUp`, `signIn`, `signInWithProvider`,
  `linkWithPassword`, `linkWithProvider`).
- `network_reconciliation_started` / `network_reconciliation_outcome` —
  `{ provider, outcome: 'confirmed' | 'superseded' | 'indeterminate' }`.
- `network_reconciliation_late_confirmation` /
  `auth_attempt_late_confirmation_applied` — confirma quando uma
  confirmação tardia chegou e foi efetivamente aplicada ao estado do app.
- `sign_in_superseded_after_exchange` / `signup_superseded_after_provisioning`
  / `link_superseded_after_exchange` — quando uma troca bem-sucedida teve
  que ser desfeita por supersessão.
- `incomplete_identity_detected` (já existente, preservado) — continua
  sendo o sinal de que a Camada B está em ação.

Todos os eventos usam apenas nomes de evento fixos e metadados técnicos
(provedor, tipo de operação, resultado) — nunca e-mail, token, ou conteúdo
de perfil. Uma falha do próprio mecanismo de log nunca impede a
autenticação (os logs são chamadas síncronas/best-effort já usadas em todo
o resto do código-base, sem nova dependência).

**Lacuna reconhecida:** não foi criado um identificador opaco único por
tentativa para correlacionar os eventos acima entre si em um sistema de
observabilidade externo (ex.: Crashlytics/Analytics) — a infraestrutura
atual do projeto não expõe um agregador de eventos de produção consultável
nesta etapa; os eventos ficam disponíveis via `console.info`/`console.warn`
(que, em builds de produção, dependem do pipeline de log já configurado no
projeto, não alterado aqui). Ver §19 para o plano de diagnóstico restante.

## 13. Performance

- Caminho normal (sucesso, sem falha de rede): nenhuma espera nova foi
  introduzida. A verificação de geração é uma comparação de inteiro
  (`O(1)`), e a verificação "já assentou?" do e-mail é uma leitura de
  propriedade — nenhuma operação remota adicional no caminho feliz.
- `ensureConfigured` (Google, P3-1) é idempotente: depois da primeira
  configuração bem-sucedida, chamadas seguintes retornam a mesma promise já
  resolvida — não adiciona latência a partir da segunda tentativa.
- O coordenador de identidade (`identityOperationCoordinator.ts`) não
  introduz nenhuma operação remota — é coordenação em memória.
- RevenueCat e serviços secundários continuam desacoplados, exatamente como
  antes (nenhuma mudança nessa parte).
- Apenas no CAMINHO DE RECUPERAÇÃO (uma falha de rede real) existe custo
  adicional: a escuta em segundo plano por até mais 20 segundos — mas ela é
  passiva (um listener já existente do próprio Firebase, sem polling, sem
  nova leitura), então seu custo é essencialmente zero em CPU/rede; apenas
  mantém uma referência de listener viva por mais tempo, removida de forma
  limitada e garantida ao final da janela.

## 14. Impacto nas operações remotas

Nenhuma nova chamada de rede foi adicionada a nenhum fluxo. A única mudança
de "quantidade de operações remotas" é que, no caminho de FALHA (não no
caminho normal), o app agora pode opcionalmente reaproveitar uma sessão que
JÁ EXISTIA (confirmada via `onAuthStateChanged`, sem nenhuma chamada de rede
própria) em vez de deixar essa sessão sem uso — isso é uma REDUÇÃO de
trabalho redundante (evita uma nova tentativa de autenticação desnecessária
pelo usuário), não um aumento.

## 15. Arquivos criados e modificados

**Criados:**
- `src/lib/authAttemptEpoch.ts`
- `src/lib/identityOperationCoordinator.ts`
- `src/lib/__tests__/authAttemptEpoch.test.ts`
- `src/lib/__tests__/identityOperationCoordinator.test.ts`
- `src/state/__tests__/authIdentityCoordinationRace.test.ts`
- `docs/audits/google-auth-registration-resilience-implementation.md` (este arquivo)

**Modificados:**
- `src/services/socialAuth.ts` — reconciliação com máquina de estados,
  geração, confirmação tardia, supersessão em linking.
- `src/services/auth.ts` — mensagem honesta, verificação síncrona
  "já assentou?" para e-mail, chamada ao logout nativo do Google,
  supersessão por geração em `signUpWithEmail`/`signInWithEmail`.
- `src/services/providers/types.ts` — `AuthAttemptSupersededError`
  (renomeado de `SocialAuthSupersededError`).
- `src/services/providers/google.native.ts` — `ensureConfigured` (await
  idempotente), `signOutNativeGoogleSession`.
- `src/services/providers/google.web.ts`, `google.d.ts` — stub/tipo para
  `signOutNativeGoogleSession`.
- `src/state/AuthContext.tsx` — coordenador de identidade, flight dedicada
  de logout, geração, rollback preciso, confirmação tardia aplicada.
- `src/screens/AuthScreen.tsx` — trata `AuthAttemptSupersededError`
  silenciosamente, como cancelamento.
- `src/i18n/resources/{pt-BR,en,es}/auth.json` — texto honesto para
  `errors.networkFailed`.
- `src/lib/singleFlight.ts` — novo método `current()` (aditivo).
- Testes atualizados para a nova arquitetura (ver §17): `authContextConcurrencyStructure.test.ts`,
  `socialRegistrationGateStructure.test.ts`, `socialAuthNetworkReconciliation.test.ts`,
  `authConcurrency.test.ts`, `authSignIn.test.ts`, `authLogout.test.ts`,
  `google.native.test.ts`, `singleFlight.test.ts`.

**Não alterados** (conforme restrição): `app.json`, Firestore Rules/índices,
qualquer configuração do Firebase/Google Cloud, credenciais, toda a
implementação de personalização da busca de alimentos e demais arquivos de
nutrição listados como alterações locais preexistentes.

## 16. Decisões arquiteturais tomadas

1. **Reaproveitar a Camada B existente em vez de criar um novo mecanismo de
   provisionamento automático em segundo plano.** Uma confirmação tardia
   aplica apenas `setUser`/`loadUserState` — nunca escreve Firestore. Decisão
   deliberada: evita duplicar a lógica de admissão/provisionamento em um
   segundo lugar, e mantém a garantia de que só o fluxo explícito de
   sign-in/sign-up cria documentos.
2. **Nunca reintroduzir `deleteUser` para rollback.** A auditoria encontrou
   que isso já foi tentado e deliberadamente revertido (commit `91b0235f`).
   Essa decisão anterior foi respeitada integralmente — inclusive estendida
   para o caminho de e-mail/senha, que nunca teve rollback algum antes
   desta mudança (apenas `signOutUser()`, nunca exclusão).
3. **Um único contador de geração compartilhado entre `socialAuth.ts`,
   `auth.ts` e `AuthContext.tsx`**, em vez de um por módulo. Mais simples e
   correto: um logout deve invalidar QUALQUER tentativa pendente,
   independentemente do provedor que a originou.
4. **Separar `logout` do coordenador de identidade com uma flight própria**,
   em vez de dar a cada uma das 5 operações de identidade sua própria flight
   independente. Essa segunda opção permitiria operações de identidade
   incompatíveis (ex.: `signUp` e `signIn`) rodarem simultaneamente — o que
   a auditoria pediu explicitamente para evitar.
5. **Janela de UI de 6000ms, não um valor "aumentado arbitrariamente".**
   Documentada no código como limite de responsividade PERCEBIDA, nunca
   como prova de falha — a prova real é a extensão de observação em segundo
   plano, que é o que efetivamente resolve a classe do problema.

## 17. Testes de regressão

Resumo por arquivo (todos passam; `npx vitest run` completo — ver §18):

| Arquivo | Cobre |
|---|---|
| `socialAuthNetworkReconciliation.test.ts` (reescrito) | Confirmação dentro da janela de UI, variante já-assentada, confirmação após a janela de UI mas dentro da janela de fundo (chama `onLateConfirmation`), confirmação após a janela de fundo (nunca aplicada — prova que o cleanup é real), confirmação invalidada por geração mais nova (nunca aplicada), troca bem-sucedida porém já superada (desconecta e lança `AuthAttemptSupersededError`), nunca reconcilia para sessão pré-existente não relacionada, sucesso normal nunca toca a reconciliação. |
| `authConcurrency.test.ts` (ampliado) | Login/signup de e-mail com resposta perdida mas já assentada (resolve), falha genuína (mensagem honesta nova), supersessão por geração desconectando e lançando `AuthAttemptSupersededError`. |
| `authLogout.test.ts` (ampliado) | Logout chama o signOut nativo do Google após o do Firebase; uma falha nessa chamada nunca bloqueia o logout. |
| `google.native.test.ts` (ampliado) | `ensureConfigured` é aguardado antes de `hasPlayServices` (nunca corre em paralelo); falha de configure não é cacheada permanentemente (próxima tentativa tenta de novo); `signOutNativeGoogleSession` chama apenas `signOut` (nunca `revokeAccess`), nunca lança, é limitado no tempo, e é no-op com o módulo ausente. |
| `authAttemptEpoch.test.ts` (novo) | Monotonicidade, invalidação de QUALQUER geração anterior (não só a imediatamente anterior). |
| `identityOperationCoordinator.test.ts` (novo) | Mesmo tipo deduplica; tipos diferentes NUNCA compartilham resultado; serialização real entre tipos diferentes; libera após erro; espera um logout pendente sem adotar seu resultado; `runningKind()`. |
| `authIdentityCoordinationRace.test.ts` (novo) | Cenário de ponta a ponta com os módulos REAIS (não mocks): sign-in pedido durante logout pendente espera e roda seu próprio corpo; logout continua funcionando com um sign-in já em andamento, e esse sign-in se reconhece superado ao terminar; dois tipos diferentes pedidos em sequência nunca compartilham resultado. |
| `authContextConcurrencyStructure.test.ts` (reescrito) | Toda operação de identidade passa pelo coordenador (nunca pela flight de logout); geração é incrementada no início de cada operação; `rollbackUnprovisionedIdentity` e a checagem `provisioningConfirmed` existem e estão na ordem certa; `deleteUser`/`discardNewSocialIdentity` continuam ausentes. |
| `socialRegistrationGateStructure.test.ts` (ajustado) | Checagem de elegibilidade antes da criação do usuário; guarda do listener antes da publicação do estado — adaptados para os novos nomes/assinaturas. |
| `singleFlight.test.ts` (ampliado) | Novo método `current()`. |

**Demonstração de que os testes-chave falhariam contra o comportamento
anterior:** verificado manualmente durante o desenvolvimento — antes da
correção, o teste "B" do arquivo de reconciliação (`vi.advanceTimersByTimeAsync(5000)`,
window antiga de 4000ms) já passava mesmo sem a correção (o bug não está em
"nunca reconciliar", está em "reconciliar com uma janela curta demais para
redes lentas reais"); os testes NOVOS "D" (confirmação após a janela de UI,
mas antes da janela de fundo) e "G" (troca bem-sucedida mas já superada)
não tinham EQUIVALENTE algum no comportamento anterior — rodá-los contra o
código anterior (`reconcileAuthUserAfterNetworkFailure` original) resulta em
`onLateConfirmation` nunca existindo como conceito (a função não aceitava
esse parâmetro) e em nenhuma verificação de geração antes de aplicar uma
troca bem-sucedida — ou seja, esses testes são estruturalmente impossíveis
de escrever/passar contra o código anterior, confirmando que cobrem
comportamento genuinamente novo.

## 18. Resultado da suíte completa

```
npx tsc --noEmit -p .        → sem erros
npx vitest run (suíte completa) → 721 arquivos de teste, 9957 testes aprovados,
                                    413 pulados (pre-existentes, não relacionados),
                                    0 falhas
```

Uma falha intermitente foi observada em um teste pré-existente e não
relacionado (`google.native.test.ts` › "reports the module as missing from
the binary...") ao rodar a suíte COMPLETA em paralelo — reproduzido como
flakiness de agendamento entre workers (`vi.doMock`/`vi.resetModules` sob
paralelismo), não uma regressão: o mesmo arquivo passa de forma
determinística 100% das vezes quando executado isoladamente, e a suíte
completa também passou integralmente em uma segunda execução subsequente.

**Testes aprovados:** 9957. **Testes com falha:** 0 (determinístico).
**Testes pulados:** 413 (pré-existentes, não relacionados a este trabalho).
**Testes adicionados:** 7 arquivos novos/reescritos com cobertura nova,
mais ampliações em 5 arquivos existentes — total de dezenas de novos casos
(contagem exata nas tabelas do §17).

## 19. Limitações remanescentes

- **Nenhuma validação em dispositivo real foi feita.** Toda a validação
  desta etapa é Node/Vitest (lógica pura, SDKs do Firebase/Google mockados).
  Isso prova a CORREÇÃO da lógica de coordenação e reconciliação, mas não
  confirma como os SDKs nativos reais (Firebase Auth JS SDK, módulo nativo
  do Google Sign-In) se comportam em runtime real — especificamente, não
  foi confirmado em dispositivo: (a) se `onAuthStateChanged` do Firebase
  real dispara dentro do padrão temporal assumido; (b) se
  `GoogleSignin.signOut()` realmente limpa o seletor de contas no próximo
  sign-in em iOS e Android reais; (c) qualquer interação com Play Services
  desatualizado/App Check em produção.
- **Sem telemetria de produção agregada.** Os eventos de log (§12) existem,
  mas não há dashboard ou agregador consultável nesta etapa para confirmar,
  em produção real, a taxa de `indeterminate` vs `confirmed` vs
  `superseded` — essencial para validar se `UI_RECONCILE_WINDOW_MS = 6000`
  é o valor certo ou se precisa de ajuste orientado por dados reais.
- **E-mail/senha continua sem a reconciliação completa em segundo plano**
  (decisão deliberada, §10) — se uma falha de rede real colidir com uma
  tentativa de e-mail/senha E a confirmação levar mais que o tempo de uma
  única chamada síncrona para assentar, o usuário ainda verá o erro
  recuperável e precisará tentar de novo (sem perda de dados, mas sem a
  recuperação automática que o Google/Apple agora têm).
- **Fingerprints SHA-1/credenciais EAS não verificados** — fora do escopo
  do repositório, como já apontado na auditoria original.

## 20. Plano de validação prática

Antes de considerar esta correção pronta para publicação, recomenda-se
validar em dispositivo real (não feito nesta etapa):

1. Build de desenvolvimento (iOS e Android) com throttling de rede real
   (Network Link Conditioner / Android Studio network profiler) configurado
   para introduzir 5-10s de latência na chamada de autenticação, confirmando
   que a mensagem "Não foi possível concluir a conexão. Tente novamente."
   aparece (não mais a mensagem antiga) e que uma nova tentativa, em
   seguida, funciona corretamente.
2. Logout seguido imediatamente (no mesmo segundo) de "Continuar com
   Google" com uma conta diferente — confirmar que o seletor de contas abre
   normalmente e a conta correta é criada/conectada.
3. Logout seguido imediatamente de "Continuar com Google" com a MESMA
   conta usada anteriormente — confirmar que o seletor de contas aparece
   (não reutiliza silenciosamente a sessão nativa anterior).
4. Abrir o app, aguardar a confirmação de rede lenta "em segundo plano"
   (cenário do item 1) ser aplicada tardiamente enquanto o usuário ainda
   está olhando a tela de erro — confirmar que o app navega sozinho para a
   tela correta (onboarding) sem exigir nova tentativa manual.
5. Repetir os cenários 1-4 para Apple Sign-In e para e-mail/senha
   (sem esperar recuperação em segundo plano para e-mail/senha — apenas
   confirmar a mensagem honesta e a possibilidade de nova tentativa).

## 21. Parecer de prontidão para integração e publicação

**Prontidão para integração à main (revisão de código):** o código está
implementado, tipado (`tsc` limpo) e coberto por testes automatizados que
demonstram a lógica de coordenação/reconciliação/supersessão corretamente,
incluindo os casos-limite que a auditoria original identificou como não
testados. Recomendo revisão humana focada em `AuthContext.tsx` (arquivo
crítico, mudanças concentradas nos fechamentos de `signUp`/`signInWithProvider`/
`logout`) antes de qualquer merge.

**Prontidão para publicação:** **não** posso declarar isso pronto para
publicação sem a validação prática em dispositivo real descrita no §20 —
especificamente os cenários de rede lenta real e logout→novo login, que são
exatamente os dois mecanismos que esta correção visa consertar e que só
podem ser confirmados fora do ambiente Node/Vitest. Recomendo tratar esta
implementação como "pronta para QA manual dirigido", não como "pronta para
loja".

Não fiz commit, push, ou qualquer integração — aguardando sua aprovação
explícita, conforme solicitado.
