import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * `PlanLockedPreview` itself owns no scroll — the single scroll boundary
 * for the tab content belongs to PlanReadyScreen. Its workout session
 * carousel scrolls horizontally, while this row card adds no independent
 * list scrolling inside either tab.
 */
const planPanels = readFileSync(new URL('../PlanPanels.tsx', import.meta.url), 'utf8');

describe('PlanLockedPreview — no scroll of its own', () => {
  it('renders every row directly — the panel it sits inside owns the one scroll boundary', () => {
    expect(planPanels).not.toContain('<ScrollView');
    expect(planPanels).not.toContain('ScrollView');
  });
});

describe('PlanMacroColumn — the calorie-share bar names its own number', () => {
  it('labels the proportional bar with the percentage it represents, instead of an unlabeled trace', () => {
    expect(planPanels).toContain('{Math.round(share * 100)}%');
    // The bar itself is unchanged — only a label was added, not new data.
    expect(planPanels).toContain("width: `${Math.round(share * 100)}%`,");
  });
});
