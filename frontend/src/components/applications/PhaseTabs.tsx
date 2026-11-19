/**
 * 申請内容 / 精算内容 tabs of the application detail page — one component so every page
 * (and the 外出届 views) shows the same control: dark active pill, phase-coloured dots
 * (ringo = 稟議, teal = 精算). The pill SLIDES between tabs with the app's shared spring
 * (same layoutId pattern as the Sidebar and SegmentedControl).
 */
import { useId } from 'react';
import { motion } from 'framer-motion';

export type DetailPhase = 'ringi' | 'settlement';

export default function PhaseTabs({ value, onChange, ringiLabel, settlementLabel }: {
  value: DetailPhase;
  onChange: (v: DetailPhase) => void;
  ringiLabel: string;
  settlementLabel: string;
}) {
  const pillId = useId();
  const tabs = [
    { v: 'ringi' as const,      label: ringiLabel,      dot: 'bg-ringo-400' },
    { v: 'settlement' as const, label: settlementLabel, dot: 'bg-teal-500' },
  ];
  return (
    <div role="tablist" className="no-print inline-flex items-center gap-1 rounded-xl bg-white/50 border border-white/70 p-1">
      {tabs.map((o) => {
        const on = value === o.v;
        return (
          <button key={o.v} type="button" role="tab" aria-selected={on} onClick={() => onChange(o.v)}
            className={`relative flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold transition-colors ${
              on ? 'text-white' : 'text-warmgray-500 hover:text-warmgray-800 hover:bg-white/60'}`}>
            {on && (
              <motion.span layoutId={pillId} className="absolute inset-0 rounded-lg bg-warmgray-800 shadow-sm"
                transition={{ type: 'spring', stiffness: 400, damping: 32 }} style={{ zIndex: 0 }} />
            )}
            <span className={`relative z-10 w-1.5 h-1.5 rounded-full ${on ? 'bg-white/70' : o.dot}`} />
            <span className="relative z-10">{o.label}</span>
          </button>
        );
      })}
    </div>
  );
}
