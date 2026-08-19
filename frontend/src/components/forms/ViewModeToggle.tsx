/**
 * 通常表示 / 表形式 switch, plus the hook that decides which one is showing.
 *
 * NO SETTINGS SCREEN. The admin ticks the form once in the builder; the reader flips the switch
 * on the record itself. The choice is then remembered per FORM in localStorage, so someone who
 * prefers a table for 作業予定 keeps it there without having said anything about any other form —
 * and without a preferences page to maintain.
 *
 * The switch only renders where the admin enabled it, so forms that read fine as fields show no
 * extra chrome.
 */
import { useState, useEffect } from 'react';
import { useLang } from '../../context/LanguageContext';
import { defaultViewMode, viewPrefKey, offersTableView, type DetailViewMode } from './detailView';

/**
 * Resolves: admin default → the reader's remembered choice → whatever they click now.
 * Returns `null` for `mode` when the form does not offer the table view, so callers can render
 * nothing at all rather than a disabled control.
 */
export function useDetailViewMode(schema: any, templateCode: string | null | undefined): {
  mode: DetailViewMode;
  setMode: (m: DetailViewMode) => void;
  available: boolean;
} {
  const available = offersTableView(schema);
  const [mode, setModeState] = useState<DetailViewMode>(() => {
    if (!available) return 'fields';
    try {
      const saved = localStorage.getItem(viewPrefKey(templateCode));
      if (saved === 'fields' || saved === 'table') return saved;
    } catch { /* private mode / storage disabled — fall through to the admin default */ }
    return defaultViewMode(schema);
  });

  // The schema arrives with the record, one render after mount, so the admin's default has to be
  // applied when it lands — but only while the reader has expressed no preference of their own.
  useEffect(() => {
    if (!available) return;
    try {
      if (localStorage.getItem(viewPrefKey(templateCode))) return;
    } catch { /* ignore */ }
    setModeState(defaultViewMode(schema));
  }, [available, schema, templateCode]);

  const setMode = (m: DetailViewMode) => {
    setModeState(m);
    try { localStorage.setItem(viewPrefKey(templateCode), m); } catch { /* ignore */ }
  };

  return { mode: available ? mode : 'fields', setMode, available };
}

export default function ViewModeToggle({ mode, onChange, dense = false }: {
  mode: DetailViewMode;
  onChange: (m: DetailViewMode) => void;
  dense?: boolean;
}) {
  const { lang } = useLang();
  const opts: Array<{ v: DetailViewMode; ja: string; en: string; icon: string }> = [
    { v: 'fields', ja: '通常', en: 'Fields', icon: 'M4 6h16M4 12h16M4 18h10' },
    { v: 'table',  ja: '表形式', en: 'Table', icon: 'M3 5h18v14H3zM3 10h18M9 5v14' },
  ];
  return (
    <div
      role="group"
      aria-label={lang === 'en' ? 'View mode' : '表示形式'}
      className="inline-flex items-center gap-0.5 rounded-lg bg-white/60 border border-white/80 p-0.5 shrink-0"
    >
      {opts.map((o) => {
        const on = mode === o.v;
        return (
          <button
            key={o.v}
            type="button"
            aria-pressed={on}
            onClick={() => onChange(o.v)}
            title={lang === 'en' ? o.en : o.ja}
            className={`flex items-center gap-1 rounded-md font-bold transition-colors ${
              dense ? 'px-1.5 py-0.5 text-[10px]' : 'px-2 py-1 text-[11px]'
            } ${on ? 'bg-ringo-500 text-white shadow-sm' : 'text-warmgray-500 hover:text-warmgray-800'}`}
          >
            <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d={o.icon} />
            </svg>
            {lang === 'en' ? o.en : o.ja}
          </button>
        );
      })}
    </div>
  );
}
