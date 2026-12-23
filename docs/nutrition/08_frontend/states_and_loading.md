# AJ Fit Nutrition — Estados e Loading

## 1. Princípio

Evitar telas em branco e loading genérico sempre que o estado puder ser explicado.

---

## 2. NutritionHome

Estados:

- loading;
- sem perfil;
- perfil sem plano;
- plano ativo;
- plano ativo + diário vazio;
- plano ativo + diário parcial;
- erro recuperável.

### 2.1 Revalidação — diário de hoje é uma fonte secundária, não bloqueia a tela

Esta seção estava ausente até a auditoria de
`docs/audits/visual-integrity-and-navigation-audit.md` identificar que o
diário de hoje (`todayDiary`) podia ser tratado como "consumo zero" entre o
momento em que o plano já havia resolvido e o momento em que o diário
efetivamente resolvia — produzindo um anel de macros em 0%, um "próximo
prato" adivinhado e, às vezes, um salto de layout, todos substituídos sem
aviso um instante depois pelo valor real. Ver
`docs/audits/visual-integrity-foundation-implementation.md` para a correção
completa (contrato em `docs/23_navegacao_e_lifecycle.md` §18).

Regra: o plano/perfil/matrícula/geração formam o gate de tela inteira
(loading/erro cobrem só essas fontes). O diário de hoje é renderizado
assim que resolver, SEM bloquear a apresentação do plano — enquanto
pendente, os widgets que dependem dele (anéis de macro, "próxima refeição",
status de cada refeição na lista) mostram um estado neutro/skeleton próprio,
nunca um valor fabricado (zero consumido, refeição errada marcada como
próxima, refeição real marcada como vazia). Uma virada de dia (com o app
continuamente aberto OU retornando do background) invalida o valor retido
da mesma forma que uma troca de usuário.

**Revisado em `docs/audits/visual-integrity-foundation-hardening.md` §2** —
o diário de hoje tem três estados, não dois: `pending` (não resolvido
ainda), `error` (falhou e nada havia resolvido antes — estado neutro
recuperável com botão de tentar novamente, nunca um zero fabricado) e
`resolved` (valor real, inclusive quando retido após um erro de revalidação
posterior — a leitura em si nunca se recupera sozinha de um erro do
Firestore, então só uma nova tentativa explícita, ou uma troca de
identidade, cria uma assinatura nova). Ver `TodayDiarySource` em
`src/nutrition/ui/homePresentation.ts`.

---

## 3. Skeletons

Usar skeletons para:

- resumo diário;
- próxima refeição;
- refeições;
- resumo semanal.

Evitar spinner central para toda a tela quando dados parciais já puderem ser exibidos.

---

## 4. Geração

Estados:

```text
queued
running
validating
completed
failed
```

Mapear para mensagens de UX simples.

---

## 5. Persistência do estado de geração

Se o usuário sair da tela e voltar:

- consultar job atual;
- continuar progresso;
- não iniciar nova geração automaticamente.

---

## 6. Registro de refeição

Usar atualização otimista para ações simples quando seguro.

Exemplos:

- adicionar alimento;
- alterar gramas;
- remover item.

Em falha:

- restaurar estado anterior;
- mostrar feedback claro.

---

## 7. Busca

Estados:

- inicial;
- digitando;
- resultados;
- sem resultados;
- erro.

Não bloquear a tela inteira enquanto busca.

---

## 8. Empty states

### Sem dieta
CTA principal: `Criar minha dieta`

### Sem registro no dia
Explicar que o usuário pode registrar livremente.

### Sem receitas
CTA: `Criar receita`

### Sem alimento encontrado
CTA: `Criar alimento`
