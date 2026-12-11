# AJ Fit Nutrition — Feature Flags

> **Nota (etapa 10, auditoria final) — este documento é um PLANEJAMENTO, não o que foi implementado.**
> `nutritionCustomFoodsEnabled` e `nutritionRecipesEnabled` (seção 3) — os dois flags mais diretamente relevantes para Minha Biblioteca (alimentos próprios/receitas) — **nunca foram implementados** como um rollout percentual determinístico por uid (o padrão descrito na seção 0, clonado de `workoutLifecycle/rollout.ts`).
>
> O que foi efetivamente construído para Minha Biblioteca (etapas 6-10) é um mecanismo DIFERENTE e mais simples: `nutritionRolloutConfig/libraryIntegrityLock` (`functions/src/nutrition/library/rolloutLock.ts`) — um **kill switch booleano global** (liga/desliga para todos os usuários, fail-closed desde a etapa 10), não um flag de produto com percentual/targeting. Ele não controla visibilidade de feature para o usuário final; controla só se as 4 Cloud Functions de escrita (criar/editar/excluir receita, excluir alimento) estão autorizadas a prosseguir — existe para a janela de rollout/rollback descrita em `library_integrity_rollout.md`, não para um lançamento gradual por percentual.
>
> Se um rollout percentual real para Alimentos/Receitas vier a ser necessário no futuro, a seção 0 abaixo continua sendo o padrão correto a clonar — mas isso é trabalho NOVO, não algo já implementado e esquecido. Consulte sempre `library_integrity_rollout.md` para o mecanismo real em produção.

## 0. Mecanismo real a reaproveitar

O AJ Fit já possui um mecanismo de rollout gradual determinístico, usado hoje para a migração V1→V2 do ciclo de vida de treino:

- `src/workoutLifecycle/rollout.ts` — `WorkoutLifecycleRolloutConfig { schemaVersion, enabled, percentage }`, bucket determinístico e estável por uid via `stickyRolloutBucket(uid)` (hash de `uid` + chave do flag, 0-99), e `isEligibleForNewMigration(uid, config)`;
- doc Firestore `workoutLifecycleRolloutConfig/active`, Admin-only (ver `firestore.rules:2781`), lido pelo cliente/backend conforme o call site.

Nutrição **deve reaproveitar/copiar esse padrão** — mesma forma de config (`schemaVersion`, `enabled`, `percentage`), mesmo hash estável por uid, mesmo doc Admin-only — adaptado para um novo flag/documento próprio (ex.: `nutritionRolloutConfig/active`), em vez de inventar outro mecanismo de feature flag. Isso não significa reutilizar o mesmo doc do workout lifecycle; significa clonar a mesma arquitetura para um namespace de Nutrição.

## 1. Objetivo

Permitir rollout gradual, desligamento rápido e controle independente por capacidade.

---

## 2. Flag principal

### nutritionEnabled

Controla acesso global à Nutrição.

Quando false:
- esconder tab;
- bloquear endpoints de geração quando aplicável;
- não apagar dados.

---

## 3. Flags recomendadas

### nutritionProfileEnabled

Perfil Nutricional disponível.

### nutritionPlanGenerationEnabled

Permite novas gerações.

### nutritionDiaryEnabled

Permite diário alimentar.

### nutritionMealAlternativeEnabled

Permite gerar nova opção de refeição.

### nutritionWeeklySummaryEnabled

Ativa resumo semanal.

### nutritionNotificationsEnabled

Ativa notificações de Nutrição.

### nutritionCustomFoodsEnabled

Ativa alimentos próprios.

### nutritionRecipesEnabled

Ativa receitas.

---

## 4. Flags de IA

### nutritionAiFallbackEnabled

Permite fallback para modelo mais forte.

### nutritionAiRealProviderEnabled

Permite provider real.

Útil para:
- ambientes;
- beta;
- rollback.

---

## 5. Flags de safety/hardening

Safety gates não devem ser desativáveis por flag de produto comum.

Nunca criar flag como:
- disablePregnancyGate;
- ignoreAllergens;
- bypassCalorieFloor.

---

## 6. Rollout percentual

Se a infraestrutura atual suportar targeting:

- percent rollout;
- whitelist interna;
- QA users;
- platform;
- app version.

---

## 7. Autoridade

O backend deve validar flags críticas.

Não confiar apenas no frontend escondendo botão.

Exemplo:
`nutritionPlanGenerationEnabled == false`
deve bloquear a Function.

---

## 8. Defaults

Defaults seguros:

- feature global OFF antes do lançamento;
- AI provider real OFF em ambientes não aprovados;
- fallback controlado;
- safety sempre ON.

---

## 9. Observabilidade

Toda operação deve registrar flags relevantes quando afetarem comportamento.

---

## 10. Remoção

Depois de rollout estável:
- remover flags temporárias;
- evitar acumular feature flags mortas.
