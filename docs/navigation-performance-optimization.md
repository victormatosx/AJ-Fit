# Otimização local da navegação principal

Implementação de 18/12/2026. Escopo concluído nesta entrega, sem trocar o
roteador, criar cache global, adicionar dependências ou reorganizar listeners.
A instrumentação anterior continua desabilitada por padrão.

## Causas corrigidas e comportamento

| Antes | Agora |
| --- | --- |
| Navbar só mudava visualmente junto com a seleção global | `Pressable` mostra o fundo de pressionamento imediatamente no seu próprio estado. Ícone, indicador e seleção acessível continuam ligados à aba confirmada. Só `onPress` navega; cancelar o gesto remove o feedback sem selecionar |
| Primeira ativação de um wrapper já existente podia commitar `null`, esperar um efeito e montar depois | A decisão de montagem participa do render atual. O estado permanente é ajustado antes do commit; o primeiro commit ativo já inclui a tela |
| Telas persistentes eram renderizadas de novo com JSX/closures reconstruídos pelo shell | Uma barreira `memo` compara tipo, key e todas as props, incluindo callbacks. Callbacks de destinos estáticos e projeções relevantes foram estabilizados. Props equivalentes reaproveitam o conteúdo |
| Projeção de frequência em snapshot e alvo de adiantamento eram recriados em trocas de aba | Mesmas projeções memoizadas, invalidadas por dados/identidade/dia no timezone correspondente; nenhuma política de persistência mudou |
| Loader de prescrição podia substituir Home com plano válido durante revalidação | Home mantém o plano resolvido; as condições autoritativas de agenda e ações continuam sendo encaminhadas normalmente |
| Revalidação de fontes nutricionais podia substituir toda a apresentação já resolvida por skeleton | Um latch local e vinculado ao UID mantém a apresentação resolvida durante a revalidação. Snapshots novos, inclusive vazios/deletados, continuam vencendo. Flags ainda não resolvidas falham fechadas |
| `refresh` de pesos mudava quando `resolvedUid` mudava, repetindo a carga inicial; mount e foco também podiam sobrepor consultas | Callback depende somente do UID, com ref para resolução. Solicitações concorrentes compartilham a consulta em andamento dentro desta instância; notificação de escrita confirmada força leitura mais recente |
| Retorno de uma query antiga podia competir com a identidade mais recente | Token de sequência, UID proprietário e cleanup rejeitam resultados antigos. Dados anteriores ficam ocultos imediatamente na troca de UID |
| Treino sem primeiro plano podia deixar o slot vazio | Usa o loading já existente enquanto não houver plano, sem iniciar treino, geração ou consultas adicionais |

Não foram adicionados delays, transições, timers, ripple ou animações para
ocultar trabalho. As telas principais continuam com a política de keep-alive
anterior. Nenhuma tela é congelada: estado interno, contexto, dados novos e
efeitos de foco continuam passando pela memoização. Alterar key continua
produzindo o remount necessário, inclusive em fronteiras de identidade.

O AppShell ainda executa seu render superficial ao trocar `tab`. A melhoria
principal é evitar que isso reconstrua os subtrees pesados das telas com
entradas equivalentes. Não foi extraído um novo sistema de navegação nem
foram memoizadas indiscriminadamente todas as estruturas do app.

## Arquivos desta implementação

- `src/components/navigation/PersistentScreen.tsx`: montagem no commit inicial
  e barreira de memoização sem novo host view.
- `src/components/navigation/ScreenContent.tsx`: comparação rasa segura de
  elementos/props/keys; não ignora funções nem bloqueia contexto.
- `src/screens/AppShell.tsx`: Navbar memoizada, feedback de pressionamento,
  callbacks estáveis, projeções de apresentação memoizadas, preservação do
  plano válido e fallback existente de Treino sem plano.
- `src/hooks/useHealthWeightSamples.ts`: callback estável, deduplicação local
  em andamento, refresh após escrita e guardas de identidade/cleanup.
- `src/screens/nutrition/NutritionShell.tsx`: retenção local da apresentação
  resolvida por UID durante revalidação, sem alterar as assinaturas.
- Quatro arquivos novos de testes: `screenContent.test.ts`,
  `persistentScreenActivation.test.ts`, `useHealthWeightSamples.test.ts` e
  `navigationOptimizationStructure.test.ts`.
- Testes estruturais existentes de navegação, Segurança, Assinaturas, Suporte,
  Evolução, integração de Saúde e montagem: as verificações foram ajustadas
  para callbacks estáveis em vez de exigir closures inline. Destinos,
  condições de autorização e política de sessão continuam verificados.

As alterações locais anteriores, inclusive instrumentação e componentes de
Nutrição, foram preservadas. Não foram alterados manifests, lockfile,
dependências, app/EAS config, Firebase, regras, índices, autenticação ou cofre.
Não houve commit, push, deploy ou publicação.

## Prewarm

Não se adicionou Treino/Nutrição à fila. A montagem extra foi removida sem
antecipar os respectivos custos. Em particular, montar NutritionShell cedo
também antecipa várias assinaturas e leituras, sem evidência de que esse custo
compense. A fila atual e os eventos diagnósticos permanecem iguais. Não há
uma segunda agenda de prewarm nem aumento de árvores nativas mantidas vivas.

## Evidências e medições

Um ensaio local controlado comparou a cópia anterior de PersistentScreen com
a implementação atual usando React 19.2.3 e o react-test-renderer 19.2.3 já
presente no ambiente, com host nativo simulado. Nenhuma dependência foi
adicionada para esse ensaio. Resultado de uma execução por implementação:

| Observação no ensaio React | Antes | Agora |
| --- | ---: | ---: |
| Commits na primeira ativação do wrapper existente | 2 | 1 |
| Renders adicionais do conteúdo numa atualização do pai com props equivalentes | 1 | 0 |
| Montagens do conteúdo ao ativar, ocultar e retornar | 1 | 1 |
| Ativações/cleanups de foco no mesmo percurso | 2 / 2 | 2 / 2 |
| Estado interno atualizado enquanto oculto | Sim | Sim |

Essas contagens são observações de ciclo de vida React em host simulado,
**não são medições de latência nativa, FPS, memória ou fluidez**. Não estimam
o ganho em ms do AppShell completo. O renderer avisa que está deprecated;
ele foi usado apenas como verificação local complementar, não como nova
dependência da suíte ou do aplicativo.

A consulta redundante e suas condições de corrida foram verificadas com
Promises controladas: mount/foco compartilham uma leitura, a resolução não
inicia outra leitura, uma escrita durante a consulta inicia uma mais recente
e o resultado antigo não vence. Isso não é medição de custo faturado Firebase.

Metro consultado: `127.0.0.1:8081/json/list` retornou `[]`. `adb devices` não
listou dispositivos. Não foi feita coleta real de toque→pixel, nem obtidos
mediana/p95/p99 nativos. Portanto, não se declara a meta de 50/100 ms cumprida.

## Validação automatizada

- 16 testes novos cobrem equivalência de props/keys/callbacks, ativação sem
  efeito adicional, acessibilidade oculta, prewarm inativo, gesto/seleção,
  revalidação, respostas fora de ordem, troca de UID e replay do Strict Mode.
- Suíte ampla sem `*.integration.test.ts`: 686 arquivos, **9.494 testes
  aprovados, 17 ignorados e zero falhas**.
- `npm run typecheck`: aprovado.
- ESLint dos arquivos novos e de produção alterados: zero erros; três
  warnings preexistentes em AppShell/NutritionShell, fora das alterações.
- `git diff --check`: aprovado.

Testes de integração Firebase e testes visuais nativos não foram executados.
Os tempos de execução dos testes não foram usados como métricas de navegação.

## Validação prática restante

No dispositivo, verificar primeira visita e retorno em todas as cinco abas,
toques rápidos, pressionar/arrastar para cancelar, dados atualizando/offline,
treino minimizado/descanso, geração nutricional, cofre e logout/login.
Estado de séries, cronômetros e ações de agenda devem continuar corretos.

Se quiser capturar eventos, os controles já entregues estão em
`docs/navigation-performance-phase1.md`. A flag continua desligada por padrão;
não é necessário habilitá-la para sentir a melhoria.

A montagem inicial de árvores pesadas, respostas grandes que demandam trabalho
síncrono, atualizações relevantes de contexto e tarefas legítimas da sessão
ainda têm custo. Não foram congeladas telas, pausados cronômetros ou removidos
listeners para fabricar o resultado. Dispositivo e build determinam a latência
final, sobretudo na primeira visita.
