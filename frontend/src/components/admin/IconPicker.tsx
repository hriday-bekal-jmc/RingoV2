// Icon + tone picker for the Form Builder settings panel. Collapsed by
// default — a single chip button that opens a popover to choose from, so the
// full icon grid isn't sitting expanded in the settings panel where an
// accidental scroll could misclick a selection. Picking an icon (or clicking
// outside) closes it; the outer form's own Save button persists the choice.
import { useEffect, useRef, useState } from 'react';
import Icon, { ICON_NAMES, type IconName } from '../common/Icon';
import { CHIP_TONE, type Tone } from '../common/ActionButton';
import { TONE_OPTIONS } from '../../config/templateTones';
import { useLang } from '../../context/LanguageContext';

const TONE_SWATCH: Record<Tone, string> = {
  ringo:   'bg-ringo-500',
  mustard: 'bg-mustard-500',
  warm:    'bg-warmgray-500',
};

const TONE_LABEL: Record<Tone, { ja: string; en: string }> = {
  ringo:   { ja: '赤（重要）',   en: 'Red (urgent)' },
  mustard: { ja: '金（金額）',   en: 'Gold (money)' },
  warm:    { ja: 'グレー（通常）', en: 'Gray (neutral)' },
};

interface Props {
  icon: IconName;
  tone: Tone;
  onChange: (icon: IconName, tone: Tone) => void;
}

export default function IconPicker({ icon, tone, onChange }: Props) {
  const { lang } = useLang();
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const handle = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', handle);
    return () => document.removeEventListener('mousedown', handle);
  }, [open]);

  const pickIcon = (name: IconName) => { onChange(name, tone); setOpen(false); };

  return (
    <div ref={containerRef} className={`relative inline-block ${open ? 'dropdown-open' : ''}`}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className={`flex items-center gap-2 pl-2 pr-3 py-2 rounded-xl border transition-all duration-150 ${
          open ? 'border-ringo-300 bg-white ring-2 ring-ringo-400/30' : 'border-warmgray-200/70 bg-white/70 hover:border-warmgray-300'
        }`}
      >
        <span className={`shrink-0 w-9 h-9 rounded-lg flex items-center justify-center border border-white/60 ${CHIP_TONE[tone]}`}>
          <Icon name={icon} className="w-[18px] h-[18px]" />
        </span>
        <span className="text-xs font-semibold text-warmgray-600">{lang === 'en' ? 'Change' : '変更'}</span>
      </button>

      {open && (
        <div className="absolute z-50 mt-1.5 left-0 w-[min(360px,calc(100vw-32px))]
          bg-white/95 backdrop-blur-2xl border border-warmgray-200/60
          rounded-xl shadow-[0_8px_28px_rgba(60,40,20,0.16),0_2px_8px_rgba(60,40,20,0.08)]
          p-3 space-y-2.5 animate-scale-in origin-top-left"
        >
          <div className="flex items-center gap-2">
            <span className="text-[10px] font-bold uppercase tracking-widest text-warmgray-400 shrink-0">
              {lang === 'en' ? 'Color' : '色'}
            </span>
            <div className="flex gap-2">
              {TONE_OPTIONS.map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => onChange(icon, t)}
                  title={lang === 'en' ? TONE_LABEL[t].en : TONE_LABEL[t].ja}
                  className={`w-6 h-6 rounded-full ${TONE_SWATCH[t]} transition-all ${
                    tone === t ? 'ring-2 ring-offset-2 ring-warmgray-800 scale-110' : 'opacity-60 hover:opacity-100 hover:scale-105'
                  }`}
                />
              ))}
            </div>
          </div>

          <div className="grid grid-cols-8 gap-1.5 max-h-40 overflow-y-auto p-1.5 bg-warmgray-50/60 rounded-xl border border-warmgray-100">
            {ICON_NAMES.map((name) => (
              <button
                key={name}
                type="button"
                onClick={() => pickIcon(name)}
                title={name}
                className={`aspect-square rounded-lg flex items-center justify-center border transition-all ${
                  icon === name
                    ? `${CHIP_TONE[tone]} border-warmgray-800 ring-2 ring-warmgray-800`
                    : 'bg-white border-warmgray-200/60 text-warmgray-500 hover:border-warmgray-400 hover:text-warmgray-700'
                }`}
              >
                <Icon name={name} className="w-4 h-4" />
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
