/**
 * Etapa 12 — pure extraction of `FoodSearchScreen`'s "Recentes e
 * Frequentes" visibility rule, used identically by both the sheet/modal
 * ('nutrition' variant) and inline (`RegisterMealScreen`/`CreateRecipeScreen`)
 * render branches, so the rule only has one real implementation instead of
 * two copies that could drift.
 *
 * Etapa 11 gated this on the TextInput's live focus state, which created a
 * usability regression: closing the keyboard, scrolling the results list,
 * or any other event that blurs the field while the user is still looking
 * at the list made the recommendations disappear out from under them. This
 * now gates on `hasInteractedWithSearch` instead — a flag that LATCHES true
 * the first time the field receives focus and stays true for the rest of
 * that search session (reset to `false` only when the session genuinely
 * ends: the screen closes or is reopened), independent of any later
 * blur/keyboard/scroll event. The field's focus state itself is no longer
 * part of this rule at all.
 */
export function shouldShowBrowseSuggestions(params: {
  trimmedTextLength: number;
  hasInteractedWithSearch: boolean;
  hasBrowseContent: boolean;
}): boolean {
  return params.trimmedTextLength === 0 && params.hasInteractedWithSearch && params.hasBrowseContent;
}
