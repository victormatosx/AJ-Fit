import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const source = readFileSync('src/screens/nutrition/CreateCustomFoodScreen.tsx', 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\/\/.*$/gm, '');

/**
 * Etapa 6 — "reaproveitar as telas de criação existentes para edição,
 * evitando duplicação de formulários e validações." This screen stays the
 * SAME component (no second "EditCustomFoodScreen"), gaining only an
 * optional `editingFood` prop that switches its save call and copy.
 */
describe('CreateCustomFoodScreen — edit mode reuses the same form/validation', () => {
  it('imports updateCustomFood alongside createCustomFood — no second service call added elsewhere', () => {
    expect(source).toMatch(/import \{ createCustomFood, updateCustomFood, type CustomFoodInput \} from '\.\.\/\.\.\/services\/nutritionFoods'/);
  });

  it('pre-fills every field from editingFood exactly once per opened food, never re-running on every render of the same one', () => {
    const effectStart = source.indexOf('useEffect(() => {\n    if (!open) { reset(); return; }');
    expect(effectStart).toBeGreaterThan(-1);
    const effectEnd = source.indexOf('[open, editingFood?.id]);');
    const effectBody = source.slice(effectStart, effectEnd);
    expect(effectBody).toMatch(/setName\(editingFood\.name\)/);
    expect(effectBody).toMatch(/setKcal\(String\(editingFood\.nutritionPer100g\.kcal\)\)/);
    expect(effectBody).toMatch(/setFiber\(editingFood\.nutritionPer100g\.fiberG != null \? String\(editingFood\.nutritionPer100g\.fiberG\) : ''\)/);
  });

  // Etapa 3.1 — `open` (defaulting to `visible`) decouples "reset on close"
  // from "render content", so the one caller that wraps this screen in its
  // OWN native `<Modal>` (`NutritionShell.tsx`, which must keep `visible`
  // hardcoded `true` to avoid a blank-mid-close-animation flash) can still
  // pass the REAL open/closed state for the reset effect to react to.
  it('exposes `open` (defaulting to `visible`) so a caller using its own outer Modal can decouple "reset on close" from "render content"', () => {
    expect(source).toMatch(/open = visible,/);
    expect(source).toMatch(/open\?: boolean;/);
  });

  it('handleSave calls updateCustomFood (not createCustomFood) when editingFood is present, reusing the SAME validateCustomFoodForm result', () => {
    const saveStart = source.indexOf('const handleSave');
    // `input`'s own object literal closes with its own "};" before the function itself does.
    const inputEnd = source.indexOf('};', saveStart);
    const saveEnd = source.indexOf('};', inputEnd + 1);
    const saveBody = source.slice(saveStart, saveEnd);
    expect(saveBody).toMatch(/const result = validateCustomFoodForm\(\{ name, kcal, protein, carbs, fat, fiber \}\);/);
    expect(saveBody).toMatch(/if \(editingFood\) \{\s*await updateCustomFood\(user!\.uid, editingFood\.id, input\);/);
    expect(saveBody).toMatch(/const id = createFood \? await createFood\(input\) : await createCustomFood\(user!\.uid, input\);/);
  });

  // Etapa 6 auditoria (2026-12, ajuste pontual #1): the advisory banner is
  // restored as a GENERIC, always-shown notice — never conditioned on an
  // actual usage count/query (the server-side architecture deliberately
  // keeps no cheap count to show; querying it just to populate this banner
  // would add a read the user explicitly asked to avoid). Editing a food's
  // name/nutrition is never itself BLOCKED — only DELETING an in-use food
  // is, and that check happens server-side at delete time regardless of
  // whether this banner was ever shown.
  it('shows a GENERIC advisory banner on every edit — never counts/queries dependent recipes, never blocks the save', () => {
    expect(source).not.toMatch(/recipeReferenceCount/);
    expect(source).toMatch(/\{editingFood \? \(/);
    expect(source).toMatch(/t\('customFood\.editAffectsRecipesGeneric'\)/);
    // Never conditioned on a count — only on `editingFood` being present at all.
    expect(source).not.toMatch(/editAffectsRecipesGeneric['"][^)]*count/);
    const bannerStart = source.indexOf("editingFood ? (");
    const bannerEnd = source.indexOf('NuCap', bannerStart);
    expect(source.slice(bannerStart, bannerEnd)).not.toMatch(/disabled/);
  });

  it('swaps title and save-button copy between create and edit, without a second screen', () => {
    expect(source).toMatch(/\{editingFood \? t\('customFood\.editTitle'\) : t\('customFood\.title'\)\}/);
    expect(source).toMatch(/\{editingFood \? t\('customFood\.saveEdit'\) : t\('customFood\.save'\)\}/);
  });

  it('still renders as a plain overlay, never a second native Modal — unchanged by edit mode', () => {
    expect(source).not.toMatch(/<Modal\b/);
    expect(source).toMatch(/if \(!visible\) return null;/);
  });
});
