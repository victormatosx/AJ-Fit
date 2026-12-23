import React from 'react';
import { ScrollView, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Icon } from '../../components/ui/Icon';
import { NutritionErrorState } from '../../components/nutrition/NutritionStates';
import { NuGenerationRing } from '../../components/nutrition/NuGenerationRing';
import { NU } from '../../components/nutrition/NuKit';
import { useReducedMotionPreference } from '../../lib/reducedMotion';
import { generationFailureCopyKey, generationStageKey, isGenerationRetryable, type GenerationStageKey } from '../../nutrition/ui/generationStage';
import type { NutritionGenerationJobDoc } from '../../services/nutritionGeneration';

/**
 * Mirrors the "montando treino" experience in spirit (`screens.md` §3):
 * a listener-driven status screen that survives navigation/background and
 * never fabricates a progress percentage the backend doesn't report.
 *
 * The 4-step list below (§3.10 "Gerando") is exactly `GenerationStageKey`'s
 * own real ordered sequence (`queued -> running -> validating ->
 * completing`, src/nutrition/ui/generationStage.ts) — no invented progress
 * steps, no percentage the backend doesn't report.
 */
const STAGE_ORDER: readonly GenerationStageKey[] = ['queued', 'running', 'validating', 'completing'];

export function NutritionGeneratingScreen({
  job, onRetry, onBack, retrying, observationFailed = false,
}: {
  job: NutritionGenerationJobDoc | null;
  onRetry: () => void;
  onBack: () => void;
  retrying: boolean;
  observationFailed?: boolean;
}) {
  const { t } = useTranslation('nutrition');
  const reduceMotion = useReducedMotionPreference();
  // Plain `useSafeAreaInsets()` + explicit padding, deliberately not
  // `<SafeAreaView>` — same fix as `NutritionHomeScreen.tsx` (see its doc
  // comment). This screen fully remounts whenever `NutritionShell` routes
  // into/out of the generating state
  // (`docs/audits/visual-integrity-global-adoption.md`, Etapa 3.1).
  const insets = useSafeAreaInsets();

  if (observationFailed || job?.status === 'failed') {
    const copyKey = observationFailed ? 'observationInterrupted' : generationFailureCopyKey(job?.errorCode);
    const retryable = observationFailed || isGenerationRetryable(job?.errorCode);
    return (
      <View style={{ flex: 1, backgroundColor: NU.bg }}>
        <View style={{ flex: 1, justifyContent: 'center', paddingTop: insets.top, paddingBottom: insets.bottom }}>
          <NutritionErrorState
            title={t(`generating.${copyKey}.title`)}
            body={t(`generating.${copyKey}.body`)}
            retryLabel={retryable ? t(observationFailed ? 'generating.observationInterrupted.retry' : 'generating.failed.retry') : undefined}
            onRetry={retryable ? onRetry : undefined}
            backLabel={t('generating.failed.back')}
            onBack={onBack}
          />
        </View>
      </View>
    );
  }

  const stageKey = job ? generationStageKey(job.status) : null;
  const currentIndex = stageKey ? STAGE_ORDER.indexOf(stageKey) : -1;
  // The backend has no granular percentage — "settled" is the one honest
  // completion signal this screen has: the job really is `completed`
  // (`stageKey === 'completing'`), not a timer or a guess. `NutritionShell`
  // holds the route on this screen for one short beat after this becomes
  // true so Jotinha’s celebration has time to play before the plan screen replaces it.
  const settled = stageKey === 'completing' && !retrying;

  return (
    <View style={{ flex: 1, backgroundColor: NU.bg }}>
      <View style={{ flex: 1, paddingTop: insets.top, paddingBottom: insets.bottom }}>
        <ScrollView
          style={{ flex: 1 }}
          contentContainerStyle={{ flexGrow: 1, paddingHorizontal: 24, paddingVertical: 24, alignItems: 'center' }}
          showsVerticalScrollIndicator={false}
        >
          <View style={{ flexGrow: 1, width: '100%', maxWidth: 420 }}>
            <View accessibilityLiveRegion="polite" style={{ alignItems: 'center', gap: 10 }}>
              <Text style={{ fontFamily: 'Archivo_600SemiBold', fontSize: 24, lineHeight: 31, color: NU.white, textAlign: 'center' }}>
                {t(settled ? 'onboarding.readyTitle' : 'onboarding.preparingTitle')}
              </Text>
              <Text style={{ fontFamily: 'Archivo_400Regular', fontSize: 14, lineHeight: 21, color: NU.secondary, textAlign: 'center', maxWidth: 340 }}>
                {t(settled ? 'onboarding.readyBody' : 'onboarding.preparingBody')}
              </Text>
            </View>

            <View style={{ flexGrow: 1, minHeight: 224, paddingVertical: 24, justifyContent: 'center' }}>
              <NuGenerationRing settled={settled} reduceMotion={reduceMotion} />
            </View>

            {job ? (
              <View style={{ gap: 6 }}>
                {STAGE_ORDER.map((stage, index) => {
                  const done = index < currentIndex || settled || (retrying && index <= currentIndex);
                  const current = index === currentIndex && !retrying && !settled;
                  return (
                    <View
                      key={stage}
                      style={{
                        flexDirection: 'row', alignItems: 'center', gap: 14,
                        minHeight: 56, paddingVertical: 12, paddingHorizontal: 14, borderRadius: 14,
                        backgroundColor: current ? NU.surfaceSubtleStrong : 'transparent',
                      }}
                    >
                      <View style={{
                        width: 26, height: 26, borderRadius: 13, alignItems: 'center', justifyContent: 'center', flexShrink: 0,
                        backgroundColor: done ? NU.blue : 'transparent',
                        borderWidth: done ? 0 : 1, borderColor: current ? NU.blueHi : NU.hairline,
                      }}>
                        {done ? <Icon name="check" size={13} color={NU.white} /> : current ? (
                          <View style={{ width: 7, height: 7, borderRadius: 3.5, backgroundColor: NU.blueHi }} />
                        ) : (
                          <Text style={{ fontFamily: 'JetBrainsMono_400Regular', fontSize: 10, color: NU.faint }}>{index + 1}</Text>
                        )}
                      </View>
                      <Text style={{ flex: 1, fontFamily: current ? 'Archivo_600SemiBold' : 'Archivo_500Medium', fontSize: 14, lineHeight: 21, color: done || current ? NU.strong : NU.faint }}>
                        {t(`generating.stages.${stage}`)}
                      </Text>
                    </View>
                  );
                })}
              </View>
            ) : null}

            <View style={{ marginTop: 24, paddingTop: 20, borderTopWidth: 1, borderTopColor: NU.hairline, flexDirection: 'row', alignItems: 'flex-start', gap: 10 }}>
              <View style={{ paddingTop: 2 }}><Icon name="info" size={15} color={NU.faint} /></View>
              <Text style={{ flex: 1, fontFamily: 'Archivo_400Regular', fontSize: 12, lineHeight: 19, color: NU.faint }}>
                {t('onboarding.preparingNote')}
              </Text>
            </View>
          </View>
        </ScrollView>
      </View>
    </View>
  );
}
