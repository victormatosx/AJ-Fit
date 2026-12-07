import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  AJ_NOTIFICATION_AWAY_POSE, AJ_NOTIFICATION_BOT_SIZE,
  AJ_NOTIFICATION_MASCOT_GAP_PX, AJ_NOTIFICATION_TOP_CLEARANCE_PX,
} from '../aj/ajNotificationMotion';
import { AJ_BOT_FLOAT, AJ_BOT_HOP_TRACKS } from '../aj/ajBotMotion';

const source = readFileSync('src/components/NutritionReadyBanner.tsx', 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\/\/.*$/gm, '');

const primitiveSource = readFileSync('src/components/ui/InAppNotificationBanner.tsx', 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\/\/.*$/gm, '');

const notificationSource = readFileSync('src/components/nutrition/NutritionReadyNotification.tsx', 'utf8');
const previewSource = readFileSync('src/components/dev/NutritionGenerationDevTools.tsx', 'utf8');

const motionSource = readFileSync('src/components/aj/ajNotificationMotion.ts', 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\/\/.*$/gm, '');

describe('NutritionReadyBanner design regressions', () => {
  it('delegates presentation to the shared nutrition notification instead of a bespoke View', () => {
    // Regression: this banner used to hand-roll its own floating `<View>` —
    // the one in-app notification the app had. Any future one should reuse
    // this primitive instead of growing a second parallel implementation.
    expect(source).toContain("import { NutritionReadyNotification } from './nutrition/NutritionReadyNotification'");
    expect(source).toMatch(/<NutritionReadyNotification[\s\S]*?\/>/);
    expect(source).not.toMatch(/return <View onLayout/);
  });

  it('uses one messenger presentation and identical copy for real and simulated delivery', () => {
    expect(notificationSource).toContain('variant="messenger"');
    expect(notificationSource).toContain("t('onboarding.readyTitle')");
    expect(notificationSource).toContain("t('onboarding.readyBody')");
    expect(notificationSource).toContain("t('history.view')");
    expect(notificationSource).toContain("t('onboarding.dismiss')");
    expect(previewSource).toContain('<NutritionReadyNotification');
    expect(previewSource).not.toContain('<InAppNotificationBanner');
  });

  it('preserves the existing presentation lifecycle, open and dismiss behavior', () => {
    // Layout cannot consume the notice before the entrance/typing complete.
    expect(source).toContain('if (hasLayout.current) presentation.current?.onLayout()');
    expect(source).toContain("if (reason === 'interaction') presentation.current?.onInteraction()");
    expect(source).toContain('else presentation.current?.onPresented()');
    expect(source).toMatch(/onPress=\{\(\) => \{ setReady\(null\); onOpen\(\); \}\}/);
    expect(source).toMatch(/onDismiss=\{\(\) => setReady\(null\)\}/);
  });

  it('never renders a null gate that would skip the primitive\'s own exit animation', () => {
    // Regression risk of the extraction: returning `null` early (the old
    // pattern) would unmount the primitive instantly on dismiss/expiry,
    // skipping its exit animation entirely. `visible` must be passed through
    // instead, letting the primitive animate out before it unmounts itself.
    expect(source).toMatch(/const visible = Boolean\(/);
    expect(source).toContain('visible={visible}');
    expect(source).not.toMatch(/if \(!ready[\s\S]*?\) return null;/);
  });
});

describe('InAppNotificationBanner primitive design regressions', () => {
  it('uses an opaque sheet surface instead of a near-transparent wash', () => {
    // `surfaceElevated` is a near-transparent wash meant for cards sitting on
    // an already-opaque screen background — this banner floats over
    // arbitrary screen content, so it needs a fully solid surface.
    expect(primitiveSource).toContain('backgroundColor: theme.colors.sheetBackground');
    expect(primitiveSource).not.toContain('theme.colors.surfaceElevated');
  });

  it('positions below the safe area with extra room for the mascot animation', () => {
    expect(primitiveSource).toContain('useSafeAreaInsets');
    expect(primitiveSource).toContain('top: insets.top');
    expect(primitiveSource).not.toMatch(/top:\s*56\b/);
    expect(primitiveSource).toContain('AJ_NOTIFICATION_TOP_CLEARANCE_PX');
  });

  it('uses a quiet neutral outline and a blue action without tinted shadows', () => {
    expect(primitiveSource).toContain('borderColor: theme.colors.borderStrong');
    expect(primitiveSource).toContain('backgroundColor: theme.colors.primary');
    expect(primitiveSource).not.toMatch(/shadowColor|accentBorderColor|toastSuccessBorder/);
    expect(primitiveSource).toContain('<Icon name={props.icon}');
  });

  it('animates the card in and out instead of appearing/disappearing instantly', () => {
    expect(primitiveSource).toContain('useAnimatedStyle');
    expect(primitiveSource).toContain('withTiming');
    expect(primitiveSource).toMatch(/opacity:\s*cardProgress\.value/);
    // Stays mounted until the exit animation actually finishes, instead of
    // unmounting the instant the caller flips `visible` to false.
    expect(primitiveSource).toMatch(/if \(finished && !visible\) runOnJS\(finishPresentation\)\(presentationId, 'exit'\)/);
    expect(primitiveSource).toContain('if (presentation.id !== id || presentation.key !== currentDelivery.current.presentationKey) return;');
    expect(primitiveSource).toContain('if (!presentation.active && !currentDelivery.current.visible) setMounted(false);');
  });

  it('respects the reduced-motion preference', () => {
    expect(primitiveSource).toContain('useReducedMotionPreference');
    expect(primitiveSource).toMatch(/reduceMotion \? 0 :/);
  });

  it('reuses the real, unmodified AjBot and AjSpeechSequence instead of a second mascot/typing implementation', () => {
    expect(primitiveSource).toContain("import { AjBot, type AjBotMood } from '../aj/AjBot'");
    expect(primitiveSource).toContain("import { AjSpeechSequence } from '../aj/AjSpeechSequence'");
    // Only AjBot's existing `idle`/`hop` phases are driven — never a new
    // phase added to the shared mascot component itself.
    expect(primitiveSource).toContain("useState<'idle' | 'hop'>('idle')");
    expect(primitiveSource).not.toMatch(/phase=\{?'enter'|phase=\{?'exit'/);
    // The arrival bounce reuses the exact same constant AjMoment's own
    // "settling" stage reuses — not a second, reinvented hop timing.
    expect(primitiveSource).toContain("import { AJ_BOT_HOP } from '../aj/ajBotMotion'");
    expect(primitiveSource).toContain('AJ_BOT_HOP.durationMs');
  });

  it('drives AJ and the card from the same visible transition, with AJ leading, so the two can never drift out of sync', () => {
    expect(primitiveSource).toContain('AJ_NOTIFICATION_CARD_STAGGER_MS');
    expect(primitiveSource).toMatch(/cardDelay = messenger && visible && !reduceMotion \? AJ_NOTIFICATION_CARD_STAGGER_MS : 0/);
  });

  it('replays the full entrance from scratch on every open, never resuming mid-arc, so the animation is safe to repeat', () => {
    const effectStart = primitiveSource.indexOf('useEffect(() => {');
    const effectBody = primitiveSource.slice(effectStart, effectStart + 2200);
    expect(effectBody).toContain("setBotPhase('idle')");
    expect(effectBody).toContain("setBotMood('happy')");
    expect(effectBody).toContain('setBotTalking(false)');
    expect(effectBody).toContain('setSpeechKey((key) => key + 1)');
  });

  it('keeps the typed message mounted through the exit instead of blanking it before the card fades', () => {
    // `enabled` only toggles the mascot's typing state, never the card's own
    // fade — binding it to the live `visible` prop would blank the text the
    // instant a close begins, well before the card's opacity animation
    // finishes. `mounted` stays true throughout that fade.
    expect(primitiveSource).toContain('enabled={mounted}');
    expect(primitiveSource).not.toContain('enabled={visible}');
  });
});

describe('ajNotificationMotion design regressions', () => {
  it('defines its own, smaller-scale choreography instead of reusing AjMoment\'s full-screen travel distances', () => {
    // AJ_BOT_ENTER/AJ_BOT_EXIT in ajBotMotion.ts travel 170-480px, authored
    // for a full-screen moment — reusing those verbatim here would fly AJ
    // across most of the screen into a compact card.
    expect(motionSource).toContain('AJ_NOTIFICATION_AWAY_POSE');
    expect(motionSource).not.toContain('AJ_BOT_ENTER');
    expect(motionSource).not.toContain('AJ_BOT_EXIT');
  });

  it('keeps the mascot inside the panel and clear of the actions throughout travel, float and the arrival hop', () => {
    const size = AJ_NOTIFICATION_BOT_SIZE;
    const actionsTop = AJ_NOTIFICATION_TOP_CLEARANCE_PX + size + AJ_NOTIFICATION_MASCOT_GAP_PX;
    for (let step = 0; step <= 100; step += 1) {
      const progress = step / 100;
      const scale = AJ_NOTIFICATION_AWAY_POSE.scale + (1 - AJ_NOTIFICATION_AWAY_POSE.scale) * progress;
      const radians = (1 - progress) * AJ_NOTIFICATION_AWAY_POSE.rotateDeg * Math.PI / 180;
      const halfExtent = size * scale * (Math.abs(Math.cos(radians)) + Math.abs(Math.sin(radians))) / 2;
      const center = AJ_NOTIFICATION_TOP_CLEARANCE_PX + size / 2 + (1 - progress) * AJ_NOTIFICATION_AWAY_POSE.translateY;
      expect(center + halfExtent).toBeLessThan(actionsTop);
    }
    const hop = AJ_BOT_HOP_TRACKS;
    for (let frame = 0; frame < hop.translateY.output.length; frame += 1) {
      const halfExtent = size * hop.scaleY.output[frame] / 2;
      const center = AJ_NOTIFICATION_TOP_CLEARANCE_PX + size / 2 + hop.translateY.output[frame];
      expect(center + halfExtent).toBeLessThan(actionsTop);
      expect(center - halfExtent + AJ_BOT_FLOAT.translateY).toBeGreaterThan(0);
    }
  });

  it('places the whole mascot to the left of the text inside the panel with equal action columns', () => {
    expect(primitiveSource).toContain('paddingTop: messenger ? AJ_NOTIFICATION_TOP_CLEARANCE_PX : 20');
    expect(primitiveSource.indexOf('            cardAnimatedStyle,')).toBeLessThan(primitiveSource.indexOf('<AjBot size='));
    expect(primitiveSource).not.toContain('paddingLeft: 24');
    expect(primitiveSource).toContain("textAlign: 'left'");
    expect(primitiveSource.indexOf('<AjBot size=')).toBeLessThan(primitiveSource.indexOf('<AjSpeechSequence'));
    expect(primitiveSource).toContain("flexDirection: 'row', alignItems: 'center', gap: 12");
    expect(primitiveSource).toContain('width: AJ_NOTIFICATION_BOT_SIZE, flexShrink: 0');
    expect(primitiveSource.match(/flexGrow: 1, flexBasis: 0, minWidth: 110/g)).toHaveLength(2);
    expect(primitiveSource).toContain('marginTop: messenger ? AJ_NOTIFICATION_MASCOT_GAP_PX : 16');
    expect(primitiveSource).not.toContain('AJ_NOTIFICATION_OVERLAP_PX');
    expect(motionSource).not.toContain('AJ_NOTIFICATION_OVERLAP_PX');
  });
});
