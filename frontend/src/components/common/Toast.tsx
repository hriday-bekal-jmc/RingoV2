import { useState, useCallback, useRef } from 'react';
import { createPortal } from 'react-dom';

export interface ToastState {
  message: string;
  type: 'success' | 'error' | 'info';
}

interface ToastProps extends ToastState {
  onDismiss?: () => void;
}

const ICONS = { success: '✓', error: '✕', info: 'ℹ' };
const COLORS = {
  success: 'bg-emerald-500 text-white',
  error:   'bg-ringo-500 text-white',
  info:    'bg-warmgray-800 text-white',
};

export default function Toast({ message, type, onDismiss }: ToastProps) {
  // Portal to <body>: pages render <Toast> inside .glass cards, whose
  // backdrop-filter creates a containing block that would trap position:fixed
  // (making the toast scroll away instead of pinning to the viewport). Rendering
  // through the body escapes that so top-right is always visible, at any scroll.
  return createPortal(
    <div
      className={`fixed top-6 right-6 z-toast animate-scale-in flex items-center gap-3
        px-5 py-3.5 rounded-2xl shadow-xl text-sm font-semibold max-w-sm cursor-pointer
        ${COLORS[type]}`}
      onClick={onDismiss}
    >
      <span className="text-base leading-none">{ICONS[type]}</span>
      <span>{message}</span>
    </div>,
    document.body,
  );
}

/** Reusable toast hook */
export function useToast() {
  const [toast, setToast] = useState<ToastState | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const show = useCallback((message: string, type: ToastState['type'] = 'success', ms = 3500) => {
    if (timerRef.current) clearTimeout(timerRef.current);
    setToast({ message, type });
    timerRef.current = setTimeout(() => setToast(null), ms);
  }, []);

  const dismiss = useCallback(() => {
    if (timerRef.current) clearTimeout(timerRef.current);
    setToast(null);
  }, []);

  return { toast, show, dismiss };
}
