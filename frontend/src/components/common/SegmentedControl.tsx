/**
 * Segmented choice with the app's SLIDING PILL — the same framer-motion layoutId spring as
 * the Sidebar nav and 片道/往復 (TripToggle, now a thin wrapper of this). One component so
 * every toggle in the app moves the same way; useId gives each instance its own pill, so
 * several on one page animate independently. framer-motion honours prefers-reduced-motion.
 */
import { useId } from 'react';
import { motion } from 'framer-motion';

export interface SegmentOption<T extends string | number> { value: T; label: string }

const TONE = {
  ringo: 'bg-ringo-500',
  teal:  'bg-teal-600',
} as const;

export default function SegmentedControl<T extends string | number>({
  options, value, onChange, tone = 'ringo', size = 'md', disabled, ariaLabel,
}: {
  options: SegmentOption<T>[];
  value: T;
  onChange: (v: T) => void;
  tone?: keyof typeof TONE;
  /** xs = the compact TripToggle size. */
  size?: 'xs' | 'md';
  disabled?: boolean;
  ariaLabel?: string;
}) {
  const pillId = useId();
  const box = size === 'xs'
    ? 'rounded-lg border border-warmgray-300 bg-white text-[11px]'
    : 'rounded-xl border border-warmgray-200 bg-white/80 p-0.5 text-xs';
  const btn = size === 'xs' ? 'px-3 py-1' : 'px-3 py-1.5 rounded-lg';
  return (
    <div role="radiogroup" aria-label={ariaLabel} className={`relative inline-flex overflow-hidden font-semibold ${box}`}>
      {options.map((o) => {
        const active = o.value === value;
        return (
          <button key={String(o.value)} type="button" role="radio" aria-checked={active} disabled={disabled}
            onClick={() => onChange(o.value)}
            className={`relative ${btn} transition-colors duration-150 disabled:opacity-50 ${active ? 'text-white' : 'text-warmgray-500 hover:text-warmgray-800'}`}>
            {active && (
              <motion.span layoutId={pillId}
                className={`absolute inset-0 ${size === 'xs' ? '' : 'rounded-lg'} ${TONE[tone]}`}
                transition={{ type: 'spring', stiffness: 400, damping: 32 }} style={{ zIndex: 0 }} />
            )}
            <span className="relative z-10">{o.label}</span>
          </button>
        );
      })}
    </div>
  );
}
