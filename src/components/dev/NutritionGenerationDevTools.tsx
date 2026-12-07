import React, { useEffect, useRef, useState } from 'react';
import { Modal, Pressable, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { isNutritionGenerationPreviewAllowed } from '../../dev/nutrition/nutritionGenerationPreviewGate';
import { useNutritionGenerationPreview } from '../../dev/nutrition/useNutritionGenerationPreview';
import { NutritionGeneratingScreen } from '../../screens/nutrition/NutritionGeneratingScreen';
import { useTheme } from '../../theme';
import { NutritionReadyNotification } from '../nutrition/NutritionReadyNotification';

/**
 * `__DEV__`-only floating trigger for the Dieta screen's generation/ready
 * visuals — same convention as `AjDebugPanel`/`EvolutionDebugPanel`
 * (floating button, single `__DEV__` gate since this is visual-only and
 * never mutates anything real).
 *
 * All three tools preview the REAL production components (`NutritionGeneratingScreen`,
 * `NutritionReadyNotification`) with fabricated, local-only state:
 *
 *   - "Visualizar tela de geração" / "Simular dieta pronta" render an
 *     absolute-fill overlay ON TOP of the real `NutritionShell`, which stays
 *     mounted and untouched underneath the whole time — ending the preview
 *     just stops rendering the overlay, instantly "returning" to whatever
 *     the real screen already had, because it was never replaced.
 *   - "Disparar notificação interna" shows the same `NutritionReadyNotification`
 *     `NutritionReadyBanner` uses, with the real copy, bypassing its
 *     Firestore/dedupe/rollout gating entirely (so it can be fired as many
 *     times as needed) without invoking the delivery logic.
 *
 * No Firestore read/write, no callable, no push notification — every state
 * here is local `useState`/`setTimeout`, gone the moment this unmounts.
 */
export function NutritionGenerationDevTools({ visible }: { visible: boolean }) {
  const { theme } = useTheme();
  const [sheetOpen, setSheetOpen] = useState(false);
  const [notificationVisible, setNotificationVisible] = useState(false);
  const retriggerTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const preview = useNutritionGenerationPreview();

  // Firing again while the notification is still open needs a real
  // false -> true transition for `InAppNotificationBanner`'s own entrance
  // effect to replay (it only (re)plays AJ's arc on a CHANGE to `visible`,
  // same as a real close + a later new generation would produce) — a
  // repeated `setNotificationVisible(true)` while already `true` would
  // otherwise be a no-op.
  const triggerNotification = () => {
    if (retriggerTimerRef.current) clearTimeout(retriggerTimerRef.current);
    if (!notificationVisible) { setNotificationVisible(true); return; }
    setNotificationVisible(false);
    retriggerTimerRef.current = setTimeout(() => setNotificationVisible(true), 400);
  };

  useEffect(() => () => { if (retriggerTimerRef.current) clearTimeout(retriggerTimerRef.current); }, []);

  if (!isNutritionGenerationPreviewAllowed() || !visible) return null;

  return (
    <>
      <Pressable
        onPress={() => setSheetOpen(true)}
        accessibilityRole="button"
        accessibilityLabel="Ferramentas de preview da Dieta (somente dev)"
        hitSlop={8}
        style={{
          position: 'absolute', right: 16, bottom: 96, width: 44, height: 44, borderRadius: 22,
          alignItems: 'center', justifyContent: 'center',
          backgroundColor: preview.mode ? 'rgba(11,112,249,0.92)' : 'rgba(0,0,0,0.55)',
          borderWidth: 1, borderColor: 'rgba(255,255,255,0.25)', zIndex: 65, elevation: 12,
        }}
      >
        <Text style={{ fontSize: 20 }}>🥗</Text>
      </Pressable>

      <Modal visible={sheetOpen} transparent animationType="slide" onRequestClose={() => setSheetOpen(false)}>
        <Pressable onPress={() => setSheetOpen(false)} style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.55)', justifyContent: 'flex-end' }}>
          <Pressable onPress={(event) => event.stopPropagation()} style={{ backgroundColor: '#0a0620', borderTopLeftRadius: 20, borderTopRightRadius: 20 }}>
            <SafeAreaView edges={['bottom']}>
              <View style={{ paddingHorizontal: 20, paddingTop: 18, paddingBottom: 8 }}>
                <Text style={{ fontSize: 11, letterSpacing: 2, color: 'rgba(255,255,255,0.4)', fontFamily: 'JetBrainsMono_400Regular' }}>
                  SOMENTE DEV · NÃO GERA NADA DE VERDADE
                </Text>
                <Text style={{ fontSize: 18, fontFamily: 'Archivo_700Bold', color: '#fff', marginTop: 4 }}>
                  Preview da Dieta
                </Text>
              </View>
              <View style={{ paddingHorizontal: 20, paddingBottom: 20, gap: 8 }}>
                <DevToolRow
                  label="Visualizar tela de geração"
                  note="Percorre as 4 etapas reais do backend, mesmo com uma dieta ativa."
                  onPress={() => { preview.start('walkthrough'); setSheetOpen(false); }}
                />
                <DevToolRow
                  label="Simular dieta pronta"
                  note="Pula direto para a transição entre gerando e pronta."
                  onPress={() => { preview.start('fastForward'); setSheetOpen(false); }}
                />
                <DevToolRow
                  label="Disparar notificação interna"
                  note="Mostra a notificação de 'dieta pronta' quantas vezes quiser."
                  onPress={() => { triggerNotification(); setSheetOpen(false); }}
                />
              </View>
            </SafeAreaView>
          </Pressable>
        </Pressable>
      </Modal>

      {preview.mode ? (
        <View style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, zIndex: 80, elevation: 80 }}>
          {preview.stage === 'running' ? (
            <NutritionGeneratingScreen
              job={preview.job}
              retrying={false}
              observationFailed={false}
              onRetry={() => {}}
              onBack={preview.stop}
            />
          ) : null}
          <SafeAreaView edges={['top']} style={{ position: 'absolute', top: 0, left: 0, right: 0 }} pointerEvents="box-none">
            <Pressable
              onPress={preview.stop}
              accessibilityRole="button"
              style={{
                alignSelf: 'center', marginTop: 10, flexDirection: 'row', alignItems: 'center', gap: 8,
                paddingHorizontal: 14, paddingVertical: 8, borderRadius: 999,
                backgroundColor: 'rgba(0,0,0,0.6)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.25)',
              }}
            >
              <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: theme.colors.primaryEmphasis }} />
              <Text style={{ fontFamily: 'JetBrainsMono_400Regular', fontSize: 11, letterSpacing: 1, color: '#fff' }}>
                MODO PREVIEW · TOQUE PARA SAIR
              </Text>
            </Pressable>
          </SafeAreaView>
        </View>
      ) : null}

      <NutritionReadyNotification
        visible={notificationVisible}
        onPress={() => setNotificationVisible(false)}
        onDismiss={() => setNotificationVisible(false)}
      />
    </>
  );
}

function DevToolRow({ label, note, onPress }: { label: string; note: string; onPress: () => void }) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      style={{
        paddingVertical: 13, paddingHorizontal: 16, borderRadius: 12,
        backgroundColor: 'rgba(255,255,255,0.04)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.08)',
      }}
    >
      <Text style={{ fontSize: 14.5, fontFamily: 'Archivo_600SemiBold', color: '#fff' }}>{label}</Text>
      <Text style={{ fontSize: 11.5, lineHeight: 16, fontFamily: 'Archivo_400Regular', color: 'rgba(255,255,255,0.45)', marginTop: 3 }}>
        {note}
      </Text>
    </Pressable>
  );
}
