import React, { useEffect, useRef, useState } from 'react';
import { Animated, Easing, View } from 'react-native';
import Svg, { Circle, Defs, Path, RadialGradient, Rect, Stop } from 'react-native-svg';
import { Icon } from '../ui/Icon';
import { AjBot } from '../aj/AjBot';
import { NU } from './NuKit';
import {
  NU_GENERATION_CELEBRATION_MS, NU_GENERATION_WAIT_CYCLE_MS,
  startGenerationMascotSequence, type GenerationMascotPose,
} from './nuGenerationMotion';

/**
 * Indeterminate equivalent of `src/components/ui/CircularProgressRing.tsx`
 * for the Nutrição tab's own fixed-dark `NU` palette (see `NuKit.tsx` — a
 * deliberately separate visual world from `theme.colors.*`). The backend
 * only reports 4 discrete stages (`generationStage.ts`), never a real
 * percentage, so this never draws a value-driven arc — only a continuously
 * rotating quarter arc (same technique `AnalyzingScreen`'s `StepIndicator`
 * already uses for its own "active" spinner), with Jotinha at its center.
 *
 * `settled` closes the ring and plays Jotinha's two-beat celebration — the one moment this
 * ring is allowed to stop being indeterminate, because the job really has
 * reached `completed` by then (`NutritionGeneratingScreen` only passes
 * `settled` once `generationStageKey(job.status) === 'completing'`).
 */
export function NuGenerationRing({
  size = 176,
  settled = false,
  reduceMotion = false,
}: {
  size?: number;
  settled?: boolean;
  reduceMotion?: boolean;
}) {
  const spin = useRef(new Animated.Value(0)).current;
  const glow = useRef(new Animated.Value(0.6)).current;
  const bloom = useRef(new Animated.Value(0)).current;

  const activity = useRef(new Animated.Value(0)).current;
  const celebration = useRef(new Animated.Value(0)).current;
  const [pose, setPose] = useState<GenerationMascotPose>({ phase: settled ? 'hop' : 'nod', look: [0, 0] });

  useEffect(() => {
    if (reduceMotion) {
      setPose({ phase: 'idle', look: [0, 0] });
      return;
    }
    return startGenerationMascotSequence(settled, setPose);
  }, [settled, reduceMotion]);

  useEffect(() => {
    activity.setValue(0);
    celebration.setValue(0);
    if (reduceMotion) return;
    const animation = settled
      ? Animated.timing(celebration, { toValue: 1, duration: NU_GENERATION_CELEBRATION_MS, easing: Easing.linear, useNativeDriver: true })
      : Animated.loop(Animated.timing(activity, { toValue: 1, duration: NU_GENERATION_WAIT_CYCLE_MS, easing: Easing.linear, useNativeDriver: true }));
    animation.start();
    return () => animation.stop();
  }, [settled, reduceMotion, activity, celebration]);

  useEffect(() => {
    if (settled || reduceMotion) {
      spin.stopAnimation();
      return undefined;
    }
    spin.setValue(0);
    const loop = Animated.loop(
      Animated.timing(spin, { toValue: 1, duration: 1400, easing: Easing.linear, useNativeDriver: true }),
    );
    loop.start();
    return () => loop.stop();
  }, [settled, reduceMotion, spin]);

  useEffect(() => {
    if (settled || reduceMotion) {
      glow.setValue(0.85);
      return undefined;
    }
    const loop = Animated.loop(Animated.sequence([
      Animated.timing(glow, { toValue: 1, duration: 1300, easing: Easing.inOut(Easing.ease), useNativeDriver: true }),
      Animated.timing(glow, { toValue: 0.6, duration: 1300, easing: Easing.inOut(Easing.ease), useNativeDriver: true }),
    ]));
    loop.start();
    return () => loop.stop();
  }, [settled, reduceMotion, glow]);

  useEffect(() => {
    if (!settled) {
      bloom.setValue(0);
      return;
    }
    if (reduceMotion) {
      bloom.setValue(1);
      return;
    }
    const animation = Animated.spring(bloom, {
      toValue: 1, useNativeDriver: true, damping: 12, mass: 0.6, stiffness: 180,
    });
    animation.start();
    return () => animation.stop();
  }, [settled, reduceMotion, bloom]);

  const rotate = spin.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] });
  const stroke = size * (11 / 224);
  const radius = (size - stroke * 2.9) / 2;
  const center = size / 2;
  const glowInset = size * (14 / 224);
  const glowSize = size - glowInset * 2;

  return (
    <View style={{ width: size, height: size, alignSelf: 'center' }}>
      <Animated.View
        pointerEvents="none"
        style={{ position: 'absolute', top: glowInset, left: glowInset, right: glowInset, bottom: glowInset, opacity: glow }}
      >
        <Svg width={glowSize} height={glowSize}>
          <Defs>
            <RadialGradient id="nuGenerationGlow" cx="50%" cy="50%" r="50%">
              <Stop offset="0%" stopColor={NU.blueHi} stopOpacity="0.2" />
              <Stop offset="40%" stopColor={NU.blue} stopOpacity="0.12" />
              <Stop offset="100%" stopColor={NU.blue} stopOpacity="0" />
            </RadialGradient>
          </Defs>
          <Rect x="0" y="0" width={glowSize} height={glowSize} fill="url(#nuGenerationGlow)" />
        </Svg>
      </Animated.View>

      <Svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
        <Circle cx={center} cy={center} r={radius} fill="none" stroke={NU.track} strokeWidth={stroke} />
      </Svg>

      {!settled ? (
        <Animated.View
          pointerEvents="none"
          style={{ position: 'absolute', top: 0, left: 0, width: size, height: size, transform: [{ rotate }] }}
        >
          <Svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
            <Path
              d={`M ${center} ${center - radius} A ${radius} ${radius} 0 0 1 ${center + radius} ${center}`}
              fill="none"
              stroke={NU.blueHi}
              strokeWidth={stroke}
              strokeLinecap="round"
            />
          </Svg>
        </Animated.View>
      ) : null}

      {settled && !reduceMotion ? (
        <>
          <Animated.View
            pointerEvents="none"
            style={{
              position: 'absolute', top: 0, left: 0, width: size, height: size,
              borderRadius: size / 2, borderWidth: 1, borderColor: NU.blueHi,
              opacity: celebration.interpolate({ inputRange: [0, 0.1, 0.6, 1], outputRange: [0, 0.45, 0, 0] }),
              transform: [{ scale: celebration.interpolate({ inputRange: [0, 1], outputRange: [0.9, 1.22] }) }],
            }}
          />
          {Array.from({ length: 8 }, (_, index) => {
            const angle = index * Math.PI / 4;
            return (
              <Animated.View
                key={index}
                pointerEvents="none"
                style={{
                  position: 'absolute', left: center - 2, top: center - 2, width: 4, height: 4, borderRadius: 2,
                  backgroundColor: index % 2 ? NU.blueHi : NU.white,
                  opacity: celebration.interpolate({ inputRange: [0, 0.08, 0.5, 1], outputRange: [0, 1, 0, 0] }),
                  transform: [
                    { translateX: celebration.interpolate({ inputRange: [0, 1], outputRange: [Math.cos(angle) * size * 0.35, Math.cos(angle) * size * 0.62] }) },
                    { translateY: celebration.interpolate({ inputRange: [0, 1], outputRange: [Math.sin(angle) * size * 0.35, Math.sin(angle) * size * 0.62] }) },
                  ],
                }}
              />
            );
          })}
        </>
      ) : null}

      {settled ? (
        <Animated.View pointerEvents="none" style={{ position: 'absolute', top: 0, left: 0, opacity: bloom }}>
          <Svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
            <Circle cx={center} cy={center} r={radius} fill="none" stroke={NU.blueHi} strokeWidth={stroke} />
          </Svg>
        </Animated.View>
      ) : null}

      <Animated.View
        pointerEvents="none"
        importantForAccessibility="no-hide-descendants"
        accessibilityElementsHidden
        style={{
          position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, alignItems: 'center', justifyContent: 'center',
          transform: [
            { translateX: activity.interpolate({ inputRange: [0, 0.25, 0.5, 0.75, 1], outputRange: [0, 6, 0, -6, 0] }) },
            { translateY: activity.interpolate({ inputRange: [0, 0.25, 0.5, 0.75, 1], outputRange: [0, -7, -2, -7, 0] }) },
            { rotate: settled
              ? celebration.interpolate({ inputRange: [0, 0.15, 0.35, 0.5, 0.65, 0.85, 1], outputRange: ['0deg', '-10deg', '8deg', '0deg', '10deg', '-6deg', '0deg'] })
              : activity.interpolate({ inputRange: [0, 0.25, 0.5, 0.75, 1], outputRange: ['0deg', '5deg', '0deg', '-5deg', '0deg'] }) },
            { scale: celebration.interpolate({ inputRange: [0, 0.15, 0.35, 0.5, 0.7, 1], outputRange: [1, 1.12, 1.04, 1, 1.1, 1] }) },
          ],
        }}
      >
        <AjBot
          size={size * 0.44}
          phase={reduceMotion ? 'idle' : pose.phase}
          look={pose.look}
          floatEnabled={false}
          mood={settled ? 'happy' : 'think'}
          reduceMotion={reduceMotion}
        />
      </Animated.View>
      {settled ? (
        <Animated.View
          pointerEvents="none"
          style={{
            position: 'absolute', right: size * 0.15, bottom: size * 0.15,
            width: size * 0.17, height: size * 0.17, borderRadius: size,
            alignItems: 'center', justifyContent: 'center', backgroundColor: NU.blue,
            opacity: bloom, transform: [{ scale: bloom.interpolate({ inputRange: [0, 1], outputRange: [0.6, 1] }) }],
          }}
        >
          <Icon name="check" size={size * 0.09} color={NU.white} stroke={2.5} />
        </Animated.View>
      ) : null}
    </View>
  );
}
