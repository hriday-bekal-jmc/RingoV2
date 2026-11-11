/**
 * ⋯ action menu — one place for every secondary / destructive action on a record.
 *
 * The detail page header grew a button per feature (copy, PDF, 精算取り消し, 精算せずに完了,
 * 取り消し …) until it wrapped and destructive actions sat beside everyday ones. Rule now:
 * at most ONE primary button (the viewer's obvious next step) + this menu. A new action is
 * one more item, never a layout change.
 *
 * Each item carries an icon AND a one-line hint saying what will happen, so it can be
 * picked without thinking. `danger` items are red and should come last; `divider` draws a
 * line above an item to separate groups. Destructive items still open their own
 * confirmation dialog — the menu never acts irreversibly by itself.
 *
 * Portal-rendered at the trigger's rect so a scroll/overflow container never clips it.
 * Closes on outside click, scroll, resize and Esc; ↑/↓ move between items.
 */
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import Icon, { type IconName } from './Icon';

export interface ActionMenuItem {
  label: string;
  onClick: () => void;
  icon?: IconName;
  /** One short line under the label: what happens if you press it. */
  hint?: string;
  danger?: boolean;
  /** Separator line above this item (start of a new group). */
  divider?: boolean;
}

export default function ActionMenu({
  items, label, title = '操作',
}: {
  items: ActionMenuItem[];
  /** Text next to the ⋯ (e.g. 「その他」). Omit for an icon-only trigger (table rows). */
  label?: string;
  title?: string;
}) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; right: number } | null>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    const onDoc = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!btnRef.current?.contains(t) && !menuRef.current?.contains(t)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { setOpen(false); btnRef.current?.focus(); return; }
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      e.preventDefault();
      const btns = Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? []);
      const i = btns.indexOf(document.activeElement as HTMLButtonElement);
      const next = e.key === 'ArrowDown' ? (i + 1) % btns.length : (i - 1 + btns.length) % btns.length;
      btns[next]?.focus();
    };
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    // Focus the first item so keyboard users land inside the menu.
    requestAnimationFrame(() => menuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus());
    return () => {
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
      document.removeEventListener('mousedown', onDoc);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  if (items.length === 0) return null;

  const toggle = (e: React.MouseEvent) => {
    e.stopPropagation();   // rows are clickable — opening the menu must not navigate
    const r = btnRef.current?.getBoundingClientRect();
    if (r) setPos({ top: r.bottom + 4, right: Math.max(8, window.innerWidth - r.right) });
    setOpen((o) => !o);
  };

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        onClick={toggle}
        title={title}
        aria-label={label ?? title}
        aria-haspopup="menu"
        aria-expanded={open}
        className={label
          ? 'no-print flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white/60 border border-white/80 text-warmgray-600 hover:bg-white/90 hover:text-ringo-600 transition-colors text-xs font-semibold'
          : 'p-1.5 rounded-lg text-warmgray-400 hover:text-warmgray-700 hover:bg-white/60 transition-colors'}
      >
        <Icon name="dots" className="w-4 h-4" />
        {label}
      </button>
      {open && pos && createPortal(
        <div
          ref={menuRef}
          role="menu"
          className="fixed z-[60] min-w-[220px] max-w-[300px] bg-white rounded-xl shadow-[0_8px_28px_rgba(60,40,20,0.18)] border border-warmgray-100 py-1 animate-scale-in origin-top-right"
          style={{ top: pos.top, right: pos.right }}
          onClick={(e) => e.stopPropagation()}
        >
          {items.map((it, i) => (
            <div key={i}>
              {it.divider && i > 0 && <div className="my-1 border-t border-warmgray-100" />}
              <button
                type="button"
                role="menuitem"
                onClick={() => { setOpen(false); it.onClick(); }}
                className={`w-full flex items-start gap-2.5 text-left px-3 py-2 hover:bg-warmgray-50 focus:bg-warmgray-50 focus:outline-none transition-colors ${
                  it.danger ? 'text-red-600' : 'text-warmgray-700'}`}
              >
                {it.icon && <Icon name={it.icon} className="w-4 h-4 mt-0.5 shrink-0" />}
                <span className="min-w-0">
                  <span className="block text-xs font-semibold">{it.label}</span>
                  {it.hint && (
                    <span className={`block text-[11px] leading-snug mt-0.5 ${it.danger ? 'text-red-400' : 'text-warmgray-400'}`}>
                      {it.hint}
                    </span>
                  )}
                </span>
              </button>
            </div>
          ))}
        </div>,
        document.body,
      )}
    </>
  );
}
