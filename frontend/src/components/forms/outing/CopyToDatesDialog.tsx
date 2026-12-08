/**
 * 「他の日にコピー」 — pick any number of dates on a month grid and copy a day (or one 外出)
 * onto all of them at once. Dates that already have a 訪問日 are marked: the copy is added
 * to that day, it never replaces what is there (copyToDates in outingModel).
 */
import { useState } from 'react';
import { createPortal } from 'react-dom';
import { useScrollLock } from '../../../hooks/useScrollLock';
import { MonthGrid, ymOf } from './OutingNavigator';

export default function CopyToDatesDialog({ title, sourceDate, existing, onCopy, onClose, en }: {
  title: string;
  /** The day being copied — not selectable. */
  sourceDate: string;
  existing: Set<string>;
  onCopy: (dates: string[]) => void;
  onClose: () => void;
  en: boolean;
}) {
  useScrollLock(true);
  const [ym, setYm] = useState(() => ymOf(sourceDate));
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const toggle = (d: string) => setPicked((s) => { const n = new Set(s); if (n.has(d)) n.delete(d); else n.add(d); return n; });
  const addCount = [...picked].filter((d) => existing.has(d)).length;

  return createPortal(
    <div className="fixed inset-0 z-dialog flex items-end justify-center p-0 sm:items-center sm:p-4" role="dialog" aria-modal="true" aria-label={title}>
      <div className="absolute inset-0 bg-warmgray-900/50 backdrop-blur-sm" onClick={onClose} />
      <div className="relative w-full max-w-sm space-y-4 rounded-t-3xl bg-surface-50 p-5 shadow-2xl animate-scale-in sm:rounded-3xl">
        <div>
          <h3 className="text-base font-bold text-warmgray-800">{title}</h3>
          <p className="mt-1 text-xs text-warmgray-500">{en ? 'Pick one or more dates.' : 'コピー先の日付を選んでください（複数可）'}</p>
        </div>
        <MonthGrid ym={ym} onYm={setYm} en={en} cell={(date, dom, dow) => {
          const src = date === sourceDate;
          const on = picked.has(date);
          const has = existing.has(date);
          const wk = dow === 0 ? 'text-ringo-500' : dow === 6 ? 'text-sky-600' : 'text-warmgray-700';
          return (
            <button type="button" disabled={src} onClick={() => toggle(date)} aria-pressed={on}
              className={`relative h-10 w-full rounded-lg text-sm transition-colors ${
                src ? 'cursor-not-allowed bg-warmgray-100 text-warmgray-300 line-through'
                : on ? 'bg-ringo-500 font-bold text-white shadow-sm'
                : `${wk} hover:bg-ringo-50`}`}>
              {dom}
              {has && !src && <span className={`absolute bottom-1 left-1/2 h-1 w-1 -translate-x-1/2 rounded-full ${on ? 'bg-white' : 'bg-ringo-400'}`} aria-hidden="true" />}
            </button>
          );
        }} />
        <p className="flex items-center gap-1.5 text-[11px] text-warmgray-500">
          <span className="h-1 w-1 rounded-full bg-ringo-400" />
          {en ? 'Already has entries — the copy is added to that day' : '入力済みの日 — その日に追加されます'}
        </p>
        <div className="flex gap-2">
          <button type="button" className="btn-ghost flex-1" onClick={onClose}>{en ? 'Cancel' : 'キャンセル'}</button>
          <button type="button" className="btn-primary flex-[2] disabled:opacity-50" disabled={picked.size === 0}
            onClick={() => onCopy([...picked].sort())}>
            {picked.size === 0 ? (en ? 'Copy' : 'コピー')
              : en ? `Copy to ${picked.size} date(s)` : `${picked.size}日にコピー${addCount ? `（うち追加 ${addCount}日）` : ''}`}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
