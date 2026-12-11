# Etapa 10 — Auditoria Final Consolidada do Módulo de Nutrição

## Seção 2: Rollout e Rollback

**Status: CONCLUÍDA.** Escopo: kill switch (`nutritionRolloutConfig/libraryIntegrityLock`), `firestore.rules`, `functions/src/nutrition/library/{rolloutLock,recipes,foods}.ts`, `docs/nutrition/13_rollout/*`. Auditoria somente leitura — nenhuma alteração de código foi feita.

### Achados

**1. Fail-closed na leitura do kill switch — CONFIRMADO CORRETO (Alto → verificação concluída, teste pendente)**
- Evidência: `recipes.ts:117-120, 171-174, 210-213` e `foods.ts:45-48` — a leitura do lock (`tx.get(libraryIntegrityLockRef(db))`) é feita dentro do mesmo `Promise.all` das demais leituras da transação, sem `try/catch` que converta falha de leitura em "destravado", em nenhum dos 4 handlers.
- Análise: por semântica do Admin SDK, se qualquer `tx.get()` do `Promise.all` rejeitar (timeout, indisponibilidade transitória, erro de rede), a transação inteira é abortada **sem nenhuma escrita**, e o erro propaga como falha HTTP ao cliente. Não existe caminho onde "não consegui ler o lock" seja tratado como "não está bloqueado" — o comportamento é fail-closed.
- `docs/nutrition/13_rollout/library_integrity_rollout.md` (seção 8, item 1) já registrava isso como pendência **não verificada antes do deploy**. Esta auditoria confirma estaticamente o comportamento correto.
- **PENDÊNCIA OBRIGATÓRIA MANTIDA** (conforme instrução do usuário): criar um teste automatizado contra o Emulador que injete uma falha de leitura do lock (mock do `tx.get` rejeitando) e prove que a operação é abortada sem escrita. Bloqueador de **produção**, não de merge.

**2. Lock mal-formado é silenciosamente ignorado (Médio)**
- Evidência: `rolloutLock.ts` — `assertLibraryWritesUnlocked` usa `lockSnap.get('locked') === true` (igualdade estrita). Um valor `{ locked: "true" }` (string) ou `{ locked: 1 }` não bloqueia nada — a condição é `false`, a operação prossegue.
- Cenário de falha: durante um rollback sob pressão, um operador digita o valor errado no Console; acredita que o sistema está travado, mas um cliente legado ainda consegue gravar uma referência pendurada durante a janela descrita na seção 2 do próprio runbook.
- Recomendação: validar o tipo e, se não for booleano `true`/`false`/ausente, falhar fechado (tratar como bloqueado) e logar um alerta — nunca tratar um valor inesperado como "destravado".

**3. Rules do documento de lock — sem problema (Baixo)**
- Evidência: `firestore.rules:3636-3639` — `allow write: if false` sem exceção; `allow read` restrito a `['active','onboardingAutomatic']`, o que exclui `libraryIntegrityLock` até de leitura por cliente (irrelevante na prática — o uso real é via Admin SDK dentro da Function). Bate com o documentado.

**4. Rollback de Rules sem o lock ativo pode reintroduzir escrita insegura (Alto, mitigado por processo manual)**
- O runbook (`library_integrity_rollout.md` §5) exige `locked: true` **antes** de reverter as Rules legadas, só desligando o lock depois de confirmar que as Rules corrigidas estão em vigor de novo. Isso fecha o cenário (cliente legado grava referência para alimento já excluído) **desde que o passo manual seja seguido**.
- Risco real: processo manual, dependente de disciplina humana sob pressão (a própria doc, §7, chama isso de "camada operacional, não substitui a disciplina de ordem de deploy"). Não há automação que impeça reverter as Rules sem setar o lock primeiro.
- **PENDÊNCIA OBRIGATÓRIA MANTIDA**: formalizar — idealmente via script único/automação que ative o lock e revert as Rules atomicamente, na ordem correta — a proibição de restaurar Rules inseguras após exclusões definitivas.

**4b. Rollback para Rules antigas (`recipeReferenceCount`) é IRREVERSÍVEL após a primeira exclusão real via `deleteCustomFoodV1`**
- Corretamente documentado (§8, item 2) — o contador legado não é mais mantido por ninguém assim que o novo fluxo roda em produção. Não é um bug, é uma decisão arquitetural que precisa de aceite formal da equipe antes do deploy. Bloqueador de **entendimento organizacional**, não de código.

**5. Compatibilidade entre versões do app — adequadamente coberta (Baixo)**
- `library_integrity_rollout.md` §4-5 e `diary_item_basis_snapshot_rollout.md` §2-4 cobrem: app antigo contra backend novo (seguro — nunca chama as Functions novas), app novo contra Rules revertidas (coberto pelo lock), e coexistência de dispositivos antigo/novo editando o mesmo item de diário (campo novo descartado silenciosamente pelo `.set()` do cliente antigo — esperado, documentado). Nenhuma suposição perigosa de versão única encontrada no código.

**6. Documentação de rollout — boa, com uma lacuna (Baixo/Médio)**
- Os dois documentos de rollout são completos: ordem de deploy/rollback, checklist, riscos residuais nomeados e aceitos.
- `docs/nutrition/13_rollout/feature_flags.md` está desatualizado — descreve um mecanismo (flags percentuais genéricas) que nunca foi implementado; o mecanismo real (`libraryIntegrityLock`, kill switch pontual) não é mencionado lá.
- **PENDÊNCIA OBRIGATÓRIA MANTIDA**: atualizar `feature_flags.md` para apontar para `library_integrity_rollout.md` como a implementação real deste controle (ou remover o conteúdo obsoleto).

**7. Falha conhecida e pré-existente no harness de testes (Informativo)**
- `diary_item_basis_snapshot_rollout.md` §7 já documenta uma falha determinística pré-existente em testes que usam `initializeTestEnvironment()` em paralelo no mesmo processo — artefato do harness `@firebase/rules-unit-testing`, sem risco em produção. Não é regressão nova; será contabilizada no comparativo final de testes, não como achado novo.

### Resumo da seção
Nenhum bloqueador crítico novo de código. O item mais importante (#1, fail-closed) já estava corretamente implementado — faltava apenas a verificação (concluída agora) e o teste automatizado correspondente. Itens #2 e #4 são bloqueadores de **produção** (não de merge). #4b é bloqueador de **aceite organizacional**. As 4 pendências obrigatórias desta seção, conforme instrução do usuário, permanecem registradas para a consolidação final.
