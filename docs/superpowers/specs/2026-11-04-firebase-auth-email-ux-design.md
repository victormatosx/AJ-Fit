# Firebase Auth — UX de verificação de e-mail e reset de senha

**Data:** 2026-11-04
**Status:** aprovado

## Problema

Os fluxos de e-mail do Firebase Auth entregam uma experiência fora do design system
do AJ Fit:

1. O e-mail chega com remetente genérico (`noreply@ajfit-2f321.firebaseapp.com`),
   assunto padrão e corpo sem identidade.
2. O link leva a uma página branca hospedada pelo Firebase. Essa página **não é
   customizável** pelo Console — é a maior fonte de atrito do fluxo.

## Escopo

Dentro:

- Página própria (custom action handler) com o design do app, cobrindo
  `resetPassword`, `verifyEmail` e `recoverEmail`.
- Reescrita dos três templates de e-mail no Firebase Console (remetente, assunto,
  corpo) e apontamento dos action URLs para a página nova.
- Registros DNS necessários, coletados e entregues ao usuário (que aplica).

Fora:

- Envio de e-mail por provedor transacional (Cloud Functions + Resend/SendGrid)
  para HTML 100% próprio. Avaliado e descartado nesta entrega.
- Qualquer mudança no app React Native. Não é necessária — ver "Deep link".

## Arquitetura

Repo estático independente em `/Users/lucaslima/ajfit-auth-web/`, fora do repo do
app, com git próprio. Sem build step: HTML + CSS + JS nativo, ESM via CDN.

```
ajfit-auth-web/
├── index.html              entrada única, roteia por ?mode=
├── assets/
│   ├── tokens.css          tokens do app como CSS custom properties
│   ├── styles.css          layout, componentes, estados
│   ├── app.js              action handler
│   ├── i18n.js             pt-BR / en / es
│   └── config.js           AUTH_ORIGIN + config web pública do Firebase
├── logo-ajfit.png
├── netlify.toml
└── README.md
```

### Hosting

Um único site Netlify com **dois domínios custom** apontando para o mesmo deploy:

- `verificar-email.ajfit.com.br`
- `reset-senha.ajfit.com.br`

O Firebase anexa `?mode=…&oobCode=…&apiKey=…&lang=…` a qualquer action URL
configurada, então a página decide o fluxo pelo `mode` independentemente do
domínio de entrada. Dois subdomínios semânticos melhoram a confiança no e-mail
sem custo de duplicação de código ou deploy.

O DNS dos subdomínios é responsabilidade do usuário.

### Fluxos e estados

A página valida o código com `checkActionCode` **antes** de renderizar qualquer
formulário, para nunca pedir senha nova sobre um link expirado.

| `mode`          | Caminho                                                                  |
| --------------- | ------------------------------------------------------------------------ |
| `resetPassword` | validando → form (senha + confirmação, medidor, revelar) → aplicando → ok |
| `verifyEmail`   | validando → `applyActionCode` → ok                                       |
| `recoverEmail`  | validando → `applyActionCode` → ok ("e-mail revertido para X")            |
| inválido        | estado de erro estilizado com motivo + CTA para voltar ao app            |

Erros tratados explicitamente: `auth/invalid-action-code`,
`auth/expired-action-code`, `auth/user-disabled`, `auth/user-not-found`,
`auth/weak-password`, falha de rede. Qualquer outro cai num erro genérico
estilizado — nunca numa tela branca ou num stack trace.

### Política de senha

O medidor e a validação do formulário espelham `src/lib/passwordPolicy.ts`:
mínimo 8 caracteres, uma maiúscula, um número e um caractere especial da lista
literal que o Identity Platform deste projeto aceita
(`PASSWORD_POLICY_ALLOWED_SPECIAL_CHARACTERS`).

Espelhar é obrigatório: uma regra mais frouxa no site aprovaria localmente uma
senha que o servidor rejeita, e o usuário veria um erro sem explicação depois de
enviar. O servidor permanece a autoridade.

### Deep link

Sucesso → botão "Abrir o AJ Fit" com `ajfit://`, e fallback para a loja se o app
não abrir em ~2s.

`parseDeepLink` (`src/lib/deepLinks.ts:12`) só reconhece `ajfit://workout/active`
e devolve `null` para todo o resto, o que faz o app abrir no estado normal sem
navegação parasita. Por isso **nenhuma mudança no app é necessária**.

## Direção visual

Todos os valores derivam de `src/theme/tokens.ts` — nada inventado.

| Elemento       | Valor                                                              |
| -------------- | ------------------------------------------------------------------ |
| Fundo          | `#020010` + gradiente `#0a0530 → #051236` + glow azul difuso ao topo |
| Card           | `rgba(255,255,255,0.03)`, borda `rgba(255,255,255,0.08)`, raio 24   |
| Largura máx.   | 420px (`sizes.contentMaxWidth`)                                    |
| Eyebrow        | JetBrains Mono 10px, `letter-spacing: 2px`, maiúsculas, `white55`  |
| Título         | Anton, maiúsculas, branco                                          |
| Corpo          | Archivo, `rgba(255,255,255,0.65)`                                  |
| Botão primário | `#0b70f9`, pill, Anton 17px, `letter-spacing: 1.5px`               |
| Sucesso / erro | `#22c55e` / `#f0563f`                                              |

Fontes via Google Fonts com `display=swap` e fallback de sistema. Mobile-first,
já que o e-mail é aberto predominantemente no celular.

## Configuração no Firebase Console

1. **Authentication → Settings → Authorized domains:** adicionar os dois
   subdomínios. Sem isso o SDK bloqueia a página.
2. Verificar se a API key web tem restrição de referrer HTTP no Google Cloud; se
   tiver, incluir os dois domínios.
3. **Templates → Verificação de e-mail:** remetente, assunto e corpo reescritos;
   action URL → `https://verificar-email.ajfit.com.br`.
4. **Templates → Redefinição de senha:** idem; action URL →
   `https://reset-senha.ajfit.com.br`.
5. **Templates → Alteração de e-mail:** action URL →
   `https://verificar-email.ajfit.com.br`.
6. **Domínio remetente:** coletar os registros DNS (TXT de verificação + CNAMEs
   DKIM) para os e-mails saírem de `noreply@ajfit.com.br`, e entregar ao usuário.

## Limitações conhecidas

- O wrapper HTML do e-mail continua sendo do Firebase. O Console permite mexer em
  remetente, assunto e corpo, com HTML limitado — não no template inteiro. E-mail
  totalmente próprio exigiria envio por fora, fora deste escopo.
- A página depende do CDN `gstatic.com` para o SDK do Firebase. Aceitável: é o
  mesmo host que o próprio Firebase usaria. Self-hosting do SDK fica como
  follow-up se o carregamento em redes restritas virar problema.

## Entregáveis ao usuário

Um bloco único de DNS contendo: os registros dos dois subdomínios (Netlify) e os
três registros do domínio remetente (Firebase). Os últimos são opcionais e
independentes — ignorá-los não quebra nada.
