import { useState, useCallback, useRef, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { useLang } from '../../context/LanguageContext';
import { AUTO_DISMISS_MS, mayReplace } from './toastPolicy';

/**
 * Toast — transient confirmations, and failures that must NOT be transient.
 *
 * ── THE RULE ─────────────────────────────────────────────────────────────────
 * How long a toast lives is decided by its SEVERITY, never by the caller.
 * Success and info disappear on their own; an **error stays until the user
 * dismisses it**. Every toast used to auto-hide after 3.5s, including all 57
 * `showToast(..., 'error')` call sites, so a failure was on a timer: look at the
 * keyboard, look up, the red thing is gone and there is no way to ask what it
 * said. Deriving the duration here fixes all of those at once — and keeps them
 * fixed, because a call site cannot opt back into a disappearing error.
 *
 * The countdown lives in the COMPONENT, not the hook, so that hovering can pause
 * it without every page having to wire pause/resume handlers through.
 */

export interface ToastState {
  message: string;
  type: 'success' | 'error' | 'info';
}

interface ToastProps extends ToastState {
  /** Required for success/info — it is what the countdown calls when it expires. */
  onDismiss?: () => void;
}

// '✕' used to be the error icon, which now reads as a close button — so errors
// get the warning mark and ✕ means exactly one thing: dismiss.
const ICONS = { success: '✓', error: '⚠', info: 'ℹ' };
const COLORS = {
  success: 'bg-emerald-500 text-white',
  error:   'bg-ringo-500 text-white',
  info:    'bg-warmgray-800 text-white',
};

export default function Toast({ message, type, onDismiss }: ToastProps) {
  const { lang } = useLang();
  const en = lang === 'en';
  const isError = type === 'error';

  const [paused, setPaused] = useState(false);
  /* Time left when a hover paused the countdown, so resuming continues rather
     than restarting — a toast you hover twice should not outlive two full timers. */
  const remainingRef = useRef<number | null>(null);

  // Fresh message or severity = a fresh countdown.
  useEffect(() => { remainingRef.current = AUTO_DISMISS_MS[type]; }, [message, type]);

  useEffect(() => {
    if (!onDismiss || paused) return;
    const ms = remainingRef.current;
    if (ms == null) return;                 // an error: no timer at all
    const startedAt = Date.now();
    const id = setTimeout(onDismiss, ms);
    return () => {
      clearTimeout(id);
      // Banked on pause/unmount so the next run resumes from here.
      remainingRef.current = Math.max(0, ms - (Date.now() - startedAt));
    };
  }, [message, type, onDismiss, paused]);

  /* Esc closes the toast — the keyboard equivalent of the ✕, and the expected way
     out of anything that sits on screen indefinitely. */
  useEffect(() => {
    if (!onDismiss) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onDismiss(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onDismiss]);

  // Portal to <body>: pages render <Toast> inside .glass cards, whose
  // backdrop-filter creates a containing block that would trap position:fixed
  // (making the toast scroll away instead of pinning to the viewport). Rendering
  // through the body escapes that so it is always visible, at any scroll.
  return createPortal(
    <div
      /* An error interrupts (assertive); a confirmation waits its turn (polite).
         Without these a screen reader announced nothing at all. */
      role={isError ? 'alert' : 'status'}
      aria-live={isError ? 'assertive' : 'polite'}
      aria-atomic="true"
      /* Phone: bottom-centre, where the thumb is and where it cannot cover the
         page header or a 送信 button. Tablet and up: the familiar top-right. */
      className={`fixed z-toast animate-scale-in flex items-start gap-3
        left-4 right-4 bottom-6
        sm:left-auto sm:right-6 sm:bottom-auto sm:top-6 sm:max-w-sm
        px-5 py-3.5 rounded-2xl shadow-xl text-sm font-semibold
        ${COLORS[type]}`}
      /* Pause while the pointer or keyboard focus is on it — a 4s confirmation
         must not vanish mid-sentence because someone reads slowly. */
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
    >
      <span className="text-base leading-none mt-0.5 shrink-0">{ICONS[type]}</span>
      <span className="min-w-0 break-words">{message}</span>
      {/* A real <button>, not a click handler on the whole card: the card-wide
          click was invisible (nothing said it was dismissible) and destroyed an
          unread error on a stray click. Now ✕ is the only way to close it, and it
          is reachable by Tab. */}
      {onDismiss && (
        <button
          type="button"
          onClick={onDismiss}
          aria-label={en ? 'Dismiss' : '閉じる'}
          className="ml-auto -mr-1.5 -mt-0.5 shrink-0 w-6 h-6 rounded-lg leading-none
                     text-white/70 hover:text-white hover:bg-white/20
                     focus:outline-none focus:ring-2 focus:ring-white/70 transition-colors"
        >
          ✕
        </button>
      )}
    </div>,
    document.body,
  );
}

/**
 * Reusable toast hook. `show(message, type)` — the duration is NOT a parameter;
 * see THE RULE above. The component runs the countdown and calls `dismiss`.
 */
export function useToast() {
  const [toast, setToast] = useState<ToastState | null>(null);
  /* Mirrors `toast` for the eviction guard below. A ref, not the state value:
     `show` is a stable useCallback, so reading state there would see a stale
     closure and the guard would silently never fire. */
  const currentRef = useRef<ToastState | null>(null);

  const dismiss = useCallback(() => {
    currentRef.current = null;
    setToast(null);
  }, []);

  const show = useCallback((message: string, type: ToastState['type'] = 'success') => {
    /* EVICTION GUARD. `show` replaces whatever is on screen, so without this a
       success toast from the next action would silently delete an error the user
       had not read yet — the very thing persistence is meant to prevent. An error
       may be replaced by another error (the newer one is the current truth), but
       never by a success or an info.
       ponytail: one slot, guarded. If overlapping toasts are ever wanted, this is
       where a stack (max ~3, newest first) would replace the guard. */
    if (!mayReplace(currentRef.current?.type, type)) return;

    const next: ToastState = { message, type };
    currentRef.current = next;
    setToast(next);
  }, []);

  return { toast, show, dismiss };
}

