import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

import ts from 'typescript';
import { describe, expect, it } from 'vitest';

/**
 * Architectural guardrail for the bug class fixed in Etapa 3.2
 * (`docs/audits/visual-integrity-global-adoption.md`): a native
 * `<SafeAreaView>` is backed by its own native host, which performs its own
 * native-side inset measurement on every MOUNT — independent of whether the
 * app's single root `SafeAreaProvider` already has a warm value. A screen
 * that can become visible in the same commit as its first mount (no prior
 * invisible "prewarm" phase) can paint its first frame with stale/zero
 * insets, with the real ones landing a beat later — the "header doesn't
 * settle in final position at once" artifact this etapa fixed everywhere it
 * was confirmed reachable.
 *
 * `useSafeAreaInsets()` reads the already-resolved context value
 * synchronously on first render — no native round-trip — so it is the
 * correct replacement nearly everywhere. This test does not re-derive that
 * reachability analysis per file (that classification lives in the audit
 * doc); it simply fails the build if a new native `SafeAreaView` import
 * appears anywhere in `src/screens` or `src/components` outside the
 * explicit allowlist below, so the pattern cannot silently creep back in
 * one screen at a time the way it did across this app's history.
 *
 * Extending the allowlist is a deliberate, reviewable decision — not a
 * mechanical exemption. Each entry below documents WHY that specific file
 * is exempt.
 *
 * Etapa 4 hardening — the original version of this guardrail was a single
 * regex over the import statement. That misses real ways to reintroduce the
 * same component:
 *   - `import { SafeAreaView as X }` — regex caught this (the literal
 *     identifier is still inside the braces), kept for the simple case.
 *   - `import * as RNSafeArea from 'react-native-safe-area-context'` then
 *     `<RNSafeArea.SafeAreaView>` — a regex over the import line alone
 *     cannot see this; it needs the USE site too.
 *   - `export { SafeAreaView } from 'react-native-safe-area-context'` /
 *     `export * from 'react-native-safe-area-context'` — re-exports the
 *     banned symbol under this module's own namespace for any future
 *     importer, without ever writing an `import` statement naming it here.
 * This version walks the real TypeScript AST (`typescript`, already a
 * project dependency — no new dependency added) instead of pattern-matching
 * source text, so multiline imports, whitespace, and comments never affect
 * detection, and the namespace/re-export cases above are covered.
 *
 * Known, accepted limitation: this does not trace a re-export chain across
 * files (e.g. a local wrapper module that re-exports `SafeAreaView` under a
 * new name, then a screen importing THAT wrapper). Closing that would
 * require whole-program type-checking (a `ts.Program`, not just per-file
 * `ts.createSourceFile`), which is a meaningfully heavier and slower
 * mechanism for a problem that has not actually occurred in this codebase.
 * If a re-export wrapper for `SafeAreaView` is ever introduced, extend this
 * test to also flag that wrapper module directly (same technique, applied
 * to its own file) rather than trying to trace every possible importer.
 */

const SCAN_ROOTS = ['src/screens', 'src/components'];
const BANNED_MODULE = 'react-native-safe-area-context';
const BANNED_NAME = 'SafeAreaView';

/**
 * path (relative to repo root) → why it's exempt.
 */
const ALLOWLIST: Record<string, string> = {
  // Dead code: not reachable from any router/navigator. Covered by its own
  // "no importers outside tests" check below, not by the visual-stability
  // fix (there is nothing to fix in code nothing renders).
  'src/screens/ConsistencyScreen.tsx': 'orphaned — no live importer, confirmed dead code',
  // Orphaned shared layouts: no live screen imports them anymore (confirmed
  // via `grep -rl`, only referenced by `sharedComponentsTheme.test.ts`).
  'src/components/onboarding/InterstitialLayout.tsx': 'orphaned — no live importer outside tests',
  'src/components/onboarding/AjInterstitialLayout.tsx': 'orphaned — no live importer outside tests',
  // __DEV__-only debug/QA panels: never shipped to production users, and
  // their own first-paint timing is not part of the product's visual
  // contract. Native remeasurement here is cosmetically irrelevant.
  'src/components/dev/AjDebugPanel.tsx': 'dev-only debug panel, never shipped to users',
  'src/components/dev/EvolutionDebugPanel.tsx': 'dev-only debug panel, never shipped to users',
  'src/components/dev/NutritionGenerationDevTools.tsx': 'dev-only debug panel, never shipped to users',
};

function listFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    if (entry === '__tests__' || entry === 'node_modules') continue;
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      out.push(...listFiles(full));
    } else if (entry.endsWith('.tsx')) {
      out.push(full);
    }
  }
  return out;
}

/**
 * True if `file` imports, re-exports, or (via a namespace import) uses the
 * banned named export from the banned module.
 */
function usesBannedSafeAreaView(file: string): boolean {
  const source = readFileSync(file, 'utf8');
  const sourceFile = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

  const namespaceAliases = new Set<string>();
  let flaggedAtDeclaration = false;

  const visitTop = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier) && node.moduleSpecifier.text === BANNED_MODULE) {
      const bindings = node.importClause?.namedBindings;
      if (bindings && ts.isNamedImports(bindings)) {
        for (const spec of bindings.elements) {
          const importedName = (spec.propertyName ?? spec.name).text;
          if (importedName === BANNED_NAME) flaggedAtDeclaration = true;
        }
      } else if (bindings && ts.isNamespaceImport(bindings)) {
        namespaceAliases.add(bindings.name.text);
      }
    }

    // `export { SafeAreaView } from '...'` / `export { SafeAreaView as X } from '...'`
    if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier) && node.moduleSpecifier.text === BANNED_MODULE) {
      if (!node.exportClause) {
        // `export * from 'react-native-safe-area-context'` re-exports
        // every named export, including SafeAreaView, under this module.
        flaggedAtDeclaration = true;
      } else if (ts.isNamedExports(node.exportClause)) {
        for (const spec of node.exportClause.elements) {
          const exportedName = (spec.propertyName ?? spec.name).text;
          if (exportedName === BANNED_NAME) flaggedAtDeclaration = true;
        }
      }
    }
  };

  sourceFile.forEachChild(visitTop);
  if (flaggedAtDeclaration) return true;
  if (namespaceAliases.size === 0) return false;

  // A namespace import alone isn't a violation — only using `.SafeAreaView`
  // off of it is. Walk the whole tree (not just top-level) for that usage.
  let usesNamespacedBannedName = false;
  const visitUsage = (node: ts.Node) => {
    if (
      ts.isPropertyAccessExpression(node) &&
      ts.isIdentifier(node.expression) &&
      namespaceAliases.has(node.expression.text) &&
      node.name.text === BANNED_NAME
    ) {
      usesNamespacedBannedName = true;
    }
    node.forEachChild(visitUsage);
  };
  visitUsage(sourceFile);
  return usesNamespacedBannedName;
}

describe('native SafeAreaView guardrail (docs/audits/visual-integrity-global-adoption.md, Etapa 3.2/4)', () => {
  it('only allowlisted files import, re-export, or namespace-use the native SafeAreaView component', () => {
    const offenders: string[] = [];
    for (const root of SCAN_ROOTS) {
      for (const file of listFiles(root)) {
        const rel = relative(process.cwd(), file).split('\\').join('/');
        if (rel in ALLOWLIST) continue;
        if (usesBannedSafeAreaView(file)) offenders.push(rel);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('every allowlist entry still exists and still uses SafeAreaView — a stale entry hides real drift', () => {
    for (const path of Object.keys(ALLOWLIST)) {
      expect(usesBannedSafeAreaView(path)).toBe(true);
    }
  });
});
