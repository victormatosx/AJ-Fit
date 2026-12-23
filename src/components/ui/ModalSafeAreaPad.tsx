import type { ReactNode } from 'react';
import { View, type StyleProp, type ViewStyle } from 'react-native';
import { useSafeAreaInsets, type Edge } from 'react-native-safe-area-context';

/**
 * A native `Modal` renders to its own root view, so it can't inherit the
 * app's single root `SafeAreaProvider` purely through native measurement —
 * callers bootstrap a fresh `SafeAreaProvider` inside the `Modal` for that
 * root. This component is the padding layer for that fresh provider:
 * `useSafeAreaInsets()` + explicit padding, deliberately not a second
 * native `<SafeAreaView>`, which would stack its own remeasurement-on-mount
 * on top of the provider's own bootstrap one
 * (`docs/audits/visual-integrity-global-adoption.md`, Etapa 3.2).
 *
 * Only for that specific bootstrapped-provider-inside-a-Modal shape — not a
 * general replacement for `useSafeAreaInsets()` call sites elsewhere.
 */
export function ModalSafeAreaPad({
  edges,
  style,
  children,
}: {
  edges: readonly Edge[];
  style?: StyleProp<ViewStyle>;
  children: ReactNode;
}) {
  const insets = useSafeAreaInsets();
  return (
    <View
      style={[
        style,
        {
          paddingTop: edges.includes('top') ? insets.top : 0,
          paddingRight: edges.includes('right') ? insets.right : 0,
          paddingBottom: edges.includes('bottom') ? insets.bottom : 0,
          paddingLeft: edges.includes('left') ? insets.left : 0,
        },
      ]}
    >
      {children}
    </View>
  );
}
