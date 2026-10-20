/**
 * How long a toast lives, and which toast may take the screen.
 *
 * Kept apart from Toast.tsx so it can be asserted without React, a DOM or the
 * language context — these two rules are the whole behaviour change and the
 * easiest part to regress by accident.
 */

export type ToastType = 'success' | 'error' | 'info';

/**
 * null = never auto-dismiss; the user is the only thing that closes it.
 *
 * Severity decides the lifetime, NEVER the caller. Every toast used to auto-hide
 * after 3.5s including all 57 `showToast(..., 'error')` sites, so a failure was on
 * a timer — look at the keyboard, look up, the red thing is gone with no way to
 * ask what it said. Deciding it here fixes every call site at once and keeps it
 * fixed, because a call site cannot opt back into a disappearing error.
 */
export const AUTO_DISMISS_MS: Record<ToastType, number | null> = {
  success: 4000,
  info:    4000,
  error:   null,
};

/**
 * May a toast of `nextType` take the single slot currently held by `current`?
 *
 * There is one slot, so `show` replaces whatever is on screen. Without this guard,
 * making errors persistent would quietly introduce a worse bug than the one it
 * fixed: an unread error sitting on screen, the user does something else, and the
 * success toast from that action deletes the error they had not read yet.
 */
export function mayReplace(currentType: ToastType | null | undefined, nextType: ToastType): boolean {
  if (nextType === 'error') return true;   // the newest failure is the current truth
  return currentType !== 'error';          // but nothing quieter may bury one
}
