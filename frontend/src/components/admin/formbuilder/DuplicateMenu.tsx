// ⧉ 複製 — with no other phase it duplicates in place, as before. When the form has
// 稟議 and 精算, it opens a menu: duplicate here, or copy to the other phase.

import { useState } from 'react';
import { useLang } from '../../../context/LanguageContext';

export default function DuplicateMenu({ onDuplicate, onCopyOther, otherLabel, className }: {
  onDuplicate: () => void;
  /** Unset = single-phase form (or a container child): plain duplicate button. */
  onCopyOther?: () => void;
  /** '精算' / '稟議' — the phase the copy goes to. */
  otherLabel?: string;
  className: string;
}) {
  const { lang } = useLang();
  const en = lang === 'en';
  const [open, setOpen] = useState(false);
  const title = en ? 'Duplicate' : '複製';

  if (!onCopyOther) {
    return (
      <button type="button" className={className} title={title}
        onClick={(e) => { e.stopPropagation(); onDuplicate(); }}>⧉</button>
    );
  }

  const pick = (fn: () => void) => (e: React.MouseEvent) => { e.stopPropagation(); setOpen(false); fn(); };
  return (
    /* onBlur on the wrapper closes it when focus leaves — no document listener needed. */
    <div className="relative" onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false); }}>
      <button type="button" className={className} title={title} aria-expanded={open}
        onClick={(e) => { e.stopPropagation(); setOpen((v) => !v); }}>⧉ ▾</button>
      {open && (
        <div className="absolute right-0 top-full mt-1 z-30 min-w-[10rem] rounded-xl border border-warmgray-200 bg-white shadow-lg py-1 text-xs">
          <button type="button" onClick={pick(onDuplicate)}
            className="block w-full text-left px-3 py-1.5 hover:bg-ringo-50 text-warmgray-700">
            {en ? 'Duplicate here' : 'このフェーズに複製'}
          </button>
          <button type="button" onClick={pick(onCopyOther)}
            className="block w-full text-left px-3 py-1.5 hover:bg-ringo-50 text-warmgray-700">
            {en ? `Copy to ${otherLabel === '精算' ? 'settlement' : 'ringi'}` : `${otherLabel}へコピー`}
          </button>
        </div>
      )}
    </div>
  );
}
