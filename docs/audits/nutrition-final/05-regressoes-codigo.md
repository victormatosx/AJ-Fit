# Etapa 10 — Auditoria Final Consolidada do Módulo de Nutrição

## Seção 5: Regressões e integridade do código

**Status: CONCLUÍDA.** Auditoria executada no diretório raiz do projeto (AJ-Fit). Comandos read-only apenas (typecheck, lint, testes, grep/leitura estática). Nenhuma alteração de código, nenhum comando destrutivo de git, nenhum deploy/commit/push.

### 0. Estado do repositório (registro, não ação)
`git status --short` reporta 60 entradas: ~33 arquivos modificados e ~27 novos arquivos não rastreados, todos remanescentes das etapas 5-9 (nenhum commit foi feito desde então). Nenhuma ação foi tomada sobre isso — apenas registrado, conforme instrução.

### 1. TypeScript — cliente
`npx tsc --noEmit -p .` → **EXIT 0, zero erros.**

### 2. TypeScript — Functions
`cd functions && npm run typecheck` (dispara `pretypecheck` → sincroniza `scheduleEngine`/`prescriptionEngine`/`nutrition` shared sources, depois `tsc --noEmit`) → **EXIT 0, zero erros.** Nota: `sync:nutrition` reportou "0 synchronized" nesta execução — os fontes compartilhados já estavam em dia, nenhum arquivo foi reescrito.

### 3. ESLint
- Rodar `npx eslint src --ext .ts,.tsx` no projeto inteiro retorna 513 problemas (46 erros, 467 warnings) — mas isso é **majoritariamente ruído pré-existente de outros módulos** (treino, tema, unidades, etc.), não relacionado às etapas 1-9 de nutrição.
- Rodando com escopo restrito ao módulo de nutrição (`src/screens/nutrition`, `src/services/nutrition*.ts`, `src/services/__tests__/nutrition*`, `src/nutrition`, `src/components/nutrition`, `src/types/nutrition.ts`):
  **0 erros, 9 warnings** — todos pré-existentes e cosméticos (`import/first` em 6 arquivos de teste, 1 `no-unused-vars` em `NutritionShell.tsx:186` já registrado na etapa 9, 1 `react-hooks/exhaustive-deps` em `NutritionShell.tsx:415` também já registrado na etapa 9, 1 `no-empty-object-type` em `nutritionContext.test.ts`). **Nenhum erro, nenhum warning novo introduzido pelas etapas 6-9.**

### 4. Testes — cliente (vitest, excluindo `*.integration.test.ts`)
`npx vitest run --exclude "**/*.integration.test.ts"`:
```
Test Files  670 passed | 1 skipped (671)
     Tests  9135 passed | 17 skipped (9152)
```
Números idênticos aos reportados ao final da etapa 9 (mesma execução, mesmo resultado) — suíte estável, sem flakiness detectada entre as duas execuções.

### 5. Testes — Functions (vitest, excluindo `*.integration.test.ts` e `*.manual.test.ts`)
`cd functions && npx vitest run --exclude "**/*.integration.test.ts" --exclude "**/*.manual.test.ts"`:
```
Test Files  167 passed | 1 skipped (168)
     Tests  2286 passed | 17 skipped (2303)
```

### 6. Achado — Lacuna de cobertura de teste unitário puro nas 4 novas Cloud Functions (Médio)
- Evidência: `functions/src/nutrition/library/` contém apenas `rolloutLock.ts`, `foods.ts`, `recipes.ts` e **um único arquivo de teste**: `__tests__/recipesAndFoods.integration.test.ts`, gated por `NUTRITION_LIBRARY_INTEGRATION === '1'` e dependente do Firestore Emulator.
- Não existe NENHUM teste unitário puro (sem emulador) para `createNutritionRecipeV1`, `updateNutritionRecipeV1`, `deleteNutritionRecipeV1`, `deleteCustomFoodV1` — toda a cobertura dessas 4 Functions depende de rodar o Emulador. Sem ele (como nesta auditoria), elas ficam com **0% de execução real** no CI atual, se o CI não rodar o Emulador.
- Impacto: se o pipeline de CI não executar `test:rules`/testes de integração com o Emulador em todo PR, uma regressão nessas 4 Functions passaria por `tsc`/lint/testes unitários sem ser detectada.
- Recomendação: confirmar que o CI efetivamente roda os testes de integração (`firebase emulators:exec`) antes do merge para a `main`; se não rodar, isso é um bloqueador de merge, não apenas uma lacuna de cobertura.

### 7. Testes de Firestore Rules — não executados (requer Emulador, conforme esperado)
`firestore-tests/nutrition.rules.test.ts` (35 testes) requer `initializeTestEnvironment` com um Firestore Emulator ativo (`FIRESTORE_EMULATOR_HOST`). Nenhum emulador estava rodando nesta sessão; a tentativa de execução direta (sem `firebase emulators:exec`) falhou com erro esperado (`"host and port of the firestore emulator must be specified"`), os 35 testes ficaram skipped. **Não é uma falha — é o comportamento documentado do próprio arquivo de config (`vitest.firestore.config.mts`).** Reportado como "não executado — requer emulador", não como regressão.

### 8. Arquivos de tradução (recuperados na etapa 9 após `git checkout` acidental)
Validação via `python3 -c "import json; json.load(...)"` para os 3 idiomas: **todos JSON válido.**
Confirmação das 10 chaves críticas (`library.title`, `library.deleteBlockedTitle`, `library.partialLoadError`, `library.deleteFoodSuccess`, `foodSearch.recentAndFrequent`, `foodSearch.favorites`, `foodSearch.suggestionUnavailable`, `customFood.editTitle`, `customFood.errors.save`, `recipe.errors.changed`) em **pt-BR, en e es: todas presentes, nenhuma ausente.**
Complementarmente, `node scripts/audit-i18n.mjs` (auditoria própria do projeto) confirma: namespace `nutrition` com **516 chaves, contagem idêntica nos 3 idiomas**, `blocking issues: 0`. Os "hardcodes suspeitos" reportados pelo script dentro do módulo de nutrição (`src/components/nutrition/NuKit.tsx:237,270` — label "Fechar" do botão de fechar do `NuSheetHeader`/`NuPanel`) são **pré-existentes, anteriores à etapa 9**, não uma regressão desta rodada — baixa severidade, apenas uma nota para faxina futura de i18n.
**Conclusão: a recuperação manual dos arquivos de tradução na etapa 9 foi bem-sucedida e integral — nenhuma chave perdida.**

### 9. Referências quebradas a arquivos deletados
`grep -rn "NutritionFavoritesScreen\|NutritionFoodFavoritesScreen" src/` retorna 7 ocorrências — **todas em comentários/documentação de código ou em asserções de teste que confirmam explicitamente a AUSÊNCIA dessas referências** (`expect(shellSource).not.toContain('NutritionFoodFavoritesScreen')`). **Nenhum import real, nenhuma referência quebrada.** A remoção desses dois arquivos (substituídos por `NutritionLibraryScreen.tsx`) foi limpa.

### 10. Código obsoleto
- `listCustomFoods`/`listNutritionRecipes` (as antigas funções com cap silencioso de 200 itens): `grep -rn "export function listCustomFoods\b\|export function listNutritionRecipes\b" src/` → **nenhum resultado.** Já removidas por completo na etapa 8, sem resíduo.
- **`excludeDuplicatesOfOwnFoods` (`src/nutrition/ui/searchMatch.ts:49`) é código morto em produção (Baixo, já identificado também pela auditoria da seção 4).** Confirmado: único chamador restante é seu próprio arquivo de teste (`src/nutrition/ui/__tests__/searchMatch.test.ts`); nenhum arquivo de produção a importa — a etapa 9 removeu a única chamada real (em `FoodSearchScreen.tsx`) ao corrigir a deduplicação indevida, mas deixou a função e seu teste dedicado no lugar. Não é um bug (a função continua correta), apenas lixo de código a remover numa faxina futura, junto com seu teste dedicado.

### 11. Integridade dos novos módulos (etapa 9)
- `src/nutrition/ui/libraryModel.ts`, `src/nutrition/ui/searchMatch.ts`, `src/nutrition/catalog/rank.ts` (untracked) — todos os imports resolvem (confirmado por `tsc` 0 erros).
- `src/services/nutritionOwnItemsCache.ts` — importado corretamente nos 2 lugares esperados (`FoodSearchScreen.tsx`, `CreateRecipeScreen.tsx`), mais seu teste dedicado e os 2 módulos que o invalidam.
- Chamadas de invalidação confirmadas exatamente nos pontos de escrita esperados: `nutritionFoods.ts` linhas 40 (`createCustomFood`), 102 (`updateCustomFood`), 142 (dentro do sucesso de `deleteCustomFoodWithDependencyCheck`); `nutritionRecipes.ts` linhas 94 (`createNutritionRecipe`), 124 (`updateNutritionRecipe`), 141 (`deleteNutritionRecipe`). Nenhum ponto de escrita sem a invalidação correspondente, nenhuma invalidação duplicada/redundante.

### Resumo objetivo

| Suíte | Arquivos | Testes | Status |
|---|---|---|---|
| Cliente (tsc) | — | — | 0 erros |
| Cliente (eslint, escopo nutrição) | — | — | 0 erros, 9 warnings pré-existentes |
| Cliente (vitest, não-integração) | 670 passed / 1 skipped (671) | 9135 passed / 17 skipped (9152) | ✅ |
| Functions (tsc) | — | — | 0 erros |
| Functions (vitest, não-integração/manual) | 167 passed / 1 skipped (168) | 2286 passed / 17 skipped (2303) | ✅ |
| Firestore Rules | 1 arquivo, 35 testes | — | Não executado — requer Emulador (esperado) |
| Integração das 4 novas Cloud Functions | 1 arquivo | — | Não executado — requer Emulador; **nenhum teste unitário puro existe como rede de segurança** (achado #6) |

**Nenhuma falha nova encontrada.** Nenhuma regressão de código introduzida pelas etapas 6-9. O único achado de severidade Média desta seção é de PROCESSO (#6: dependência total do Emulador para testar as 4 Functions novas, sem fallback unitário), não de código quebrado. Achado de Baixa severidade: código morto (`excludeDuplicatesOfOwnFoods` + seu teste dedicado) a limpar.
