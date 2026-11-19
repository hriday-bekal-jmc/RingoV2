import { useLang } from '../../context/LanguageContext';
import SegmentedControl from '../common/SegmentedControl';

// 片道 / 往復 (one-way / round-trip) — the shared sliding SegmentedControl at its compact
// size (same spring as the Sidebar nav pill).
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
  return (
    <SegmentedControl
      size="xs"
      disabled={disabled}
      value={roundTrip ? 'rt' : 'ow'}
      onChange={(v) => onChange(v === 'rt')}
      options={[
        { value: 'ow', label: lang === 'ja' ? '片道' : 'One-way' },
        { value: 'rt', label: lang === 'ja' ? '往復' : 'Round trip' },
      ]}
    />
  );
}
