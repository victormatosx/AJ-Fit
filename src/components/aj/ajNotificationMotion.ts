/** Compact notification choreography around the existing, unmodified AjBot. */
export const AJ_NOTIFICATION_BOT_SIZE = 56;

/** Internal panel spacing: room above AJ for his hop and below the content row for his exit travel. */
export const AJ_NOTIFICATION_TOP_CLEARANCE_PX = 28;
export const AJ_NOTIFICATION_MASCOT_GAP_PX = 24;

/** AJ leads; the card starts this many ms later, so AJ visibly brings it up with him. Exit has no stagger — the two close together, at the same instant. */
export const AJ_NOTIFICATION_CARD_STAGGER_MS = 90;

/** Where AJ's wrapper starts (entrance) / ends (exit) — one small "away" pose, reused for both directions since the wrapper simply travels toward or away from rest. */
export const AJ_NOTIFICATION_AWAY_POSE = {
  translateY: 22,
  scale: 0.72,
  rotateDeg: -6,
} as const;

export const AJ_NOTIFICATION_ENTER = {
  durationMs: 480,
  /** Same arrival-with-overshoot feel as `AJ_TRAVEL` in `ajBotMotion.ts`, tuned faster for this much shorter distance. */
  bezier: [0.34, 1.32, 0.5, 1] as const,
} as const;

export const AJ_NOTIFICATION_EXIT = {
  durationMs: 320,
  bezier: [0.4, 0, 1, 1] as const,
} as const;

/** Gap after AJ's arrival hop before the message starts typing — long enough that the bounce reads before the mouth takes over. */
export const AJ_NOTIFICATION_SPEECH_START_MS = 160;
export const AJ_NOTIFICATION_MS_PER_CHAR = 15;
export const AJ_NOTIFICATION_LINE_GAP_MS = 240;
