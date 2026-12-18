import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { describe, expect, it, vi } from 'vitest';

const source = readFileSync('src/components/ui/CtaButton.tsx', 'utf8');
const parsed = ts.createSourceFile('button.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
function pressHandler(context: Record<string, unknown>) {
  let initializer: ts.Expression | undefined;
  const visit = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && node.name.getText(parsed) === 'press') initializer = node.initializer;
    ts.forEachChild(node, visit);
  };
  visit(parsed);
  if (!initializer) throw new Error('press handler missing');
  const scope = { ...context, Promise };
  runInNewContext(ts.transpile(`globalThis.press = ${initializer.getText(parsed)}`, { target: ts.ScriptTarget.ES2022 }), scope);
  return (scope as unknown as { press: () => void }).press;
}

describe('workout CTA feedback and local acceptance', () => {
  it('locks synchronously and keeps feedback in the button until the action settles', async () => {
    let release!: () => void;
    const onPress = vi.fn(() => new Promise<void>(resolve => { release = resolve; }));
    const setPending = vi.fn();
    const press = pressHandler({ onPress, setPending, pendingRef: { current: false }, trackPending: true, logWarn: vi.fn() });
    press(); press();
    expect(onPress).toHaveBeenCalledOnce();
    expect(setPending).toHaveBeenLastCalledWith(true);
    release(); await Promise.resolve(); await Promise.resolve();
    expect(setPending).toHaveBeenLastCalledWith(false);
    press();
    expect(onPress).toHaveBeenCalledTimes(2);
    release(); await Promise.resolve();
  });

  it('unlocks after failure so the preserved draft can be retried', async () => {
    const onPress = vi.fn().mockRejectedValueOnce(new Error('disk full')).mockResolvedValue(undefined);
    const setPending = vi.fn();
    const press = pressHandler({ onPress, setPending, pendingRef: { current: false }, trackPending: true, logWarn: vi.fn() });
    press(); await Promise.resolve(); await Promise.resolve();
    expect(setPending).toHaveBeenLastCalledWith(false);
    press(); await Promise.resolve();
    expect(onPress).toHaveBeenCalledTimes(2);
  });

  it('leaves other CTA actions unchanged unless pending feedback is explicitly enabled', () => {
    const onPress = vi.fn(); const setPending = vi.fn();
    const press = pressHandler({ onPress, setPending, pendingRef: { current: false }, trackPending: false });
    press(); press();
    expect(onPress).toHaveBeenCalledTimes(2);
    expect(setPending).not.toHaveBeenCalled();
    expect(source).toContain('pressFeedback && pressed ? 0.7');
  });
});
