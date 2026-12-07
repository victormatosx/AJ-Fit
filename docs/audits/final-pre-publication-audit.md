# Auditoria final de pré-publicação — AJ Fit

Data: 05/12/2026. Escopo: árvore principal inteira e alterações acumuladas em relação à main remota. Auditoria somente leitura, com uma exceção autorizada: este relatório. Não houve correção, stage, commit, push, merge, rebase, deploy, publicação de Rules ou chamada paga de IA.

## 1. Resumo executivo

**Parecer: REPROVADO para publicar o conjunto completo na main neste estado.**

A suíte padrão do aplicativo reproduz exatamente a referência histórica: **8.794 aprovados, 18 falhas e 281 pulados**. A main foi executada independentemente: 8.630 aprovados, as mesmas 18 falhas e 266 pulados. Não se identificou nova falha nessa modalidade; isso não significa que todos os fluxos de produção foram certificados. A execução ampliada com emuladores expõe outros testes vermelhos e limitações descritas abaixo.

Persistem dois problemas comprovados no conjunto: domínio do peso alvo inconsistente com o peso atual admitido pelo onboarding, e letreiro novo do Plano sem gate de Reduce Motion. Há ainda um caminho potencial de travamento da análise dependente da medição/animação do mascote, um aviso novo de lint e lacunas de validação nativa/Storage. A promessa comercial fixa de sete dias gratuitos e R$ 0,00 foi preservada por decisão explícita de produto; continua sem garantia universal de elegibilidade.

As correções de idade, padrão alimentar, contraste e entrega de notificações estão presentes. Não há nova credencial privada de alta confiança detectada nos arquivos versionados/candidatos. Dois documentos financeiros/operacionais não devem entrar no commit.

## 2. Estado completo do Git e baseline

- Branch: `main`; upstream: `origin/main`.
- HEAD, referência local origin/main e SHA consultado diretamente no servidor por `git ls-remote origin refs/heads/main`: **ffd53d56109eee04e91a73e2489e31c15415ea1c**.
- Divergência: 0 à frente / 0 atrás; nenhuma integração remota necessária no instante da consulta. Revalidar imediatamente antes de uma futura publicação.
- Nenhum arquivo staged, conflito de índice ou marcador de conflito nos candidatos. Não há exclusões rastreadas.
- **86 arquivos rastreados modificados e 29 não rastreados**, antes da criação deste relatório. Diff rastreado: 3.944 inserções / 2.317 exclusões. O inventário abaixo inclui todos os 115 caminhos.
- A consulta remota não executou fetch: atualizar FETCH_HEAD/refs contrariaria a restrição de não criar arquivos além do relatório. A SHA remota foi verificada sem modificar referências.
- Comparação independente usa uma extração anterior da main em `/private/tmp/ajfit-audit-20261205/baseline`. Nesta auditoria, **2.032 arquivos** de fontes, testes, scripts, Rules e configurações pertinentes foram comparados byte a byte com blobs do HEAD: zero diferenças. Não se usou o código local como baseline.
- Dependências instaladas foram reutilizadas; nenhuma instalação. Há outros worktrees registrados e duas árvores em `.claude/worktrees/`; seus arquivos e artefatos ignorados contaminam `eslint .`, mas não integram o diff/candidatos desta árvore. Não foram modificados ou incorporados.
- O hash inicial do índice é `a33486f170ef174aa5c5590b5be30a47af2c26bddd1b6befa176ac6d9726c28e`. A conferência final de preservação consta no encerramento.

## 3. Inventário consolidado e agrupamento

Grupos funcionais:
1. Elegibilidade e contrato do perfil: idade, validação, provisão antes/depois do questionário, faixa de altura e testes de Rules.
2. Aquisição/onboarding: sequência sem equipamento obsoleto, perguntas nutricionais, seletores, teclado, progresso, intersticiais e quatro carrosséis.
3. Plano/Paywall: prévia de sessões reais, exercício inicial revelado, tabs/rolagem, Jotinha silencioso, nova composição comercial aprovada.
4. Nutrição: padrão alimentar, seleção cruzada de alimentos, busca, geração, celebração e atraso local de apresentação.
5. Jotinha/notificações: órbita, geometria do anel, texto tipado, confirmação de entrega e previews exclusivamente locais.
6. Temas/i18n/saúde/Home: contraste pontual, traduções em três idiomas, logo local menor e apresentação percentual.
7. Testes: seis expectativas estruturais atualizadas, regressões e casos novos de cada funcionalidade.

A tabela de todos os arquivos está no Anexo A. “Candidato” significa arquivo pertencente ao produto/testes; **não** constitui liberação isolada para publicar enquanto os bloqueios do conjunto não forem resolvidos. Arquivos com responsabilidades misturadas exigem divisão de hunks e nova validação se forem separados em commits.

## 4. Auditoria funcional e correções anteriores

| Sistema | Evidência e conclusão |
|---|---|
| Autenticação/onboarding | Provisão vazia continua possível com aceite legal; questionário real passa por assertMinimumAgeEligibility. Rules passam a validar data em criação/alteração e questionários diretos. Fluxos legítimos de perfil legado sem alteração de data são preservados. UI de teclado/back mudou no trabalho acumulado; exige teste nativo de login, reset e provedores sociais. |
| Treinos | Motores e serviços centrais não têm diff funcional; Plano agora resolve cartões a partir da prescrição/schedule reais. Não confundir prévia com persistência/ativação. Integrações de geração/lifecycle continuam vermelhas no baseline; não se assume integridade end-to-end apenas pelo TypeScript. |
| Dietas/diário/motor de metas | Motor, prompts, worker e serviços centrais permanecem iguais à main. Editor alterna vegetarian/vegan/pescatarian; tocar novamente o selecionado grava omnivore. Reabertura lê o valor salvo, sem transformar exclusões independentes em restrições do padrão. Dieta ativa não é regenerada silenciosamente; novas gerações usam o novo perfil. Há inconsistência de limites do peso alvo, detalhada em P2-01. |
| Home/evolução/perfil | Home/evolução têm alteração textual do espaço antes de %. Perfil compartilha novas faixas de altura e elegibilidade. Não há prova de nova quebra do motor de evolução; permanecem testes antigos vermelhos e falta inspeção nativa. |
| Paywall/RevenueCat | Mantidos sete dias, R$ 0,00 e comunicação de gratuidade; não restaurados assistente/falas no ready. Compra, restauração, ofertas e gates conservam suas rotas comerciais. O destaque gratuito deriva de fallback de apresentação, não de garantia de elegibilidade da loja. Ver risco aceito P1-01. |
| Notificações/Jotinha | A confirmação exige layout válido, entrada concluída e texto apresentado, com frame em foreground; interação explícita após entrada também confirma. IDs de ciclo/chave/usuário evitam callbacks antigos. Background/desmontagem cancela confirmação pendente; dedupe é por uid+generationId. Previews não recebem o callback persistente. |
| Carrosséis | Quatro componentes usam useLoopingCarousel: SocialProof 6000ms/+1/índice0; Evolution 5000ms/+1/0; AjFitProgress 5000ms/-1/1; GuidedWorkout 6000ms/+1/0. Mantidos settle 200ms, transição 850ms, três cópias, gestos, recenter e callbacks de vídeo. 26 testes passam na suíte padrão. |
| Tema claro | Tokens inverseSurface/inverseForeground nos seletores e cores específicas do tema claro nos dias; não houve troca global de paleta. Os testes de contraste e preservação do tema escuro passam. Esta auditoria não realizou inspeção visual nova. |
| i18n | Auditoria de 3 idiomas/18 namespaces: zero problemas bloqueantes; 52 suspeitas de strings visíveis, majoritariamente Dev Tools e código anterior. Ênfase portuguesa é condicional por idioma. Marketing monetário fixo não se torna preço regional garantido. |
| Dev Tools | Preview nutricional retorna null quando __DEV__ é falso; estados e timers são locais, sem Firebase/IA. Override de assinatura continua com __DEV__ E variável EXPO_PUBLIC_ENABLE_DEV_SUBSCRIPTION_OVERRIDES=1, além de isolamento por uid. Preview de plataforma de saúde é também condicionado a __DEV__. |

Validação das nove correções:
- **Idade**: minimumAgeBirthDateValid usa calendário e request.time UTC, não 18×365 nem relógio do cliente. Timestamp futuro/string/null/mapa são rejeitados. Nascimento em 29/2 completa aniversário em 1/3 no ano não bissexto, conforme comparação mês/dia. 77 casos abrangem 17 anos, aniversário amanhã/hoje, adultos, leap years, merge/batch, perfis existentes e bypasses.
- **Irrestrito**: seleção explícita/toggle para omnivore permanece; alergias, intolerâncias e exclusões declaradas são campos independentes. Os testes novos de app/backend são mantidos e os casos com emulador entram na execução ampliada.
- **Contraste**: correção pontual preservada, com testes sem alteração de tema global. Não se declara conformidade WCAG de todas as telas a partir desses casos.
- **Notificações**: layout sozinho não consome; confirmação tardia e dedupe preservados. Falha de AsyncStorage/encerramento antes de persistir pode reapresentar a notificação; prefere repetição a perda. Chaves antigas marcadas incorretamente não são migradas.
- **Lint anterior**: callback do carrossel de sessões usa sessionCardCount escalar; erro anterior de React Compiler não reaparece. Existe outro aviso, P3-01, explicitado abaixo.
- **F1–F6**: expectativas atuais estão nos três arquivos ajMomentStructure, paywallDevOverride e paywallRedesignStructure; consideram floatEnabled padrão true, Reduce Motion, SafeAreaView/gates e novo Paywall. Todos passam na execução completa. As verificações comerciais não fabricam elegibilidade.
- **Narração morta**: planPresentationFlow e seu teste isolado, constantes de folhas sem consumidores e variáveis locais descartadas continuam ausentes. AjSheetScreenAssistant ativo em Auth, tokens usados no preview de troca e catálogos compartilhados foram preservados.
- **Comentários**: descrições do Plano, Paywall e cadência referem-se à composição atual; comentários não constituem gate de segurança. O comentário “Mirrors ... weight ruler” ainda não representa a faixa atual de peso; relacionado a P2-01.
- **Carrosséis**: centralização mantém responsabilidades de mídia/índice/dimensões nos componentes; não se afirma melhoria de FPS pelo menor número de linhas.

## 5. Segurança

A superfície de segurança alterada é essencialmente firestore.rules e persistência/eligibilidade do perfil. Owner checks, campos de subscription/role, campos server-owned e isolamento por usuário continuam presentes. As mudanças de altura ampliam 140–220 para 100–240cm de forma consistente com o cliente; não concedem permissões administrativas.

Não há diff em Storage Rules, índices, configuração Firebase, manifestos/dependências, handlers de billing, autorização de Cloud Functions, secrets ou infraestrutura. O novo arquivo em functions/src é teste. Mirrors ignorados são gerados do app; os dois JS diferentes não são alcançáveis pelo entrypoint compilado.

Varredura de 2.906 arquivos rastreados e não ignorados: nenhum candidato de alta confiança a chave privada PEM/serviço, token GitHub, AWS access key, Stripe live ou token OpenAI. Isso é detecção por padrões, não prova universal de ausência de segredo. Chaves públicas de configuração Firebase/RevenueCat não equivalem a credenciais administrativas.

Arquivos ignorados como .env, env local das Functions, token nativo de debug, logs, arquivos de assinatura e caches devem permanecer locais; não foram reproduzidos valores. CSV de faturamento e relatório de custos contêm informação financeira/operacional e identificadores que não devem entrar no histórico público. Não executar git add . nem git add -A indiscriminadamente.

Dev Tools são inacessíveis pela UI quando __DEV__ é falso. O hook de preview é importado, mas não inicia timers sem ação do botão gated e não acessa dados reais. Esta conclusão resulta de inspeção e testes; o bundle release não foi gerado, logo eliminação física por Metro e comportamento do binário devem ser verificados posteriormente.

Limites: Rules não validam identidade civil nem impedem data adulta falsamente declarada; Admin SDK confiável não é filtrado por Rules. Perfis legados mantêm atualização de campos não relacionados à data conforme requisito aprovado. Não se afirma que origin/main corresponde ao Ruleset efetivamente publicado: não houve acesso a produção. O teste chamado publishedRulesForwardCompat usa Git, não uma leitura das Rules de produção.

## 6. Performance, custos e escalabilidade

**Comprovado por diff/inspeção:** o banner mantém os três pontos de onSnapshot existentes (rollout, estado, job dinâmico), encerra listeners na troca/cleanup e grava seen apenas em AsyncStorage. Não adiciona consulta, escrita ou listener remoto. Preview usa objetos locais e timers; não gera dieta ou push real. Não há novo endpoint, scheduler, fila, modelo de IA, recurso de nuvem ou custo recorrente de infraestrutura introduzido pelo diff.

Carrosséis mantêm driver JS por frame e três cópias de slides; a extração não adiciona uma segunda implementação de timers/listeners. A animação usa cleanup. Não há benchmark nativo de CPU/FPS/memória, portanto não se afirma ganho de desempenho.

**Riscos potenciais:** órbita faz duas medições por frame; letreiro e anel acrescentam trabalho gráfico. NuGenerationRing tem loops e sequência temporizada sem useIsScreenActive; NutritionShell permanece materializado dentro de PersistentScreen ao trocar tab. Pode continuar trabalho de apresentação oculto até a geração terminar; medir/avaliar suspensão sem alterar a animação visível (P3-03). Não foi medido vazamento nem custo monetário desse caminho. A retenção de 1750ms na tela concluída é local e tem cleanup; não refaz chamada de geração.

Dedupe de notificação é local ao dispositivo, não global entre dispositivos. Falhas de persistência podem reapresentar; ausência de migração das chaves antigas é risco residual conhecido. Não houve carga real, medição de fatura, fan-out de usuários ou chamada paga; projeções financeiras não são apresentadas como medições desta auditoria.

## 7. Validações executadas e comparação independente

| Validação | Local | Main independente | Conclusão |
|---|---|---|---|
| TypeScript aplicativo | Passou, zero diagnósticos | Passou, zero diagnósticos | tsc --noEmit --incremental false |
| TypeScript Functions | Passou, zero diagnósticos | Passou, zero diagnósticos | Executável direto, sem hooks de escrita |
| ESLint candidatos versionáveis | 78 erros / 687 avisos; 2005 arquivos | 78 erros / 686 avisos; 1979 arquivos | Zero erro novo; um aviso novo |
| ESLint 99 arquivos TS/JS modificados/novos | 0 erros / 12 avisos | 11 diagnósticos equivalentes já existentes | Novo: expressão complexa de dependência em AnalyzingScreen |
| ESLint . (workspace físico) | 774 erros / 2052 avisos; 6333 arquivos | Extração limpa não possui os mesmos worktrees/artefatos | Escopo distinto; não usar essa diferença como regressão |
| Aplicativo completo padrão | 8794 passou / 18 falhou / 281 pulados | 8630 passou / 18 falhou / 266 pulados | 18 nomes/arquivos coincidentes; zero nova falha |
| Functions completas sem emuladores | 2237 passou / 0 falhou / 601 pulados | 2209 passou / 0 falhou / 585 pulados | Casos de integração não ativados nesta modalidade |
| Firestore Rules completas | 708 passou / 3 falhou / 0 pulados | 625 passou / 3 falhou / 0 pulados | Mesmas três falhas; 83 casos locais adicionais passaram |
| Idade mínima (subconjunto Rules) | 77/77 passou | Arquivo novo, não existe na main | Incluído na execução completa local |
| Aplicativo ampliado com emuladores/flags | 9026 passou / 66 falhou / 1 pulado | 8845 passou / 67 falhou / 2 pulados | 66 falhas coincidem; main tem uma falha temporal adicional |
| Repetição dos cinco casos Auth na porta correta | 5 passou / 0 falhou | 5 passou / 0 falhou | Cinco falhas anteriores de porta/arranque são de ambiente |
| Repetição recentAuth | 8 passou / 0 falhou | 8 passou / 0 falhou | Falha de fronteira do relógio da main não se repetiu |
| Functions ampliadas, primeiro ambiente | 2699 passou / 54 falhou / 85 pulados | 2654 passou / 55 falhou / 85 pulados | 54 coincidentes; 52 dependem da configuração de projeto |
| Repetição backend com demo-/Auth corretos, quatro arquivos inteiros | 145 passou / 2 falhou / 0 pulados (147) | 144 passou / 3 falhou / 0 pulados (147) | 51 casos nutricionais + um Auth deixam de falhar; duas falhas de autoridade comuns |
| Concorrência ADAPT isolada | 1 passou / 94 fora do filtro | 1 passou / 94 fora do filtro | Falha da main depende do contexto/ordem, não se repete isolada |
| Storage Rules e integrações dependentes de Storage | Bloqueadas por proibição de criar blobs temporários | Não executadas em ambiente válido nesta etapa | Não há certificado novo de Storage |
| Integração handlers/Firestore/Auth | Executada nas suítes ampliadas e repetições | Executada nos mesmos grupos | Não equivale ao Functions Emulator HTTP/trigger |
| Functions Emulator HTTP/trigger | Não executado | Não executado | Exige pacote/artefatos; handlers reais são testados contra emuladores |
| Build/emit Functions em memória | 311 entradas; 626 saídas; zero diagnósticos | 311 JS comparados ao local | Nenhum JS diferente alcançável pelo entrypoint |
| Build iOS / Android / web | Não executados até artefato final | Não executados | Ambiente possui toolchains; restrição de escrita impede build |
| Sincronização schedule / nutrição / prescrição / catálogos | 11 / fontes nutricionais / 70 saídas: sem divergência | Fontes baseline verificadas contra Git | Nenhuma sincronização gravada |
| Auditorias i18n / CI | Zero bloqueantes / CI audit OK | Scripts base iguais; recursos locais auditados nos 3 idiomas | 52 suspeitas de strings; sem certificação visual |
| Imports/grafo do aplicativo | Zero relativo não resolvido; 1 ciclo | 1 ciclo | Nenhum ciclo novo no grafo conservador |
| Varredura de conflitos e segredos de alta confiança | Zero candidatos detectados / zero conflitos | Conteúdo acumulado, não só último diff | Não cobre identificação universal de segredo |
| git diff --check | Passou | Não aplicável ao baseline limpo | Nenhum erro de whitespace no diff rastreado |

Comandos base: `node node_modules/vitest/vitest.mjs run --pool=threads --configLoader=runner --no-cache --reporter=json`; para Rules, `--config=vitest.firestore.config.mts`; para emuladores, `--no-file-parallelism` e flags explícitas. Firestore em 127.0.0.1:18080; Auth em 19099 e 9099 para fixtures fixas. Emuladores encerrados ao terminar. A main de Rules usa GIT_DIR/GIT_WORK_TREE e GCLOUD_PROJECT/GOOGLE_CLOUD_PROJECT explícitos: sem isso havia quatro casos pulados por ausência de ref Git ou falhas de Admin por falta de project ID; a tabela usa a repetição completa corrigida, não essas tentativas inválidas.


Metodologia: Node 22.23.2 nos comandos diretos; root .nvmrc continua 20 e Functions requerem 22, configuração preexistente. Java padrão 17 falhou ao carregar Emulator; usado JDK21 instalado, somente por comando. O runtime de Rules também falhou com locale pt_BR (MissingResourceException no bundle JValidationMessages); reiniciado com -Duser.language=en -Duser.country=US e então executou normalmente. Esses erros de ambiente não foram classificados como regressões do produto.

Para não criar cache/config temporária, Vitest usou --pool=threads --configLoader=runner --no-cache. O pool forks tentou criar SSR temporário e foi bloqueado antes dos testes; não se contou essa tentativa como falha funcional. Comandos rodaram sob sandbox-exec negando escritas, exceto dispositivos /dev. Hooks pretest/pretypecheck/prebuild das Functions não foram executados porque reescrevem mirrors.

Baseline de lint: comparação usa somente arquivos rastreados/candidatos equivalentes, normalizando caminhos absolutos nas mensagens, não números brutos de árvores distintas. Lint global local encontrou 774 erros/2052 avisos em 6333 arquivos, incluindo worktrees e build/cache ignorados; não é comparável diretamente aos 78 erros de uma extração limpa. Nos 99 arquivos TS/JS alterados/novos: zero erros, 12 avisos, dos quais 11 já existentes e um novo em AnalyzingScreen. Nenhuma regra/supressão alterada.

Checks de sincronização: schedule 11 arquivos; nutrição --check sem divergências; prescription 70 saídas esperadas (65 TS, 3 catálogos JSON, JSON de relações e shim) comparadas sem gravar: zero diferenças. O script original de prescription é destrutivo/regrava diretórios e foi inspecionado em VM com operações de escrita apenas capturadas em memória; não foi executado contra o filesystem.

Build Functions: emissão em memória de 311 entradas, 626 saídas JS/maps, 6.455.059 bytes, zero diagnósticos. Comparação de 311 JS com baseline: apenas profileSteps.js e onboarding/steps.js diferem; nenhum dos dois está entre os 283 módulos alcançáveis pelo index.js via require relativo estático. Isso não é empacotamento/deploy ou teste de carregamento no serviço Cloud Functions.

Catálogos: os três JSON compartilhados e relações estão sincronizados; contratos e testes de catálogo integram as suítes. Tentativas adicionais de catalogAudit CLI foram inconclusivas: sem --input retorna USAGE; fixture de importação tem records, não foods; catálogo leve de onboarding não tem dietaryFlags e não é entrada NutritionFood completa. O CLI não deve ser apresentado como auditoria bem-sucedida do catálogo de geração ou de dados remotos. Nenhum catálogo de produção foi lido/alterado.

Análise estática adicional: zero imports relativos não resolvidos e zero imports dinâmicos não literais nos arquivos funcionais modificados/novos. Grafo conservador de imports relativos do app: 800 arquivos locais/787 na main, um componente cíclico em ambos, nenhum novo. Isso não analisa toda resolução dinâmica de módulos nativos.

## 8. Achados e severidade

| ID | Nível / natureza | Evidência, impacto e recomendação | Bloqueio |
|---|---|---|---|
| — | P0 | Nenhum P0 novo comprovado dentro do escopo executado. | — |
| P1-01 | P1, risco comercial conhecido, aceito explicitamente por produto; destaque agravado localmente | PaywallScreen presentedTrialDuration usa fallback fixo iOS; trialPriceHighlight oferece R$ 0,00/“Totalmente grátis” mesmo sem intro elegível confirmada. Loja pode cobrar sem teste para conta inelegível. Desconto/copy fixos também não garantem preço/percentual regional. Manter decisão nesta etapa; registrar aceite comercial e testar contas sandbox elegíveis/inelegíveis antes de release. Solução técnica futura, se aprovada: atrelar promessa à oferta e elegibilidade confirmadas. | Não é correção autorizada; aceite explícito não transforma risco em garantia técnica. |
| P2-01 | P2, inconsistência comprovada; agravada pela ampliação local do peso atual | questionDefs.ts admite peso até 260; nutritionFunnelQuestions.ts:43 mantém target 40–180; editor profileSteps e motor aceitam (0,500]. Ex.: usuário 200kg não consegue selecionar meta 190kg na régua, embora o editor/backend a aceitem. O valor inicial é o peso atual, podendo estar fora do domínio da régua; cabe validar confirmação/rolagem nesses extremos em dispositivo. Recomendação: aprovar domínio de produto único e alinhar apenas controles/contrato, com testes 180/181/190/260 e kg/lb; não mudar o motor sem necessidade. | Sim, para afirmar onboarding consistente para a nova faixa. |
| P2-02 | P2, nova lacuna de acessibilidade comprovada | PlanPanels.tsx PlanTagRibbon inicia Animated.loop de 18s, condicionado a largura/atividade, sem consultar Reduce Motion; elemento não existia na main. Recomendação: gate usando preferência existente, manter exatamente a animação normal e conteúdo estático na preferência reduzida. Implementação depende de aprovação. | Sim, até correção ou aceite específico de produto/acessibilidade. |
| P2-03 | P2, risco potencial novo, sem reprodução nativa | AnalyzingScreen só avança progress quando ringArrivalDone; AjBotStage só chama onArrived após medir anchor/stage e terminar timing. Medição indisponível/callback interrompido pode manter análise parada mesmo com tarefa concluída. Há “revisar respostas”, mas falta fallback independente para essa condição. Recomendação: teste nativo de entrada/background/Reduce Motion/medição indisponível; se reproduzir, desacoplar conclusão funcional da apresentação sem modificar visual. | Validação manual pendente; não afirmar regressão comprovada. |
| P2-04 | P2, dívida de validação preexistente | Suítes de app/Rules/integração não estão verdes. Comparação nominal evita imputar erros antigos ao diff, mas não prova que são todos testes obsoletos. Triar contratos de lifecycle/autoridade, health, billing e fixtures antes de certificar release. | Bloqueia certificado global de release; requer decisão explícita sobre baseline. |
| P3-01 | P3, aviso novo comprovado | AnalyzingScreen.tsx:265 contém expressão condicional na dependência de efeito; react-hooks/exhaustive-deps não consegue verificar estaticamente e também aponta onDone ausente (este último preexistente). Recomendação: variável derivada escalar/callback estável preservando timer de swap, sob autorização e testes de render/retry. | Não isoladamente. |
| P3-02 | P3, higiene/privacidade local | CSV financeiro e relatório de custos não rastreados, além de env/logs/builds ignorados. Não há necessidade de versioná-los neste produto. Excluir explicitamente da futura seleção; este relatório fica fora do índice agora. | Sim se forem incluídos sem revisão/sanitização. |
| P3-03 | P3, risco de trabalho visual oculto | NuGenerationRing não consome atividade da tela; NutritionShell é PersistentScreen materializado. Medir/validar stop de timers e loops em tab oculta/background. Não se mediu perda de FPS, vazamento ou custo financeiro. | Não isoladamente; validação nativa necessária. |

Nenhum problema foi corrigido nesta auditoria. As condições acima não autorizam alterar animações, copy do Paywall ou regras de negócio.

## 9. Problemas novos, preexistentes, intermitentes e aceites

**Novas falhas automatizadas de produto:** nenhuma demonstrada em comparação nominal das execuções equivalentes; os P2 de revisão não são cobertos adequadamente pelas suítes existentes. Há um novo aviso de lint, explicitamente registrado.

**Suíte padrão:** as 18 falhas são comprovadamente preexistentes por execução independente da mesma main remota e correspondência de arquivo/nome; não apenas por ausência de diff. O Anexo B lista cada caso e mensagem. Parte usa strings/JSX antigos (REGISTRADO aparece em comentário; Live Activity verifica texto do plugin), mas não se classifica todo o conjunto como inofensivo sem triagem funcional. O caso grace_period usa data fixa de 2026 que já passou; o resultado comercial billing_issue exige separar acesso premium do status exibido.

**Integração ampliada do app:** 66 falhas coincidentes em ambos; cinco são de Auth com porta 9099 hardcoded, repetidas com sucesso após servir essa porta. Restam **43 falhas de integração compartilhadas** além das 18 padrão: firstProgramGeneration (4), workoutLifecycleLongRun (3), workoutLifecycleConcurrency (6), workoutLifecycleApplication (26), workoutProgramRestSeconds (1), nutritionClientJourney (1), preparedWorkoutProgramConcurrency (1), prescriptionEvolution (1). Mensagens incluem frequência esperada 7 recebida 3, PREPARATION_FAILED, falta de restSeconds e PERMISSION_DENIED em fixture nutricional. Frequentemente refletem fixtures/contratos de nível/frequência antigos, mas não foram corrigidas nem convertidas em aprovação de produção. O Anexo C preserva nomes e primeiras mensagens.

**Functions ampliadas:** as 54 falhas locais também aparecem na main; 51 são dos guardrails EMULATOR_DEMO_REQUIRED em planSnapshotDiary/streakNutritionEvidence e uma é audience de token Auth incompatível com o projeto configurado. Repetição de quatro arquivos inteiros com demo- e Auth correto confirma os 52 casos aprovados. Persistem duas falhas em authorizeMutation, também reproduzidas na main: INITIALIZE não entrega cycles:8 e v2 ADAPT com fixture beginner/days4 rejeita weekly_days_outside_level_bounds (a política corrente limita iniciante a três dias). Recomenda-se corrigir a fixture para entradas válidas antes de julgar a rota; a ausência de ciclos requer confrontar prescrição/catálogo esperado e resultado real. Nada disso foi atribuído ao diff local sem evidência.

**Intermitência/contexto:** recentAuth passou em ambas as suítes padrão, falhou só na main ampliada e passou na repetição 8/8 em ambas; o teste lê Date.now antes de um await exatamente no limite da janela. O caso “two concurrent identical ADAPT calls” falhou nas duas execuções agrupadas da main (STACK_TRACE_ERROR no JSON), passou agrupado local e passou isolado em ambas (1/1; 94 casos fora do filtro). Portanto há dependência de ordem/carga/contexto comprovada; a causa interna específica não foi encerrada e não se afirma defeito novo de idempotência. Nenhum timeout/asserção foi ampliado ou desativado.

**Pulados:** 281 app e 601 Functions no padrão são mantidos conforme gates existentes; modos ampliados ainda têm 1/2 casos de app e 85 de Functions pulados, além dos 94 fora do filtro no diagnóstico isolado. Storage/KMS/IA real não foram habilitados. Não são contados como aprovados. As repetições de subconjuntos não são somadas artificialmente para anunciar uma nova execução integral verde.


## 10. Inclusão e exclusão do commit

Recomendação para seleção futura: os 113 arquivos de produto/testes do Anexo A, após resolver/aceitar formalmente os bloqueios e repetir as validações necessárias. Incluir o PNG novo: HealthProviderLogo passou a referenciá-lo; omiti-lo quebra o bundle. Incluir hook, wrappers e todos os testes novos junto dos consumidores. Não versionar mirrors ignorados; o build os recria a partir das fontes.

Manter exclusivamente locais:
- docs/Pagamento do Firebase_Relatórios, 2026-11-01 — 2026-11-30.csv.
- docs/audits/firebase-cost-and-scalability-audit.md, até eventual sanitização autorizada.
- .env/env das Functions, token de debug nativo, caches, .expo, .claude/worktrees, node_modules, ios/android gerados, functions/lib, mirrors gerados, logs e fontes bulk/checkpoints.
- Este relatório permanece **fora do índice nesta etapa**, conforme pedido. Sua inclusão futura precisa de revisão do inventário operacional.

Não há aprovação de publicação arquivo a arquivo independente: PlanPanels e nutritionFunnelQuestions possuem achados pendentes; excluir esses arquivos do commit sem ajustar consumidores/testes também não é uma solução segura. Não remover trabalho local.

## 11. Plano de publicação e rollback — não executado

1. Resolver os P2 comprovados ou registrar aceites específicos; validar P2-03 e a matriz manual. Tratar os gates vermelhos preexistentes de forma explícita; não ignorar testes.
2. Conferir SHA remota novamente. Como não há divergência agora, não há merge/rebase a planejar; se a main avançar, comparar e integrar em etapa autorizada e repetir testes afetados.
3. Preparar commits com código e testes juntos. Sugestão: `fix(security): enforce calendar minimum age in Firestore rules` para Rules/fixtures/contrato pertinente; `feat(app): consolidate onboarding, nutrition and plan presentation` para o conjunto acoplado do app, incluindo notificações, carrosséis, tema e testes. Separar nutrição/notificações em commits adicionais somente após revisar hunks de arquivos compartilhados e validar cada estado intermediário. Não separar as seis atualizações de testes do design correspondente.
4. Após revisão e aprovação explícita, stage por caminhos/hunks, revisar diff staged e presença dos novos módulos/asset, executar gates do conteúdo staged e então commit/push normal. Nunca force-push na main.
5. **Firestore Rules exige publicação separada**: a idade só fica protegida em produção quando as Rules corrigidas forem publicadas. Push não faz isso. Aplicar Rules primeiro após teste de compatibilidade com cliente anterior, sobretudo gravação de questionários que agora exige birthDate; validar cadastro legado e reassessment em staging/emulador.
6. **Storage Rules: nenhuma publicação necessária por este diff**. Não republicar apenas por rotina; sua suíte ainda requer ambiente com escrita temporária autorizada.
7. **Functions: nenhum endpoint com mudança executável alcançável detectado; nenhum deploy obrigatório identificado**. O teste novo não exige deploy. Mirrors de tipos/fluxo geram dois JS órfãos do grafo do entrypoint; se o pacote/entrypoint mudar futuramente, reavaliar. Não redeployar billing/nutrição indiscriminadamente.
8. **Config/env/infra:** nenhuma nova variável obrigatória, segredo, índice, permissão ou recurso de nuvem identificada. Flags de desenvolvimento não devem ser habilitadas como substituto de gates release.
9. **Aplicativo exige nova distribuição** para as alterações de TSX/JS/assets. Pode ser build release local/CI já autorizado em outra etapa; não iniciar EAS pago agora. Política de OTA/runtimeVersion não foi certificada; não prometer que um push ou OTA basta. Validar binários iOS/Android e web se for plataforma suportada.
10. Ordem operacional sugerida: validação/aceites → revisão/commits/push → homologação das Rules e cliente anterior → publicação Firestore Rules → smoke controlado → distribuição gradual do novo app → acompanhamento de erros de permissão, geração, conclusão, recibos/entitlements e notificações. Commit/push deve deixar explícito que o deploy é outra etapa.

Rollback: preservar SHA anterior e Ruleset aprovado antes de qualquer publicação. Reverter commits com novo commit após autorização, sem reset/force-push; promover app anterior ou correção compatível por canal de distribuição. Voltar ao Ruleset anterior reabre a lacuna de idade, portanto preferir Ruleset de rollback que mantenha o gate de 18 anos e reverta apenas a regressão, validado antes de publicar. Mudanças de dados não são revertidas automaticamente por Git; nenhuma migração é introduzida aqui. Não redeployar Functions/Storage sem alteração correspondente.

## 12. Limitações e validação manual necessária

- Nenhum build iOS/Android/web concluído: Xcode/workspace iOS e SDKs Android existem, mas builds gravam artefatos, caches, bundles e DerivedData, proibidos pela restrição de criar somente o relatório. Não se chamou EAS, instalador, prebuild ou serviço pago.
- Storage Emulator tenta mkdir no diretório temporário firebase/storage/blobs e foi bloqueado; testes de Storage Rules, upload/download e integrações que dependem de Storage não foram certificados. Não se simulou aprovação desses testes.
- Compilação Functions em memória não substitui empacotamento/execução do runtime Firebase nem deploy de staging.
- Testes RN usam fronteiras nativas controladas e diversos testes estruturais; não certificam layout, gestos, decoder de vídeo, acessibilidade ou FPS em aparelho. Nenhuma validação visual nova foi alegada. Evidências visuais/diferenciais de etapas anteriores são históricas, não substitutos desta execução.
- Testar em iOS e Android reais: cold start/login/reset/Apple/Google; onboarding desde conta vazia e desde quiz completo; aniversário de 18 anos/fuso UTC/local; alturas extremas/peso 180–260 e kg/lb; cada dieta e retorno a omnivore com exclusões; dieta ativa e próxima geração; diário/substituição; evolução e treino/resto/cardio; foreground/background e encerramento durante análise/notificação; troca de tabs; quatro carrosséis e vídeo; Reduce Motion; ambos os temas, fonte ampliada e leitor de tela; EN/ES/PT.
- Usar contas de compra sandbox para trial elegível/inelegível/indeterminado, falha/cancelamento, compra e restauração. Não efetuar compra real. Confirmar copy aprovada versus sheet de cobrança e aceite comercial.
- Produção, billing IAM real, App Check em binário, entitlements efetivamente publicados, índices efetivamente ativos e custos da fatura não foram consultados. Não se declara ausência absoluta de vulnerabilidade ou integridade de todo dado legado.
- As suites puladas e flags de integração estão explícitas nos resultados. KMS/IA real permaneceram desabilitados; não se usou IA paga para validar geração.

## 13. Parecer final

**REPROVADO para commit e push do conjunto completo na main neste estado.** As correções anteriores foram preservadas e a suíte padrão não apresenta falha nova, mas isso não elimina os P2 comprovados, riscos pendentes e gates vermelhos/validações indisponíveis. O risco comercial aceito é documentado sem alterar a decisão de produto.

Próxima etapa depende de aprovação explícita para corrigir os achados escolhidos, ou de aceites específicos com escopo e limitações. Não há autorização implícita para qualquer correção/publicação a partir deste relatório.

Preservação conferida por SHA-256 dos 2.906 arquivos iniciais: nenhum conteúdo alterado/excluído, nenhum arquivo adicional antes deste relatório; índice Git com o mesmo hash inicial. Emuladores iniciados pela auditoria foram encerrados. A única gravação autorizada é este documento, não staged. Nenhum teste, configuração, dependência, fonte ou correção anterior foi alterado.

## Anexo A — todos os arquivos locais acumulados

| Estado inicial | Arquivo | Grupo | Seleção futura |
|---|---|---|---|
| M | `App.tsx` | Autenticação / navegação / gates | Candidato, condicionado aos gates |
| M | `firestore-tests/emailVerification.rules.test.ts` | Cadastro / Firestore Rules | Candidato, condicionado aos gates |
| M | `firestore-tests/preferences.rules.test.ts` | Cadastro / Firestore Rules | Candidato, condicionado aos gates |
| M | `firestore-tests/retiredClinicalContract.rules.test.ts` | Cadastro / Firestore Rules | Candidato, condicionado aos gates |
| M | `firestore.rules` | Cadastro / Firestore Rules | Candidato, condicionado aos gates |
| M | `src/components/NutritionReadyBanner.tsx` | Jotinha / notificações | Candidato, condicionado aos gates |
| M | `src/components/__tests__/nutritionReadyBannerDesign.test.ts` | UI compartilhada / regressão | Candidato, condicionado aos gates |
| M | `src/components/aj/AjBot.tsx` | Jotinha / notificações | Candidato, condicionado aos gates |
| M | `src/components/aj/AjBotStage.tsx` | Jotinha / notificações | Candidato, condicionado aos gates |
| M | `src/components/aj/AjSheetScreenAssistant.tsx` | Jotinha / notificações | Candidato, condicionado aos gates |
| M | `src/components/aj/AjSpeechText.tsx` | Jotinha / notificações | Candidato, condicionado aos gates |
| M | `src/components/aj/__tests__/ajMomentStructure.test.ts` | Jotinha / notificações | Candidato, condicionado aos gates |
| M | `src/components/aj/ajMomentTiming.ts` | Jotinha / notificações | Candidato, condicionado aos gates |
| M | `src/components/aj/useAjTypedText.ts` | Jotinha / notificações | Candidato, condicionado aos gates |
| M | `src/components/health/HealthProviderLogo.tsx` | Saúde | Candidato, condicionado aos gates |
| M | `src/components/home/CycleProgressBlock.tsx` | Home / evolução | Candidato, condicionado aos gates |
| M | `src/components/home/EvoRingCelebration.tsx` | Home / evolução | Candidato, condicionado aos gates |
| M | `src/components/onboarding/AjFitProgressCarousel.tsx` | Onboarding / carrosséis / seletores | Candidato, condicionado aos gates |
| M | `src/components/onboarding/AjFunnelStage.tsx` | Onboarding / carrosséis / seletores | Candidato, condicionado aos gates |
| M | `src/components/onboarding/AjFunnelStepPose.tsx` | Onboarding / carrosséis / seletores | Candidato, condicionado aos gates |
| M | `src/components/onboarding/AjInterstitialLayout.tsx` | Onboarding / carrosséis / seletores | Candidato, condicionado aos gates |
| M | `src/components/onboarding/EvolutionCarousel.tsx` | Onboarding / carrosséis / seletores | Candidato, condicionado aos gates |
| M | `src/components/onboarding/GuidedWorkoutCarousel.tsx` | Onboarding / carrosséis / seletores | Candidato, condicionado aos gates |
| M | `src/components/onboarding/MuscleFocusBodyMapPicker.tsx` | Onboarding / carrosséis / seletores | Candidato, condicionado aos gates |
| M | `src/components/onboarding/QuestionRenderer.tsx` | Onboarding / carrosséis / seletores | Candidato, condicionado aos gates |
| M | `src/components/onboarding/QuestionStepScreen.tsx` | Onboarding / carrosséis / seletores | Candidato, condicionado aos gates |
| M | `src/components/onboarding/SocialProofCarousel.tsx` | Onboarding / carrosséis / seletores | Candidato, condicionado aos gates |
| M | `src/components/onboarding/StepOutlineNumber.tsx` | Onboarding / carrosséis / seletores | Candidato, condicionado aos gates |
| M | `src/components/onboarding/UnitToggle.tsx` | Onboarding / carrosséis / seletores | Candidato, condicionado aos gates |
| M | `src/components/onboarding/WeeklySchedulePicker.tsx` | Onboarding / carrosséis / seletores | Candidato, condicionado aos gates |
| M | `src/components/onboarding/ajFunnelChoreography.ts` | Onboarding / carrosséis / seletores | Candidato, condicionado aos gates |
| M | `src/components/onboarding/nutritionFunnelQuestions.ts` | Onboarding / carrosséis / seletores | RETER até tratar P2; integra o conjunto |
| M | `src/components/plan/PlanPanels.tsx` | Plano / preview | RETER até tratar P2; integra o conjunto |
| M | `src/components/plan/__tests__/planPanelsKeys.test.ts` | Plano / preview | Candidato, condicionado aos gates |
| M | `src/components/ui/AcquisitionControls.tsx` | UI compartilhada / regressão | Candidato, condicionado aos gates |
| M | `src/components/ui/CircularProgressRing.tsx` | UI compartilhada / regressão | Candidato, condicionado aos gates |
| M | `src/components/ui/PhoneFrame.tsx` | UI compartilhada / regressão | Candidato, condicionado aos gates |
| M | `src/i18n/__tests__/analyzingScreen.test.ts` | Internacionalização | Candidato, condicionado aos gates |
| M | `src/i18n/resources/en/common.json` | Internacionalização | Candidato, condicionado aos gates |
| M | `src/i18n/resources/en/nutrition.json` | Internacionalização | Candidato, condicionado aos gates |
| M | `src/i18n/resources/en/plan.json` | Internacionalização | Candidato, condicionado aos gates |
| M | `src/i18n/resources/en/quiz.json` | Internacionalização | Candidato, condicionado aos gates |
| M | `src/i18n/resources/es/common.json` | Internacionalização | Candidato, condicionado aos gates |
| M | `src/i18n/resources/es/nutrition.json` | Internacionalização | Candidato, condicionado aos gates |
| M | `src/i18n/resources/es/plan.json` | Internacionalização | Candidato, condicionado aos gates |
| M | `src/i18n/resources/es/quiz.json` | Internacionalização | Candidato, condicionado aos gates |
| M | `src/i18n/resources/pt-BR/common.json` | Internacionalização | Candidato, condicionado aos gates |
| M | `src/i18n/resources/pt-BR/nutrition.json` | Internacionalização | Candidato, condicionado aos gates |
| M | `src/i18n/resources/pt-BR/plan.json` | Internacionalização | Candidato, condicionado aos gates |
| M | `src/i18n/resources/pt-BR/quiz.json` | Internacionalização | Candidato, condicionado aos gates |
| M | `src/lib/__tests__/registrationEligibility.test.ts` | Elegibilidade / perfil | Candidato, condicionado aos gates |
| M | `src/lib/__tests__/userProfileValidation.test.ts` | Elegibilidade / perfil | Candidato, condicionado aos gates |
| M | `src/lib/registrationEligibility.ts` | Elegibilidade / perfil | Candidato, condicionado aos gates |
| M | `src/lib/userProfileValidation.ts` | Elegibilidade / perfil | Candidato, condicionado aos gates |
| M | `src/nutrition/ui/__tests__/profileSteps.test.ts` | Nutrição / preview dev | Candidato, condicionado aos gates |
| M | `src/nutrition/ui/profileSteps.ts` | Nutrição / preview dev | Candidato, condicionado aos gates |
| M | `src/onboarding/__tests__/steps.test.ts` | Onboarding / carrosséis / seletores | Candidato, condicionado aos gates |
| M | `src/onboarding/questionDefs.ts` | Onboarding / carrosséis / seletores | Candidato, condicionado aos gates |
| M | `src/onboarding/steps.ts` | Onboarding / carrosséis / seletores | Candidato, condicionado aos gates |
| M | `src/screens/AnalyzingScreen.tsx` | UI compartilhada / regressão | Candidato, condicionado aos gates |
| M | `src/screens/AppShell.tsx` | Autenticação / navegação / gates | Candidato, condicionado aos gates |
| M | `src/screens/AuthScreen.tsx` | Autenticação / navegação / gates | Candidato, condicionado aos gates |
| M | `src/screens/OnboardingFunnelScreen.tsx` | Onboarding / carrosséis / seletores | Candidato, condicionado aos gates |
| M | `src/screens/OnboardingScreen.tsx` | Onboarding / carrosséis / seletores | Candidato, condicionado aos gates |
| M | `src/screens/PaywallScreen.tsx` | Paywall / segurança comercial | Candidato, condicionado aos gates |
| M | `src/screens/PlanReadyScreen.tsx` | Plano / preview | Candidato, condicionado aos gates |
| M | `src/screens/SocialProofScreen.tsx` | Onboarding / carrosséis / seletores | Candidato, condicionado aos gates |
| M | `src/screens/__tests__/analyzingScreenHooksOrder.test.ts` | UI compartilhada / regressão | Candidato, condicionado aos gates |
| M | `src/screens/__tests__/onboardingNutritionRendering.test.ts` | Nutrição / preview dev | Candidato, condicionado aos gates |
| M | `src/screens/__tests__/paywallDevOverride.test.ts` | UI compartilhada / regressão | Candidato, condicionado aos gates |
| M | `src/screens/__tests__/paywallRedesignStructure.test.ts` | UI compartilhada / regressão | Candidato, condicionado aos gates |
| M | `src/screens/__tests__/workoutSwapFlow.test.ts` | UI compartilhada / regressão | Candidato, condicionado aos gates |
| M | `src/screens/nutrition/FoodSearchScreen.tsx` | Nutrição / preview dev | Candidato, condicionado aos gates |
| M | `src/screens/nutrition/NutritionGeneratingScreen.tsx` | Nutrição / preview dev | Candidato, condicionado aos gates |
| M | `src/screens/nutrition/NutritionProfileScreen.tsx` | Nutrição / preview dev | Candidato, condicionado aos gates |
| M | `src/screens/nutrition/NutritionShell.tsx` | Nutrição / preview dev | Candidato, condicionado aos gates |
| M | `src/screens/nutrition/__tests__/nutritionGenerationPresentation.test.ts` | Nutrição / preview dev | Candidato, condicionado aos gates |
| M | `src/screens/onboarding/AjFitProgressInterstitialScreen.tsx` | Onboarding / carrosséis / seletores | Candidato, condicionado aos gates |
| M | `src/screens/onboarding/EvolutionInterstitialScreen.tsx` | Onboarding / carrosséis / seletores | Candidato, condicionado aos gates |
| M | `src/screens/onboarding/GuidedWorkoutInterstitialScreen.tsx` | Onboarding / carrosséis / seletores | Candidato, condicionado aos gates |
| M | `src/screens/onboarding/HealthIntegrationOnboardingScreen.tsx` | Onboarding / carrosséis / seletores | Candidato, condicionado aos gates |
| M | `src/screens/onboarding/MethodologyInterstitialScreen.tsx` | Onboarding / carrosséis / seletores | Candidato, condicionado aos gates |
| M | `src/services/__tests__/nutritionNoticePresentation.test.ts` | Jotinha / notificações | Candidato, condicionado aos gates |
| M | `src/services/nutritionNoticePresentation.ts` | Jotinha / notificações | Candidato, condicionado aos gates |
| M | `src/services/userProfile.ts` | Elegibilidade / perfil | Candidato, condicionado aos gates |
| M | `src/theme/__tests__/sharedComponentsTheme.test.ts` | Tema / regressão | Candidato, condicionado aos gates |
| ?? | `assets/integrations/apple_health_1x1_192.png` | Saúde — asset requerido | Candidato, condicionado aos gates |
| ?? | `docs/Pagamento do Firebase_Relatórios, 2026-11-01 — 2026-11-30.csv` | Documentação financeira/operacional | EXCLUIR — somente local |
| ?? | `docs/audits/firebase-cost-and-scalability-audit.md` | Documentação financeira/operacional | EXCLUIR — somente local |
| ?? | `firestore-tests/minimumAge.rules.test.ts` | Cadastro / Firestore Rules | Candidato, condicionado aos gates |
| ?? | `functions/src/nutrition/__tests__/dietaryPatternEditing.test.ts` | Nutrição backend — teste | Candidato, condicionado aos gates |
| ?? | `src/components/aj/__tests__/ajTypedTextSkip.test.ts` | Jotinha / notificações | Candidato, condicionado aos gates |
| ?? | `src/components/aj/ajNotificationMotion.ts` | Jotinha / notificações | Candidato, condicionado aos gates |
| ?? | `src/components/dev/NutritionGenerationDevTools.tsx` | Nutrição / preview dev | Candidato, condicionado aos gates |
| ?? | `src/components/nutrition/NuGenerationRing.tsx` | Nutrição / preview dev | Candidato, condicionado aos gates |
| ?? | `src/components/nutrition/NutritionReadyNotification.tsx` | Jotinha / notificações | Candidato, condicionado aos gates |
| ?? | `src/components/nutrition/__tests__/nuGenerationMotion.test.ts` | Nutrição / preview dev | Candidato, condicionado aos gates |
| ?? | `src/components/nutrition/__tests__/nuGenerationRing.test.ts` | Nutrição / preview dev | Candidato, condicionado aos gates |
| ?? | `src/components/nutrition/nuGenerationMotion.ts` | Nutrição / preview dev | Candidato, condicionado aos gates |
| ?? | `src/components/onboarding/__tests__/selectionContrast.test.ts` | Onboarding / carrosséis / seletores | Candidato, condicionado aos gates |
| ?? | `src/components/onboarding/__tests__/useLoopingCarousel.test.ts` | Onboarding / carrosséis / seletores | Candidato, condicionado aos gates |
| ?? | `src/components/onboarding/useLoopingCarousel.ts` | Onboarding / carrosséis / seletores | Candidato, condicionado aos gates |
| ?? | `src/components/plan/JotinhaPlanDropdown.tsx` | Plano / preview | Candidato, condicionado aos gates |
| ?? | `src/components/plan/__tests__/planLockedPreviewScroll.test.ts` | Plano / preview | Candidato, condicionado aos gates |
| ?? | `src/components/ui/InAppNotificationBanner.tsx` | Jotinha / notificações | Candidato, condicionado aos gates |
| ?? | `src/components/ui/__tests__/circularProgressGeometry.test.ts` | UI compartilhada / regressão | Candidato, condicionado aos gates |
| ?? | `src/components/ui/circularProgressGeometry.ts` | UI compartilhada / regressão | Candidato, condicionado aos gates |
| ?? | `src/dev/nutrition/nutritionGenerationPreviewGate.ts` | Nutrição / preview dev | Candidato, condicionado aos gates |
| ?? | `src/dev/nutrition/nutritionGenerationPreviewSequence.ts` | Nutrição / preview dev | Candidato, condicionado aos gates |
| ?? | `src/dev/nutrition/useNutritionGenerationPreview.ts` | Nutrição / preview dev | Candidato, condicionado aos gates |
| ?? | `src/nutrition/ui/__tests__/foodPreferenceSelection.test.ts` | Nutrição / preview dev | Candidato, condicionado aos gates |
| ?? | `src/nutrition/ui/foodPreferenceSelection.ts` | Nutrição / preview dev | Candidato, condicionado aos gates |
| ?? | `src/screens/__tests__/planReadyNarrationTap.test.ts` | UI compartilhada / regressão | Candidato, condicionado aos gates |
| ?? | `src/screens/nutrition/__tests__/dietaryPatternEditing.test.ts` | Nutrição / preview dev | Candidato, condicionado aos gates |
| ?? | `src/services/__tests__/nutritionNoticeDelivery.test.ts` | Jotinha / notificações | Candidato, condicionado aos gates |

Novo nesta auditoria: `?? docs/audits/final-pre-publication-audit.md` — relatório autorizado; manter fora do índice. Nenhum outro arquivo foi criado nesta etapa.


## Anexo B — falhas da suíte padrão: comparação nominal

| # | Arquivo | Teste | Erro local (primeira linha) | Main |
|---|---|---|---|---|
| 1 | `loadProgress/__tests__/loadProgressWiring.test.ts` | real load-progress wiring publishes an invalidation only after the queued set write resolves | AssertionError: expected 3783 to be less than -1 | Mesma falha |
| 2 | `lib/__tests__/iosRestActivityStructure.test.ts` | versioned Live Activity extension does not add storage sharing or push entitlements preemptively | AssertionError: expected 'const {\n  createRunOncePlugin,\n  wi…' not to contain 'com.apple.security.application-groups' | Mesma falha |
| 3 | `lib/__tests__/premiumEntitlementPrecedence.test.ts` | FASE 6 — entitlement wins over commercial status (access side) status=grace_period with an active entitlement: resolveSubscriptionCenterModel reports hasPremiumAccess=true | AssertionError: expected 'billing_issue' to be 'grace_period' // Object.is equality | Mesma falha |
| 4 | `lib/__tests__/workoutLogicIntact.test.ts` | WorkoutScreen source — 7B + 7C strings fully migrated (positive guard) raw literal "REGISTRADO" has been removed | AssertionError: expected 'import { useEffect, useMemo, useRef, …' not to contain 'REGISTRADO' | Mesma falha |
| 5 | `state/__tests__/restLiveActivityIntegrationStructure.test.ts` | RestSessionContext live transition wiring keeps completed cardio visible until the final workout CTA | AssertionError: expected 'const runWorkoutCompletion = (\n    r…' to contain 'if (!hasCardioFinisher) endWorkoutSes…' | Mesma falha |
| 6 | `screens/__tests__/editProfileFixedLayout.test.ts` | EditProfileScreen fixed layout keeps the form and save action in a non-scrolling safe-area layout | AssertionError: expected 'import { useCallback, useEffect, useM…' not to contain 'ScrollView' | Mesma falha |
| 7 | `screens/__tests__/editProfileFixedLayout.test.ts` | EditProfileScreen fixed layout anchors the footer within the available height instead of pushing it below the viewport | AssertionError: expected 'import { useCallback, useEffect, useM…' to contain 'footer: {\n    flex: 1,\n    minHeigh…' | Mesma falha |
| 8 | `screens/__tests__/healthIntegrationScreenStructure.test.ts` | HealthIntegrationScreen — platform isolation (no iOS copy on Android, no Android copy on iOS) only shows the iOS "cannot verify permission" notice behind an explicit iOS check | AssertionError: expected -1 to be greater than -1 | Mesma falha |
| 9 | `screens/__tests__/healthIntegrationScreenStructure.test.ts` | HealthIntegrationScreen — platform isolation (no iOS copy on Android, no Android copy on iOS) never presents OS authorization as "granted" for iOS — permissionsRequested is treated as non-committal | AssertionError: expected 'import { useEffect, useState } from \…' to contain 'connected.iosPermissionNotice' | Mesma falha |
| 10 | `screens/__tests__/healthIntegrationScreenStructure.test.ts` | HealthIntegrationScreen — disconnect requires explicit confirmation never calls disconnect() directly from the disconnect row — it only opens a confirmation sheet | AssertionError: expected 'accessibilityLabel={t(\'health:connec…' to contain 'setConfirmingDisconnect(true)' | Mesma falha |
| 11 | `screens/__tests__/migratedScreensLifecycle.test.ts` | EditProfileScreen — draft resets explicitly per session, not via unmount imports useScreenFocusEffect and resets every draft field on activation | AssertionError: expected 'useScreenFocusEffect(() => {\n    set…' to contain 'setBirthDay(initialDate.day)' | Mesma falha |
| 12 | `screens/__tests__/premiumCommercialContextFase6.test.ts` | FASE 6 — SubscriptionCenterScreen already correctly separates access from commercial presentation (audited, not rewritten) billing_issue/grace_period route to the real subscription management flow (manageSubscription), not an invented destination | AssertionError: expected 'import { useCallback, useMemo, useSta…' to contain 'managePayment' | Mesma falha |
| 13 | `screens/__tests__/restOverlayNextExerciseStructure.test.ts` | WorkoutScreen rest overlay — nextSet vs nextExercise is a single decision (E) computes the next-exercise lookup exactly once, feeding both the Live Activity call site and the in-app one | AssertionError: expected +0 to be 1 // Object.is equality | Mesma falha |
| 14 | `screens/__tests__/restOverlayNextExerciseStructure.test.ts` | WorkoutScreen rest overlay — nextSet vs nextExercise is a single decision completeSet feeds the shared lookup into the Live Activity decision | AssertionError: expected 'const completeSet = () => {\n    cons…' to contain 'nextExerciseContext(setIdx, ex.sets.l…' | Mesma falha |
| 15 | `screens/__tests__/restOverlayNextExerciseStructure.test.ts` | WorkoutScreen rest overlay — nextSet vs nextExercise is a single decision restNextAction rebuilds the same decision from the authoritative, restorable rest record (not fresh component state) | AssertionError: expected -1 to be greater than -1 | Mesma falha |
| 16 | `screens/__tests__/restOverlayNextExerciseStructure.test.ts` | WorkoutScreen rest overlay — nextSet vs nextExercise is a single decision passes the decision down to RestOverlay as a single prop, not re-derived props | AssertionError: expected 'import { useEffect, useMemo, useRef, …' to contain 'nextAction={restNextAction}' | Mesma falha |
| 17 | `screens/__tests__/restOverlayNextExerciseStructure.test.ts` | WorkoutScreen rest overlay — button label and next-exercise indicator derives nextExerciseAction only from the shared nextAction decision, never standalone | AssertionError: expected 'function RestOverlay({\n  remainingSe…' to contain 'nextAction?.nextAction === REST_ACTIV…' | Mesma falha |
| 18 | `screens/__tests__/restOverlayNextExerciseStructure.test.ts` | WorkoutScreen rest overlay — button label and next-exercise indicator (B) the last set of an exercise (with another exercise left) switches the label and shows the next exercise | AssertionError: expected 'function RestOverlay({\n  remainingSe…' to contain '{nextExerciseAction && (' | Mesma falha |


## Anexo C — falhas adicionais nas execuções com emuladores

Os caminhos abaixo são relativos a src/ do respectivo aplicativo/backend. Primeiras mensagens são resumidas; erros de ambiente são identificados separadamente na seção 9.

| Suíte | Arquivo | Teste | Primeira mensagem / classificação |
|---|---|---|---|
| App ampliado | `services/__tests__/accountDeletionReauth.password.emulator.integration.test.ts` | startAccountDeletionReauthentication(password) — real Auth Emulator, real wrapper code a real, currently-linked password user reauthenticates successfully through the unmodified app code path | FirebaseError: Firebase: Error (auth/network-request-failed). — ambiente, repetição 5/5 aprovada |
| App ampliado | `services/__tests__/accountDeletionReauth.password.emulator.integration.test.ts` | startAccountDeletionReauthentication(password) — real Auth Emulator, real wrapper code wrong password surfaces WRONG_PASSWORD, not a silent generic loop | FirebaseError: Firebase: Error (auth/network-request-failed). — ambiente, repetição 5/5 aprovada |
| App ampliado | `services/__tests__/accountDeletionReauth.scenarios.emulator.integration.test.ts` | Account deletion — controlled scenario reproduction (Auth Emulator) Cenário A — fresh auth: needsAccountDeletionReauthentication() resolves false, reauth screen is skipped | FirebaseError: Firebase: Error (auth/network-request-failed). — ambiente, repetição 5/5 aprovada |
| App ampliado | `services/__tests__/accountDeletionReauth.scenarios.emulator.integration.test.ts` | Account deletion — controlled scenario reproduction (Auth Emulator) Cenário B (client half) — stale client auth + correct password: reauth is required, succeeds, auth_time becomes fresh again | FirebaseError: Firebase: Error (auth/network-request-failed). — ambiente, repetição 5/5 aprovada |
| App ampliado | `services/__tests__/accountDeletionReauth.scenarios.emulator.integration.test.ts` | Account deletion — controlled scenario reproduction (Auth Emulator) Cenário C — stale client auth + wrong password: reauth is required and fails with WRONG_PASSWORD, nothing proceeds | FirebaseError: Firebase: Error (auth/network-request-failed). — ambiente, repetição 5/5 aprovada |
| App ampliado | `services/__tests__/firstProgramGeneration.integration.test.ts` | First program generation — real device regression, real Firestore Emulator onboarding answers → persist → load → automatic reconciliation → SUCCESS, even before email verification | AssertionError: expected 3 to be 7 // Object.is equality — também falha na main |
| App ampliado | `services/__tests__/firstProgramGeneration.integration.test.ts` | First program generation — real device regression, real Firestore Emulator 10C catalog race INITIALIZE A→B persists only backend canonical B and its identities | AssertionError: expected 'wp_1a98b4a2' to be '' // Object.is equality — também falha na main |
| App ampliado | `services/__tests__/firstProgramGeneration.integration.test.ts` | First program generation — real device regression, real Firestore Emulator 10C INITIALIZE fails closed before persistence when canonical is missing | Error: promise resolved "{ status: 'SUCCESS', …(2) }" instead of rejecting — também falha na main |
| App ampliado | `services/__tests__/firstProgramGeneration.integration.test.ts` | First program generation — real device regression, real Firestore Emulator same scenario succeeds identically once the account IS email-verified (no regression for the happy path) | AssertionError: expected 'T092' to be 'T003' // Object.is equality — também falha na main |
| App ampliado | `services/__tests__/nutritionClientJourney.emulator.integration.test.ts` | Nutrition client journey (Firestore Emulator + Rules) persists profile, actual intake and favorites independently from the recommended plan | FirebaseError: 7 PERMISSION_DENIED:  — também falha na main |
| App ampliado | `services/__tests__/preparedWorkoutProgramConcurrency.integration.test.ts` | prepared-persist + automatic_reconciliation concurrency — real Firestore Emulator a fingerprint mismatch (prepared computed for different answers) discards prepared and regenerates authoritatively — no wrong plan persisted | AssertionError: expected 21 to be greater than 21 — também falha na main |
| App ampliado | `services/__tests__/prescriptionEvolution.integration.test.ts` | Prescription Evolution Engine (Fase 3) — real Firestore Emulator integration LEVEL_PROMOTION: Beginner -> Intermediate preserves frequency=4 and never writes/activates anything | AssertionError: expected 'FAILED' to be 'SUCCESS' // Object.is equality — também falha na main |
| App ampliado | `services/__tests__/workoutLifecycleApplication.integration.test.ts` | Fase 4 Lifecycle Orchestrator — real Firestore Emulator integration 8B real finish → schedule → V2 orchestrator creates pending without UI mount or V1 mutation | AssertionError: expected undefined to be 'LEVEL_PROMOTION' // Object.is equality — também falha na main |
| App ampliado | `services/__tests__/workoutLifecycleApplication.integration.test.ts` | Fase 4 Lifecycle Orchestrator — real Firestore Emulator integration 10C PREPARE level promotion persists backend canonical B in pending evolution | AssertionError: expected 'PREPARATION_FAILED' to be 'PREPARED' // Object.is equality — também falha na main |
| App ampliado | `services/__tests__/workoutLifecycleApplication.integration.test.ts` | Fase 4 Lifecycle Orchestrator — real Firestore Emulator integration 10C ADAPT activation persists backend canonical B, never local candidate A | AssertionError: expected 'FAILED' to be 'SUCCESS' // Object.is equality — também falha na main |
| App ampliado | `services/__tests__/workoutLifecycleApplication.integration.test.ts` | Fase 4 Lifecycle Orchestrator — real Firestore Emulator integration 8B legacy-only cold/post-workout race converges to one V2 baseline before progression authority runs | AssertionError: expected undefined to be 'LEVEL_PROMOTION' // Object.is equality — também falha na main |
| App ampliado | `services/__tests__/workoutLifecycleApplication.integration.test.ts` | Fase 4 Lifecycle Orchestrator — real Firestore Emulator integration 10C MIGRATE catalog race installs and points lifecycle at backend canonical B | FirebaseError: 7 PERMISSION_DENIED:  — também falha na main |
| App ampliado | `services/__tests__/workoutLifecycleApplication.integration.test.ts` | Fase 4 Lifecycle Orchestrator — real Firestore Emulator integration §98-101 BR: earned cycle E2E — prepare, first defer, second defer, auto-activate, history intact | AssertionError: expected 'PREPARATION_FAILED' to be 'PREPARED' // Object.is equality — também falha na main |
| App ampliado | `services/__tests__/workoutLifecycleApplication.integration.test.ts` | Fase 4 Lifecycle Orchestrator — real Firestore Emulator integration §40/§110 manual activation is idempotent — two concurrent START calls converge on one transition | Error: setup failed — também falha na main |
| App ampliado | `services/__tests__/workoutLifecycleApplication.integration.test.ts` | Fase 4 Lifecycle Orchestrator — real Firestore Emulator integration 8B crash boundary: durable earned fact without pending target is prepared exactly once by reconciliation | Error: setup failed — também falha na main |
| App ampliado | `services/__tests__/workoutLifecycleApplication.integration.test.ts` | Fase 4 Lifecycle Orchestrator — real Firestore Emulator integration §104-105 BS: Motivational Renewal E2E — same level, earned-cycle count untouched, no CYCLE_COMPLETED artifact, new fresh Program Instance | AssertionError: expected 'PREPARATION_FAILED' to be 'PREPARED' // Object.is equality — também falha na main |
| App ampliado | `services/__tests__/workoutLifecycleApplication.integration.test.ts` | Fase 4 Lifecycle Orchestrator — real Firestore Emulator integration §106 Program Adaptation E2E — preserves career level and TrainingCycle, activates immediately, no deferral | AssertionError: expected 'FAILED' to be 'SUCCESS' // Object.is equality — também falha na main |
| App ampliado | `services/__tests__/workoutLifecycleApplication.integration.test.ts` | Fase 4 Lifecycle Orchestrator — real Firestore Emulator integration frequency 4→5→4 uses ADAPT, preserves history/old instances and reconciles ScheduleConfig | AssertionError: expected 'FAILED' to be 'SUCCESS' // Object.is equality — também falha na main |
| App ampliado | `services/__tests__/workoutLifecycleApplication.integration.test.ts` | Fase 4 Lifecycle Orchestrator — real Firestore Emulator integration §113 adaptation is idempotent under retry — same idempotencyKey converges on one Program Instance | AssertionError: expected 'FAILED' to be 'SUCCESS' // Object.is equality — também falha na main |
| App ampliado | `services/__tests__/workoutLifecycleApplication.integration.test.ts` | Fase 4 Lifecycle Orchestrator — real Firestore Emulator integration adaptation invalidates READY/DEFERRED(0) and does not carry an old instance earned fact forward | AssertionError: expected 'PREPARATION_FAILED' to be 'PREPARED' // Object.is equality — também falha na main |
| App ampliado | `services/__tests__/workoutLifecycleApplication.integration.test.ts` | Fase 4 Lifecycle Orchestrator — real Firestore Emulator integration adaptation invalidates READY/DEFERRED(1) and does not carry an old instance earned fact forward | AssertionError: expected 'PREPARATION_FAILED' to be 'PREPARED' // Object.is equality — também falha na main |
| App ampliado | `services/__tests__/workoutLifecycleApplication.integration.test.ts` | Fase 4 Lifecycle Orchestrator — real Firestore Emulator integration adaptation invalidates READY/DEFERRED(2) and does not carry an old instance earned fact forward | AssertionError: expected 'PREPARATION_FAILED' to be 'PREPARED' // Object.is equality — também falha na main |
| App ampliado | `services/__tests__/workoutLifecycleApplication.integration.test.ts` | Fase 4 Lifecycle Orchestrator — real Firestore Emulator integration Fase 8A P0 — adaptation resets only the progression window and the new ProgramInstance progresses independently | AssertionError: expected 'FAILED' to be 'SUCCESS' // Object.is equality — também falha na main |
| App ampliado | `services/__tests__/workoutLifecycleApplication.integration.test.ts` | Fase 4 Lifecycle Orchestrator — real Firestore Emulator integration Fase 8A — a user starting Intermediate earns C1..C4 exactly once and C4 promotes to Advanced | Error: PHASE8A_INTERMEDIATE_ACTIVATE_FAILED — também falha na main |
| App ampliado | `services/__tests__/workoutLifecycleApplication.integration.test.ts` | Fase 4 Lifecycle Orchestrator — real Firestore Emulator integration QA_TRANSITION — real pipeline, eligibility bypassed (docs/workout-lifecycle/v2/qa/) BEGINNER account with zero real history: QA prepare -> real INTERMEDIATE pending, canonical prescription, old ProgramInstance untouched until activation | AssertionError: expected 'PREPARATION_FAILED' to be 'PREPARED' // Object.is equality — também falha na main |
| App ampliado | `services/__tests__/workoutLifecycleApplication.integration.test.ts` | Fase 4 Lifecycle Orchestrator — real Firestore Emulator integration QA_TRANSITION — real pipeline, eligibility bypassed (docs/workout-lifecycle/v2/qa/) PREPARE identity single-source-of-truth (root-cause fix, docs/workout-lifecycle/v2/qa/) write Pending -> fresh read from Firestore -> recompute identity from the exact read-back plan -> matches the frozen targetContentIdentity, and ACTIVATE is authorized (root-cause regression, item 8) | AssertionError: expected 'PREPARATION_FAILED' to be 'PREPARED' // Object.is equality — também falha na main |
| App ampliado | `services/__tests__/workoutLifecycleApplication.integration.test.ts` | Fase 4 Lifecycle Orchestrator — real Firestore Emulator integration QA_TRANSITION — real pipeline, eligibility bypassed (docs/workout-lifecycle/v2/qa/) PREPARE identity single-source-of-truth (root-cause fix, docs/workout-lifecycle/v2/qa/) targetPrescriptionIdentity equals plan.planId on the plan actually read back from Firestore (item 4) | AssertionError: expected 'PREPARATION_FAILED' to be 'PREPARED' // Object.is equality — também falha na main |
| App ampliado | `services/__tests__/workoutLifecycleApplication.integration.test.ts` | Fase 4 Lifecycle Orchestrator — real Firestore Emulator integration QA_TRANSITION — real pipeline, eligibility bypassed (docs/workout-lifecycle/v2/qa/) PREPARE identity single-source-of-truth (root-cause fix, docs/workout-lifecycle/v2/qa/) targetProgramInstanceId is a pure function of idempotencyKey, unaffected by plan content — unchanged by this fix (item 5) | AssertionError: expected 'PREPARATION_FAILED' to be 'PREPARED' // Object.is equality — também falha na main |
| App ampliado | `services/__tests__/workoutLifecycleApplication.integration.test.ts` | Fase 4 Lifecycle Orchestrator — real Firestore Emulator integration QA_TRANSITION — real pipeline, eligibility bypassed (docs/workout-lifecycle/v2/qa/) PREPARE identity single-source-of-truth (root-cause fix, docs/workout-lifecycle/v2/qa/) permanent telemetry never fires for a freshly-prepared Pending (docs/workout-lifecycle/v2/qa/) | AssertionError: expected 'PREPARATION_FAILED' to be 'PREPARED' // Object.is equality — também falha na main |
| App ampliado | `services/__tests__/workoutLifecycleApplication.integration.test.ts` | Fase 4 Lifecycle Orchestrator — real Firestore Emulator integration QA_TRANSITION — real pipeline, eligibility bypassed (docs/workout-lifecycle/v2/qa/) PREPARE identity single-source-of-truth (root-cause fix, docs/workout-lifecycle/v2/qa/) permanent telemetry fires for a legacy Pending whose targetContentIdentity predates this fix — existing broken Pending (docs/workout-lifecycle/v2/qa/) | Error: setup failed — também falha na main |
| App ampliado | `services/__tests__/workoutLifecycleApplication.integration.test.ts` | Fase 4 Lifecycle Orchestrator — real Firestore Emulator integration QA_TRANSITION — real pipeline, eligibility bypassed (docs/workout-lifecycle/v2/qa/) root-cause fix — versions key-order canonicalization survives a real Firestore round trip (docs/workout-lifecycle/v2/qa/) a Pending whose persisted 'plan.versions' has a DIFFERENT (but content-identical) key order than what PREPARE originally hashed still activates — this is the exact real-device failure mode for wpe_e3c68302, reproduced via a real Firestore write/read, not an in-memory object | AssertionError: expected 'PREPARATION_FAILED' to be 'PREPARED' // Object.is equality — também falha na main |
| App ampliado | `services/__tests__/workoutLifecycleApplication.integration.test.ts` | Fase 4 Lifecycle Orchestrator — real Firestore Emulator integration QA_TRANSITION — real pipeline, eligibility bypassed (docs/workout-lifecycle/v2/qa/) root-cause fix — versions key-order canonicalization survives a real Firestore round trip (docs/workout-lifecycle/v2/qa/) the permanent 'pending_content_identity_inconsistent' telemetry never fires for this reordered-but-content-identical case (it is no longer an inconsistency) | AssertionError: expected 'PREPARATION_FAILED' to be 'PREPARED' // Object.is equality — também falha na main |
| App ampliado | `services/__tests__/workoutLifecycleApplication.integration.test.ts` | Fase 4 Lifecycle Orchestrator — real Firestore Emulator integration QA_TRANSITION — real pipeline, eligibility bypassed (docs/workout-lifecycle/v2/qa/) root-cause fix — versions key-order canonicalization survives a real Firestore round trip (docs/workout-lifecycle/v2/qa/) a GENUINE content change to 'versions' (not just reordering) is still detected and fails authorization closed — canonicalization never weakens the real check | AssertionError: expected 'PREPARATION_FAILED' to be 'PREPARED' // Object.is equality — também falha na main |
| App ampliado | `services/__tests__/workoutLifecycleConcurrency.integration.test.ts` | Fase 6 — Lifecycle concurrency races (real Firestore Emulator) 8B Prepare vs Prepare / simultaneous progression converges on one earned fact and one target | AssertionError: expected [ 'PREPARED', 'ALREADY_PENDING' ] to include 'PREPARATION_FAILED' — também falha na main |
| App ampliado | `services/__tests__/workoutLifecycleConcurrency.integration.test.ts` | Fase 6 — Lifecycle concurrency races (real Firestore Emulator) §44/AE Defer vs Defer: two concurrent calls consume exactly one deferral, never two | Error: setup failed: PREPARATION_FAILED — também falha na main |
| App ampliado | `services/__tests__/workoutLifecycleConcurrency.integration.test.ts` | Fase 6 — Lifecycle concurrency races (real Firestore Emulator) §42/AD Start vs Defer: concurrent activation and deferral resolve to one safe final state | Error: setup failed: PREPARATION_FAILED — também falha na main |
| App ampliado | `services/__tests__/workoutLifecycleConcurrency.integration.test.ts` | Fase 6 — Lifecycle concurrency races (real Firestore Emulator) §43/AF Manual vs Auto activation race converges on exactly one effective activation | Error: setup failed: PREPARATION_FAILED — também falha na main |
| App ampliado | `services/__tests__/workoutLifecycleConcurrency.integration.test.ts` | Fase 6 — Lifecycle concurrency races (real Firestore Emulator) VG-G2 Defer vs Auto-Activate: concurrent defer and deadline auto-activation resolve to one safe final state | Error: setup failed: PREPARATION_FAILED — também falha na main |
| App ampliado | `services/__tests__/workoutLifecycleConcurrency.integration.test.ts` | Fase 6 — Lifecycle concurrency races (real Firestore Emulator) 8B Auto vs Auto cold-start reconciliation converges on one activation event | Error: setup failed: PREPARATION_FAILED — também falha na main |
| App ampliado | `services/__tests__/workoutLifecycleLongRun.integration.test.ts` | Phase 10D-V2 — long-run lifecycle journeys (real Firestore Emulator) VG-H: full Beginner -> Intermediate -> Advanced long-run journey never dead-ends or corrupts identity | Error: prepareEvolution did not PREPARE (got PREPARATION_FAILED) — the real backend did not grant eligibility yet — também falha na main |
| App ampliado | `services/__tests__/workoutLifecycleLongRun.integration.test.ts` | Phase 10D-V2 — long-run lifecycle journeys (real Firestore Emulator) VG-J: Motivational Renewal never counts as earned, and 3 earned + 1 renewal never unlocks Advanced | Error: prepareEvolution did not PREPARE (got PREPARATION_FAILED) — the real backend did not grant eligibility yet — também falha na main |
| App ampliado | `services/__tests__/workoutLifecycleLongRun.integration.test.ts` | Phase 10D-V2 — long-run lifecycle journeys (real Firestore Emulator) VG-F (dynamic): a real inactivity pause and resume never leaks credit across the boundary or invents active days | Error: prepareEvolution did not PREPARE (got PREPARATION_FAILED) — the real backend did not grant eligibility yet — também falha na main |
| App ampliado | `services/__tests__/workoutProgramRestSeconds.integration.test.ts` | restSeconds persistence — real Firestore Emulator integration (9) a newly generated program persists restSeconds on every exercise, exactly as composed | AssertionError: expected undefined to be defined — também falha na main |
| Backend, repetição configurada | `workoutLifecycle/__tests__/authorizeMutation.integration.test.ts` | Workout Lifecycle authority — real Firestore Emulator INITIALIZE seals the three-day conditioning plan with typed interval cycles | AssertionError: expected undefined to match object { cycles: 8 } — também falha na main |
| Backend, repetição configurada | `workoutLifecycle/__tests__/authorizeMutation.integration.test.ts` | Workout Lifecycle authority — real Firestore Emulator persistLifecycleActivationV127 — Fase 16 backend-authoritative v1.27 ADAPT/ACTIVATE v2 ADAPT is completely unaffected — still returns a grant, never the persisted shape | Error: weekly_days_outside_level_bounds — também falha na main |

Flags do app ampliado: `ACCOUNT_DELETION_PASSWORD_REAUTH_EMULATOR_INTEGRATION=1`, `ACCOUNT_DELETION_SCENARIOS_EMULATOR_INTEGRATION=1`, `FIRST_PROGRAM_GENERATION_INTEGRATION=1`, `LIFECYCLE_APPLICATION_INTEGRATION=1`, `LONG_RUN_JOURNEY_INTEGRATION=1`, `NUTRITION_DIARY_MANUAL_CONCURRENCY_INTEGRATION=1`, `ONBOARDING_NUTRITION_INTEGRATION=1`, `ONBOARDING_SIGNUP_LIFECYCLE_INTEGRATION=1`, `PILOT_HOMOLOGATION_INTEGRATION=1`, `PREPARED_WORKOUT_PROGRAM_CONCURRENCY_INTEGRATION=1`, `PRESCRIPTION_EVOLUTION_INTEGRATION=1`, `PROGRESSION_V2_INTEGRATION=1`, `QUESTIONNAIRE_LOAD_INTEGRATION=1`, `SCHEDULE_CONFIG_RECONCILIATION_INTEGRATION=1`, `SCHEDULE_MISSED_SESSION_CONCURRENCY_INTEGRATION=1`, `SOCIAL_REGISTRATION_RECOVERY_INTEGRATION=1`, `WORKOUT_EXECUTION_INTEGRATION=1`, `WORKOUT_LIFECYCLE_INTEGRATION=1`, `WORKOUT_PROGRAM_REST_SECONDS_INTEGRATION=1`, `WORKOUT_RECONCILIATION_INTEGRATION=1`.

Flags backend habilitadas: `ADAPT_CEILING_INTEGRATION=1`, `ADVANCED_SESSION_PROGRESSION_INTEGRATION=1`, `AUTH_DELETION_INTEGRATION=1`, `CAMPAIGN_INTEGRATION=1`, `COMMERCIAL_GATE_INTEGRATION=1`, `COMPLETE_WORKOUT_CARDIO_INTEGRATION=1`, `EARN_AUTHORITY_PARITY_INTEGRATION=1`, `EXERCISE_SUBSTITUTION_INTEGRATION=1`, `EXTERNAL_WORKOUT_ACTION_INTEGRATION=1`, `FAULT_INJECTION_INTEGRATION=1`, `FINALIZE_WORKOUT_SESSION_INTEGRATION=1`, `FIRESTORE_CLEANUP_INTEGRATION=1`, `FREE_SESSION_SELECTION_INTEGRATION=1`, `INSTALL_ACTIVE_WORKOUT_PROGRAM_INTEGRATION=1`, `ISSUE_WORKOUT_ACTION_CAPABILITY_INTEGRATION=1`, `PUSH_FOUNDATION_INTEGRATION=1`, `REQUIRE_RECENT_AUTH_PASSWORD_INTEGRATION=1`, `SERVER_EVALUATE_PROGRESSION_INTEGRATION=1`, `WORKOUT_LIFECYCLE_AUTHORITY_INTEGRATION=1`.

Flags backend desabilitadas por restrição/serviço indisponível: `ACCOUNT_DELETION_RECONCILIATION_INTEGRATION=0`, `BACKEND_AUTONOMY_INTEGRATION=0`, `PHOTO_VAULT_KMS_INTEGRATION=0`, `RETAINED_DATA_INTEGRATION=0`, `STORAGE_CLEANUP_INTEGRATION=0`, `SUPPORT_V2_INTEGRATION=0`, `VAULT_KEY_DESTRUCTION_INTEGRATION=0`. `NUTRITION_REAL_AI_SMOKE=0`; sem testes de IA/KMS externos.
