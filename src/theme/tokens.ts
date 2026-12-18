/**
 * AJ Fit design tokens.
 *
 * Keep primitives in this file and consume the semantic names in UI code.
 * Existing color/font/radius keys are intentionally preserved for backwards
 * compatibility with screens created before the design system was formalized.
 */

export const palette = {
  black: '#000000',
  ink950: '#020010',
  ink900: '#060220',
  ink850: '#0a0620',
  /** Safety-notice sheet. */
  ink860: '#0a0920',
  navy800: '#04021c',
  navy700: '#051042',
  navy600: '#0a1a55',
  blue700: '#0b70f9',
  /** Weekday circles / Plan week dots — one hair warmer than `blue700`. */
  blue650: '#0d6ff9',
  blue620: '#1f74ff',
  blue600: '#1f82ff',
  blue500: '#4da3ff',
  blue400: '#7db4ff',
  blue300: '#9fd6ff',
  amber500: '#f2c063',
  ink875: '#09071f',
  white: '#ffffff',
  green500: '#22c55e',
  green400: '#60d99a',
  orange500: '#d95926',
  orange400: '#ffa840',
  yellow500: '#f5a623',
  red500: '#f0563f',
  red400: '#ff7676',
  red300: '#ff9a9a',
  red200: '#ffb3b3',
} as const;

export const alpha = {
  white02: 'rgba(255,255,255,0.02)',
  white03: 'rgba(255,255,255,0.03)',
  white04: 'rgba(255,255,255,0.04)',
  white05: 'rgba(255,255,255,0.05)',
  white06: 'rgba(255,255,255,0.06)',
  white07: 'rgba(255,255,255,0.07)',
  white08: 'rgba(255,255,255,0.08)',
  white09: 'rgba(255,255,255,0.09)',
  white10: 'rgba(255,255,255,0.10)',
  white12: 'rgba(255,255,255,0.12)',
  white14: 'rgba(255,255,255,0.14)',
  white18: 'rgba(255,255,255,0.18)',
  white20: 'rgba(255,255,255,0.20)',
  white22: 'rgba(255,255,255,0.22)',
  white32: 'rgba(255,255,255,0.32)',
  white35: 'rgba(255,255,255,0.35)',
  white40: 'rgba(255,255,255,0.40)',
  white42: 'rgba(255,255,255,0.42)',
  white45: 'rgba(255,255,255,0.45)',
  white48: 'rgba(255,255,255,0.48)',
  white50: 'rgba(255,255,255,0.50)',
  white55: 'rgba(255,255,255,0.55)',
  white60: 'rgba(255,255,255,0.60)',
  white65: 'rgba(255,255,255,0.65)',
  white68: 'rgba(255,255,255,0.68)',
  white70: 'rgba(255,255,255,0.70)',
  white72: 'rgba(255,255,255,0.72)',
  white75: 'rgba(255,255,255,0.75)',
  white78: 'rgba(255,255,255,0.78)',
  white80: 'rgba(255,255,255,0.80)',
  white82: 'rgba(255,255,255,0.82)',
  white85: 'rgba(255,255,255,0.85)',
  white88: 'rgba(255,255,255,0.88)',
  white90: 'rgba(255,255,255,0.90)',
  blue07: 'rgba(11,112,249,0.07)',
  blue12: 'rgba(11,112,249,0.12)',
  blue14: 'rgba(11,112,249,0.14)',
  blue16: 'rgba(11,112,249,0.16)',
  blue18: 'rgba(11,112,249,0.18)',
  blue30: 'rgba(11,112,249,0.30)',
  blue40: 'rgba(11,112,249,0.40)',
  blue45: 'rgba(11,112,249,0.45)',
  blue55: 'rgba(11,112,249,0.55)',
  blue60: 'rgba(11,112,249,0.60)',
  scrim55: 'rgba(0,0,0,0.55)',
  scrim84: 'rgba(0,0,0,0.84)',
} as const;

/**
 * Semantic color roles for the current AJ Fit Dark visual baseline.
 *
 * The descriptive names are the public contract for theme-aware UI. The
 * short names below remain aliases during the incremental migration so
 * existing screens keep reading the exact same values from one source.
 */
const semanticDarkColors = {
  background: palette.ink950,
  backgroundSecondary: palette.ink900,
  backgroundGradientTop: '#0a0530',
  backgroundGradientBottom: '#051236',
  surface: alpha.white03,
  surfaceSubtle: alpha.white02,
  surfaceMuted: alpha.white04,
  surfaceQuiet: 'rgba(255,255,255,0.025)',
  surfaceElevated: alpha.white05,
  surfacePressed: alpha.white06,
  surfaceSelected: alpha.blue12,
  textPrimary: palette.white,
  textSecondary: alpha.white65,
  textMuted: alpha.white55,
  textSubtle: alpha.white60,
  textEmphasis: alpha.white82,
  textStrong: alpha.white90,
  textInactive: 'rgba(255,255,255,0.50)',
  textSecondaryStrong: 'rgba(255,255,255,0.62)',
  textFaint: alpha.white32,
  textDisabled: alpha.white32,
  iconMuted: alpha.white40,
  iconStrong: alpha.white80,
  iconEmphasis: alpha.white70,
  emptyIcon: 'rgba(255,255,255,0.25)',
  border: alpha.white07,
  borderStrong: alpha.white12,
  divider: alpha.white08,
  dividerStrong: alpha.white10,
  primary: palette.blue700,
  primaryEmphasis: palette.blue500,
  primaryForeground: palette.white,
  inverseSurface: palette.white,
  inverseForeground: palette.ink950,
  inverseShadow: palette.white,
  primarySoft: alpha.blue16,
  focus: palette.blue500,
  success: palette.green500,
  warning: palette.orange400,
  danger: palette.red500,
  dangerText: palette.red300,
  overlay: alpha.scrim55,
  overlayStrong: alpha.scrim84,
  loadingOverlay: 'rgba(0,0,0,0.35)',
  modalBackdrop: 'rgba(0,0,0,0.65)',
  sheetBackdrop: alpha.scrim55,
  sheetBackground: palette.ink850,
  sheetBorder: alpha.white09,
  sheetDivider: alpha.white06,
  cardBackground: alpha.white03,
  cardBackgroundElevated: alpha.white05,
  cardBorder: alpha.white07,
  controlHighlight: alpha.white35,
  controlBackground: alpha.white05,
  controlBorder: alpha.white09,
  inputBackground: alpha.white05,
  inputBackgroundSubtle: alpha.white04,
  inputBorder: alpha.white12,
  inputBorderSubtle: alpha.white09,
  inputBorderError: palette.red500,
  inputText: palette.white,
  inputPlaceholder: alpha.white32,
  inputPlaceholderSubtle: 'rgba(255,255,255,0.30)',
  inputLabel: alpha.white65,
  inputIcon: alpha.white32,
  inputSelection: alpha.white08,
  authInputBackground: 'rgba(255,255,255,0.045)',
  authInputBorder: alpha.white09,
  authInputIcon: 'rgba(255,255,255,0.45)',
  authInputPlaceholder: alpha.white35,
  settingsGroupBackground: alpha.white03,
  settingsGroupBorder: alpha.white06,
  settingsDivider: alpha.white05,
  selectionBackground: alpha.blue18,
  selectionBorder: palette.blue500,
  selectionForeground: palette.white,
  choiceBackground: 'rgba(255,255,255,0.035)',
  choiceSelectedBackground: alpha.blue16,
  choiceBorder: alpha.white07,
  choiceSelectedBorder: palette.blue700,
  choiceIndex: alpha.white35,
  choiceText: palette.white,
  choiceTextSecondary: alpha.white85,
  choiceTick: 'rgba(11,112,249,0.85)',
  choiceIndicator: palette.white,
  uploadBackground: alpha.blue07,
  uploadBackgroundPressed: alpha.blue14,
  uploadBorder: 'rgba(77,163,255,0.45)',
  uploadBorderPressed: palette.blue500,
  progressTrack: alpha.white09,
  progressHighlight: palette.white,
  decorativeOutline: 'rgba(255,255,255,0.28)',
  decorativeOutlineSoft: alpha.white22,
  primarySurface: alpha.blue14,
  primarySurfaceSubtle: alpha.blue07,
  primarySurfaceSelected: 'rgba(11,112,249,0.13)',
  primarySurfaceActive: 'rgba(11,112,249,0.20)',
  primarySurfaceStrong: 'rgba(11,112,249,0.22)',
  primaryBorderQuiet: alpha.blue30,
  primaryBorderSoft: 'rgba(77,163,255,0.20)',
  primaryBorderHighlight: 'rgba(77,163,255,0.22)',
  primaryBorder: 'rgba(77,163,255,0.40)',
  primaryBorderMuted: alpha.blue40,
  primaryBorderStrong: 'rgba(11,112,249,0.42)',
  primaryBorderInteractive: 'rgba(11,112,249,0.45)',
  primaryGlow: alpha.blue55,
  primaryGlowStrong: 'rgba(11,112,249,0.70)',
  primaryActionOverlay: 'rgba(11,112,249,0.92)',
  primaryBorderSubtle: 'rgba(11,112,249,0.35)',
  primaryBorderFocus: 'rgba(11,112,249,0.50)',
  primaryBorderActive: 'rgba(77,163,255,0.75)',
  primaryForegroundSurface: alpha.white18,
  primaryForegroundBorder: alpha.white35,
  primaryForegroundHighlight: alpha.white40,
  indicatorInactive: 'rgba(255,255,255,0.30)',
  indicatorRest: alpha.white20,
  inputBackgroundQuiet: 'rgba(255,255,255,0.035)',
  inputBackgroundFocused: 'rgba(11,112,249,0.08)',
  inputBackgroundReadOnly: 'rgba(255,255,255,0.018)',
  inputBorderFocusStrong: 'rgba(77,163,255,0.72)',
  inputBorderErrorStrong: 'rgba(240,86,63,0.65)',
  inputBorderReadOnly: 'rgba(255,255,255,0.055)',
  feedbackErrorBackground: 'rgba(255,86,86,0.10)',
  feedbackErrorBorder: 'rgba(255,86,86,0.32)',
  feedbackErrorIcon: palette.red400,
  feedbackErrorText: palette.red200,
  feedbackErrorBackgroundSubtle: 'rgba(255,118,118,0.08)',
  feedbackErrorBorderSubtle: 'rgba(255,118,118,0.30)',
  feedbackErrorBorderMuted: 'rgba(255,118,118,0.28)',
  feedbackErrorTextStrong: palette.red400,
  feedbackCriticalBackground: 'rgba(240,86,63,0.07)',
  feedbackCriticalBackgroundSoft: 'rgba(240,86,63,0.08)',
  feedbackCriticalBorder: 'rgba(240,86,63,0.30)',
  feedbackCriticalText: '#ffb0b0',
  feedbackDangerBackground: 'rgba(240,86,63,0.10)',
  feedbackDangerBorder: 'rgba(240,86,63,0.35)',
  feedbackSuccessBackground: 'rgba(34,197,94,0.10)',
  feedbackSuccessBorder: 'rgba(34,197,94,0.35)',
  formErrorText: '#ff8d8d',
  feedbackInfoBackground: alpha.blue12,
  feedbackInfoBorder: 'rgba(77,163,255,0.32)',
  noticeBackground: 'rgba(11,112,249,0.10)',
  noticeBorder: 'rgba(77,163,255,0.32)',
  toastBackground: 'rgba(8,10,30,0.94)',
  toastSuccessBorder: 'rgba(34,197,94,0.40)',
  toastWarningBorder: 'rgba(245,166,35,0.40)',
  toastErrorBorder: 'rgba(240,86,63,0.40)',
  toastWarning: palette.yellow500,
  // ── In-app notification (docs/19_design_system.md §8 "Notificação interna") ──
  // Deliberately opaque and flat: the surface sits over arbitrary screen
  // content, so a translucent/gradient card would read differently on the
  // Home poster than on a white sheet. The tone of a notification lives
  // ONLY in `notificationDot` — never in this background or border.
  notificationSurface: '#0c0c17',
  notificationBorder: 'rgba(255,255,255,0.07)',
  notificationBody: 'rgba(255,255,255,0.5)',
  notificationAction: 'rgba(255,255,255,0.85)',
  statusForeground: palette.ink950,
  statusSuccessText: palette.green400,
  statusSuccessBackground: 'rgba(34,197,94,0.12)',
  statusInfoText: palette.blue500,
  statusInfoBackground: alpha.blue16,
  statusCautionText: palette.orange400,
  statusCautionBackground: 'rgba(255,168,64,0.12)',
  statusAttentionText: palette.red300,
  statusAttentionBackground: 'rgba(240,86,63,0.16)',
  statusOffText: alpha.white55,
  statusOffBackground: alpha.white06,
  floatingSurface: '#080323',
  floatingShadow: palette.black,
  workoutActiveBackground: 'rgba(11,112,249,0.10)',
  workoutActiveBorder: alpha.blue40,
  workoutRowBackground: 'rgba(255,255,255,0.025)',
  workoutRowBorder: alpha.white05,
  workoutSheetBackdrop: 'rgba(0,0,0,0.60)',
  workoutSheetBackground: '#05031e',
  workoutDialogBackdrop: 'rgba(2,0,16,0.90)',
  workoutDialogBackground: '#080522',
  workoutOverlay: 'rgba(2,0,16,0.95)',
  workoutOverlayStrong: 'rgba(2,0,16,0.96)',
  equipmentItemBackground: alpha.white03,
  equipmentItemSelectedBackground: alpha.blue12,
  equipmentItemBorder: alpha.white06,
  equipmentIconBackground: alpha.white04,
  equipmentIconSelectedBackground: alpha.blue18,
  equipmentIcon: '#cfe0ff',
  equipmentIconSelected: palette.blue400,
  equipmentCheckboxBorder: alpha.white20,
  statusConnected: palette.blue500,
  statusConnecting: '#caa84a',
  statusOffline: alpha.white40,
  counterBackground: alpha.white22,
  badgeBackground: alpha.white07,
  badgeBorder: alpha.white18,
  timeline: 'rgba(11,112,249,0.25)',
  hudCorner: 'rgba(77,163,255,0.65)',

  // ── Acquisition surfaces (Questionnaire / Plan / Auth / Paywall) ──────────
  // Roles introduced for the approved acquisition design. They exist as theme
  // roles rather than literals because `sharedComponentsTheme.test.ts` forbids
  // color literals in PlanReadyScreen/PaywallScreen, and because every one of
  // them needs a legible Light counterpart (see lightTokens.ts).

  /** Safety-notice sheet — one step lighter than `sheetBackground`, per design. */
  sheetBackgroundAlt: palette.ink860,
  /** Weekday circles and the Plan week dots. Deliberately distinct from `primary`. */
  scheduleDayActive: palette.blue650,
  /** AJ's spoken lines — the primary speech role. */
  textSpeech: alpha.white78,
  /** AJ's reaction/secondary lines, and supporting copy under a headline. */
  textSpeechSoft: alpha.white72,
  /** Sheet body copy (safety notice, disclosures). */
  textBodySoft: alpha.white68,
  /** Secondary CTA sub-label (e.g. the "today" line under a purchase button). */
  textActionSupport: alpha.white75,
  /** Mono section labels above a question title. */
  textLabelFaint: alpha.white42,
  /** Mono step counter in the questionnaire header. */
  textLabelQuiet: alpha.white45,
  /**
   * Supporting note printed under a blocked action — quieter than
   * `textMuted` on purpose, so the note never competes with the button it
   * explains ("Treino de hoje concluído" / "Você já treinou hoje...").
   */
  textNoteQuiet: alpha.white45,
  /** Option descriptions under a choice row label. */
  textOptionDescription: alpha.white48,
  /** Subtitles under a question title, and sheet sub-headlines. */
  textSubtleStrong: alpha.white50,
  /** Input/chip border at the heavier end of the design's .12–.14 range. */
  fieldBorderStrong: alpha.white14,
  /** Input border while showing a validation error. */
  fieldErrorBorder: '#ff5a6e',
  /** Validation error message text (inputs, age gate, weekday minimum). */
  fieldErrorText: '#ff8a7a',
  /** Safety gate, `REQUIRES_CLEARANCE`. */
  safetyWarning: '#f0ad42',
  /** Safety gate, `BLOCKED`. */
  safetyCritical: '#ff7568',
  /** Password strength meter below the policy threshold. */
  strengthWeak: '#ff8a5c',
  /** Accent glow, soft end of the design's .45–.6 range (primary buttons). */
  primaryGlowSoft: alpha.blue45,
  /** Accent glow, bright end (selected radios, weekday circles). */
  primaryGlowBright: alpha.blue60,
  /** Unselected radio ring on a borderless choice row. */
  radioRing: alpha.white22,
  /** Ruler ticks on the already-passed side of the needle. */
  rulerTickPassed: palette.blue620,
  /** Ruler ticks on the upcoming side of the needle. */
  rulerTickUpcoming: 'rgba(11,112,249,0.42)',
  /** Locked-preview index chip behind a blurred plan row. */
  lockedPreviewChip: alpha.blue16,
} as const;

export const colors = {
  ...semanticDarkColors,

  // Compatibility aliases. Remove only after the remaining screens have
  // migrated to the semantic names above.
  bg: semanticDarkColors.background,
  bg2: semanticDarkColors.backgroundSecondary,
  bgGradTop: semanticDarkColors.backgroundGradientTop,
  bgGradBottom: semanticDarkColors.backgroundGradientBottom,
  surfaceRaised: semanticDarkColors.surfaceElevated,
  accent: semanticDarkColors.primary,
  accentHi: semanticDarkColors.primaryEmphasis,
  accentSoft: semanticDarkColors.primarySoft,
  text: semanticDarkColors.textPrimary,
  mute: semanticDarkColors.textMuted,
  faint: semanticDarkColors.textFaint,
  disabled: semanticDarkColors.textDisabled,
  hair: semanticDarkColors.divider,
  cardBg: semanticDarkColors.cardBackground,
  cardBgHi: semanticDarkColors.cardBackgroundElevated,
} as const;

export const gradients = {
  brand: [palette.blue600, palette.blue700] as const,
  progress: [palette.blue700, palette.blue500] as const,
  background: ['#0a0530', '#051236'] as const,
  poster: [palette.navy600, palette.navy700, palette.navy800] as const,
  glass: [alpha.white05, 'rgba(255,255,255,0.015)'] as const,
  accentWash: ['rgba(11,112,249,0.24)', 'rgba(11,112,249,0.04)'] as const,
  sheetAccent: ['rgba(11,112,249,0.30)', 'rgba(11,112,249,0.08)'] as const,
  accentState: ['rgba(11,112,249,0.28)', 'rgba(11,112,249,0.05)'] as const,
  accentSummary: ['rgba(11,112,249,0.22)', 'rgba(11,112,249,0.04)'] as const,
  /** The step a timed checklist is currently working on (Analyzing screen). */
  stepActive: ['rgba(11,112,249,0.16)', 'rgba(11,112,249,0.05)'] as const,
  subscriptionStatus: [
    'rgba(11,112,249,0.18)',
    'rgba(11,112,249,0.03)',
    'rgba(255,255,255,0.015)',
  ] as const,
} as const;

/** Structural chart roles. Series colors may still be supplied by callers
 * when they encode distinct data (for example weight versus body fat). */
export const chart = {
  axis: semanticDarkColors.divider,
  grid: semanticDarkColors.divider,
  label: semanticDarkColors.textFaint,
  background: semanticDarkColors.background,
  primaryLine: semanticDarkColors.primaryEmphasis,
  primaryAreaStart: semanticDarkColors.primaryEmphasis,
  primaryAreaEnd: semanticDarkColors.primary,
  endpoint: semanticDarkColors.textPrimary,
  tooltipBackground: semanticDarkColors.surfaceElevated,
  tooltipText: semanticDarkColors.textPrimary,
  consistency: {
    doneBackground: 'rgba(11,112,249,0.28)',
    doneBorder: 'rgba(11,112,249,0.50)',
    doneMarker: palette.blue400,
    todayGradient: [palette.blue600, palette.blue700] as const,
    todayBorder: palette.blue400,
    missedBackground: 'rgba(255,80,80,0.10)',
    missedBorder: 'rgba(255,90,90,0.40)',
    missedText: palette.red300,
    pendingBorder: alpha.blue55,
    pendingText: palette.blue400,
  },
} as const;

export const fonts = {
  display: 'Anton_400Regular',
  ui: 'Archivo_400Regular',
  uiMed: 'Archivo_500Medium',
  uiSemi: 'Archivo_600SemiBold',
  uiBold: 'Archivo_700Bold',
  mono: 'JetBrainsMono_400Regular',
  monoBold: 'JetBrainsMono_700Bold',
} as const;

// Anton has tall glyph metrics that iOS (not Android — Android's
// includeFontPadding already reserves this space by default) crops the top
// of the glyph whenever lineHeight is too tight. 1.15x looked reasonable on
// paper but still clipped real iPhones (confirmed on the Analyzing screen's
// percentage digits and the Presentation screen's headline — see
// docs/08_log_de_evolucao.md 2026-08-16); 1.45x is the smallest ratio that
// held up. Always derive display line height with this helper — never
// hardcode a lineHeight next to fonts.display.
export const displayLineHeight = (size: number) => Math.round(size * 1.45);

/** Canonical text roles. Values are React Native TextStyle-compatible. */
export const typography = {
  displayHero: {
    fontFamily: fonts.display,
    fontSize: 46,
    lineHeight: displayLineHeight(46),
    letterSpacing: 0.5,
  },
  displayLarge: {
    fontFamily: fonts.display,
    fontSize: 38,
    lineHeight: displayLineHeight(38),
    letterSpacing: 0.5,
  },
  displayMedium: {
    fontFamily: fonts.display,
    fontSize: 34,
    lineHeight: displayLineHeight(34),
    letterSpacing: 0.5,
  },
  displaySmall: {
    fontFamily: fonts.display,
    fontSize: 26,
    lineHeight: displayLineHeight(26),
    letterSpacing: 0.5,
  },
  title: { fontFamily: fonts.uiBold, fontSize: 17, lineHeight: 22 },
  subtitle: { fontFamily: fonts.uiSemi, fontSize: 14.5, lineHeight: 20 },
  body: { fontFamily: fonts.ui, fontSize: 14, lineHeight: 21 },
  bodySmall: { fontFamily: fonts.ui, fontSize: 12.5, lineHeight: 18 },
  button: { fontFamily: fonts.display, fontSize: 17, letterSpacing: 1.5 },
  label: { fontFamily: fonts.mono, fontSize: 10, letterSpacing: 2 },
  labelStrong: { fontFamily: fonts.monoBold, fontSize: 10, letterSpacing: 2 },
  data: { fontFamily: fonts.mono, fontSize: 11, letterSpacing: 0.5 },
} as const;

/** 4 pt base grid. Half steps support the compact density already in use. */
export const spacing = {
  0: 0,
  0.5: 2,
  1: 4,
  1.5: 6,
  2: 8,
  2.5: 10,
  3: 12,
  3.5: 14,
  4: 16,
  4.5: 18,
  5: 20,
  5.5: 22,
  6: 24,
  7: 28,
  8: 32,
  9: 36,
  10: 40,
  12: 48,
  14: 56,
  16: 64,
} as const;

export const radii = {
  xs: 6,
  sm: 8,
  control: 10,
  md: 12,
  lg: 14,
  xl: 16,
  xxl: 18,
  pill: 999,
} as const;

export const sizes = {
  controlSm: 40,
  controlMd: 48,
  controlLg: 58,
  iconSm: 14,
  iconMd: 18,
  iconLg: 22,
  screenGutter: 22,
  contentMaxWidth: 420,
  modalMaxWidth: 340,
  hairline: 1,
} as const;

export const opacity = {
  pressed: 0.82,
  disabled: 0.35,
  inputDisabled: 0.45,
  subtle: 0.55,
} as const;

export const shadows = {
  accent: {
    shadowColor: palette.blue700,
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.45,
    shadowRadius: 30,
    elevation: 12,
  },
  card: {
    shadowColor: palette.black,
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.28,
    shadowRadius: 20,
    elevation: 8,
  },
  nav: {
    shadowColor: palette.black,
    shadowOffset: { width: 0, height: -8 },
    shadowOpacity: 0.5,
    shadowRadius: 30,
    elevation: 12,
  },
  /** In-app notification: lifts the card off arbitrary screen content. */
  notification: {
    shadowColor: palette.black,
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.4,
    shadowRadius: 30,
    elevation: 12,
  },
} as const;

export const motion = {
  duration: { fast: 120, normal: 200, slow: 320 },
  tickerLoop: 18000,
} as const;

export const designTokens = {
  palette,
  alpha,
  colors,
  gradients,
  fonts,
  typography,
  spacing,
  radii,
  sizes,
  opacity,
  shadows,
  motion,
} as const;
