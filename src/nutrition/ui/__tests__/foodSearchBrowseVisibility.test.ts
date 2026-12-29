import { describe, expect, it } from 'vitest';
import { shouldShowBrowseSuggestions } from '../foodSearchBrowseVisibility';

describe('shouldShowBrowseSuggestions — Etapa 12 (mostrar Recentes e Frequentes com estado de interação persistente, não foco instantâneo)', () => {
  it('campo vazio, sem interação ainda (tela recém-aberta): nunca mostra', () => {
    expect(shouldShowBrowseSuggestions({ trimmedTextLength: 0, hasInteractedWithSearch: false, hasBrowseContent: true })).toBe(false);
  });

  it('usuário toca no campo vazio pela primeira vez (hasInteractedWithSearch vira true): mostra imediatamente', () => {
    expect(shouldShowBrowseSuggestions({ trimmedTextLength: 0, hasInteractedWithSearch: true, hasBrowseContent: true })).toBe(true);
  });

  it('usuário começa a digitar (mesmo já tendo interagido): as recomendações somem — resultado da pesquisa assume', () => {
    expect(shouldShowBrowseSuggestions({ trimmedTextLength: 1, hasInteractedWithSearch: true, hasBrowseContent: true })).toBe(false);
    expect(shouldShowBrowseSuggestions({ trimmedTextLength: 5, hasInteractedWithSearch: true, hasBrowseContent: true })).toBe(false);
  });

  it('usuário apaga todo o texto: volta a mostrar, independentemente do foco (o foco não é mais parâmetro desta regra)', () => {
    expect(shouldShowBrowseSuggestions({ trimmedTextLength: 0, hasInteractedWithSearch: true, hasBrowseContent: true })).toBe(true);
  });

  it('campo com texto: a regra não se aplica (texto não vazio nunca ativa a lista de recomendações, preservando o comportamento existente de resultados)', () => {
    expect(shouldShowBrowseSuggestions({ trimmedTextLength: 3, hasInteractedWithSearch: true, hasBrowseContent: true })).toBe(false);
  });

  it('fechar o teclado, perder o foco ou rolar a lista NÃO afeta esta regra — já que ela não recebe mais o estado de foco, uma vez interagido (hasInteractedWithSearch=true) o resultado permanece true com campo vazio, qualquer que seja o estado real de foco/teclado/scroll no momento', () => {
    expect(shouldShowBrowseSuggestions({ trimmedTextLength: 0, hasInteractedWithSearch: true, hasBrowseContent: true })).toBe(true);
  });

  it('nunca mostra quando não há conteúdo de navegação disponível, mesmo já tendo interagido e com campo vazio (conta nova sem histórico/catálogo, ou catalog !== "logging")', () => {
    expect(shouldShowBrowseSuggestions({ trimmedTextLength: 0, hasInteractedWithSearch: true, hasBrowseContent: false })).toBe(false);
  });

  it('reabrir a tela: hasInteractedWithSearch inicia falso de novo (reset de sessão), nunca mostra antecipadamente mesmo que a sessão anterior já tivesse interagido', () => {
    // Mesma chamada que o efeito de reset (`!visible`) do componente faz —
    // `hasInteractedWithSearch` volta a `false` ali, nunca preservando o
    // valor `true` de uma sessão de busca anterior.
    expect(shouldShowBrowseSuggestions({ trimmedTextLength: 0, hasInteractedWithSearch: false, hasBrowseContent: true })).toBe(false);
  });
});
