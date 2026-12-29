# Etapa 4 — Catálogo estático de alimentos comuns (infraestrutura e dados)

- **Data original:** 2026-12-24. **Revisão de curadoria:** 2026-12-24 (mesmo dia, após feedback do usuário sobre 9 substituições inadequadas).
- **Tipo:** Implementação de dados + infraestrutura local, escopo estritamente limitado ao catálogo estático. Nenhuma integração com UI, busca, índice local (Etapa 3) ou ranking.
- **Base:** `docs/audits/food-search-personalization-audit.md`, `docs/audits/food-search-personalization-complementary-audit.md`, `docs/audits/food-search-personalization-foundation-implementation.md` (não modificados). Toda a implementação da Etapa 3 foi preservada intacta e revalidada após esta revisão.

Este documento substitui a versão original do relatório (a implementação técnica original foi aprovada; a curadoria foi revisada conforme detalhado abaixo).

---

## 0. O que mudou nesta revisão

O usuário apontou que 9 das 40 substituições da curadoria original trocavam a CATEGORIA do alimento pedido por outra inadequada para um app fitness (ex. leite integral → achocolatado; azeite → manteiga; patinho → contrafilé). Esta revisão:

1. Investigou o catálogo real de produção (`foodLogCatalog`, projeto Firebase `ajfit-2f321`) via leitura administrativa pontual, somente leitura, explicitamente autorizada — não apenas o dataset TACO local.
2. Confirmou que nenhum dos 9 alimentos originalmente pedidos existe como item GENÉRICO (TACO/TBCA, `searchSourcePriority 0`) em produção — a ausência não era só do dataset local, é real também no catálogo genérico de produção.
3. Encontrou, para 8 dos 9, um item de MARCA real (`off`, Open Food Facts) em produção que corresponde exatamente ou quase exatamente ao alimento pedido (ex. "Leite Integral Itambé", "Azeite de Oliva Extra Virgem Orgânico", "Pasta de amendoim integral").
4. Para o 9º (patinho), encontrou que o alimento genérico TACO "Carne, bovina, patinho, sem gordura, cru" **já existia** desde a versão original — a Etapa 4 original tinha, por engano, substituído por contra-filé sem necessidade; a correção foi usar o patinho real diretamente.
5. Nenhum dado foi inventado: todo item de marca usado foi lido verbatim de um documento real de produção, seu `id` foi revalidado recomputando o algoritmo real (`foodLogId`), e nenhum valor nutricional foi editado manualmente.

---

## 1. Investigação do catálogo real — metodologia e acesso

**Acesso usado**: `firebase-admin` (já presente em `functions/node_modules`, nenhuma dependência nova instalada), autenticado via credenciais `gcloud` Application Default Credentials já configuradas no ambiente (conta `victor.matos3112@gmail.com`, projeto ativo `ajfit-2f321` — confirmado via `.firebaserc`). Nenhum token foi exposto nesta investigação; a autenticação acontece internamente ao SDK.

**Natureza do acesso**: exclusivamente leitura (`.get()`), direto na coleção `foodLogCatalog` do projeto de produção. **Nenhum documento foi criado, modificado ou excluído.** O SDK Admin ignora Security Rules por padrão — isso é inerente ao uso de credenciais administrativas, não uma brecha explorada; nenhuma regra foi alterada.

**Operações de leitura realizadas**: 37 operações de leitura ao todo (queries `array-contains` sobre `searchPrefixes` + leituras individuais por ID), distribuídas assim:
- 1 query exploratória inicial (`"leite"`, sem filtro de prioridade, para entender a ordem de retorno).
- 9 queries filtradas por `searchSourcePriority == 0` (uma por termo: leite, macarrao, azeite, oleo, batata, tilapia, amendoim, tapioca, patinho) — confirmaram a ausência genérica real.
- 9 queries adicionais sem filtro de prioridade (mesmos termos + variações) — para descobrir alternativas de marca reais.
- 10 leituras individuais por ID (`.doc(id).get()`) — para inspecionar o documento completo de candidatos específicos antes de decidir.
- 8 leituras individuais por ID — para gerar o export final, canônico e versionado, dos documentos efetivamente escolhidos.

**Zero escritas. Zero alterações de Rules/índices. Zero alimentos criados no catálogo remoto.**

### 1.1 Resultado por alimento originalmente solicitado

| Alimento pedido | Existe genérico (TACO/TBCA) em produção? | Existe como item de marca em produção? | Decisão final |
|---|---|---|---|
| Leite integral | **Não** — confirmado ausente também em produção, não só localmente (só "Leite, de vaca, integral, pó", em pó) | **Sim** — "Leite Integral Itambé Longa Vida" (`off`) | Usar item de marca real |
| Leite desnatado | **Não** — só "Leite, de vaca, desnatado, pó" | **Sim** — "Leite Desnatado" (Itambé, `off`) | Usar item de marca real |
| Macarrão cozido | **Não** — só cru/instantâneo/com ovos/molho | **Sim** — "Macarrão cozido santa amália" (`off`) | Usar item de marca real |
| Azeite de oliva | **Não** — nenhuma entrada de óleo/azeite genérica | **Sim** — múltiplas marcas reais; usada "Azeite de Oliva Extra Virgem Orgânico" (Nova Olinda, `off`) | Usar item de marca real |
| Batata inglesa cozida | **Não** — só frita/sauté | **Sim** — "Batata Cozida" (sem marca associada, `off`) | Usar item de marca real |
| Tilápia (grelhada) | **Não** — nenhuma entrada de tilápia genérica | **Sim** — "Filé de Tilápia" (Copacol, `off`) | Usar item de marca real (preparo: filé simples, não há versão "grelhada" cadastrada) |
| Pasta de amendoim integral | **Não** — nenhuma pasta/manteiga de amendoim genérica | **Sim** — "Pasta de amendoim integral" (Amendo Lovers, `off`), nome canônico idêntico ao pedido | Usar item de marca real |
| Tapioca (preparada/simples) | **Não** — só "Tapioca, com manteiga" | **Sim** — "Massa para Tapioca" (Amafil, `off`), sem manteiga | Usar item de marca real |
| Patinho bovino | **Sim** — "Carne, bovina, patinho, sem gordura, cru" já existia desde a Etapa 4 original | — (não precisou) | Usar o item genérico real diretamente — a substituição por contra-filé na versão anterior não era necessária |

**Quais estavam ausentes só no dataset local vs. realmente ausentes em produção**: nenhum dos 9 estava ausente SÓ localmente — a ausência genérica (TACO/TBCA) é confirmada real em produção para todos os 8 primeiros. O 9º (patinho) nunca esteve ausente — existia desde o início, a substituição anterior foi um erro de curadoria, não uma limitação de dado.

---

## 2. Mecanismo de incorporação dos itens de marca — exportação canônica

Como os 8 itens de marca não existem em nenhum arquivo local pré-existente (TACO/OFF bulk), foi criado um mecanismo de **exportação canônica, versionada e reproduzível**, conforme exigido:

- **Arquivo**: `scripts/nutrition/sources/foodlog-admin-export-2026-12-24.json` — contém os 8 documentos REAIS, lidos verbatim de `foodLogCatalog` (sem `createdAt`/`updatedAt`, que são `Timestamp`s não representáveis estaticamente), com metadados de proveniência (data, projeto, método de leitura).
- **Nenhuma edição manual**: o script de geração (`buildCommonFoodLogCatalog.ts`) **revalida** cada registro desse export antes de aceitá-lo — recomputando `foodLogId(source.type, source.sourceId)` e comparando com o `id` armazenado (`ADMIN_EXPORT_ID_MISMATCH` se divergir), validando schema (status, tipos, campos obrigatórios).
- **Datado e estático**: este export é um retrato de 2026-12-24 — nunca é relido do Firestore em tempo de execução nem em `--check`. Ver limitações (seção 16).

---

## 3. Arquitetura implementada (atualizada)

```
scripts/nutrition/sources/taco-4a-edicao-2011-curated.json       (fonte TACO, já existente)
scripts/nutrition/sources/foodlog-admin-export-2026-12-24.json   (export administrativo, NOVO nesta revisão)
                    │                                   │
                    ▼ toFoodLogRecord +                 ▼ validação estrutural +
                    │ prepareFoodLogImport/normalize…    │ recomputação de id (foodLogId)
                    ▼                                   ▼
          scripts/nutrition/buildCommonFoodLogCatalog.ts  (unifica as duas fontes, determinístico, --check)
                    │
                    ▼ escreve
src/nutrition/catalog/commonFoodLogCatalog.json  (artefato estático, 40 alimentos, ~38,6 KB)
                    │
                    ▼ importado por
src/nutrition/catalog/commonFoodLogCatalog.ts    (API local, síncrona, sem Firebase)
```

Nenhum consumidor (tela, busca, índice da Etapa 3) foi conectado a este módulo.

---

## 4. Lista definitiva dos 40 alimentos, em ordem de prioridade editorial

| # | Alimento (nome canônico real) | Marca | Origem | sourceId | `foodId` |
|---|---|---|---|---|---|
| 1 | Arroz, tipo 1, cozido | — | taco | 3 | `flc_taco_3_55238ed767dc9875` |
| 2 | Frango, peito, sem pele, grelhado | — | taco | 410 | `flc_taco_410_7ecbc7b7d16476d3` |
| 3 | Ovo, de galinha, inteiro, cozido/10minutos | — | taco | 488 | `flc_taco_488_70b5eb5ed16477f2` |
| 4 | Feijão, carioca, cozido | — | taco | 561 | `flc_taco_561_5a20da5cd16483b4` |
| 5 | Banana, prata, crua | — | taco | 182 | `flc_taco_182_2098c1d7d164957d` |
| 6 | Pão, trigo, francês | — | taco | 53 | `flc_taco_53_62f49da6636fa6e0` |
| 7 | Arroz, integral, cozido | — | taco | 1 | `flc_taco_1_572391fd67dc9877` |
| 8 | Feijão, preto, cozido | — | taco | 567 | `flc_taco_567_5820d736d16483b2` |
| 9 | Frango, peito, sem pele, cozido | — | taco | 408 | `flc_taco_408_70c97316d16476fa` |
| 10 | Batata, doce, cozida | — | taco | 88 | `flc_taco_88_ebe8a95e636fa806` |
| 11 | **Leite Integral Itambé Longa Vida** | Itambé | off | 7896051111016 | `flc_off_7896051111016_01c08b96d0229f42` |
| 12 | Queijo, mozarela | — | taco | 463 | `flc_taco_463_77ba7391d1647737` |
| 13 | Ovo, de galinha, inteiro, frito | — | taco | 490 | `flc_taco_490_6eb826cfd16477db` |
| 14 | Banana, nanica, crua | — | taco | 179 | `flc_taco_179_99a4b945d1649359` |
| 15 | Maçã, Argentina, com casca, crua | — | taco | 221 | `flc_taco_221_43eb8e89d1647fb7` |
| 16 | Aveia, flocos, crua | — | taco | 7 | `flc_taco_7_5123888b67dc9871` |
| 17 | Iogurte, natural | — | taco | 448 | `flc_taco_448_f8bfbbd2d164777e` |
| 18 | Carne, bovina, acém, moído, cozido | — | taco | 326 | `flc_taco_326_c37868ebd1648c31` |
| 19 | Pão, trigo, forma, integral | — | taco | 52 | `flc_taco_52_63f49f39636fa6e1` |
| 20 | Tomate, com semente, cru | — | taco | 157 | `flc_taco_157_9ba03f3dd1649395` |
| 21 | Alface, americana, crua | — | taco | 77 | `flc_taco_77_76f03ff4636fa6a6` |
| 22 | Cenoura, crua | — | taco | 110 | `flc_taco_110_0ca9eb7cd1649416` |
| 23 | Mandioca, cozida | — | taco | 129 | `flc_taco_129_95b17eecd164943c` |
| 24 | Atum, conserva em óleo | — | taco | 277 | `flc_taco_277_d5e4259ad1647f14` |
| 25 | Café, infusão 10% | — | taco | 471 | `flc_taco_471_f9bd7eced1647714` |
| 26 | Laranja, baía, crua | — | taco | 208 | `flc_taco_208_cee6592cd1647f7c` |
| 27 | Mamão, Papaia, cru | — | taco | 226 | `flc_taco_226_44eb901cd1647fb0` |
| 28 | Morango, cru | — | taco | 239 | `flc_taco_239_4fede004d1647f9e` |
| 29 | Abacate, cru | — | taco | 163 | `flc_taco_163_07a7a506d16493b2` |
| 30 | Brócolis, cozido | — | taco | 100 | `flc_taco_100_12ac3385d1649477` |
| 31 | Queijo, minas, frescal | — | taco | 461 | `flc_taco_461_75ba706bd1647735` |
| 32 | **Batata Cozida** | — (sem marca) | off | 1740721852112 | `flc_off_1740721852112_68754df53526b60b` |
| 33 | Carne, bovina, patinho, sem gordura, cru | — | taco | 376 | `flc_taco_376_316c4a22d1648b54` |
| 34 | **Macarrão cozido santa amália** | — (sem campo marca) | off | 7896021315253 | `flc_off_7896021315253_6af84fae621829a0` |
| 35 | Cuscuz, de milho, cozido com sal | — | taco | 533 | `flc_taco_533_5c14118fd16482d3` |
| 36 | **Filé de Tilápia** | Copacol | off | 7891527062991 | `flc_off_7891527062991_c846f1563dcbc482` |
| 37 | **Leite Desnatado** | Itambé | off | 7896051169499 | `flc_off_7896051169499_df347acacff0c0ce` |
| 38 | **Massa para Tapioca** | Amafil | off | 7896035990095 | `flc_off_7896035990095_758ecc003d9ece6a` |
| 39 | **Azeite de Oliva Extra Virgem Orgânico** | Nova Olinda | off | 7804630540256 | `flc_off_7804630540256_becfd448f12d7dae` |
| 40 | **Pasta de amendoim integral** | Amendo Lovers | off | 0736532173645 | `flc_off_0736532173645_6b549bb07a68dd84` |

**32 alimentos TACO (genéricos, `searchSourcePriority 0`) + 8 alimentos de marca real (`off`, `searchSourcePriority 1`, via export administrativo)** — todos `status: 'active'`.

---

## 5/6. IDs canônicos, categoria e origem

Apresentados na tabela da seção 4. Origem de cada item: `source.type` = `'taco'` (32 itens, `sourceVersion: "4a-edicao-2011"`) ou `'off'` (8 itens, `sourceName: "Open Food Facts"`, `sourceVersion: "food-log-off-bulk-brazil-v1"`). Dois dos 8 itens `off` ("Batata Cozida", "Macarrão cozido santa amália") não têm um campo `brand` separado no documento real de produção — preservado exatamente assim, sem inventar uma marca.

---

## 7. Correções realizadas e motivos

| # | Pedido original | Correção anterior (rejeitada) | Correção final (aprovada nesta revisão) | Motivo |
|---|---|---|---|---|
| 11 | Leite integral | Leite achocolatado | **Leite Integral Itambé Longa Vida** (marca real) | Achocolatado tem açúcar adicionado — não representa "leite integral" puro. Investigação encontrou marca real líquida em produção. |
| 32 | Batata inglesa cozida | Batata baroa cozida | **Batata Cozida** (marca real, sem marca associada) | Baroa é uma raiz diferente (mandioquinha). Encontrado item real, sem marca, exatamente "batata cozida". |
| 33 | Patinho bovino | Contra-filé grelhado | **Carne, bovina, patinho, sem gordura, cru** (TACO, já existia) | Contra-filé é um corte diferente. O patinho real já estava disponível — a substituição anterior foi desnecessária. |
| 34 | Macarrão cozido | Macarrão cru | **Macarrão cozido santa amália** (marca real) | Macarrão cru não representa uma refeição pronta. Encontrada versão realmente cozida em produção. |
| 36 | Tilápia | Salmão grelhado | **Filé de Tilápia** (Copacol, marca real) | Salmão é uma espécie totalmente diferente. Encontrada tilápia real em produção (filé simples, não grelhado — não existe essa qualificação cadastrada). |
| 37 | Leite desnatado | Leite fermentado | **Leite Desnatado** (Itambé, marca real) | Fermentado é um produto diferente (iogurte-like). Encontrada marca real líquida desnatada. |
| 38 | Tapioca (simples) | Tapioca com manteiga | **Massa para Tapioca** (Amafil, marca real) | Manteiga adiciona gordura não pedida. Encontrada goma de tapioca simples real. |
| 39 | Azeite de oliva | Manteiga sem sal | **Azeite de Oliva Extra Virgem Orgânico** (Nova Olinda, marca real) | Manteiga é outra gordura. Encontradas múltiplas marcas reais de azeite em produção. |
| 40 | Pasta de amendoim integral | Amendoim torrado salgado | **Pasta de amendoim integral** (Amendo Lovers, marca real) | Amendoim torrado não é uma pasta. Encontrado item de marca com nome canônico idêntico ao pedido. |

Item 18 ("Carne bovina moída cozida" → "Carne, bovina, acém, moído, cozido") **não foi alterado** nesta revisão — é uma especificação de corte, não uma substituição de categoria, e não foi sinalizado como problema pelo usuário.

**Nenhuma correspondência foi forçada.** Todas as 9 correções usam um alimento real, existente e elegível — 8 via export administrativo canônico, 1 via o dataset TACO local já existente.

---

## 8. Critérios de ordenação

Inalterados desta revisão: curadoria editorial do AJ Fit (não estatística real), com arroz, frango, ovo, feijão, banana, pão e leite em posições de prioridade elevada (1–11). A prioridade de cada item corrigido permaneceu na mesma posição da curadoria original — a correção trocou o ALIMENTO, nunca a posição editorial que ele ocupa.

---

## 9. Schema final do catálogo

```ts
interface CommonFoodLogEntry {
  id: string;
  priority: number;              // metadado editorial — nunca altera identidade/origem/nutrição
  source: { type: 'taco' | 'off'; sourceId: string; sourceName: string; sourceVersion?: string };
  name: string;
  aliases: string[];
  brand?: { name: string; productName?: string } | null;   // NOVO nesta revisão — preserva intenção de marca real
  barcode?: string | null;                                   // NOVO nesta revisão — EAN/GTIN real, quando existe
  category: NutritionFoodCategory;
  subCategory?: FoodLogSubCategory;
  nutritionPer100g: NutritionFoodNutritionValues;
  status: 'active';
  searchPrefixes: string[];
  searchSourcePriority: 0 | 1;    // 0 = TACO/TBCA genérico, 1 = marca real (off)
  locale: string;
  catalogVersion: string;
  servings?: FoodLogServingUnit[];
  defaultServingId?: string | null;
}

interface CommonFoodLogCatalogSnapshot {
  schemaVersion: 1;
  version: "common-food-log-v2";
  generatedFrom: { taco: string; firestoreExport: string };   // NOVO formato — duas proveniências
  foods: CommonFoodLogEntry[];
}
```

---

## 10. Pipeline de geração e atualização (atualizado)

`scripts/nutrition/buildCommonFoodLogCatalog.ts` agora carrega **duas** fontes locais:

1. `taco-4a-edicao-2011-curated.json` — para entradas `dataset: 'taco'`, passa pelo pipeline real (`toFoodLogRecord` → `prepareFoodLogImport` → `normalizeFoodLogRecord`), exatamente como antes.
2. `foodlog-admin-export-2026-12-24.json` — para entradas `dataset: 'firestore_export'`, carrega o documento real já normalizado e o **revalida** (`validateAdminExportRecord`): schema estrutural, `status` elegível, e recomputação de `foodLogId(source.type, source.sourceId)` contra o `id` armazenado.

Verificações adicionadas nesta revisão:
- `CURATED_SOURCE_ID_NOT_FOUND` — agora busca na fonte certa conforme `entry.dataset`.
- `ADMIN_EXPORT_ID_MISMATCH` — detecta se um registro do export administrativo foi editado/corrompido (id não bate mais com o algoritmo real).
- `DUPLICATE_CURATED_SOURCE_ID` — agora chaveado por `(dataset, sourceId)`, não só `sourceId` (os dois datasets têm espaços de ID independentes).

**`--check` continua funcionando exatamente como antes** — compara a saída determinística contra o artefato commitado, falha em caso de divergência.

**Atualização futura**: para adicionar um novo alimento de marca ausente localmente, repetir o processo desta revisão — consulta administrativa pontual e documentada, export verbatim para um novo arquivo `foodlog-admin-export-<data>.json`, referência na curadoria com `dataset: 'firestore_export'`.

---

## 11. API local disponibilizada (atualizada)

Mesmas 5 funções da versão original (`getCommonFoodLogCatalog`, `getTopCommonFoodLogFoods`, `getCommonFoodLogFoodById`, `getCommonFoodLogPriority`, `isCommonFoodLogFood`) — síncronas, O(1), sem Firebase. `CommonFoodLogEntry` ganhou os campos `brand`/`barcode` (opcionais) para suportar os itens de marca. `COMMON_FOOD_LOG_CATALOG_GENERATED_FROM` mudou de `string` para `{ taco: string; firestoreExport: string }`.

---

## 12. Arquivos criados e modificados nesta revisão

| Arquivo | Tipo |
|---|---|
| `scripts/nutrition/sources/foodlog-admin-export-2026-12-24.json` | **Criado** — export administrativo canônico e versionado |
| `scripts/nutrition/buildCommonFoodLogCatalog.ts` | **Reescrito** — suporte a duas fontes, validação do export administrativo |
| `src/nutrition/catalog/commonFoodLogCatalog.json` | **Regenerado** — 40 alimentos corrigidos |
| `src/nutrition/catalog/commonFoodLogCatalog.ts` | **Modificado** — `brand`/`barcode` no tipo, `generatedFrom` como objeto |
| `src/nutrition/catalog/__tests__/buildCommonFoodLogCatalog.test.ts` | **Reescrito** — testes para as duas fontes |
| `src/nutrition/catalog/__tests__/commonFoodLogCatalog.test.ts` | **Modificado** — testes atualizados para `brand`/`generatedFrom` |

**Nenhum arquivo da Etapa 3 foi modificado.** `app.json` permanece intocado.

---

## 13. Resultados dos testes

```
npx tsc --noEmit        → limpo, 0 erros
npx vitest run          → 711 arquivos de teste passaram, 29 pulados (emulador opcional)
                           9.847 testes passaram, 413 pulados, 0 falharam
```

**35 testes** no módulo do catálogo estático (8 a mais que a versão original, refletindo a validação das duas fontes):
- Contagem de 40, ausência de `(dataset, sourceId)` duplicado, sequência de prioridade 1..40.
- Todo item corrigido tem nota documentando o motivo (9 itens: 8 via export administrativo, 1 permanecendo em TACO).
- Itens TACO: id/nome/categoria/aliases/nutrição/locale/searchPrefixes idênticos ao pipeline real (`normalizeFoodLogRecord`), `searchSourcePriority 0`.
- Itens do export administrativo: id armazenado bate com `foodLogId(source.type, source.sourceId)` recomputado (nunca copiado às cegas); nome/nutrição/aliases preservados exatamente do documento real; `searchSourcePriority 1`.
- 32 TACO + 8 `off`, nenhum `tbca`/`fatsecret`/`manual`.
- Export administrativo: todo registro passa a verificação de id; metadados de proveniência (data, projeto, método) presentes.
- Artefato: reprodutível, atualizado, ordenado, sem dependência de Firebase, `--check` detecta divergência real e passa limpo contra o artefato correto.
- API: `brand` preservado quando a fonte real o fornece (6 dos 8 itens `off`; os outros 2 não têm esse campo separado em produção, preservado assim).

Toda a suíte relacionada à Etapa 3 foi reexecutada e permanece verde, sem nenhuma alteração.

---

## 14. Tamanho do catálogo e impacto no bundle

| Métrica | Valor |
|---|---|
| Tamanho do JSON gerado | ~38,6 KB (39.512 bytes) — vs. 38.193 bytes na versão anterior (+1,3 KB pela adição de `brand`/`barcode`/`servings` extras dos itens de marca) |
| Comparação | `onboardingCatalog.json`: 131.951 bytes — este catálogo continua ~30% do tamanho |

Demais métricas de performance (custo de inicialização do módulo, custo de consulta por ID) não mudam de ordem de grandeza em relação à medição original (O(1), microssegundos) — não remedidas nesta revisão por não haver mudança estrutural na API.

---

## 15. Impacto nas operações do Firebase

**Em runtime do app: zero**, inalterado — confirmado pelos mesmos testes estruturais (ausência de `firebase`/`firestore` no artefato e no módulo da API).

**Durante esta investigação (processo de curadoria, não parte do app)**: 37 operações de leitura administrativa pontual contra o projeto de produção `ajfit-2f321` (9 queries filtradas + 9 queries exploratórias + 1 query inicial + 18 leituras individuais por ID) — todas somente leitura, nenhuma escrita, autorizadas explicitamente pelo usuário para esta correção de curadoria. Essas leituras não se repetem a cada build do catálogo nem em tempo de execução do app — o resultado foi congelado no export administrativo versionado (seção 2).

---

## 16. Limitações e riscos remanescentes

1. **O export administrativo é um retrato datado (2026-12-24)** — se esses 8 documentos específicos mudarem em produção depois dessa data (atualização de valor nutricional, ocultação, depreciação), o artefato estático não saberá. Mesma classe de limitação já documentada para os itens TACO.
2. **Dois dos 8 itens de marca não têm `brand` separado no documento real** ("Batata Cozida", "Macarrão cozido santa amália") — preservado fielmente, não é uma falha de implementação.
3. **"Filé de Tilápia" e "Patinho... cru" não têm uma qualificação de preparo "grelhado" disponível** — nem genericamente nem como marca — aceito como limitação de dado real, não uma substituição inadequada.
4. **O nome "Macarrão cozido santa amália" inclui o texto de uma marca sem campo `brand` estruturado** — uma característica dos dados reais de produção (qualidade de importação OFL), preservada verbatim, não higienizada.
5. **Mitigação já prevista**: a validação autoritativa do backend no momento do registro (`mutateNutritionDiaryV1`, Etapa 3) continua sendo a defesa real contra qualquer um desses itens ter mudado de estado — o risco acima é só de exibição de uma sugestão potencialmente desatualizada, nunca de integridade do diário.

---

## 17. Instruções para atualizar a lista futuramente

Inalteradas da versão original (seção equivalente), com uma adição: para incorporar um novo alimento de marca ausente nos datasets locais, repetir o processo desta revisão — consulta administrativa pontual e documentada (nunca em runtime do app), export verbatim para `scripts/nutrition/sources/foodlog-admin-export-<nova-data>.json`, e referenciar na curadoria com `dataset: 'firestore_export'`.

---

## 18. Confirmação de prontidão para a Etapa 5

A curadoria corrigida está pronta para avaliação final. A infraestrutura (API, pipeline, testes, `--check`) permanece estável e foi estendida sem quebrar nenhum contrato existente. Nenhuma mudança foi feita em `FoodSearchScreen`, no índice local da Etapa 3, ou em qualquer fluxo de registro — comportamento atual do app 100% inalterado, confirmado pela suíte completa.

**Não avancei para a integração com a interface, a busca, ou o índice local — aguardando sua aprovação explícita da lista definitiva (seção 4) antes de prosseguir para a Etapa 5.**
