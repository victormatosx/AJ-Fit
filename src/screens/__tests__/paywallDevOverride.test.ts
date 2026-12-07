import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

/**
 * Source-inspection suite (no React renderer in this Node-only vitest
 * config). Confirms the Paywall's Developer entry point is a SECOND UI over
 * the exact same `DevSubscriptionOverrideContext`/shared sheet already used
 * by Settings > Developer — not a new override mechanism, not a navigation
 * bypass. Behavioral coverage of the override itself (each simulated state,
 * the security gate and session/identity reset) already lives in
 * `src/dev/__tests__/subscriptionOverride.test.ts` and
 * `subscriptionOverrideStorage.test.ts` — not duplicated here.
 */
const SOURCE = readFileSync('src/screens/PaywallScreen.tsx', 'utf8');
const CODE = SOURCE.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
const SETTINGS_SOURCE = readFileSync('src/screens/SettingsScreen.tsx', 'utf8');

describe('Paywall dev subscription override wiring', () => {
  it('reads the SAME context used by Settings > Developer — no second override mechanism', () => {
    expect(SOURCE).toContain("from '../dev/DevSubscriptionOverrideContext'");
    expect(SOURCE).toContain('useDevSubscriptionOverrideContext()');
  });

  it('reuses the exact same shared sheet/labels as Settings, not a Paywall-local duplicate', () => {
    expect(SOURCE).toContain("from '../dev/DevSubscriptionOverridePickerSheet'");
    expect(SOURCE).toContain('DevSubscriptionOverridePickerSheet');
    expect(SOURCE).toContain('DEV_OVERRIDE_LABELS');
  });

  it('the row and the sheet are both gated by `devOverrideAllowed`', () => {
    const source = ts.createSourceFile('PaywallScreen.tsx', SOURCE, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    for (const tag of ['DevSubscriptionOverrideRow', 'DevSubscriptionOverridePickerSheet']) {
      const elements: (ts.JsxSelfClosingElement | ts.JsxOpeningElement)[] = [];
      const visit = (node: ts.Node) => {
        if ((ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node))
          && node.tagName.getText(source) === tag) elements.push(node);
        ts.forEachChild(node, visit);
      };
      visit(source);
      // Check every instance, so an additional unguarded copy cannot pass.
      expect(elements).toHaveLength(1);
      for (const element of elements) {
        let ancestor: ts.Node | undefined = element.parent;
        while (ancestor && !ts.isConditionalExpression(ancestor)) ancestor = ancestor.parent;
        if (!ancestor || !ts.isConditionalExpression(ancestor)) throw new Error(`${tag} has no conditional gate`);
        // Accept SafeAreaView/other wrappers, but only inside the guarded arm.
        expect(element.pos).toBeGreaterThanOrEqual(ancestor.whenTrue.pos);
        expect(element.end).toBeLessThanOrEqual(ancestor.whenTrue.end);
        expect(ancestor.whenFalse.kind).toBe(ts.SyntaxKind.NullKeyword);
        for (const allowed of [false, true]) for (const hidden of [false, true]) {
          const rendered = runInNewContext(ancestor.condition.getText(source), {
            devOverrideAllowed: allowed, HIDE_DEV_OVERRIDE_ROW: hidden,
          });
          expect(rendered, `${tag}: allowed=${allowed}, hidden=${hidden}`).toBe(allowed && !hidden);
        }
      }
    }
  });

  it('selecting an option forwards straight to the context setter — no local override state', () => {
    expect(SOURCE).toContain('onSelect={(next) => {\n            void setDevOverride(next);');
  });

  it('never introduces a navigation bypass — Paywall stays screen-agnostic about how it closes', () => {
    for (const forbidden of [
      'navigation.navigate',
      'skipPaywall',
      'bypassNavigation',
      'setScreen(',
      "resolvedScreen = '",
    ]) {
      expect(CODE).not.toContain(forbidden);
    }
  });

  it('never touches AsyncStorage directly — the UI owns no persistence', () => {
    expect(CODE).not.toContain('AsyncStorage');
    expect(CODE).not.toContain('ajfit-dev-subscription-override');
  });

  it('never touches RevenueCat/Firestore/backend from the new wiring', () => {
    for (const forbidden of ['Purchases.configure', 'firestore', 'httpsCallable']) {
      expect(CODE).not.toContain(forbidden);
    }
  });

  it('does not add a second entitlement/isPremium derivation — Paywall still only consumes useSubscription()', () => {
    expect(CODE).not.toMatch(/const isPremium\s*=/);
    expect(SOURCE).toContain("from '../hooks/useSubscription'");
  });

  it('Settings > Developer also imports the SAME shared sheet — one component, two entry points', () => {
    expect(SETTINGS_SOURCE).toContain("from '../dev/DevSubscriptionOverridePickerSheet'");
    expect(SETTINGS_SOURCE).toContain('DevSubscriptionOverridePickerSheet');
  });
});
