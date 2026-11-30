/**
 * One leg of a journey — a single SUMMARY LINE that expands into its editor.
 *
 * The summary is what makes a long 外出 readable at a glance: mode, from → to, the chips
 * that matter (定期 / 要承認 / 証左), the amount. Only the leg being edited is open
 * (OutingForm keeps one `openLegId`), so the page stays short however many legs exist.
 * The editor shows only what THIS mode needs: 新幹線・特急 for 電車, 高速バス for バス,
 * 高速道路 + IC for 車, one 内容 field for その他, 定期 only for 電車・バス.
 *
 * Shared 移動区間 editor (forms/transit): no 外出 knowledge. `settings` are the form's
 * builder settings — which modes are offered, whether evidence is required.
 */
import { type ReactNode } from 'react';
import Icon from '../../common/Icon';
import ActionMenu from '../../common/ActionMenu';
import CustomSelect from '../CustomSelect';
import NumberInput from '../NumberInput';
import EvidenceInput from '../EvidenceInput';
import SegmentedControl from '../../common/SegmentedControl';
import Collapse from '../../common/Collapse';
import { parseEvidence } from '../../../utils/evidenceValue';
import {
  modeMeta, singleEnd, legFare, yen, isSpecialLeg, isFreeLeg, allowedModes, evidenceRequired, fareHint, MODE_META,
  type Leg, type Mode, type Phase, type PassUse, type TransitSettings,
} from './transitModel';

export interface CommuterPass { from: string; to: string }

function Chip({ tone = 'neutral', children }: { tone?: 'neutral' | 'amber' | 'teal' | 'red'; children: ReactNode }) {
  const cls = {
    neutral: 'bg-surface-100 text-warmgray-600 border-surface-200',
    amber:   'bg-amber-50 text-amber-700 border-amber-200',
    teal:    'bg-teal-50 text-teal-700 border-teal-200',
    red:     'bg-red-50 text-red-600 border-red-200',
  }[tone];
  /* animate-scale-in: a chip that appears (定期 set, 証左 added, problem found) pops in
     instead of jumping into place. */
  return <span className={`inline-flex items-center rounded-md border px-1.5 py-px text-[10px] font-semibold whitespace-nowrap animate-scale-in ${cls}`}>{children}</span>;
}

function Toggle({ on, onClick, children }: { on: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" onClick={onClick} aria-pressed={on}
      className={`rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition-colors ${
        on ? 'bg-amber-500 border-amber-500 text-white' : 'bg-white/80 border-warmgray-200 text-warmgray-600 hover:border-amber-300'}`}>
      {children}
    </button>
  );
}

export default function LegEditor({
  leg, phase, en, open, onToggle, onChange, onReverse, onDuplicate, onClear, onRemove, commuterPass, problems = [], settings, path,
}: {
  settings?: TransitSettings;
  /** Problem path of this leg (…legs[n]) — fields carry `${path}.route` etc. so a
   *  「確認が必要な項目」 jump lands on the exact one. */
  path?: string;
  leg: Leg;
  phase: Phase;
  en: boolean;
  open: boolean;
  onToggle: () => void;
  onChange: (next: Leg) => void;
  onReverse: () => void;
  onDuplicate: () => void;
  /** 区間をクリア — empty this leg in place. */
  onClear: () => void;
  onRemove?: () => void;
  commuterPass?: CommuterPass | null;
  /** Problem keys for this leg (transitModel.legProblems). */
  problems?: string[];
}) {
  const meta = modeMeta(leg.mode);
  const free = isFreeLeg(leg);
  const one = singleEnd(leg);
  const settle = phase === 'settlement';
  const hasRoute = !!(leg.from.trim() || leg.to.trim());
  const evidenceCount = parseEvidence(leg.evidence).length;
  const evidenceNeeded = evidenceRequired(settings);
  /* Offered modes per the builder; the leg's own mode stays listed even if it was
     switched off later, so an old draft still shows what it holds (and is flagged). */
  const offered: readonly Mode[] = allowedModes(settings);
  const modeOptions = leg.mode && !offered.includes(leg.mode) ? [...offered, leg.mode] : offered;
  const set = (patch: Partial<Leg>) => onChange({ ...leg, ...patch });
  const setPass = (use: PassUse) => onChange({
    ...leg,
    pass: use === 'partial'
      ? { use, from: leg.pass.from || commuterPass?.from || '', to: leg.pass.to || commuterPass?.to || '' }
      : { use },
  });
  /* A new mode clears what only made sense for the old one (flags, ICs, 定期), and the
     second end when switching to その他 (one 内容 field). */
  const setMode = (m: Mode | '') => onChange({
    id: leg.id, mode: m, from: leg.from, to: m === 'other' ? '' : leg.to, fare: leg.fare, evidence: leg.evidence,
    pass: m && MODE_META[m].pass ? leg.pass : { use: 'none' },
  });
  const optional = en ? 'Optional — can be filled at settlement' : '任意（精算時に入力可）';
  const bad = (k: string) => problems.includes(k);
  const badInput = 'border-red-300 bg-red-50/40';
  const summaryRoute = one ? leg.from : <>{leg.from || '—'} <span className="text-warmgray-400">→</span> {leg.to || '—'}</>;
  const routeText = hasRoute ? summaryRoute : (en ? 'Route not entered' : '経路未入力');
  const routeTone = hasRoute ? 'text-warmgray-800' : 'text-warmgray-400 italic';

  return (
    <div className={`rounded-xl border transition-colors ${open ? 'border-ringo-200 bg-white shadow-sm' : 'border-transparent hover:bg-white/60'}`}
      data-problem={problems.length ? 'true' : undefined} data-path={path}>
      {/* ── Summary line ── */}
      <div className="px-2 py-2 sm:px-2.5">
      <div className="flex items-center gap-2">
        {/* Phone: the route is its own full-width line below (sm:hidden button) — squeezed
            beside mode / amount / ⋯ it wrapped one character per line. */}
        <button type="button" onClick={onToggle} aria-expanded={open}
          className="flex flex-1 min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-left">
          <Icon name={meta.icon} className="w-4 h-4 shrink-0 text-warmgray-500" />
          <span className={`text-xs font-semibold shrink-0 sm:w-14 ${leg.mode ? 'text-warmgray-500' : 'text-warmgray-400 italic'}`}>{en ? meta.en : meta.ja}</span>
          <span className={`sr-only sm:not-sr-only sm:inline min-w-0 text-sm break-words ${routeTone}`}>{routeText}</span>
          <span className="flex flex-wrap gap-1 shrink-0">
            {meta.pass && leg.pass.use === 'all' && <Chip tone="teal">{en ? 'Pass: all' : '定期 全区間'}</Chip>}
            {meta.pass && leg.pass.use === 'partial' && <Chip tone="teal">{en ? 'Pass: part' : '定期 一部'}</Chip>}
            {leg.shinkansen && <Chip tone="amber">{en ? 'Shinkansen' : '新幹線'}</Chip>}
            {leg.express && <Chip tone="amber">{en ? 'Ltd. express' : '特急'}</Chip>}
            {leg.highway_bus && <Chip tone="amber">{en ? 'Hwy bus' : '高速バス'}</Chip>}
            {leg.highway && <Chip tone="amber">{en ? 'Expressway' : '高速'}</Chip>}
            {leg.mode === 'airplane' && <Chip tone="amber">{en ? 'Needs approval' : '要承認'}</Chip>}
            {evidenceCount > 0 && <Chip>{en ? `Evidence ${evidenceCount}` : `証左 ${evidenceCount}`}</Chip>}
            {problems.length > 0 && <Chip tone="red">{en ? 'Check' : '要確認'}</Chip>}
          </span>
        </button>
        <span className={`text-sm tabular-nums shrink-0 w-16 text-right ${free ? 'text-warmgray-400' : 'text-warmgray-800 font-semibold'}`}>
          {free ? '0円' : leg.fare === '' ? '—' : yen(legFare(leg))}
        </span>
        <ActionMenu title={en ? 'Leg actions' : '区間の操作'} items={[
          { icon: 'arrow-back', label: en ? 'Add reverse leg' : '逆方向を追加',
            hint: en ? 'Copies this leg with from/to swapped (not added to the return route)' : '発着を入れ替えて区間を複製（帰路には追加されません）', onClick: onReverse },
          { icon: 'copy', label: en ? 'Duplicate' : '複製', hint: en ? 'Evidence is not copied' : '証左はコピーされません', onClick: onDuplicate },
          { icon: 'x', label: en ? 'Clear this leg' : 'この区間をクリア', hint: en ? 'Empty every input of this leg' : '入力内容を消して空の区間に戻す', onClick: onClear },
          ...(onRemove ? [{ icon: 'trash' as const, label: en ? 'Delete leg' : 'この区間を削除', danger: true, divider: true, onClick: onRemove }] : []),
        ]} />
      </div>
      <button type="button" onClick={onToggle} tabIndex={-1} aria-hidden="true"
        className={`sm:hidden block w-full pl-6 pt-0.5 text-left text-sm break-words ${routeTone}`}>{routeText}</button>
      </div>

      {/* ── Editor (only the open leg) ── */}
      <Collapse open={open}>
        <div className="grid gap-3 border-t border-warmgray-100 px-3 pb-3 pt-3 sm:grid-cols-2">
          <label className="block sm:col-span-2" data-path={path && `${path}.mode`}>
            <span className="label">{en ? 'Transport' : '交通手段'}</span>
            {bad('mode') && <span className="block text-[11px] text-red-600 mb-1">{en ? 'This transport is no longer allowed for this form' : 'この交通手段はこのフォームでは使用できません'}</span>}
            <div className={bad('mode_missing') ? 'rounded-xl ring-1 ring-red-300' : ''} data-path={path && `${path}.mode_missing`}>
              <CustomSelect
                value={leg.mode}
                onChange={(v) => setMode(v as Mode | '')}
                options={[
                  { value: '', label: en ? 'Choose…' : '選択してください' },
                  ...modeOptions.map((m) => ({ value: m, label: en ? MODE_META[m].en : MODE_META[m].ja })),
                ]}
              />
            </div>
          </label>

          {/* Mode flags — what used to be separate modes (新幹線, 特急, 高速バス, 高速道路) */}
          {(leg.mode === 'train' || leg.mode === 'bus' || leg.mode === 'car') && (
            <div className="sm:col-span-2 flex flex-wrap items-center gap-2">
              {leg.mode === 'train' && <>
                <Toggle on={!!leg.shinkansen} onClick={() => set({ shinkansen: !leg.shinkansen || undefined })}>{en ? 'Shinkansen' : '新幹線を利用'}</Toggle>
                <Toggle on={!!leg.express} onClick={() => set({ express: !leg.express || undefined })}>{en ? 'Limited express' : '特急を利用'}</Toggle>
              </>}
              {leg.mode === 'bus' && <Toggle on={!!leg.highway_bus} onClick={() => set({ highway_bus: !leg.highway_bus || undefined })}>{en ? 'Highway bus' : '高速バスを利用'}</Toggle>}
              {leg.mode === 'car' && <Toggle on={!!leg.highway} onClick={() => set({ highway: !leg.highway || undefined, ...(leg.highway ? { ic_in: undefined, ic_out: undefined } : {}) })}>{en ? 'Expressway' : '高速道路を利用'}</Toggle>}
              {isSpecialLeg(leg) && <span className="text-[11px] text-amber-700">{en ? 'Needs prior approval' : '事前承認が必要です'}</span>}
            </div>
          )}
          {leg.mode === 'airplane' && (
            <p className="sm:col-span-2 -mt-1 text-[11px] text-amber-700">{en ? 'Air travel needs prior approval' : '飛行機の利用は事前承認が必要です'}</p>
          )}
          {leg.mode === 'car' && leg.highway && (
            <>
              <label className="block" data-path={path && `${path}.ic`}><span className="label">{en ? 'Entry IC' : '利用開始IC'}</span>
                <input value={leg.ic_in ?? ''} onChange={(e) => set({ ic_in: e.target.value })} className={`input ${settle && bad('ic') && !leg.ic_in?.trim() ? badInput : ''}`} /></label>
              <label className="block"><span className="label">{en ? 'Exit IC' : '利用終了IC'}</span>
                <input value={leg.ic_out ?? ''} onChange={(e) => set({ ic_out: e.target.value })} className={`input ${settle && bad('ic') && !leg.ic_out?.trim() ? badInput : ''}`} /></label>
            </>
          )}

          {(one ? (['from'] as const) : (['from', 'to'] as const)).map((k, i) => (
            <label key={k} className={`block ${one ? 'sm:col-span-2' : ''}`} data-path={path && k === 'from' ? `${path}.route` : undefined}>
              <span className="label">{(en ? meta.ends.en : meta.ends.ja)[i]}</span>
              <input value={leg[k]} onChange={(e) => set({ [k]: e.target.value } as Partial<Leg>)}
                placeholder={one ? (en ? 'e.g. taxi, parking' : '例）タクシー、駐車場代') : settle ? '' : optional}
                className={`input ${settle && bad('route') && !leg[k].trim() ? badInput : ''}`} />
            </label>
          ))}

          {meta.pass && (
            <div className="sm:col-span-2 space-y-2" data-path={path && `${path}.pass`}>
              <span className="label">{en ? 'Commuter pass' : '定期券の利用'}</span>
              <div><SegmentedControl<PassUse> tone="teal" ariaLabel={en ? 'Commuter pass' : '定期券の利用'}
                value={leg.pass.use} onChange={setPass}
                options={[
                  { value: 'none', label: en ? 'None' : 'なし' },
                  { value: 'all', label: en ? 'Whole leg' : '全区間' },
                  { value: 'partial', label: en ? 'Part' : '一部区間' },
                ]} /></div>
              {leg.pass.use === 'partial' && (
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="block"><span className="label">{leg.mode === 'bus' ? (en ? 'Pass from stop' : '定期の乗車バス停') : (en ? 'Pass from' : '定期の乗車駅')}</span>
                    <input value={leg.pass.from ?? ''} onChange={(e) => onChange({ ...leg, pass: { ...leg.pass, from: e.target.value } })}
                      className={`input ${bad('pass') && !leg.pass.from?.trim() ? badInput : ''}`} /></label>
                  <label className="block"><span className="label">{leg.mode === 'bus' ? (en ? 'Pass to stop' : '定期の降車バス停') : (en ? 'Pass to' : '定期の降車駅')}</span>
                    <input value={leg.pass.to ?? ''} onChange={(e) => onChange({ ...leg, pass: { ...leg.pass, to: e.target.value } })}
                      className={`input ${bad('pass') && !leg.pass.to?.trim() ? badInput : ''}`} /></label>
                </div>
              )}
            </div>
          )}

          <label className="block" data-path={path && `${path}.fare`}>
            <span className="label">{settle ? (en ? 'Settled amount' : '精算額') : (en ? 'Estimated amount' : '申請額')}</span>
            <div className="relative">
              <NumberInput value={free ? 0 : leg.fare} disabled={free}
                onChange={(v) => set({ fare: v })}
                placeholder={settle ? '' : (en ? 'Optional' : '任意')}
                className={`input pr-8 text-right tabular-nums ${settle && bad('fare') ? badInput : ''}`} />
              <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs text-warmgray-400">円</span>
            </div>
            {fareHint(leg, en) && <span className="mt-1 block text-[11px] text-warmgray-400">{fareHint(leg, en)}</span>}
          </label>

          {!free && (
            <div className={`sm:col-span-2 ${settle && bad('evidence') ? 'rounded-lg ring-1 ring-red-300 p-1.5' : ''}`} data-path={path && `${path}.evidence`}>
              <span className="label">{en ? 'Evidence (route, receipt — file or URL)' : '証左（経路・領収書等／ファイル・URL）'}
                <span className="ml-1 font-normal text-warmgray-400">{!evidenceNeeded ? (en ? '(optional)' : '（任意）') : settle ? (en ? '(required)' : '（必須）') : (en ? '(optional now)' : '（申請時は任意）')}</span>
              </span>
              <EvidenceInput compact value={leg.evidence} onChange={(v) => set({ evidence: v })} fieldName="outing_evidence" fileCategory="transportation" />
            </div>
          )}
        </div>
      </Collapse>
    </div>
  );
}
