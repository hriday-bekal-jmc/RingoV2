import { useState, useRef, useEffect } from 'react';
import { useLang } from '../../context/LanguageContext';

/**
 * `tone` + `group` are optional and additive — every existing call site keeps working.
 *
 * They exist for lists where the labels alone are ambiguous: the approval-slot picker holds
 * 18 entries where 承認5 and 精算5 read almost identically, and picking the wrong phase
 * silently truncates the wrong part of the route. A colour per phase plus a group header
 * makes the phase the first thing you see rather than something you infer.
 */
export type OptionTone = 'ringo' | 'mustard' | 'indigo' | 'emerald' | 'warm';

interface SelectOption {
  value: string;
  label: string;
  /** Colour dot + tinted selection. */
  tone?: OptionTone;
  /** Consecutive options sharing a group get one sticky header above them. */
  group?: string;
}

interface CustomSelectProps {
  options: SelectOption[];
  value: string;
  onChange: (val: string) => void;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
}

// Static class literals — never build these dynamically or Tailwind's JIT drops them.
const TONE_DOT: Record<OptionTone, string> = {
  ringo:   'bg-ringo-400',
  mustard: 'bg-mustard-400',
  indigo:  'bg-indigo-400',
  emerald: 'bg-emerald-400',
  warm:    'bg-warmgray-300',
};
const TONE_SELECTED: Record<OptionTone, string> = {
  ringo:   'bg-ringo-50/80 text-ringo-700',
  mustard: 'bg-mustard-50/80 text-mustard-800',
  indigo:  'bg-indigo-50/80 text-indigo-700',
  emerald: 'bg-emerald-50/80 text-emerald-700',
  warm:    'bg-warmgray-100/80 text-warmgray-800',
};

export default function CustomSelect({
  options,
  value,
  onChange,
  placeholder,
  disabled = false,
  className = '',
}: CustomSelectProps) {
  const { t } = useLang();
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  const effectivePlaceholder = placeholder ?? t('select_placeholder');
  const selected      = options.find(o => o.value === value);
  const selectedLabel = selected?.label;

  // Close on outside click
  useEffect(() => {
    if (!open) return;
    function handle(e: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    document.addEventListener('mousedown', handle);
    return () => document.removeEventListener('mousedown', handle);
  }, [open]);

  function select(v: string) {
    onChange(v);
    setOpen(false);
  }

  return (
    // dropdown-open sentinel: CSS :has(.dropdown-open) elevates the parent card's
    // stacking context above sibling cards when this dropdown is open.
    <div ref={containerRef} className={`relative ${open ? 'dropdown-open' : ''} ${className}`}>
      {/* Trigger */}
      <button
        type="button"
        disabled={disabled}
        onClick={() => setOpen(o => !o)}
        className={`input flex items-center gap-2 text-left w-full transition-all duration-150 ${
          open ? 'ring-2 ring-ringo-400/40 border-ringo-300 bg-white shadow-[0_0_0_3px_rgba(154,46,34,0.12)]' : 'hover:border-warmgray-300 hover:bg-white/90'
        } ${disabled ? 'opacity-40 cursor-not-allowed' : 'cursor-pointer'}`}
      >
        {/* Same dot as in the list, so the trigger tells you which group you picked. */}
        {selected?.tone && (
          <span className={`w-2 h-2 rounded-full shrink-0 ${TONE_DOT[selected.tone]}`} />
        )}
        {/* Wraps instead of truncating: a long option (経路・部署名) cut to 「…」 hid exactly the
            part that tells options apart. Full text on hover as well. */}
        <span
          title={selectedLabel ?? undefined}
          className={`flex-1 min-w-0 text-sm leading-snug break-words line-clamp-2 ${value ? 'text-warmgray-800 font-medium' : 'text-warmgray-400'}`}
        >
          {selectedLabel ?? effectivePlaceholder}
        </span>

        <svg
          className={`w-4 h-4 text-warmgray-400 shrink-0 transition-transform duration-200 ${open ? 'rotate-180 text-ringo-500' : ''}`}
          fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}
        >
          <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
        </svg>
      </button>

      {/* Dropdown — min-w-full so it's at least as wide as trigger, w-max so it grows to fit content */}
      {open && (
        <div className="absolute z-50 mt-1.5 left-0 min-w-full w-max max-w-[min(320px,calc(100vw-24px))]
          bg-white/85 backdrop-blur-2xl border border-warmgray-200/60
          rounded-xl shadow-[0_8px_28px_rgba(60,40,20,0.16),0_2px_8px_rgba(60,40,20,0.08)]
          py-1 animate-scale-in origin-top overflow-hidden">
          <div className="max-h-52 overflow-y-auto overscroll-contain dropdown-scroll">
            {options.length === 0 && (
              <div className="px-3.5 py-3 text-sm text-warmgray-500 text-center">
                {t('select_empty')}
              </div>
            )}

            {options.map((opt, i) => {
              const isSelected = opt.value === value;
              // Header whenever the group changes — options must already be grouped in order.
              const newGroup = opt.group && opt.group !== options[i - 1]?.group;
              return (
                <div key={opt.value}>
                  {newGroup && (
                    <div className="sticky top-0 z-10 bg-white/95 backdrop-blur px-3.5 pt-2 pb-1
                      text-[10px] font-bold uppercase tracking-widest text-warmgray-400
                      border-b border-warmgray-100/80">
                      {opt.group}
                    </div>
                  )}
                  <button
                    type="button"
                    onClick={() => select(opt.value)}
                    className={`
                      w-full flex items-center gap-2.5 px-3.5 py-2.5 text-sm text-left
                      transition-colors duration-100
                      ${isSelected
                        ? `font-semibold ${opt.tone ? TONE_SELECTED[opt.tone] : 'bg-ringo-50/80 text-ringo-700'}`
                        : 'text-warmgray-800 hover:bg-white/60 hover:text-warmgray-900'
                      }
                    `}
                  >
                    {/* Check mark for selected */}
                    <span className={`w-4 h-4 shrink-0 flex items-center justify-center transition-opacity ${isSelected ? 'opacity-100' : 'opacity-0'}`}>
                      <svg className="w-3.5 h-3.5 text-ringo-500" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
                        <path strokeLinecap="round" strokeLinejoin="round" d="M4.5 12.75l6 6 9-13.5" />
                      </svg>
                    </span>

                    {opt.tone && (
                      <span className={`w-2 h-2 rounded-full shrink-0 ${TONE_DOT[opt.tone]}`} />
                    )}
                    <span className="flex-1 min-w-0 break-words leading-snug">{opt.label}</span>
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
