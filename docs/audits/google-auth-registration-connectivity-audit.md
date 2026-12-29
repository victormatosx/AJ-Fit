# Auditoria — Falha intermitente de "sem conexão" na criação de conta via Google

**Data:** 2026-12-28
**Modo:** Auditoria e investigação (somente leitura). Nenhum código foi alterado.
**Escopo:** Criação de conta e login via Google Sign-In, bootstrap de conta, e toda a cadeia de tratamento de erro associada.

---

## 1. Resumo executivo

O app mostra "Falha de conexão. Verifique sua internet." durante a criação de conta pelo Google **mesmo com internet real**, porque essa mensagem não é produzida por nenhuma verificação de conectividade — o app não tem nenhuma (não existe `NetInfo` nem equivalente em todo o repositório). Ela é a tradução literal, incondicional, do código de erro `auth/network-request-failed` que o Firebase Auth anexa à rejeição de `signInWithCredential` por qualquer motivo de falha na troca HTTP com os servidores do Google/Firebase — não apenas ausência real de internet, mas também perda de pacote, latência, flutuação entre Wi-Fi/dados móveis, ou (mais importante) os próprios servidores do Firebase tendo completado a autenticação enquanto a resposta HTTP que confirmaria isso ao app se perde no caminho.

Já existe, desde 24/09/2026 (commit `af135d40`), um mecanismo de reconciliação (`reconcileAuthUserAfterNetworkFailure` em `src/services/socialAuth.ts:122-136`) que tenta recuperar exatamente esse cenário: espera até 4000 ms (`NETWORK_FAILURE_RECONCILE_WINDOW_MS`, `socialAuth.ts:110`) por `auth.currentUser`/`onAuthStateChanged` antes de desistir. **Esse mecanismo é real e tecnicamente correto, mas sua janela fixa de 4 segundos é a causa raiz confirmada da intermitência**: em qualquer conexão real, porém lenta ou momentaneamente instável (handoff Wi-Fi↔celular, 3G fraco, timeout de DNS), o Firebase pode levar mais de 4s para assentar sua própria máquina de autenticação — quando isso acontece, o app desiste e mostra a mensagem de "sem internet" mesmo que a conta tenha sido (ou venha a ser) criada com sucesso no Firebase.

Esse fix anterior nunca foi documentado — os comentários do próprio código citam uma "2026-09-24 orphaned-Google-account audit" que **não existe em `docs/`**, e o commit que a introduziu tem a mensagem `"fix: improve v1.27 musculoskeletal limitation handling"`, completamente desconectada do que o commit realmente faz. Isso viola a própria regra do projeto (`docs/00_orientacao_agentes.md §10`) e explica por que o problema "sumiu e voltou": ele nunca foi corrigido por completo, apenas teve sua janela de ocorrência estreitada, e ninguém registrou isso em lugar nenhum pesquisável.

Além da causa raiz confirmada, a investigação encontrou dois problemas estruturais adicionais, ambos sem teste de regressão:

- **P1 — Coalescência indevida entre `logout()` e `signInWithProvider()`.** Todas as operações mutantes de identidade (`signUp`, `signIn`, `signInWithProvider`, ambos os linkings, `logout`) compartilham uma única instância de `createSingleFlight` em `AuthContext.tsx`. Se o usuário tocar "Continuar com Google" enquanto um `logout()` anterior ainda está em andamento, a nova operação **nunca é executada** — o chamador recebe silenciosamente o resultado do `logout()` (sucesso, `undefined`, sem erro, sem UI nativa do Google jamais abrindo).
- **P1 — Janela de dessincronia pós-credencial.** Se o Firebase já autenticou de verdade (o listener `onAuthStateChanged` disparou e saiu cedo por `identityOperationFlight.isRunning()`), mas o provisionamento subsequente (`provisionNewUser`, etc.) falha com um erro que não é `RegistrationEligibilityError`, `AuthContext` nunca chama `setUser`/`loadUserState` para essa identidade — o Firebase tem uma sessão viva, mas o app continua mostrando a tela de login/erro, sem nenhum mecanismo que corrija isso sozinho.

Nenhum destes três problemas tem cobertura de teste de regressão hoje. A suíte de testes de auth é extensa e tecnicamente sofisticada (cobre corretamente supersessão de geração, condições de corrida simultâneas na MESMA operação, e os cenários B/C da reconciliação de rede), mas nunca testa: (a) o texto da mensagem renderizada para `auth/network-request-failed`, (b) reconciliação chegando logo *depois* da janela de 4s, (c) logout seguido imediatamente de login/signup, ou (d) um erro não-relacionado sendo classificado incorretamente como erro de rede.

**Não é um bloqueador de publicação por regressão nova** — o comportamento é antigo e parcialmente mitigado — mas **é uma falha ativa, de alto impacto comercial, cuja causa raiz tem agora um mecanismo de correção claro e de baixo risco** (ver §18).

---

## 2. Causa raiz confirmada

**Confirmada por leitura direta de código** (não especulação): a mensagem "Falha de conexão. Verifique sua internet." é produzida exclusivamente por:

```
src/services/auth.ts:70
'auth/network-request-failed': 'Falha de conexão. Verifique sua internet.',
```

chamada via `toAuthError()` (`src/services/auth.ts:110-120`), disparada quando `signInWithCredential(auth, result.credential)` (`src/services/socialAuth.ts:165`) rejeita com esse código **e** a janela de reconciliação de 4000ms (`socialAuth.ts:110,122-136`) não resolve a tempo (`socialAuth.ts:188-209`).

Não existe, em lugar nenhum do app, uma verificação real de conectividade (`NetInfo` ou equivalente) que gere essa mensagem — ela é inteiramente dependente do código de erro que o próprio SDK do Firebase decide anexar, e esse código é conhecidamente impreciso (ver §7).

---

## 3. Evidências concretas

### 3.1 — A única origem da string

- `src/services/auth.ts:70` — `ERROR_MESSAGES['auth/network-request-failed']`.
- `src/lib/authErrorPresentation.ts:24` — `AUTH_ERROR_KEY_BY_CODE['auth/network-request-failed'] = 'errors.networkFailed'` (cópia paralela, consumida por `AuthScreen.tsx`, que é o caminho realmente renderizado na tela).
- `src/i18n/resources/pt-BR/auth.json:133`, `en/auth.json:133`, `es/auth.json:133` — strings traduzidas.
- `src/lib/passwordChange.ts:83-84` — mesma mensagem, fluxo diferente (troca de senha), mesmo risco de falso positivo.

### 3.2 — Ausência total de verificação de conectividade

```
grep -rliE "NetInfo|isInternetReachable|isConnected|netInfo" src/
```
Não retorna nenhum uso real — o único hit (`workoutEvolutionResilience.test.ts`) usa `isConnected` como nome de variável local não relacionado, e na verdade **afirma que o hook sob teste não usa `NetInfo`**. `package.json` não tem a dependência. Não existe `useConnectivity`/`useNetworkStatus` em `src/hooks`. **Confirmado por três investigadores independentes.**

### 3.3 — O mecanismo de reconciliação existente e seu ponto de falha

```ts
// src/services/socialAuth.ts:110
const NETWORK_FAILURE_RECONCILE_WINDOW_MS = 4000;

// src/services/socialAuth.ts:122-136
function reconcileAuthUserAfterNetworkFailure(): Promise<User | null> {
  if (auth.currentUser) return Promise.resolve(auth.currentUser);
  return new Promise<User | null>((resolve) => {
    let settled = false;
    const finish = (value: User | null) => { /* ... */ };
    const timer = setTimeout(() => finish(auth.currentUser), NETWORK_FAILURE_RECONCILE_WINDOW_MS);
    const unsubscribe = onAuthStateChanged(auth, (nextUser) => finish(nextUser));
  });
}

// src/services/socialAuth.ts:188-209
if (errorCode(err) === 'auth/network-request-failed') {
  const reconciled = await reconcileAuthUserAfterNetworkFailure();
  if (reconciled && reconciled.uid !== uidBeforeAttempt) {
    // ... recupera a sessão como sucesso
    return { user: reconciled, isNewUser: false };
  }
}
logAuthError(`${provider}:firebase-sign-in`, err);
throw toAuthError(err);   // <- cai aqui se os 4000ms esgotarem
```

O próprio comentário do código (`socialAuth.ts:97-109,112-121`) documenta que isso existe porque "a troca de identidade pode ter sucesso no servidor... enquanto a resposta HTTP que carregaria esse resultado de volta a esta chamada exata é o que se perde". Isso é uma admissão explícita, no próprio código, de que `auth/network-request-failed` não é um sinal confiável de "sem internet".

### 3.4 — O fix anterior, indocumentado

- Commit `af135d40`, mensagem: `"fix: improve v1.27 musculoskeletal limitation handling"` — **completamente desconectada** do conteúdo real (introduz toda a lógica de `NETWORK_FAILURE_RECONCILE_WINDOW_MS`/`reconcileAuthUserAfterNetworkFailure`, 572 linhas em 7 arquivos, incluindo os testes `socialAuthNetworkReconciliation.test.ts`/`authProvisioningRace.test.ts`).
- Os comentários citam uma "docs: 2026-09-24 orphaned-Google-account audit" — busca exaustiva em `docs/` (`grep -rli "orphaned" docs/ src/`) não encontra nenhum documento desse tipo. `docs/08_log_de_evolucao.md` não tem nenhuma entrada em 2026-09-24 nem menciona "network-request-failed"/"falha de rede".
- Isso viola diretamente `docs/00_orientacao_agentes.md §10`: *"Nenhuma decisão importante pode existir apenas no chat. Toda decisão aprovada deve ser registrada nos arquivos oficiais do projeto."*

### 3.5 — Dessincronia pós-credencial (P1, confirmada por código)

```ts
// src/state/AuthContext.tsx:442-445
if (identityOperationFlight.isRunning()) {
  setInitializing(false);
  return;   // listener NÃO chama setUser/loadUserState aqui — é responsabilidade da operação dona
}
```
```ts
// src/state/AuthContext.tsx:674-682 (dentro de signInWithProvider)
setUser(authedUser);                 // só acontece se TODO o bloco de provisionamento acima teve sucesso
await loadUserState(authedUser.uid);
} catch (err) {
  if (err instanceof RegistrationEligibilityError) {
    await rollbackIncompleteSocialIdentity();   // só desfaz para ESTE erro específico
  }
  logAuthError(`${provider}:firestore-profile`, err);
  throw err instanceof RegistrationEligibilityError ? err : toAuthError(err);
}
```
Se `signInWithCredential` tiver sucesso (o listener `onAuthStateChanged` já disparou e saiu cedo na linha 442-445, confiando que `signInWithProvider` vai chamar `setUser`/`loadUserState` depois) mas qualquer etapa do provisionamento falhar com um erro que não é `RegistrationEligibilityError` (ex.: falha transitória de escrita no Firestore), **nem `rollbackIncompleteSocialIdentity` nem `setUser`/`loadUserState` são chamados**. Resultado: o Firebase tem uma sessão viva para essa identidade, mas o `AuthContext` nunca é atualizado — e como `onAuthStateChanged` só dispara em transições reais de estado, nada corrige isso automaticamente. Na prática, provavelmente seria classificado pelo usuário como "deu erro, tentei de novo" — mas é uma inconsistência estrutural real que pode produzir sintomas confusos adicionais no mesmo fluxo onde o usuário já relata "sem internet".

### 3.6 — Coalescência indevida logout → signInWithProvider (P1, confirmada por código)

```ts
// src/lib/singleFlight.ts:17-29
run(operation) {
  if (inFlight) return inFlight;   // <- NUNCA inspeciona QUAL operação está pendente
  let tracked = Promise.resolve().then(operation).finally(() => { /* ... */ });
  inFlight = tracked;
  return tracked;
},
```
```ts
// src/state/AuthContext.tsx — UMA ÚNICA instância compartilhada entre:
// 486  signUp: ... => identityOperationFlight.run(...)
// 582  signIn: ... => identityOperationFlight.run(...)
// 594-595  signInWithProvider: ... => identityOperationFlight.run(...)
// 685  completeLinkingWithPassword: ... => identityOperationFlight.run(...)
// 701  completeLinkingWithProvider: ... => identityOperationFlight.run(...)
// 717  logout: () => identityOperationFlight.run(async () => { ... })
```
Se o usuário sair (`logout()`, que faz várias operações assíncronas: `cleanupRestSessionArtifacts`, `signOutUser`, limpeza de caches) e, antes dessa promise assentar, navegar para a tela de login e tocar "Continuar com Google", a chamada a `signInWithProvider` **nunca executa seu próprio corpo** — ela recebe de volta a MESMA promise do `logout()` em andamento, que resolve para `undefined` sem erro. O usuário não vê nem a UI nativa do Google, nem uma mensagem de erro — apenas nada acontece, ou a tela se comporta como se o toque não tivesse efeito algum. Isso é architecturalmente diferente do bug de "sem internet" (não produz essa string especificamente), mas é a classe de problema correspondente (condição de corrida na mesma infraestrutura de single-flight) e pode plausivelmente contribuir para "o problema parece ir e voltar" em relatos de usuários que tentaram de novo rapidamente após sair de uma conta anterior.

---

## 4. Fluxo completo de autenticação (Google, criação de conta)

| # | Etapa | Arquivo/função | Pode mostrar "sem internet"? |
|---|---|---|---|
| 1 | Toque no botão | `src/screens/AuthScreen.tsx` `handleSocial` | Não |
| 2 | `operationLock` local da tela evita duplo-toque na MESMA tela | `AuthScreen.tsx` (`operationLock` ref) | Não — mas não cobre cross-tela (logout em outra tela) |
| 3 | `useAuth().signInWithProvider('google', ...)` chamado | `AuthContext.tsx:594-595` | — |
| 4 | Entra no `identityOperationFlight` compartilhado | `AuthContext.tsx:189-197` | Pode nunca rodar (ver §3.6) |
| 5 | Aquisição da credencial nativa do Google | `src/services/providers/google.native.ts:88-129` (`GoogleSignin.signIn()`) | Não — erros aqui não têm mapeamento de rede, caem no genérico |
| 6 | Troca da credencial por sessão Firebase | `socialAuth.ts:165` `signInWithCredential` | **Sim — ponto de origem do `auth/network-request-failed`** |
| 7 | Em caso de falha de rede: reconciliação | `socialAuth.ts:188-209`, janela de 4000ms | **Sim — se a janela esgotar** |
| 8 | Classificação novo-usuário / existente | `AuthContext.tsx:610-618` `resolveSocialAccountAdmission` | Não |
| 9 | Provisionamento do documento do usuário | `src/services/userProfile.ts` `provisionNewUser` (batch atômico) | Não — erros aqui têm mensagens próprias (`permission-denied`, `unavailable`) |
| 10 | Geração de plano/agenda (não bloqueante) | `AuthContext.tsx:634-672` | Não — falhas aqui são `logWarn`, nunca lançadas |
| 11 | `setUser` + `loadUserState` | `AuthContext.tsx:674-675` | Não — mas pode nunca rodar (ver §3.5) |
| 12 | RevenueCat sync (desacoplado) | `src/state/SubscriptionContext.tsx` (`useEffect` próprio, keyed em `uid`) | Não — confirmado desacoplado, nunca lançado para o chamador |
| 13 | Navegação para onboarding/Home | gate central (`resolvePremiumGate`) | Não |

---

## 5. Diferenças entre login e criação de conta

A criação de conta (etapa 9 acima, `admission === 'requires-provisioning'`) é a ÚNICA diferença estrutural de peso: login de usuário existente pula direto para `setUser`/`loadUserState`. Isso significa que o caminho de criação de conta tem mais superfície pós-credencial (escrita em Firestore, geração de plano) onde uma falha pode produzir a dessincronia do §3.5 — mas a origem do "sem internet" em si (etapa 6-7) é **idêntica** para login e criação, e também idêntica para Apple (mesmo código, `socialAuth.ts` é agnóstico de provedor — `acquireCredential['apple']` segue o mesmo caminho de `signInWithCredential`/reconciliação). Login/senha (`src/services/auth.ts`) tem a mesma entrada `ERROR_MESSAGES['auth/network-request-failed']`, mas sem a camada de reconciliação de 4s (essa lógica existe apenas em `socialAuth.ts`) — ou seja, **e-mail/senha é estruturalmente MAIS vulnerável** a esse falso positivo do que Google/Apple, por não ter nenhuma mitigação.

---

## 6. Auditoria de conectividade

Nenhum mecanismo de conectividade existe no app (confirmado em §3.2). Não há, portanto, estado "ainda não resolvido" sendo mal interpretado como offline — porque não há verificação alguma. O problema é estritamente de classificação de erro do SDK do Firebase, não de uma lógica de conectividade do app bloqueando prematuramente algo.

---

## 7. Auditoria do Google Sign-In

- Configuração nativa (`app.json:51-56`, `extra.googleWebClientId`/`googleIosClientId`) consistente com `GoogleService-Info.plist`/`google-services.json` — não é um ponto de falha identificado.
- `GoogleSignin.configure()` é lazy — só roda no primeiro toque (`src/services/providers/google.native.ts:62-76`), nunca no boot do app. A própria biblioteca garante que `signIn()` espera `configPromise` internamente antes de prosseguir — não é uma corrida real na via principal. Uma exceção de baixo risco: `hasPlayServices()` (Android) não espera esse `configPromise` — teoricamente concorrente com a configuração na primeiríssima tentativa de um app recém-instalado, mas não depende do client ID OAuth para funcionar, então o risco prático é baixo.
- `GoogleSignin.signOut()` **nunca é chamado** em `signOutUser()` (`src/services/auth.ts:197-247`) — o SDK nativo do Google mantém sua própria sessão/conta em cache, independente do Firebase. Isso não produz diretamente a string "sem internet", mas é uma lacuna real que pode causar outros sintomas intermitentes logo após logout→nova conta (ex.: reuso silencioso de conta anterior, ou conflito de estado nativo). Recomendado como correção de higiene, não como causa raiz confirmada deste ticket específico.
- Código de erro nativo `'10'` (Android `DEVELOPER_ERROR`, tipicamente SHA-1/client ID incompatível) tem sua PRÓPRIA mensagem (`auth.ts:43-44`, "Não foi possível entrar com o Google agora") — não colide com a mensagem de "sem internet". Não foi possível verificar os fingerprints SHA-1 registrados no Google Cloud Console contra as credenciais de assinatura do EAS (fora do escopo do repositório) — risco residual não confirmado nem descartado.

---

## 8. Auditoria do Firebase Auth

Confirmada a conversão de credencial Google→Firebase via `signInWithCredential` (`socialAuth.ts:165`). `isNewUser` vem de `getAdditionalUserInfo` quando a troca é bem-sucedida; no caminho de reconciliação (quando a troca original falhou mas a sessão é recuperada), `isNewUser` é forçado para `false` por segurança (`socialAuth.ts:196-205`), delegando a real classificação novo/existente para a checagem explícita de `getUserProfile` em `AuthContext.tsx:610-618`. Isso está correto e documentado no próprio código — **não** é uma fonte adicional de erro.

Confirmado: erros do Firestore durante o provisionamento (etapa 9) têm mensagens PRÓPRIAS e verdadeiras (`permission-denied`, `unavailable` — `auth.ts:86-88`) — **não** são re-rotulados como `auth/network-request-failed`. A hipótese de que uma falha pós-autenticação é mascarada como "sem internet" foi investigada e **descartada** para o caminho Firestore. A única forma confirmada de a mensagem de "sem internet" aparecer é o próprio `signInWithCredential` falhando com esse código exato.

---

## 9. Auditoria do bootstrap

`provisionNewUser`/`writeInitialUserDocuments` (`src/services/userProfile.ts:267-331`) usa um único `writeBatch` atômico — não há estado "parcialmente provisionado" possível no Firestore (tudo ou nada). RevenueCat (`SubscriptionContext.tsx`) é genuinamente desacoplado — roda em `useEffect` próprio, nunca é aguardado pela cadeia de `signInWithProvider`, e suas falhas nunca são lançadas de volta ao chamador (confirmado por leitura de código, não apenas inferência). **Hipótese de serviço secundário bloqueando a criação de conta: descartada.**

---

## 10. Condições de corrida identificadas

| # | Condição | Status | Severidade |
|---|---|---|---|
| 1 | `auth/network-request-failed` + janela de reconciliação de 4000ms insuficiente em conexão real mas lenta | **Confirmada como causa raiz mais provável** | P0 |
| 2 | `logout()` em andamento coalescendo com `signInWithProvider()` subsequente (mesmo `identityOperationFlight`) | Confirmada por código, não reproduzida em dispositivo | P1 |
| 3 | Dessincronia: Firebase autenticado mas `AuthContext.user` nunca atualizado após falha de provisionamento não-`RegistrationEligibilityError` | Confirmada por código, não reproduzida em dispositivo | P1 |
| 4 | `hasPlayServices()` (Android) não aguarda `configPromise` de `GoogleSignin.configure()` | Confirmada por código, risco prático baixo | P3 |
| 5 | `GoogleSignin.signOut()` nunca chamado no logout — sessão nativa do Google sobrevive ao logout do Firebase | Confirmada por código | P2 |

---

## 11. Histórico de recorrência

- **Única correção anterior encontrada**: commit `af135d40` (2026-09-24), mensagem enganosa (`"fix: improve v1.27 musculoskeletal limitation handling"`), introduziu a reconciliação de 4s. Essa correção foi genuína e tecnicamente cuidadosa (não é um band-aid de string ou catch genérico) — mas **estruturalmente incompleta**: ela reduz a janela de falso positivo de "sempre" para "sempre que a latência real exceder 4s", sem eliminar a classe de problema.
- Nenhuma outra correção relacionada a rede/conectividade foi encontrada no histórico de `socialAuth.ts`, `auth.ts`, `AuthContext.tsx`, ou `registrationEligibility.ts`.
- `docs/08_log_de_evolucao.md` não tem nenhum registro deste incidente — a correção de 24/09 nunca foi documentada apesar dos comentários do código citarem uma auditoria formal.
- **Por que "sumiu e voltou"**: não sumiu — a correção de 2026-09-24 apenas estreitou a janela de ocorrência. Qualquer sessão de uso com latência real >4s entre o usuário e os servidores do Firebase (rede móvel fraca, Wi-Fi público, handoff de rede) continua produzindo exatamente o mesmo sintoma. Não há evidência de regressão de código — é um limite de design nunca resolvido por completo.

---

## 12. Achados classificados por gravidade

### P0 — Crítico

**P0-1 — Janela fixa de reconciliação (4000ms) insuficiente para conexões reais porém lentas, causando falso "sem internet" durante criação de conta Google/Apple.**
- Evidência: `src/services/socialAuth.ts:110,122-136,188-209`.
- Cenário de reprodução: Google sign-in em rede real com latência/instabilidade >4s entre a chamada e o assentamento do estado do Firebase (ex.: throttling de rede em dispositivo real, handoff Wi-Fi→celular durante o fluxo).
- Impacto em novos usuários: **crítico** — abandono de cadastro vindo de campanhas pagas, exatamente o cenário descrito pelo usuário.
- Impacto em usuários existentes: alto, mas levemente mitigado (login não cria conta nova, usuário pode tentar de novo sem perder progresso de onboarding).
- Plataformas: iOS e Android, Google e Apple (mesmo código).
- Risco da solução: baixo, se implementada como instrumentação + ajuste de estratégia (não apenas "aumentar o número") — ver §18.
- Bloqueio de publicação: **Sim, é um defeito ativo de alto impacto comercial** — não é um bloqueador técnico de build, mas deveria ser tratado com prioridade de release.

### P1 — Alto

**P1-1 — Coalescência indevida entre `logout()` e `signInWithProvider()` via `identityOperationFlight` compartilhado.**
- Evidência: `src/lib/singleFlight.ts:17-29`, `src/state/AuthContext.tsx:189-197,486,582,594-595,685,701,717`.
- Cenário: logout seguido imediatamente (antes do logout assentar) por tentativa de criar/entrar com Google.
- Impacto: tentativa de login silenciosamente ignorada (resolve para sucesso vazio, nenhuma UI nativa abre).
- Teste necessário: `AuthContext`-level, invocando `logout()` e `signInWithProvider()` em sequência rápida real (não apenas assertions estruturais de string).

**P1-2 — Dessincronia pós-credencial: sessão Firebase viva sem `AuthContext.user` correspondente após falha de provisionamento não-elegibilidade.**
- Evidência: `src/state/AuthContext.tsx:442-445,674-682`.
- Cenário: `signInWithCredential` bem-sucedido, mas falha subsequente em `provisionNewUser`/etapas de bootstrap com um erro diferente de `RegistrationEligibilityError`.
- Impacto: usuário autenticado no Firebase mas preso na tela de erro/login, sem correção automática.

### P2 — Médio

**P2-1 — `GoogleSignin.signOut()` nunca chamado no logout.**
- Evidência: ausência confirmada em `src/services/auth.ts:197-247` e em todo `src/`.
- Impacto: sessão nativa do Google sobrevive ao logout do Firebase; pode contribuir para comportamento inconsistente em "logout → criar outra conta", mas não produz diretamente a string "sem internet".

**P2-2 — Mesmo código de erro, sem a mitigação de reconciliação, no fluxo de e-mail/senha e troca de senha.**
- Evidência: `src/services/auth.ts:70`, `src/lib/passwordChange.ts:83-84` não têm equivalente a `reconcileAuthUserAfterNetworkFailure`.
- Impacto: e-mail/senha é estruturalmente mais vulnerável ao mesmo falso positivo.

### P3 — Baixo

**P3-1 — `hasPlayServices()` (Android) não aguarda `GoogleSignin.configure()`.**
- Evidência: `src/services/providers/google.native.ts` (configure lazy, sem await by `hasPlayServices`).
- Risco prático baixo (não depende do client ID para funcionar).

---

## 13. Cenários de reprodução

| Cenário | Verificado por leitura de código | Reproduzido em dispositivo real nesta auditoria |
|---|---|---|
| Google novo usuário, rede estável | Sim | Não (fora do escopo — somente leitura) |
| Google novo usuário, rede lenta/instável (>4s de latência no assentamento) | Sim — mecanicamente explica o sintoma | Não — **necessário** (ver §16) |
| Firebase bem-sucedido + resposta perdida (exatamente o caso documentado no código) | Sim | Não — necessário throttling de rede real |
| Logout imediatamente seguido de novo cadastro Google | Sim (corrida confirmada no código) | Não — necessário |
| Firebase bem-sucedido + falha de provisionamento subsequente | Sim (código) | Não — necessário |
| E-mail/senha com a mesma falha de rede | Sim (mesmo código de erro, sem mitigação) | Não — necessário |
| Cancelamento pelo usuário | Sim — tratado corretamente, não produz esta mensagem | — |
| iOS vs Android | Sim — mesmo código Firebase; diferença apenas na etapa `hasPlayServices` (Android) | Não |

---

## 14. Lacunas nos testes

Confirmadas por leitura da suíte existente (`socialAuthNetworkReconciliation.test.ts`, `socialAuthConcurrency.test.ts`, `authProvisioningRace.test.ts`, `authContextConcurrencyStructure.test.ts`, `authSignIn.test.ts`, `authConcurrency.test.ts`, `google.native.test.ts`):

1. **Nenhum teste verifica o texto da mensagem renderizada** para `auth/network-request-failed` — todos os testes existentes verificam apenas `.code`, nunca `.message`. A string `'Falha de conexão. Verifique sua internet.'` tem zero cobertura.
2. **Nenhum teste cobre reconciliação chegando logo DEPOIS da janela de 4000ms** — os testes existentes cobrem "chega bem dentro da janela" (sucesso) e "nunca chega" (falha total), mas não o caso-limite real (chega aos 4001-6000ms, por exemplo) que é exatamente o cenário suspeito de causa raiz.
3. **Nenhum teste cobre `logout()` seguido imediatamente de `signInWithProvider()`** através do `identityOperationFlight` real — `authContextConcurrencyStructure.test.ts` faz apenas asserções estruturais estáticas sobre o código-fonte (strings/ordem), nunca invoca as duas funções em sequência de verdade.
4. **Nenhum teste simula um erro NÃO relacionado a rede sendo mal classificado** como `auth/network-request-failed` (ex.: erro nativo do Google sem código reconhecido caindo no `throw err` genérico de `google.native.ts:127`).

A suíte é, pelo contrário, sofisticada onde cobre: supersessão de geração (`profileLoadState.test.ts`), coalescência de chamadas simultâneas idênticas (`socialAuthConcurrency.test.ts`), e os cenários B/C de reconciliação dentro da janela. O problema não é falta de rigor geral — é que os cenários exatos do bug relatado (timing real de rede, corrida cross-operação) exigem um tipo de teste (latência simulada/fake timers avançando além do limiar, ou integração cross-chamada) que a suíte atual não tem.

---

## 15. Limitações da investigação

- Esta auditoria foi feita inteiramente por leitura estática de código, histórico git e testes existentes — **nenhuma reprodução em dispositivo real** foi feita (fora de escopo desta etapa, conforme solicitado).
- Não foi possível confirmar, com evidência de produção/runtime, que a janela de 4000ms é de fato excedida nos relatos reais do usuário — a análise de código explica mecanicamente COMO isso aconteceria e é a explicação mais simples e já documentada no próprio código-fonte do projeto, mas não há logs de produção disponíveis nesta auditoria para correlacionar `network_failure_reconciled` (sucesso da reconciliação, `socialAuth.ts:196`) vs. a queda para `toAuthError` (`socialAuth.ts:208-209`) nos incidentes reais relatados.
- Fingerprints SHA-1 do Android registrados no Google Cloud Console vs. credenciais de assinatura EAS não puderam ser verificados (fora do repositório).
- Os dois achados P1 (coalescência logout/signIn, dessincronia pós-credencial) são confirmados **estruturalmente** pelo código, mas não foram reproduzidos em runtime — são riscos reais e não hipóteses vagas, mas sua contribuição relativa ao sintoma relatado especificamente ("sem internet" no cadastro) é menor que a do P0, que já tem evidência de código auto-documentada explicando exatamente esse sintoma.

---

## 16. Necessidade de instrumentação adicional

Recomenda-se (não implementado nesta etapa, aguardando aprovação) instrumentar, sem registrar tokens/credenciais/e-mails completos:

1. No ponto de queda (`socialAuth.ts:208`), logar quanto tempo a janela de reconciliação levou antes de desistir, e se `auth.currentUser` acabou aparecendo alguns segundos depois (fora da janela) — isso confirmaria definitivamente se o problema é a janela de 4s sendo curta demais.
2. Medir a distribuição real de latência entre o disparo de `signInWithCredential` e o assentamento de `onAuthStateChanged` em sucesso, para calibrar um valor de janela baseado em dados reais em vez de uma escolha arbitrária.
3. Logar, de forma agregada (sem PII), taxa de ocorrência de `auth/network-request-failed` por plataforma/versão do app, e quantos desses casos se reconciliam dentro vs. fora da janela atual.

---

## 17. Diagnóstico direto às perguntas da auditoria

- **Por que o app informa ausência de conexão quando o dispositivo está conectado?** Porque a mensagem é uma tradução incondicional do código `auth/network-request-failed` do Firebase, que não significa literalmente "sem internet" — é o código genérico de falha na troca HTTP com o Firebase, e pode ocorrer com conectividade real.
- **Qual operação está realmente falhando?** A troca da credencial do Google por uma sessão do Firebase (`signInWithCredential`, `socialAuth.ts:165`) — não a conectividade do dispositivo, não o Firestore, não serviços secundários.
- **Por que o problema é intermitente?** Porque depende da latência real da rede no momento exato da chamada, e da janela fixa de 4000ms de reconciliação (`socialAuth.ts:110`) ser suficiente ou não para o Firebase assentar seu próprio estado.
- **Por que voltou a acontecer?** Porque a correção de 24/09/2026 (`af135d40`) estreitou a janela de ocorrência, mas não a eliminou — qualquer latência real acima de 4s continua produzindo o mesmo sintoma, e isso nunca foi documentado nem revisitado desde então.
- **Outros métodos de autenticação também podem falhar?** Sim — Apple usa exatamente o mesmo caminho de código (`socialAuth.ts` é agnóstico de provedor). E-mail/senha (`src/services/auth.ts`) usa o MESMO código de erro e mensagem, mas **sem** a mitigação de reconciliação — é estruturalmente mais vulnerável, não menos.
- **Existe risco de criação parcial de contas?** Não pelo lado do Firestore (escrita atômica em batch, `userProfile.ts:267-331`) — mas existe o risco de uma sessão Firebase autenticada sem o `AuthContext.user` correspondente (P1-2, §3.5), que é um tipo diferente de inconsistência (de estado em memória, não de dados persistidos).
- **É possível reproduzir o problema de forma determinística?** Sim, em teoria — simulando latência de rede real acima de 4s no momento da troca de credencial (necessário dispositivo real ou proxy com throttling; não foi feito nesta auditoria somente de leitura).
- **Qual é a correção definitiva recomendada?** Ver §18.
- **Como impedir que essa mesma classe de problema volte a acontecer?** Documentar a decisão desta vez (ao contrário da correção de setembro), adicionar teste de regressão para o caso-limite da janela, e considerar instrumentação de produção para detectar se a janela está sendo excedida com frequência (§16) antes que vire outro relato silencioso.
- **Quais evidências ainda precisam ser coletadas?** Logs de produção correlacionando `network_failure_reconciled` vs. a queda para erro, e testes em dispositivo real com rede degradada controlada (ver §16, §18).

---

## 18. Plano de correção (aguardando aprovação — nada implementado)

Nenhuma destas mudanças foi implementada. Ordem de prioridade:

1. **P0 — Resolver o limite da janela de reconciliação sem simplesmente aumentá-la cegamente.**
   - Em vez de um valor fixo arbitrário, considerar: (a) aumentar moderadamente o valor baseado em dados reais de latência (coletados via §16) e/ou (b) distinguir, na mensagem mostrada ao usuário, entre "ainda não temos certeza, tente novamente em alguns segundos" vs. "sem internet confirmado" — isto é, nunca afirmar categoricamente "verifique sua internet" quando o app genuinamente não sabe se há conectividade real.
   - Arquivo: `src/services/socialAuth.ts` (`NETWORK_FAILURE_RECONCILE_WINDOW_MS`, `reconcileAuthUserAfterNetworkFailure`, `performSignInWithProvider`).
   - Considerar também aplicar a MESMA mitigação de reconciliação ao fluxo de e-mail/senha em `src/services/auth.ts`, já que hoje ele não tem nenhuma (P2-2) — eliminando uma segunda exposição à mesma classe de erro.
   - Risco: baixo se a mudança for um ajuste de parâmetro/mensagem bem testado; não introduzir retry automático de autenticação (isso violaria a restrição do usuário contra "repetir até funcionar").

2. **P1 — Dar a `logout()` sua própria flight, separada das operações de entrada de identidade.**
   - `AuthContext.tsx` deveria usar uma segunda instância de `createSingleFlight` exclusiva para `logout`, ou um mecanismo que permita `logout` concluir e as operações de entrada (`signUp`/`signIn`/`signInWithProvider`/linking) continuarem funcionando independentemente, sem coalescer silenciosamente na mesma promise.
   - Arquivo: `src/state/AuthContext.tsx` (linhas 189-197 e os 6 usos de `identityOperationFlight.run`).
   - Risco: precisa preservar a garantia atual de que login/signup/linking não podem rodar simultaneamente entre si (isso continua correto) — só separar logout dessa mesma barreira.

3. **P1 — Fechar a janela de dessincronia pós-credencial.**
   - No bloco `catch` de `signInWithProvider` (`AuthContext.tsx:676-682`), para qualquer erro (não apenas `RegistrationEligibilityError`) que ocorra DEPOIS que o Firebase já autenticou de verdade, decidir explicitamente entre: reverter a sessão (como já se faz para elegibilidade) ou garantir que `setUser`/`loadUserState` rodem mesmo em caso de falha parcial, para que o estado do `AuthContext` nunca fique dessincronizado da sessão real do Firebase.
   - Risco: precisa de cuidado para não reintroduzir o problema que a lógica atual evita (não assumir "conta nova" incorretamente) — a classificação `admission`/`resolveSocialAccountAdmission` já existente deve ser reaproveitada, não recriada.

4. **P2 — Chamar `GoogleSignin.signOut()` dentro de `signOutUser()`.**
   - Arquivo: `src/services/auth.ts` (`signOutUser`, linhas 197-247).
   - Risco: baixo — operação aditiva e bem documentada pela própria biblioteca.

5. **Documentação (prevenção de recorrência).**
   - Registrar esta auditoria e qualquer decisão subsequente em `docs/08_log_de_evolucao.md`, conforme a própria regra do projeto (`docs/00_orientacao_agentes.md §10`) — isso é, por si só, uma correção estrutural: o motivo de este problema ter "voltado" foi parcialmente a ausência de rastro documental da correção anterior.

---

## 19. Plano de testes de regressão

1. Teste determinístico para `reconcileAuthUserAfterNetworkFailure` com fake timers, cobrindo explicitamente o caso-limite: `onAuthStateChanged` disparando LOGO APÓS a janela expirar — hoje só existem os extremos "dentro da janela" e "nunca".
2. Teste de integração em `AuthContext` chamando `logout()` e, antes de seu `await` assentar, chamando `signInWithProvider('google')` através do fluxo real (não apenas asserção estrutural de string) — verificar que a segunda chamada efetivamente executa e não herda silenciosamente o resultado do logout.
3. Teste para o bloco `catch` de `signInWithProvider`: simular sucesso de `signInWithCredential` seguido de falha de `provisionNewUser` com um erro genérico (não `RegistrationEligibilityError`) e verificar explicitamente o estado final esperado de `AuthContext.user`/sessão Firebase (documentando a decisão do item 3 do plano de correção).
4. Teste snapshot/asserção de mensagem (não apenas código) para `toAuthError({ code: 'auth/network-request-failed' })`, para que qualquer mudança futura no texto ou na lógica de mapeamento seja intencional e visível em review.
5. Teste para `signOutUser()` confirmando a chamada a `GoogleSignin.signOut()` (ou equivalente) após a correção do item 4 do plano.

---

## 20. Recomendações de observabilidade (não implementado)

- Métrica agregada (sem PII): tentativas de autenticação por provedor, taxa de `auth/network-request-failed`, e taxa de reconciliação bem-sucedida dentro vs. fora da janela atual.
- Seria suficiente para detectar rapidamente uma futura regressão: um dashboard simples com taxa de erro de login/cadastro por código de erro, segmentado por plataforma e versão do app, sem necessidade de nova infraestrutura pesada — os `logInfo`/`logWarn` já existentes (`socialAuth.ts:196`, `AuthContext.tsx` diversos) já carregam a maior parte do sinal necessário; falta agregá-los/visualizá-los.

---

## 21. Parecer sobre prontidão para publicação

O comportamento descrito é uma falha **real, ativa e de alto impacto comercial** — não uma regressão introduzida por mudanças recentes neste repositório, e não um bloqueador técnico de build/publicação no sentido estrito. A causa raiz tem uma explicação mecânica clara, já parcialmente endereçada por uma correção anterior (porém incompleta e indocumentada). Recomenda-se tratar a correção do item 1 do §18 (ajuste da janela de reconciliação + mensagem honesta de incerteza) como prioridade imediata de produto, dado o impacto direto em conversão de novos usuários adquiridos por marketing, e tratar os itens P1 (§18.2, §18.3) como follow-up de robustez antes da próxima release significativa de autenticação. Aguardando aprovação explícita antes de qualquer implementação, conforme solicitado.
