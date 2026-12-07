import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, Text, View, type LayoutChangeEvent } from 'react-native';
import Reanimated, {
  Easing, useAnimatedStyle, useSharedValue, withDelay, withTiming, runOnJS,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '../../theme';
import { useReducedMotionPreference } from '../../lib/reducedMotion';
import { Icon, type IconName } from './Icon';
import { AjBot, type AjBotMood } from '../aj/AjBot';
import { AjSpeechSequence } from '../aj/AjSpeechSequence';
import { AJ_BOT_HOP } from '../aj/ajBotMotion';
import {
  AJ_NOTIFICATION_AWAY_POSE, AJ_NOTIFICATION_BOT_SIZE, AJ_NOTIFICATION_CARD_STAGGER_MS,
  AJ_NOTIFICATION_ENTER, AJ_NOTIFICATION_EXIT, AJ_NOTIFICATION_LINE_GAP_MS, AJ_NOTIFICATION_MS_PER_CHAR,
  AJ_NOTIFICATION_MASCOT_GAP_PX, AJ_NOTIFICATION_SPEECH_START_MS, AJ_NOTIFICATION_TOP_CLEARANCE_PX,
} from '../aj/ajNotificationMotion';

/** Shared presentation only: safe-area layout, mascot choreography and actions. */
type InAppNotificationBannerBaseProps = {
  visible: boolean;
  /** Restarts delivery acknowledgement when a different notice replaces this one. */
  presentationKey?: string;
  onLayout?: (event: LayoutChangeEvent) => void;
  /** Complete message, or an explicit action after the card's entrance. */
  onPresented?: (reason: 'complete' | 'interaction') => void;
  actionLabel: string;
  title: string;
  body: string;
  dismissLabel: string;
  onPress: () => void;
  onDismiss: () => void;
};

type InAppNotificationBannerIconProps = InAppNotificationBannerBaseProps & {
  variant?: 'icon';
  icon: IconName;
  iconColor: string;
  iconBackgroundColor: string;
};

type InAppNotificationBannerMessengerProps = InAppNotificationBannerBaseProps & {
  variant: 'messenger';
};

export type InAppNotificationBannerProps =
  | InAppNotificationBannerIconProps
  | InAppNotificationBannerMessengerProps;

export function InAppNotificationBanner(props: InAppNotificationBannerProps) {
  const { visible, presentationKey, onLayout, onPresented, actionLabel, title, body, dismissLabel, onPress, onDismiss } = props;
  const messenger = props.variant === 'messenger';
  const { theme } = useTheme();
  const insets = useSafeAreaInsets();
  const reduceMotion = useReducedMotionPreference();
  // Stays mounted through the exit animation; `visible` already went false
  // by the time the caller actually wants this gone from the tree.
  const [mounted, setMounted] = useState(visible);
  const cardProgress = useSharedValue(0);
  const ajProgress = useSharedValue(0);
  // `botMood` is the baseline (idle vs. the happy little "I've arrived"
  // beat); `botTalking` overrides it to `talk` per `AjSpeechSequence` line,
  // exactly the `effectiveMood` pattern `AjMoment` already uses.
  const [botPhase, setBotPhase] = useState<'idle' | 'hop'>('idle');
  const [botMood, setBotMood] = useState<AjBotMood>('happy');
  const [botTalking, setBotTalking] = useState(false);
  // Forces `AjSpeechSequence` to remount (and retype from scratch) on every
  // fresh open, independent of whether the title/body text happens to be
  // identical to the previous time — unlike `enabled` below, this never
  // toggles during the exit, so the already-typed message fades out WITH
  // the card instead of blanking out the instant the close begins.
  const [speechKey, setSpeechKey] = useState(0);
  const hopTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const settleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onPresentedRef = useRef(onPresented);
  onPresentedRef.current = onPresented;
  const currentDelivery = useRef({ visible, presentationKey });
  currentDelivery.current = { visible, presentationKey };
  const presentationRef = useRef({ id: 0, key: presentationKey, active: false, entered: false, spoken: false, notified: false });
  const speechPresentationId = presentationRef.current.id;
  const finishPresentation = useCallback((id: number, stage: 'entered' | 'spoken' | 'exit') => {
    const presentation = presentationRef.current;
    if (presentation.id !== id || presentation.key !== currentDelivery.current.presentationKey) return;
    if (stage === 'exit') {
      if (!presentation.active && !currentDelivery.current.visible) setMounted(false);
      return;
    }
    if (!presentation.active || !currentDelivery.current.visible) return;
    presentation[stage] = true;
    if (presentation.entered && presentation.spoken && !presentation.notified) {
      presentation.notified = true;
      onPresentedRef.current?.('complete');
    }
  }, []);
  const interact = (action: () => void) => {
    const presentation = presentationRef.current;
    if (presentation.active && presentation.entered && currentDelivery.current.visible
      && presentation.key === currentDelivery.current.presentationKey) onPresentedRef.current?.('interaction');
    action();
  };

  useEffect(() => {
    const presentation = { id: presentationRef.current.id + 1, key: presentationKey, active: visible, entered: false, spoken: !messenger, notified: false };
    presentationRef.current = presentation;
    const presentationId = presentation.id;
    if (visible) setMounted(true);

    if (hopTimerRef.current) clearTimeout(hopTimerRef.current);
    if (settleTimerRef.current) clearTimeout(settleTimerRef.current);

    const cardDuration = reduceMotion ? 0 : (visible ? theme.motion.duration.slow : AJ_NOTIFICATION_EXIT.durationMs);
    const cardDelay = messenger && visible && !reduceMotion ? AJ_NOTIFICATION_CARD_STAGGER_MS : 0;
    cardProgress.value = withDelay(cardDelay, withTiming(visible ? 1 : 0, { duration: cardDuration }, (finished) => {
      if (finished && !visible) runOnJS(finishPresentation)(presentationId, 'exit');
      if (finished && visible) runOnJS(finishPresentation)(presentationId, 'entered');
    }));

    if (!messenger) return () => { presentation.active = false; };

    const ajDuration = reduceMotion ? 0 : (visible ? AJ_NOTIFICATION_ENTER.durationMs : AJ_NOTIFICATION_EXIT.durationMs);
    const [b1, b2, b3, b4] = visible ? AJ_NOTIFICATION_ENTER.bezier : AJ_NOTIFICATION_EXIT.bezier;
    ajProgress.value = withTiming(visible ? 1 : 0, { duration: ajDuration, easing: Easing.bezier(b1, b2, b3, b4) });

    if (visible) {
      // Replayed from scratch on every open, same as `AjMoment`'s own
      // entrance — never resumed from wherever a previous close left it, so
      // the sequence is safe to repeat as many times as the notification fires.
      setBotPhase('idle');
      setBotMood('happy');
      setBotTalking(false);
      setSpeechKey((key) => key + 1);
      const hopAt = reduceMotion ? 0 : AJ_NOTIFICATION_ENTER.durationMs;
      hopTimerRef.current = setTimeout(() => {
        setBotPhase('hop');
        settleTimerRef.current = setTimeout(() => setBotPhase('idle'), reduceMotion ? 0 : AJ_BOT_HOP.durationMs);
      }, hopAt);
    } else {
      setBotPhase('idle');
      setBotTalking(false);
    }
    return () => { presentation.active = false; };
  }, [visible, presentationKey, reduceMotion, messenger, cardProgress, ajProgress, theme.motion.duration.slow, finishPresentation]);

  useEffect(() => () => {
    if (hopTimerRef.current) clearTimeout(hopTimerRef.current);
    if (settleTimerRef.current) clearTimeout(settleTimerRef.current);
  }, []);

  const cardAnimatedStyle = useAnimatedStyle(() => ({
    opacity: cardProgress.value,
    transform: [{ translateY: (1 - cardProgress.value) * 12 }],
  }));

  const ajAnimatedStyle = useAnimatedStyle(() => {
    const p = ajProgress.value;
    return {
      opacity: p,
      transform: [
        { translateY: (1 - p) * AJ_NOTIFICATION_AWAY_POSE.translateY },
        { scale: AJ_NOTIFICATION_AWAY_POSE.scale + (1 - AJ_NOTIFICATION_AWAY_POSE.scale) * p },
        { rotate: `${(1 - p) * AJ_NOTIFICATION_AWAY_POSE.rotateDeg}deg` },
      ],
    };
  });

  if (!mounted) return null;

  const effectiveBotMood: AjBotMood = botTalking ? 'talk' : botMood;

  const titleStyle = { fontFamily: theme.fonts.uiSemi, fontSize: 17, lineHeight: 23, color: theme.colors.textPrimary, textAlign: 'left' as const };
  const bodyStyle = { fontFamily: theme.fonts.ui, fontSize: 13, lineHeight: 19, color: theme.colors.textSecondary, marginTop: 6, textAlign: 'left' as const };

  return (
    <View
      onLayout={onLayout}
      pointerEvents={visible ? 'box-none' : 'none'}
      accessibilityLiveRegion="polite"
      style={{
        position: 'absolute', top: insets.top + 8,
        left: 20, right: 20, alignItems: 'center',
        zIndex: 90,
      }}
    >
      <View pointerEvents="box-none" style={{ width: '100%', maxWidth: 420 }}>
        <Reanimated.View
          style={[
            {
              paddingHorizontal: 20, paddingBottom: 20,
              paddingTop: messenger ? AJ_NOTIFICATION_TOP_CLEARANCE_PX : 20,
              borderRadius: 20, backgroundColor: theme.colors.sheetBackground,
              borderWidth: 1, borderColor: theme.colors.borderStrong,
            },
            cardAnimatedStyle,
          ]}
        >
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
            {messenger ? (
              <View pointerEvents="none" style={{ width: AJ_NOTIFICATION_BOT_SIZE, flexShrink: 0 }}>
                <Reanimated.View
                  importantForAccessibility="no-hide-descendants"
                  accessibilityElementsHidden
                  style={[{ width: AJ_NOTIFICATION_BOT_SIZE, height: AJ_NOTIFICATION_BOT_SIZE }, ajAnimatedStyle]}
                >
                  <AjBot size={AJ_NOTIFICATION_BOT_SIZE} phase={botPhase} mood={effectiveBotMood} talking={botTalking} reduceMotion={reduceMotion} />
                </Reanimated.View>
              </View>
            ) : null}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`${title}. ${body}`}
              accessibilityHint={actionLabel}
              onPress={() => interact(onPress)}
              style={{ flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'flex-start', gap: 12 }}
            >
              {props.variant !== 'messenger' ? (
                <View style={{ width: 34, height: 34, borderRadius: 12, backgroundColor: props.iconBackgroundColor, alignItems: 'center', justifyContent: 'center' }}>
                  <Icon name={props.icon} size={18} color={props.iconColor} />
                </View>
              ) : null}
              <View style={{ flex: 1 }} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
                {messenger ? (
                  <>
                    {/* Reserve both full lines before typing starts: actions never jump. */}
                    <View style={{ opacity: 0 }}>
                      <Text style={titleStyle}>{title}</Text>
                      <Text style={bodyStyle}>{body}</Text>
                    </View>
                    <View style={{ position: 'absolute', top: 0, left: 0, right: 0 }}>
                      <AjSpeechSequence
                        key={speechKey}
                        lines={[title, body]}
                        enabled={mounted}
                        msPerChar={AJ_NOTIFICATION_MS_PER_CHAR}
                        gapMs={AJ_NOTIFICATION_LINE_GAP_MS}
                        startDelayMs={reduceMotion ? 0 : AJ_NOTIFICATION_ENTER.durationMs + AJ_NOTIFICATION_SPEECH_START_MS}
                        reduceMotion={reduceMotion}
                        leadLineStyle={titleStyle}
                        lineStyle={bodyStyle}
                        onLineStart={() => { if (visible) setBotTalking(true); }}
                        onLineDone={() => setBotTalking(false)}
                        onDone={() => { setBotMood('idle'); finishPresentation(speechPresentationId, 'spoken'); }}
                      />
                    </View>
                  </>
                ) : (
                  <>
                    <Text style={titleStyle}>{title}</Text>
                    <Text style={bodyStyle}>{body}</Text>
                  </>
                )}
              </View>
            </Pressable>

          </View>
          <View style={{ marginTop: messenger ? AJ_NOTIFICATION_MASCOT_GAP_PX : 16, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'stretch', gap: 12 }}>
            <Pressable
              onPress={() => interact(onDismiss)}
              accessibilityRole="button"
              style={({ pressed }) => ({
                flexGrow: 1, flexBasis: 0, minWidth: 110, minHeight: 44, paddingHorizontal: 12, paddingVertical: 12, borderRadius: theme.radii.md,
                alignItems: 'center', justifyContent: 'center', backgroundColor: pressed ? theme.colors.surfacePressed : theme.colors.surfaceMuted,
              })}
            >
              <Text style={{ fontFamily: theme.fonts.uiMed, fontSize: 13, textAlign: 'center', color: theme.colors.textSecondary }}>{dismissLabel}</Text>
            </Pressable>
            <Pressable
              onPress={() => interact(onPress)}
              accessibilityRole="button"
              style={({ pressed }) => ({
                flexGrow: 1, flexBasis: 0, minWidth: 110, minHeight: 44, paddingHorizontal: 16, paddingVertical: 12, borderRadius: theme.radii.md,
                flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10,
                backgroundColor: theme.colors.primary, opacity: pressed ? 0.8 : 1,
              })}
            >
              <Text style={{ fontFamily: theme.fonts.uiSemi, fontSize: 13, flexShrink: 1, textAlign: 'center', color: theme.colors.primaryForeground }}>{actionLabel}</Text>
              <Icon name="arrow-right" size={15} color={theme.colors.primaryForeground} />
            </Pressable>
          </View>
        </Reanimated.View>
      </View>
    </View>
  );
}
