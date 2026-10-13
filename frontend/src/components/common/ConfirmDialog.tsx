// Simple centered modal for full-form confirmations.
//
// For row-level destructive actions (delete this row), prefer InlineConfirm —
// it transforms the row's action button in place, no backdrop, no positioning.
//
// This component is now reserved for confirmations that span multiple fields
// or carry significant warning text (e.g. submit-application confirm in
// History.tsx).

import { createPortal } from 'react-dom';
import { useScrollLock } from '../../hooks/useScrollLock';

interface ConfirmDialogProps {
  isOpen: boolean;
  title: string;
  message: string;
  confirmLabel?: string;
  confirmClass?: string;
  cancelLabel?: string;
  onConfirm: () => void;
  onCancel: () => void;
  /** Extra actions rendered between Cancel and Confirm (e.g. soft-delete) */
  extraActions?: React.ReactNode;
  /** Body rendered under the message — for a confirmation that needs one input
   *  (差し戻し先). Anything bigger than a single control belongs in its own modal. */
  children?: React.ReactNode;
  /** Gate the confirm button while that input is still empty. */
  confirmDisabled?: boolean;
}

export default function ConfirmDialog({
  isOpen,
  title,
  message,
  confirmLabel = '確認',
  confirmClass = 'btn-danger',
  cancelLabel = 'キャンセル',
  onConfirm,
  onCancel,
  extraActions,
  children,
  confirmDisabled = false,
}: ConfirmDialogProps) {
  // Lock <main> scroll while open so backdrop dim isn't undermined by user
  // accidentally scrolling. <main> is the scroll container, not <body>.
  useScrollLock(isOpen);

  if (!isOpen) return null;

  // Portaled to body like the other overlays: when this is rendered from INSIDE a modal, an
  // ancestor using backdrop-filter (.glass) becomes the containing block for `fixed`, which
  // would trap the dialog inside that panel instead of covering the viewport.
  return createPortal(
    <div className="fixed inset-0 z-dialog flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-warmgray-900/50 backdrop-blur-sm" onClick={onCancel} />
      <div className="relative glass rounded-3xl shadow-2xl w-full max-w-sm p-7 space-y-5 animate-scale-in">
        <div className="flex items-start gap-4">
          <div className="w-11 h-11 rounded-2xl bg-red-100 flex items-center justify-center text-xl shrink-0">
            ⚠️
          </div>
          <div>
            <h3 className="text-base font-bold text-warmgray-800">{title}</h3>
            <p className="text-sm text-warmgray-500 mt-1 leading-relaxed">{message}</p>
          </div>
        </div>
        {children}
        <div className="flex flex-col gap-2 pt-1">
          <button
            className={`${confirmClass} disabled:opacity-50 disabled:cursor-not-allowed`}
            onClick={onConfirm}
            disabled={confirmDisabled}
          >
            {confirmLabel}
          </button>
          {extraActions}
          <button className="btn-ghost text-warmgray-500" onClick={onCancel}>
            {cancelLabel}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
