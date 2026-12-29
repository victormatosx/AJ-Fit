import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const source = readFileSync('src/screens/nutrition/FoodSearchScreen.tsx', 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');

/**
 * Etapa 12 — `shouldShowBrowseSuggestions`'s pure-function test covers the
 * visibility rule itself; these structural checks lock the WIRING that
 * feeds it, since there is no React Native renderer available in this
 * environment (`vitest.config.mts` is Node-only) to actually blur a
 * `TextInput`, close a keyboard, or scroll a `ScrollView`. What these
 * events do in production is entirely determined by which handlers exist
 * on the field — so proving the handlers' shape proves the behavior:
 * no code path is left that can set `hasInteractedWithSearch` back to
 * `false` except the session-end reset, which is exactly the "perda de
 * foco/fechamento do teclado/rolagem não ocultam" requirement.
 */
describe('FoodSearchScreen — etapa 12 (persistência de hasInteractedWithSearch através de blur/teclado/scroll)', () => {
  it('existe um único estado de interação de sessão, começando falso', () => {
    expect(source).toMatch(/const \[hasInteractedWithSearch, setHasInteractedWithSearch\] = useState\(false\);/);
  });

  it('setHasInteractedWithSearch(false) só aparece no reset de sessão (`!visible`) e no botão Cancelar (Etapa 13) — nunca num onBlur de TextInput', () => {
    expect(source).not.toMatch(/onBlur=\{\(\) => setHasInteractedWithSearch\(false\)\}/);
    // reset de sessão (`!visible`) + `cancelSearchInteraction` (Etapa 13) = as únicas 2 ocorrências válidas.
    const falseAssignments = [...source.matchAll(/setHasInteractedWithSearch\(false\)/g)];
    expect(falseAssignments).toHaveLength(2);
  });

  it('todo campo de busca relevante (sheet/modal nutrition, inline nu, inline default) marca a interação como true ao focar', () => {
    const trueAssignments = [...source.matchAll(/setHasInteractedWithSearch\(true\)/g)];
    // inlineNu + inline default + sheet/modal 'nutrition' variant (dentro do setSearchExpanded) = 3 pontos de ativação
    expect(trueAssignments.length).toBeGreaterThanOrEqual(3);
  });

  it('o reset de sessão (`!visible`) devolve hasInteractedWithSearch a false junto com o resto do estado transiente', () => {
    expect(source).toMatch(/setCreatingFood\(false\);\s*setHasInteractedWithSearch\(false\);/);
  });

  it('a regra de visibilidade usa hasInteractedWithSearch, nunca mais um estado de foco instantâneo', () => {
    expect(source).not.toMatch(/fieldFocused/);
    expect([...source.matchAll(/shouldShowBrowseSuggestions\(\{ trimmedTextLength: text\.trim\(\)\.length, hasInteractedWithSearch, hasBrowseContent \}\)/g)]).toHaveLength(2);
  });
});
