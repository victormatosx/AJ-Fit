# Etapa 10 — Auditoria Final Consolidada do Módulo de Nutrição

## Seção 6: UI/UX

**Status: CONCLUÍDA.** Revisão de consistência final pós-etapa-9 (não uma auditoria do zero — a etapa 9 já cobriu hierarquia/estados/acessibilidade geral). Escopo: `FoodSearchScreen.tsx`, `NutritionLibraryScreen.tsx`, `CreateCustomFoodScreen.tsx`, `CreateRecipeScreen.tsx`, `RecipeQuantityModal.tsx`, `NutritionHomeScreen.tsx`, `NutritionShell.tsx` (pontos de integração), `FoodRow.tsx`, `NuKit.tsx`. Auditoria somente leitura — nenhuma alteração de código foi feita.

### Achados

**1. Toast "sugestão indisponível" pode renderizar atrás do backdrop do NuPanel no Android (Alto)**
- Evidência: `FoodSearchScreen.tsx:865-879` — no branch `presentation === 'sheet'`, `<NuToast toast={toast} />` é renderizado como IRMÃO de `<NuPanel>` dentro do mesmo Fragment, não como filho dele:
  ```tsx
  <NuPanel visible={visible} ... />
  {visible ? createCustomFoodOverlay : null}
  {visible ? overlay : null}
  {visible ? <NuToast toast={toast} /> : null}
  ```
- `NuPanel` (`NuKit.tsx:247`) usa `style={[StyleSheet.absoluteFill, { zIndex: 50, elevation: 50 }]}` explicitamente — o próprio comentário do arquivo explica que isso é necessário porque "Android resolves sibling stacking by elevation first". `NuToast` (`NuKit.tsx:445-451`) não define `elevation` nem `zIndex` algum.
- Cenário de falha: no Android, ao tocar numa sugestão recente que não está mais disponível (fluxo da etapa 9, pendência #5), o toast de aviso pode renderizar ATRÁS do backdrop escurecido (`rgba(2,0,16,0.65)`) do `NuPanel` que hospeda o `FoodSearchScreen` em modo sheet — o usuário não vê nenhum feedback, e o item some da lista sem explicação visível.
- Correção recomendada: mover `<NuToast>` para DENTRO do conteúdo do `NuPanel` (como já é feito corretamente em `NutritionLibraryScreen.tsx:560`, onde o toast é filho direto do `<Modal>` nativo, sem concorrência de elevation), ou dar a ele `elevation`/`zIndex` maior que 50.

**2. Preview de quantidade da receita mostra valores incorretos (Alto — já identificado na seção 4, confirmado aqui pela ótica de UX)**
- Evidência: `RecipeQuantityModal.tsx:63` — `const preview = ... nutrientsForGrams(nutritionPer100g, grams) : null;`, alimentado por `NutritionShell.tsx:996` (`nutritionPer100g={recipeQuantityPick?.nutritionPer100g}`), que por sua vez vem de `FoodSearchScreen.selectRecipe` → `calculateStoredRecipeNutrition`, que retorna o TOTAL da receita (não per-100g).
- Impacto de experiência: este é um bug de dados pré-existente que a etapa 9 tornou VISÍVEL por primeira vez — antes, o campo de quantidade era um `TextInput` puro sem nenhuma pré-visualização; agora, o novo `NuStepper` (P1-9) mostra "`sub`" com kcal/proteína calculado sobre uma base errada. Um usuário ajustando a quantidade de uma receita vê um número de calorias que pode ser ordens de grandeza maior que o real (ex.: total de uma receita de 2000 kcal sendo tratado como "por 100g", resultando em "2000 kcal" exibido mesmo para 10g). O registro final gravado no diário está correto (resolvido fresco no servidor), mas a pré-visualização ativamente confunde o usuário no momento da decisão.
- Não implementar correção aqui — já reportado tecnicamente na seção 4. Reforço: esta é a pendência de maior impacto de UX desta auditoria, porque é NOVA (introduzida pela etapa 9) e diretamente visível no fluxo mais comum do app (registrar uma receita no diário).

**3. Banners de "falha parcial" na Biblioteca sem `accessibilityRole`/`accessibilityLabel` (Médio)**
- Evidência: `NutritionLibraryScreen.tsx:407-414` e `:466-473` — o `Pressable` que envolve ícone + texto + "Tentar novamente" não declara `accessibilityRole="button"` nem um `accessibilityLabel` consolidado:
  ```tsx
  <Pressable onPress={() => { setMyFoodsLoaded(false); setFavFoodsError(false); }}
    style={{ ... }}>
    <Icon name="alert-triangle" ... />
    <Text>{t('library.partialLoadError')}</Text>
    <Text>{t('foodSearch.retry')}</Text>
  </Pressable>
  ```
- Cenário de falha: um usuário de VoiceOver/TalkBack navegando a Biblioteca ouve dois textos soltos ("Parte da lista pode estar incompleta...", "Tentar novamente") sem indicação de que juntos formam um único controle tocável — pode não descobrir que é possível tocar para repetir o carregamento.
- Correção recomendada: adicionar `accessibilityRole="button"` e `accessibilityLabel={`${t('library.partialLoadError')} ${t('foodSearch.retry')}`}` ao `Pressable`.

**4. `NuToast` nunca é anunciado a leitores de tela (Médio)**
- Evidência: `NuKit.tsx:433-457` — o `Animated.View` externo do `NuToast` tem `pointerEvents="none"` (correto, não bloqueia toques) mas nenhum `accessibilityLiveRegion="polite"` (Android) nem `accessibilityRole="alert"`/`accessibilityLiveRegion` equivalente para iOS.
- Impacto: as 3 instâncias de uso (`FoodSearchScreen` — sugestão indisponível e, futuramente, qualquer outro toast; `NutritionLibraryScreen` — exclusão de alimento/receita) são 100% invisíveis para leitores de tela. Para o caso de exclusão bem-sucedida o impacto é baixo (o item some da lista, voz adicional seria redundante). Para "sugestão indisponível" o impacto é maior — combinado com o achado #1 (toast pode nem renderizar visualmente no Android), um usuário com baixa visão ou leitor de tela no Android pode não ter NENHUM sinal de que a seleção falhou.
- Correção recomendada: adicionar `accessibilityLiveRegion="polite"` ao container do toast.

**5. Botões minus/plus do `NuStepper` sem `accessibilityLabel` (Baixo — pré-existente, exposição ampliada pela etapa 9)**
- Evidência: `NuKit.tsx:350-358` — `btn()` interno do `NuStepper` tem `accessibilityRole="button"` mas nenhum `accessibilityLabel` (só o ícone visual "minus"/"plus").
- Este gap já existia antes da etapa 9 (usado em `CreateRecipeScreen`'s grams-step e servings-stepper). A etapa 9 adicionou um TERCEIRO consumidor (`RecipeQuantityModal`), aumentando a frequência com que um usuário de leitor de tela encontra um botão anunciado só como "botão", sem saber se aumenta ou diminui.
- Correção recomendada: adicionar parâmetros `minusLabel`/`plusLabel` ao `NuStepper` (ou usar um texto genérico "Diminuir"/"Aumentar" por padrão).

**6. Três presentations do `FoodSearchScreen` tratam erro de busca de forma inconsistente (Médio — pré-existente, não tocado pela etapa 9)**
- Evidência: branch `presentation === 'inline'` (`FoodSearchScreen.tsx:717-725`) oferece um botão de "Tentar novamente" (`NuButton`/`CtaButton`) no erro de busca; os branches `variant === 'nutrition'` (sheet/modal, linhas 794-797) e `profile`/`onboarding` (modal, linhas 848-851) mostram SÓ o texto de erro, sem nenhuma ação de retry.
- Cenário de falha: um usuário que abre o seletor pela Diary (`presentation="sheet"`, o fluxo mais comum) e tem uma falha de busca (rede instável) só pode tentar de novo apagando e redigitando o texto — não há botão. No `presentation="inline"` (usado dentro de `CreateRecipeScreen`/`RegisterMealScreen`) o mesmo erro já tem retry.
- Correção recomendada: adicionar o mesmo botão de retry aos branches sheet/modal, reaproveitando `runSearch(text)` já disponível no escopo.

**7. `RecipeQuantityModal`'s `TextInput` não tem affordance de "concluir" no teclado (Baixo)**
- Evidência: comparado ao grams-step de `CreateRecipeScreen.tsx:556-568` (que usa `returnKeyType="done"`, `submitBehavior="blurAndSubmit"`, `onSubmitEditing={Keyboard.dismiss}` e um `InputAccessoryView` com botão "Concluído" no iOS), o `TextInput` de `RecipeQuantityModal.tsx:89-93` não define nenhum desses — o teclado fica aberto até o usuário tocar fora do campo.
- Impacto: pequena inconsistência de polimento entre dois campos de quantidade muito similares (ingrediente de receita vs. quantidade de receita no diário) — não bloqueia o fluxo, mas é uma experiência ligeiramente menos refinada no novo componente da etapa 9.

### Confirmado como correto (sem achados)

- **Nenhum `<Modal>` nativo aninhado** foi introduzido pela etapa 9 em nenhum dos pontos auditados — todos os elementos novos (toasts, cartões de aviso, `NuStepper` em `RecipeQuantityModal`) seguem a regra "só `NuPanel`/View absoluta como overlay secundário".
- **Consistência visual**: `warningCard`/`warningCardText` (`CreateRecipeScreen.tsx:639-640`), o banner de edição com ícone (`CreateCustomFoodScreen.tsx:159-164`) e o `nutritionPanel` (`CreateRecipeScreen.tsx:637`) usam exclusivamente tokens já existentes de `NU` (`NU.danger`, `NU.warn`, `NU.hairline`, `NU.surfaceSubtle`) — nenhuma cor/espaçamento "mágico" novo.
- **`accessibilityLabel`s da etapa 9** (campos de `CreateCustomFoodScreen`, `RecipeQuantityModal`) estão corretamente implementados e dinâmicos (ex.: label muda entre "Gramas"/"Porção" conforme o modo).
- **Posicionamento do toast em `NutritionLibraryScreen`** está correto (dentro do `Modal` nativo, sem o risco de elevation do achado #1).
- **Fluxos ponta a ponta revisados** (seletor completo, criar alimento com erro, receita com ingrediente indisponível, exclusão bloqueada → editar receita bloqueadora, registro por porção com peso final): nenhum estado intermediário sem feedback visual foi encontrado, fora dos achados já listados.

---

## Checklist de validação manual em dispositivo real

Itens que não podem ser comprovados por teste automatizado — organizados por tela. Marcar cada um ao validar em iOS e Android reais (não só simulador, quando possível).

### Seletor unificado de alimentos (`FoodSearchScreen`)
1. Abrir o seletor pela Diary (sheet) com conexão instável → forçar erro de busca → **esperado**: ver mensagem de erro (hoje sem botão de retry — ver achado #6; confirmar comportamento atual e se é aceitável).
2. Com a busca vazia, confirmar que aparecem (quando existirem dados): Recentes e frequentes → Favoritos → Meus alimentos → Minhas receitas, sem repetição de item entre seções.
3. Tocar numa sugestão "Recente e frequente" cujo alimento foi excluído/desativado no catálogo (cenário difícil de simular — requer backend) → **esperado**: toast "Este alimento não está mais disponível", item desaparece da lista. **No Android**, confirmar visualmente que o toast aparece por cima do fundo escurecido do sheet (ver achado #1) — se não aparecer, é a confirmação do bug.
4. Com VoiceOver/TalkBack ativo, repetir o passo 3 → **esperado**: anúncio de que algo aconteceu (hoje provavelmente SILENCIOSO — ver achados #1 e #4; confirmar).
5. Buscar um alimento próprio e um alimento de catálogo com o MESMO nome → **esperado**: os dois aparecem na lista, distinguidos pelo badge "Meu alimento".

### Minha Biblioteca (`NutritionLibraryScreen`)
6. Excluir um alimento com sucesso → **esperado**: toast "Alimento excluído." aparece por ~2s, discreto, não bloqueia a tela.
7. Com VoiceOver/TalkBack ativo, repetir o passo 6 → **esperado**: hoje provavelmente SILENCIOSO (achado #4) — confirmar se o usuário consegue perceber a exclusão de outra forma (ex.: item sai da lista).
8. Simular falha de rede em só uma das duas fontes da aba Alimentos/Receitas (ex.: desligar Wi-Fi no meio do carregamento de favoritos) → **esperado**: aviso amarelo "Parte da lista pode estar incompleta..." aparece, lista continua mostrando o que carregou. Tocar no aviso → recarrega.
9. Com VoiceOver/TalkBack ativo, repetir o passo 8 → **esperado**: hoje o controle não é anunciado como botão (achado #3) — confirmar dificuldade de descoberta.
10. Excluir um alimento usado em receita → **esperado**: painel "Não é possível excluir" lista as receitas; tocar numa abre para editar.
11. Na aba Receitas, confirmar que só existem os pills "Tudo"/"Favoritos" (sem "Meus").

### Criar/editar alimento (`CreateCustomFoodScreen`)
12. Desligar a rede e tentar salvar um alimento novo → **esperado**: mensagem de erro vermelha aparece abaixo dos campos (antes era totalmente silencioso — confirmar que a correção da etapa 9 funciona em dispositivo real).
13. Editar um alimento existente → **esperado**: banner âmbar com ícone "ℹ" explicando que receitas serão recalculadas.
14. Com VoiceOver/TalkBack ativo, tocar Salvar com um nome vazio → **esperado**: hoje a mensagem de erro não é anunciada automaticamente (precisa navegar até ela manualmente) — confirmar se isso é aceitável para a primeira versão.

### Criar/editar receita (`CreateRecipeScreen`)
15. Adicionar um ingrediente, depois forçar um erro de validação (ex.: nome vazio) e tocar Salvar enquanto rolado para o topo da tela → **esperado**: a mensagem de erro aparece imediatamente acima do botão Salvar fixo no rodapé, sem precisar rolar.
16. Editar uma receita com um ingrediente que ficou indisponível → **esperado**: cartão vermelho com ícone de alerta, visualmente distinto do resto da tela; botão Salvar bloqueado até remover o ingrediente.
17. Informar peso final da receita e verificar se os valores "por 100 g" mudam corretamente ao digitar.
18. Rolar até "Rendimento" e "Informações nutricionais" → **esperado**: os dois usam o mesmo estilo de cartão (borda + fundo), lado a lado visualmente equivalentes.

### Registro de receita no diário (`RecipeQuantityModal`)
19. **[Crítico — valida o achado #2]** Registrar uma receita que tenha, por exemplo, 2000 kcal de total e poucos ingredientes. Abrir o modal de quantidade e observar o número de kcal exibido no `sub` do stepper ao digitar 100g → **esperado real**: algo próximo do valor "por 100g" verdadeiro da receita; **esperado hoje (bug)**: provavelmente um valor muito mais alto (perto do total da receita). Anotar o número exato visto e o valor correto esperado (calculável manualmente: total da receita ÷ peso total dos ingredientes × 100).
20. Depois de confirmar o passo 19, abrir o Diário e confirmar que o valor REALMENTE REGISTRADO para aquela refeição está correto (mesmo que o preview tenha mostrado errado) — isso prova que o bug é só de preview, não de dado persistido.
21. Alternar entre "Gramas" e "Porção" (quando a receita tiver `servings`) e usar os botões +/- → **esperado**: incremento de 10g no modo gramas, 1 porção no modo porções; nenhum valor negativo.
22. Testar o teclado: tocar no campo, digitar, tentar fechar o teclado tocando fora → **esperado**: funciona, mas sem um botão "Concluído" explícito (achado #7) — comparar com a sensação do grams-step de Criar Receita, que tem esse botão no iOS.

### Home
23. Com "Reduzir movimento" ativado nas configurações de acessibilidade do sistema, abrir a Home → **esperado**: o ticker de métricas no topo NÃO desliza continuamente (correção da etapa 9).
24. Comparar visualmente as linhas "Biblioteca"/"Histórico" vs. "Criar alimento"/"Criar receita" no Acesso Rápido → **esperado**: as duas primeiras são visivelmente mais discretas (ícone e texto menores), mas ainda claramente tocáveis.

### Geral
25. Em um dispositivo Android de entrada (ou simulação de CPU throttling), abrir o seletor de alimentos repetidas vezes na mesma sessão (registrar café, almoço, lanche) → **esperado**: a partir da segunda abertura, a lista de "Meus alimentos"/"Minhas receitas" aparece sem nenhum atraso perceptível (cache da etapa 9).
26. Criar um alimento novo e, imediatamente, abrir o seletor de novo → **esperado**: o alimento novo já aparece (cache invalidado corretamente).
