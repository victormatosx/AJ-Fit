/**
 * The in-app notification's geometry and motion, in one place so the card,
 * the host and the structural tests all read the same numbers
 * (docs/19_design_system.md §8 "Notificação interna").
 */

/** Gap between the safe-area top and the first card. */
export const NOTIFICATION_TOP_GAP = 8;
/** Left/right margin — the stack is the screen width minus twice this. */
export const NOTIFICATION_SIDE_MARGIN = 12;
/** Vertical gap between two stacked cards. */
export const NOTIFICATION_STACK_GAP = 8;
/** Hard cap on simultaneously visible cards; the oldest leaves to make room. */
export const NOTIFICATION_MAX_VISIBLE = 2;
/** How long a card stays before dismissing itself. */
export const NOTIFICATION_LIFETIME_MS = 5000;

export const NOTIFICATION_ENTER_MS = 380;
export const NOTIFICATION_EXIT_MS = 240;
/** Travel of the enter/exit slide, in px. Enter comes down, exit goes up. */
export const NOTIFICATION_SLIDE_PX = 10;
/** Upward drag past this distance dismisses; anything less springs back. */
export const NOTIFICATION_SWIPE_THRESHOLD = 24;

/** The enter curve — CSS `cubic-bezier(.2,.8,.2,1)`. */
export const NOTIFICATION_ENTER_BEZIER = [0.2, 0.8, 0.2, 1] as const;
