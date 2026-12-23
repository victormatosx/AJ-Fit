import React, { useEffect, useRef } from 'react';
import { ActivityIndicator, Animated, Easing, Pressable, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { Icon } from '../ui/Icon';
import { NU } from '../nutrition/NuKit';
import { dietBarSegments, formatDietNumber, type DietMacroKey, type DietMacros } from '../../nutrition/ui/homeDiet';
import { useIsScreenActive } from '../../state/ScreenActivity';
import { useReducedMotionPreference } from '../../lib/reducedMotion';
import { displayLineHeight } from '../../theme/tokens';

const MACRO_ORDER = ['protein', 'carbs', 'fat'] as const;
const MACRO_COLOR: Record<DietMacroKey, string> = { protein: NU.blueHi, carbs: '#8fd0ff', fat: '#7c8cff' };

const GROW_DURATION_MS = 1100;
const GROW_DELAY_MS = 150;

export type HomeDietCardProps =
  | {
      mode: 'plan';
      /** kcal logged today. */
      consumedKcal: number;
      /** The plan's kcal goal for the day. */
      targetKcal: number;
      /** Grams logged today / the plan's goals in grams. */
      consumed: DietMacros;
      target: DietMacros;
      /** `null` = every planned meal is already logged. */
      nextMeal: { slotLabel: string; name: string; kcal: number } | null;
      onOpenDiet: () => void;
      onLogMeal: () => void;
    }
  | {
      /** Loading, no profile / plan, generating, error: one message and, optionally, one action. */
      mode: 'status';
      message: string;
      busy?: boolean;
      actionLabel?: string;
      onAction?: () => void;
    };

/**
 * "DIETA · HOJE" — the diet block of the Home. Presentation only: it is handed
 * the numbers and the two actions, and defines no horizontal padding (the
 * Home's own gutter provides it).
 */
export function HomeDietCard(props: HomeDietCardProps) {
  return props.mode === 'status' ? <StatusBlock {...props} /> : <PlanBlock {...props} />;
}

function PlanBlock({
  consumedKcal, targetKcal, consumed, target, nextMeal, onOpenDiet, onLogMeal,
}: Extract<HomeDietCardProps, { mode: 'plan' }>) {
  const { t, i18n } = useTranslation('nutrition');
  const locale = i18n.resolvedLanguage ?? i18n.language;
  const number = (value: number) => formatDietNumber(value, locale);
  const segments = dietBarSegments(consumed, targetKcal);

  // Entrance: the whole stacked bar grows from the left edge. The Home stays
  // mounted while another tab is open (`PersistentScreen`), so it plays the
  // first time the Home is actually the visible screen, not at mount time.
  // With "Reduce Motion" the bar is simply already full.
  const grow = useRef(new Animated.Value(0)).current;
  const played = useRef(false);
  const reduceMotion = useReducedMotionPreference();
  const isActive = useIsScreenActive();
  useEffect(() => {
    if (reduceMotion) {
      grow.stopAnimation();
      grow.setValue(1);
      played.current = true;
      return;
    }
    if (!isActive || played.current) return;
    played.current = true;
    Animated.timing(grow, {
      toValue: 1,
      duration: GROW_DURATION_MS,
      delay: GROW_DELAY_MS,
      easing: Easing.bezier(0.2, 0.8, 0.2, 1),
      // `width` is a layout property: the native driver cannot animate it.
      useNativeDriver: false,
    }).start();
  }, [reduceMotion, isActive, grow]);
  useEffect(() => () => grow.stopAnimation(), [grow]);
  const barWidth = grow.interpolate({ inputRange: [0, 1], outputRange: ['0%', '100%'] });

  return (
    /* container */
    <View style={{ marginTop: 32, paddingTop: 24, borderTopWidth: 1, borderTopColor: NU.hairline }}>
      {/* header */}
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline' }}>
        <Text style={{ fontFamily: 'JetBrainsMono_400Regular', fontSize: 11, letterSpacing: 1.6, color: NU.legend, textTransform: 'uppercase' }}>
          {t('home.todayBlock.title')}
        </Text>
        <Pressable onPress={onOpenDiet} hitSlop={8} accessibilityRole="button" style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
          <Text style={{ fontFamily: 'Archivo_600SemiBold', fontSize: 13, color: NU.blueHi }}>{t('home.todayBlock.viewDiet')}</Text>
          <Icon name="chevron-right" size={13} color={NU.blueHi} stroke={1.7} />
        </Pressable>
      </View>

      {/* kcal */}
      <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 8, marginTop: 16 }}>
        {/* Anton clips on iPhone with a tight line height, so the project helper sets it; the
            negative margin gives the row back the height the design asks for. */}
        <Text style={{ fontFamily: 'Anton_400Regular', fontSize: 44, lineHeight: displayLineHeight(44), letterSpacing: 0.5, color: NU.white, marginVertical: -8 }}>
          {number(consumedKcal)}
        </Text>
        <Text style={{ fontFamily: 'Archivo_400Regular', fontSize: 14, color: NU.faint }}>
          / {number(targetKcal)} {t('units.kcal')}
        </Text>
      </View>

      {/* bar */}
      <View
        accessible
        accessibilityRole="progressbar"
        accessibilityLabel={`${t('home.summary.kcalGoal')}: ${number(consumedKcal)} ${t('home.summary.of')} ${number(targetKcal)} ${t('units.kcal')}`}
        style={{ height: 10, borderRadius: 5, overflow: 'hidden', backgroundColor: NU.track, marginTop: 16 }}
      >
        <Animated.View style={{ flexDirection: 'row', gap: 3, height: '100%', overflow: 'hidden', width: barWidth }}>
          {MACRO_ORDER.map((key) => (
            <View key={key} style={{ width: `${segments[key]}%`, height: '100%', backgroundColor: MACRO_COLOR[key] }} />
          ))}
        </Animated.View>
      </View>

      {/* macros */}
      <View style={{ flexDirection: 'row', gap: 12, marginTop: 16 }}>
        {MACRO_ORDER.map((key) => (
          <View key={key} style={{ flex: 1, minWidth: 0 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              <View style={{ width: 8, height: 8, borderRadius: 2, backgroundColor: MACRO_COLOR[key] }} />
              <Text style={{ fontFamily: 'Archivo_400Regular', fontSize: 12, color: NU.faint }}>
                {t(`home.todayBlock.macros.${key}`)}
              </Text>
            </View>
            <Text numberOfLines={1} style={{ marginTop: 5, fontFamily: 'Archivo_600SemiBold', fontSize: 15, color: NU.white }}>
              {number(consumed[key])}
              <Text style={{ fontFamily: 'Archivo_400Regular', fontSize: 13, color: NU.faint }}>
                {' '}/ {number(target[key])}{t('units.gramsShort')}
              </Text>
            </Text>
          </View>
        ))}
      </View>

      {/* next meal */}
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14, marginTop: 20, paddingTop: 18, borderTopWidth: 1, borderTopColor: NU.hairline }}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={{ fontFamily: 'Archivo_400Regular', fontSize: 12, color: NU.faint }}>
            {nextMeal ? t('home.todayBlock.nextWithSlot', { slot: nextMeal.slotLabel }) : t('home.todayBlock.allLogged')}
          </Text>
          <Text numberOfLines={2} style={{ fontFamily: 'Archivo_600SemiBold', fontSize: 16, lineHeight: 21, color: NU.white, marginTop: 5 }}>
            {nextMeal ? nextMeal.name : t('home.todayBlock.registerExtra')}
          </Text>
          {nextMeal ? (
            <Text style={{ fontFamily: 'Archivo_400Regular', fontSize: 12.5, color: NU.faint, marginTop: 4 }}>
              {number(nextMeal.kcal)} {t('units.kcal')}
            </Text>
          ) : null}
        </View>
        <Pressable
          onPress={onLogMeal}
          accessibilityRole="button"
          accessibilityLabel={t('registerMeal.fab')}
          style={({ pressed }) => [
            {
              width: 48, height: 48, borderRadius: 24, backgroundColor: NU.white, alignItems: 'center', justifyContent: 'center',
              shadowColor: '#fff', shadowOpacity: 0.12, shadowRadius: 9, shadowOffset: { width: 0, height: 6 }, elevation: 4,
            },
            pressed && { transform: [{ scale: 0.94 }] },
          ]}
        >
          <Icon name="plus" size={20} color={NU.bg} stroke={2.4} />
        </Pressable>
      </View>
    </View>
  );
}

function StatusBlock(props: Extract<HomeDietCardProps, { mode: 'status' }>) {
  const { t } = useTranslation('nutrition');
  return (
    /* status */
    <View style={{ marginTop: 32, paddingTop: 24, borderTopWidth: 1, borderTopColor: NU.hairline }}>
      <Text style={{ fontFamily: 'JetBrainsMono_400Regular', fontSize: 11, letterSpacing: 1.6, color: NU.legend, textTransform: 'uppercase' }}>
        {t('home.todayBlock.title')}
      </Text>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14, marginTop: 14 }}>
        <Text style={{ flex: 1, fontFamily: 'Archivo_600SemiBold', fontSize: 16, lineHeight: 22, color: NU.white }}>{props.message}</Text>
        {props.busy ? (
          <ActivityIndicator size="small" color={NU.blueHi} />
        ) : props.actionLabel && props.onAction ? (
          <Pressable onPress={props.onAction} hitSlop={8} accessibilityRole="button">
            <Text style={{ fontFamily: 'Archivo_600SemiBold', fontSize: 13, color: NU.blueHi }}>{props.actionLabel}</Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}
