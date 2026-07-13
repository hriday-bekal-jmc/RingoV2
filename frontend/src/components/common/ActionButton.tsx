// Text-first quick-action row — icon is a small supportive touch, the label
// carries the button. Replaces the old emoji/gradient tile grid.
import { Link } from 'react-router-dom';
import Icon, { type IconName } from './Icon';
import { useCountUp } from '../../hooks/useCountUp';

export type Tone = 'ringo' | 'mustard' | 'warm';

// Exported so other icon-chip usages (e.g. the template picker) share the
// same 3-tone vocabulary instead of inventing their own gradients.
export const CHIP_TONE: Record<Tone, string> = {
  ringo:   'bg-gradient-to-br from-ringo-100 to-ringo-200/60 text-ringo-700',
  mustard: 'bg-gradient-to-br from-mustard-400/30 to-mustard-500/20 text-mustard-700',
  warm:    'bg-gradient-to-br from-warmgray-100 to-warmgray-200/60 text-warmgray-600',
};

// Hover ring per tone — tints the icon chip's lift instead of a flat generic shadow.
export const RING_TONE: Record<Tone, string> = {
  ringo:   'group-hover:ring-2 group-hover:ring-ringo-200',
  mustard: 'group-hover:ring-2 group-hover:ring-mustard-300',
  warm:    'group-hover:ring-2 group-hover:ring-warmgray-200',
};

function badgeText(count: number): string {
  return count > 99 ? '99+' : String(count);
}

interface Props {
  icon: IconName;
  tone?: Tone;
  label: string;
  count?: number;
  to?: string;
  onClick?: () => void;
  /** Filled ringo-red button — reserve for the single primary action on a screen. */
  primary?: boolean;
  className?: string;
}

export default function ActionButton({ icon, tone = 'warm', label, count, to, onClick, primary, className = '' }: Props) {
  const displayCount = useCountUp(count ?? 0);

  const cls = `group animate-fade-up flex items-center gap-2.5 w-full min-h-[56px] px-3.5 py-3 xl:py-3.5 rounded-xl transition-all duration-150 active:scale-[0.99] hover:-translate-y-0.5 ${
    primary
      ? 'bg-ringo-500 hover:bg-ringo-600 text-white shadow-[0_2px_10px_rgba(154,46,34,0.30)] glow-breathe-ringo'
      : 'bg-white/70 border border-white/80 hover:bg-white hover:border-ringo-200/60 hover:shadow-sm'
  } ${className}`;

  const inner = (
    <>
      <span className={`shrink-0 w-10 h-10 xl:w-11 xl:h-11 rounded-lg flex items-center justify-center border transition-all duration-150 ${
        primary ? 'bg-white/15 border-white/25 text-white' : `border-white/60 ${CHIP_TONE[tone]} ${RING_TONE[tone]}`
      }`}>
        <Icon name={icon} className="w-[18px] h-[18px]" />
      </span>
      <span className={`flex-1 min-w-0 text-left text-[15px] font-bold truncate ${primary ? 'text-white' : 'text-warmgray-800'}`}>
        {label}
      </span>
      {count !== undefined && count > 0 && (
        <span className={`shrink-0 min-w-[22px] h-5 px-1.5 rounded-full text-[11px] font-bold flex items-center justify-center tabular-nums ${
          primary ? 'bg-white/25 text-white' : 'bg-ringo-500 text-white'
        }`}>
          {badgeText(displayCount)}
        </span>
      )}
      <Icon name="arrow-right" className={`w-3.5 h-3.5 shrink-0 ${primary ? 'text-white/70' : 'text-warmgray-300'}`} />
    </>
  );

  if (to) return <Link to={to} className={cls}>{inner}</Link>;
  return <button className={cls} onClick={onClick}>{inner}</button>;
}
