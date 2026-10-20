import { useState, useRef, useEffect } from 'react';
import { useLang } from '../../context/LanguageContext';
import { numericInputMode } from '../../utils/numericInputMode';

interface CalendarPickerProps {
  value?: string;           // "YYYY-MM-DD"
  onChange: (val: string) => void;
  disabled?: boolean;
  required?: boolean;
}

const DAYS_JA = ['日', '月', '火', '水', '木', '金', '土'];
const DAYS_EN = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];

function daysInMonth(year: number, month: number) {
  return new Date(year, month + 1, 0).getDate();
}
function firstDayOfMonth(year: number, month: number) {
  return new Date(year, month, 1).getDay();
}
function parseDate(s?: string): Date | null {
  if (!s) return null;
  const [y, m, d] = s.split('-').map(Number);
  if (!y || !m || !d) return null;
  return new Date(y, m - 1, d);
}
function toISO(d: Date) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${dd}`;
}
// Editable canonical text the user can type: "YYYY/MM/DD".
function toEditable(iso?: string): string {
  const d = parseDate(iso);
  if (!d) return '';
  return `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}`;
}
// Parse typed text (accepts / - . or space separators) → ISO, or null if invalid.
function parseTyped(s: string): string | null {
  /* 全角 → 半角 before matching: `\d` does not match full-width digits, so a date
     typed with the IME on silently failed to parse and the value was never
     committed. See the comment in StandardInput's MoneyInput for the full reason. */
  const m = s.normalize('NFKC').trim().replace(/[.\-\s]+/g, '/').match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})$/);
  if (!m) return null;
  const y = +m[1], mo = +m[2], da = +m[3];
  const d = new Date(y, mo - 1, da);
  if (d.getFullYear() !== y || d.getMonth() !== mo - 1 || d.getDate() !== da) return null; // rejects 2/30 etc.
  return toISO(d);
}


export default function CalendarPicker({
  value,
  onChange,
  disabled = false,
}: CalendarPickerProps) {
  const { t, lang } = useLang();
  const today = new Date();
  const selected = parseDate(value);

  const [open, setOpen] = useState(false);
  const [viewYear, setViewYear] = useState(selected?.getFullYear() ?? today.getFullYear());
  const [viewMonth, setViewMonth] = useState(selected?.getMonth() ?? today.getMonth());
  // Editable text mirror. While the user is typing we don't overwrite it from
  // `value`; otherwise it stays in sync with the selected date.
  const [text, setText] = useState(() => toEditable(value));
  const [typing, setTyping] = useState(false);
  useEffect(() => { if (!typing) setText(toEditable(value)); }, [value, typing]);

  const containerRef = useRef<HTMLDivElement>(null);

  /* Which way the calendar opens. It always dropped DOWN, which is wrong wherever the
     field sits low in the viewport — the 精算管理 bulk bar is pinned to the bottom of
     the screen, so the grid opened straight off the bottom edge and the days could not
     be reached at all.
     Measured rather than assumed: a caller cannot know where it will be on screen, and
     "is it near the bottom" is only answerable at the moment it opens. */
  const [dropUp, setDropUp] = useState(false);
  const PANEL_H = 340;   // calendar is ~320px tall; a little slack for the shadow

  useEffect(() => {
    if (!open || !containerRef.current) return;
    const place = () => {
      const r = containerRef.current?.getBoundingClientRect();
      if (!r) return;
      const below = window.innerHeight - r.bottom;
      /* Flip up only when there is genuinely more room above — on a short viewport
         neither side fits, and dropping down keeps the usual behaviour. */
      setDropUp(below < PANEL_H && r.top > below);
    };
    place();
    /* Recheck while open: scrolling or a resize moves the field relative to the fold. */
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [open]);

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

  // When value changes externally, sync view
  useEffect(() => {
    if (selected) {
      setViewYear(selected.getFullYear());
      setViewMonth(selected.getMonth());
    }
  }, [value]); // eslint-disable-line react-hooks/exhaustive-deps

  function prevMonth() {
    if (viewMonth === 0) { setViewMonth(11); setViewYear(y => y - 1); }
    else setViewMonth(m => m - 1);
  }
  function nextMonth() {
    if (viewMonth === 11) { setViewMonth(0); setViewYear(y => y + 1); }
    else setViewMonth(m => m + 1);
  }
  function selectDay(day: number) {
    const d = new Date(viewYear, viewMonth, day);
    onChange(toISO(d));
    setOpen(false);
  }

  const totalDays = daysInMonth(viewYear, viewMonth);
  const firstDay = firstDayOfMonth(viewYear, viewMonth);

  // Build grid cells
  const cells: (number | null)[] = [];
  for (let i = 0; i < firstDay; i++) cells.push(null);
  for (let d = 1; d <= totalDays; d++) cells.push(d);
  while (cells.length % 7 !== 0) cells.push(null);

  return (
    // dropdown-open sentinel: CSS :has(.dropdown-open) elevates the parent card's
    // stacking context above sibling cards when the calendar is open.
    <div ref={containerRef} className={`relative ${open ? 'dropdown-open' : ''}`}>
      {/* Trigger — typeable input + calendar dropdown (editable combobox) */}
      <div
        className={`input flex items-center gap-2 transition-all duration-150 ${
          open ? 'ring-2 ring-ringo-400/40 border-ringo-300 bg-white shadow-[0_0_0_3px_rgba(154,46,34,0.12)]' : 'hover:border-warmgray-300 hover:bg-white/90'
        } ${disabled ? 'opacity-40 cursor-not-allowed' : ''}`}
      >
        <svg className={`w-4 h-4 shrink-0 transition-colors ${value ? 'text-ringo-500' : 'text-warmgray-400'}`}
          fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.8}>
          <path strokeLinecap="round" strokeLinejoin="round"
            d="M6.75 3v2.25M17.25 3v2.25M3 18.75V7.5a2.25 2.25 0 012.25-2.25h13.5A2.25 2.25 0 0121 7.5v11.25m-18 0A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021 18.75m-18 0v-7.5A2.25 2.25 0 015.25 9h13.5A2.25 2.25 0 0121 11.25v7.5" />
        </svg>

        <input
          type="text"
          inputMode={numericInputMode()}
          disabled={disabled}
          value={text}
          placeholder={t('date_placeholder')}
          onFocus={() => { setTyping(true); setOpen(true); }}
          onBlur={() => { setTyping(false); setText(toEditable(value)); }}
          onChange={(e) => {
            const v = e.target.value;
            setText(v);
            const iso = parseTyped(v);
            if (iso) { onChange(iso); const d = parseDate(iso)!; setViewYear(d.getFullYear()); setViewMonth(d.getMonth()); }
            else if (v.trim() === '') onChange('');
          }}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); (e.target as HTMLInputElement).blur(); setOpen(false); } }}
          className="flex-1 min-w-0 bg-transparent outline-none text-sm text-warmgray-800 placeholder:text-warmgray-400 disabled:cursor-not-allowed"
        />

        {/* Clear */}
        {value && !disabled && (
          <button
            type="button"
            tabIndex={-1}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => { onChange(''); setText(''); }}
            className="p-0.5 rounded-full text-warmgray-400 hover:text-warmgray-700 hover:bg-surface-200/60 transition-colors"
          >
            <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        )}

        {/* Chevron — toggles the calendar */}
        <button type="button" tabIndex={-1} disabled={disabled}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => setOpen((o) => !o)}
          className="shrink-0 text-warmgray-400 hover:text-warmgray-600 transition-colors">
          <svg className={`w-4 h-4 transition-transform duration-200 ${open ? 'rotate-180' : ''}`}
            fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
          </svg>
        </button>
      </div>

      {/* Dropdown calendar */}
      {open && (
        <div className={`absolute z-50 left-0 w-[min(280px,calc(100vw-32px))]
          bg-white/85 backdrop-blur-2xl border border-warmgray-200/60
          rounded-2xl shadow-[0_8px_28px_rgba(60,40,20,0.16),0_2px_8px_rgba(60,40,20,0.08)]
          p-3 animate-scale-in ${
            dropUp
              ? 'bottom-full mb-1.5 origin-bottom-left'
              : 'top-full mt-1.5 origin-top-left'}`}>

          {/* Month navigation */}
          <div className="flex items-center justify-between mb-3 px-1">
            <button type="button" onClick={prevMonth}
              className="w-7 h-7 rounded-lg flex items-center justify-center text-warmgray-500
                hover:bg-ringo-50 hover:text-ringo-600 transition-colors">
              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M15 19l-7-7 7-7" />
              </svg>
            </button>

            <span className="text-sm font-bold text-warmgray-900 tracking-wide">
              {lang === 'en'
                ? `${new Date(viewYear, viewMonth).toLocaleString('en-US', { month: 'long' })} ${viewYear}`
                : `${viewYear}年${viewMonth + 1}月`}
            </span>

            <button type="button" onClick={nextMonth}
              className="w-7 h-7 rounded-lg flex items-center justify-center text-warmgray-500
                hover:bg-ringo-50 hover:text-ringo-600 transition-colors">
              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
              </svg>
            </button>
          </div>

          {/* Day-of-week headers */}
          <div className="grid grid-cols-7 mb-1">
            {(lang === 'en' ? DAYS_EN : DAYS_JA).map((d, i) => (
              <div key={d} className={`text-center text-[10px] font-bold pb-1.5 ${
                i === 0 ? 'text-red-500' : i === 6 ? 'text-blue-500' : 'text-warmgray-500'
              }`}>
                {d}
              </div>
            ))}
          </div>

          {/* Day grid */}
          <div className="grid grid-cols-7 gap-y-0.5">
            {cells.map((day, idx) => {
              if (!day) return <div key={`empty-${idx}`} />;

              const thisDate = new Date(viewYear, viewMonth, day);
              const isSelected = selected && toISO(thisDate) === toISO(selected);
              const isToday = toISO(thisDate) === toISO(today);
              const dow = thisDate.getDay();

              return (
                <button
                  key={day}
                  type="button"
                  onClick={() => selectDay(day)}
                  className={`
                    w-full aspect-square rounded-lg text-xs font-medium
                    flex items-center justify-center
                    transition-all duration-100
                    ${isSelected
                      ? 'bg-ringo-500 text-white shadow-[0_2px_8px_rgba(199,91,71,0.40)] font-bold scale-105'
                      : isToday
                      ? 'ring-2 ring-ringo-200 text-ringo-600 font-semibold hover:bg-ringo-50'
                      : dow === 0
                      ? 'text-red-500 hover:bg-red-50'
                      : dow === 6
                      ? 'text-blue-500 hover:bg-blue-50'
                      : 'text-warmgray-800 hover:bg-warmgray-100'
                    }
                  `}
                >
                  {day}
                </button>
              );
            })}
          </div>

          {/* Today shortcut */}
          <div className="mt-3 pt-2.5 border-t border-surface-200/60 flex justify-between items-center">
            <button
              type="button"
              onClick={() => { onChange(toISO(today)); setOpen(false); }}
              className="text-[11px] font-semibold text-ringo-500 hover:text-ringo-600 transition-colors px-1"
            >
              {t('date_today')}
            </button>
            {value && (
              <button
                type="button"
                onClick={() => { onChange(''); setOpen(false); }}
                className="text-[11px] text-warmgray-400 hover:text-warmgray-600 transition-colors px-1"
              >
                {t('date_clear')}
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
