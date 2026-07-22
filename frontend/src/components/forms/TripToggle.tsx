import { useId } from 'react';
import { motion } from 'framer-motion';
import { useLang } from '../../context/LanguageContext';

// 片道 / 往復 (one-way / round-trip) segmented toggle with a sliding pill that
// matches the app's other sliding selectors (Sidebar nav pill): a framer-motion
// layoutId span that glides between options on the same spring. Each instance
// gets a unique layoutId (useId) so multiple toggles on one page animate
// independently instead of sharing one pill.
export default function TripToggle({
  roundTrip,
  onChange,
  disabled,
}: {
  roundTrip: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
}) {
  const { lang } = useLang();
  const pillId = useId();
  const opts: { rt: boolean; label: string }[] = [
    { rt: false, label: lang === 'ja' ? '片道' : 'One-way' },
    { rt: true,  label: lang === 'ja' ? '往復' : 'Round trip' },
  ];
  return (
    <div className="relative inline-flex rounded-lg border border-warmgray-300 bg-white overflow-hidden text-[11px] font-semibold">
      {opts.map(({ rt, label }) => {
        const active = roundTrip === rt;
        return (
          <button
            key={String(rt)}
            type="button"
            disabled={disabled}
            onClick={() => onChange(rt)}
            className={`relative px-3 py-1 transition-colors duration-150 ${active ? 'text-white' : 'text-warmgray-500 hover:text-ringo-600'}`}
          >
            {active && (
              <motion.span
                layoutId={pillId}
                className="absolute inset-0 bg-ringo-500"
                transition={{ type: 'spring', stiffness: 400, damping: 32 }}
                style={{ zIndex: 0 }}
              />
            )}
            <span className="relative z-10">{label}</span>
          </button>
        );
      })}
    </div>
  );
}
