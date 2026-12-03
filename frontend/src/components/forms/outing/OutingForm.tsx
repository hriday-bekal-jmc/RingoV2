/**
 * 外出届 — input for 申請 (phase="ringi") and 精算 (phase="settlement").
 *
 * Three levels, three shapes, so the eye always knows where it is:
 *   訪問日  → a band, sticky at the top of the column while its 外出 scroll past
 *   外出    → a card whose header is one line: 外出① ・ 区分 ・ 自宅 → A市役所 → 会社 ・ 480円
 *   journey → a vertical timeline in travel order: stop, its legs, next stop …
 * Cards collapse to that header line; only one leg editor is open at a time. Totals and
 * problems live in <OutingSummary>, which the page puts in the sticky right rail.
 *
 * Controlled: `value` in, `onChange(next)` out — the page owns the data (draft save,
 * preview, submit), exactly like DynamicForm's callers.
 */
import { useEffect, useMemo, useState, type ReactNode, type KeyboardEvent } from 'react';
import { GOTO_PROBLEM_EVENT } from '../../../utils/fieldErrors';
import { useLang } from '../../../context/LanguageContext';
import Icon from '../../common/Icon';
import ActionMenu from '../../common/ActionMenu';
import CalendarPicker from '../CalendarPicker';
import TimePicker from '../TimePicker';
import NumberInput from '../NumberInput';
import EvidenceInput from '../EvidenceInput';
import SegmentedControl from '../../common/SegmentedControl';
import UserPickerInput from '../UserPickerInput';
import Collapse from '../../common/Collapse';
import LegEditor, { type CommuterPass } from '../transit/LegEditor';
import { allowedModes } from '../transit/transitModel';
import {
  allowedPlaces, allowanceOn, toCompanions, placeKindLabel, stopNames, category, isDirectStart, isDirectEnd, blankDay, blankOuting, blankLeg, clonedOuting, withOuting,
  insertVisit, removeVisit, reversedLeg, clonedLeg, clearedLeg, autoReturn, outingTotal, dayTransport, dayAllowance,
  needsSpecialConfirm, problems as findProblems, dayLabel, yen,
  type OutingData, type Day, type Outing, type Leg, type Phase, type Place, type PlaceKind, type AllowanceDays, type OutingSettings,
} from './outingModel';

export interface OutingFormProps {
  value: OutingData;
  onChange: (next: OutingData) => void;
  phase: Phase;
  /** The applicant's 日当 on a date (utils/dailyRates rateOn). */
  rateFor: (date: string) => number | null;
  commuterPass?: CommuterPass | null;
  /** Mark problems red — after a submit attempt, not while typing. */
  showProblems?: boolean;
  /** The form's builder settings (schema.custom_settings). */
  settings?: OutingSettings;
}

const nextDate = (d: string) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d);
  if (!m) return '';
  const dt = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + 1);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
};

export default function OutingForm({ value, onChange, phase, rateFor, commuterPass, showProblems = false, settings }: OutingFormProps) {
  const { lang } = useLang();
  const en = lang === 'en';
  const [openLegId, setOpenLegId] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const problems = useMemo(() => findProblems(value, phase, settings), [value, phase, settings]);
  const firstMode = allowedModes(settings)[0];
  const places = allowedPlaces(settings);

  const setDays = (days: Day[]) => onChange({ ...value, days });
  const updateDay = (di: number, fn: (d: Day) => Day) => setDays(value.days.map((d, i) => (i === di ? fn(d) : d)));
  const updateOuting = (di: number, oi: number, fn: (o: Outing) => Outing) =>
    updateDay(di, (d) => ({ ...d, outings: d.outings.map((o, i) => (i === oi ? fn(o) : o)) }));
  const toggleCard = (id: string) => setCollapsed((s) => {
    const n = new Set(s);
    if (n.has(id)) n.delete(id); else n.add(id);
    return n;
  });
  const allOutingIds = value.days.flatMap((d) => d.outings.map((o) => o.id));

  /** Add an outing and fold the finished ones, so the new card is where the eye lands. */
  const addOuting = (di: number) => {
    const fresh = blankOuting();
    setCollapsed(new Set(allOutingIds));
    updateDay(di, (d) => ({ ...d, outings: [...d.outings, fresh] }));
    focusLater(`outing-${fresh.id}`);
  };
  const addDay = () => {
    const last = value.days[value.days.length - 1]?.date ?? '';
    const d = blankDay(last ? nextDate(last) : '');
    setCollapsed(new Set(allOutingIds));
    setDays([...value.days, d]);
    focusLater(`day-${d.id}`);
  };

  /* 「確認が必要な項目」 / a blocked submit asks to go to one problem: open its 外出 card
     and its leg if folded, then scroll to the element whose data-path is the problem's
     (or its nearest parent), focus the input and flash it, so the user sees exactly
     which field is stopping the submit. */
  useEffect(() => {
    const onGoto = (e: Event) => {
      const path = String((e as CustomEvent).detail?.path ?? '');
      const idx = (k: string) => { const m = new RegExp(`${k}\\[(\\d+)\\]`).exec(path); return m ? Number(m[1]) - 1 : -1; };
      const o = value.days[idx('days')]?.outings[idx('outings')];
      if (o) setCollapsed((c) => { const n = new Set(c); n.delete(o.id); return n; });
      const leg = o?.segments[idx('segments')]?.legs[idx('legs')];
      if (leg) setOpenLegId(leg.id);
      /* after the card / leg have expanded (Collapse animates ~250ms) */
      window.setTimeout(() => {
        let p = path, el: HTMLElement | null = null;
        while (p && !(el = document.querySelector<HTMLElement>(`[data-path="${p}"]`))) {
          p = p.replace(/(\.[^.[\]]+|\[\d+\])$/, '');
        }
        if (!el) return;
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        const input = el.matches('input, select, textarea, button') ? el : el.querySelector<HTMLElement>('input:not([type=hidden]), select, textarea, button');
        input?.focus({ preventScroll: true });
        const flash = ['ring-2', 'ring-amber-400', 'ring-offset-2', 'rounded-lg', 'transition-shadow'];
        el.classList.add(...flash);
        window.setTimeout(() => el!.classList.remove(...flash), 1800);
      }, leg || o ? 320 : 0);
    };
    window.addEventListener(GOTO_PROBLEM_EVENT, onGoto);
    return () => window.removeEventListener(GOTO_PROBLEM_EVENT, onGoto);
  }, [value]);

  const legProblems = (prefix: string) =>
    showProblems ? problems.filter((p) => p.path.startsWith(prefix)).map((p) => p.path.slice(prefix.length + 1)) : [];
  const fieldBad = (path: string) => showProblems && problems.some((p) => p.path === path);

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between gap-2 text-xs text-warmgray-500">
        <span>{en ? `${value.days.length} day(s) · ${allOutingIds.length} outing(s)` : `訪問日 ${value.days.length}日 ・ 外出 ${allOutingIds.length}件`}</span>
        <span className="flex gap-1">
          <button type="button" className="btn-ghost btn-sm" onClick={() => setCollapsed(new Set(allOutingIds))}>{en ? 'Collapse all' : 'すべて閉じる'}</button>
          <button type="button" className="btn-ghost btn-sm" onClick={() => setCollapsed(new Set())}>{en ? 'Expand all' : 'すべて開く'}</button>
        </span>
      </div>

      {value.days.map((day, di) => {
        const dayTotal = dayTransport(day) + dayAllowance(day, rateFor(day.date), phase, settings);
        const otherDays = value.days.filter((d) => d.id !== day.id);
        return (
          /* ── One 訪問日 = one panel. Everything that belongs to the day (date, its 外出 cards,
             「同じ日に外出を追加」, 日当) sits inside one tinted border, so the group reads as a
             unit; the 外出 cards stay white on top of it — two levels, day > 外出.
             No overflow-hidden: the ⋯ menus inside must not be clipped. ── */
          <section key={day.id} id={`day-${day.id}`} data-path={`days[${di + 1}]`}
            className="rounded-3xl border border-ringo-100 bg-ringo-50/30 scroll-mt-4" aria-label={dayLabel(day.date, en)}>
            {/* Panel header — ONE line, sticky. Sticky inside the panel: it pins while you
                scroll this day and leaves with it, so the pinned date is always the day you
                are looking at. The date picker sits below it: inside the band it wrapped to
                three lines on a phone and the pinned band ate a third of the screen. */}
            <div className="sticky top-0 z-10 flex items-center gap-2 rounded-t-3xl border-b border-ringo-100 bg-surface-50/95 px-4 py-2.5 backdrop-blur">
              <span className="badge-ringo shrink-0">{en ? 'Date' : '訪問日'}</span>
              <span className="min-w-0 truncate text-base font-bold text-warmgray-800">{dayLabel(day.date, en)}</span>
              <span className="ml-auto shrink-0 text-xs text-warmgray-500">{en ? 'Total' : '合計'}
                <strong className="ml-1.5 text-base text-warmgray-800 tabular-nums">{yen(dayTotal)}</strong>
              </span>
              {value.days.length > 1 && (
                <ActionMenu title={en ? 'Day actions' : '訪問日の操作'} items={[
                  { icon: 'trash', label: en ? 'Delete this day' : 'この訪問日を削除', danger: true, onClick: () => setDays(value.days.filter((_, i) => i !== di)) },
                ]} />
              )}
            </div>
            <div className="space-y-3 p-2.5 sm:p-4">
            <div className="flex flex-wrap items-center gap-2 px-1" data-path={`days[${di + 1}].date`}>
              <span className="text-xs font-semibold text-warmgray-500">{en ? 'Visit date' : '訪問日'}</span>
              <div className="w-44"><CalendarPicker value={day.date} onChange={(v) => updateDay(di, (d) => ({ ...d, date: v }))} /></div>
              {fieldBad(`days[${di + 1}].date`) && <span className="text-xs font-semibold text-red-600">{en ? 'Check the date' : '日付を確認してください'}</span>}
            </div>

            {/* 同行者（任意）— per day, record only. Colleagues from the directory, outside
                people via the picker's 外部追加. */}
            <div className="px-1 space-y-1" data-path={`days[${di + 1}].companions`}>
              <span className="text-xs font-semibold text-warmgray-500">
                {en ? 'Accompanied by (optional)' : '同行者（任意）'}
              </span>
              <UserPickerInput
                field={{ name: 'companions', noun: { ja: '同行者', en: 'companions' } }}
                currentValue={day.companions?.length ? JSON.stringify(day.companions) : ''}
                setValue={((_n: unknown, v: unknown) => updateDay(di, (d) => {
                  const c = toCompanions(v);
                  const { companions: _old, ...rest } = d;
                  return c.length ? { ...rest, companions: c } : rest;
                })) as never}
              />
            </div>

            {day.outings.map((o, oi) => {
              const isOpen = !collapsed.has(o.id);
              const op = `days[${di + 1}].outings[${oi + 1}]`;
              const cardBad = showProblems && problems.some((p) => p.path.startsWith(op));
              return (
                <article key={o.id} id={`outing-${o.id}`} data-path={op}
                  className={`card !p-0 overflow-visible scroll-mt-20 ${cardBad ? 'ring-1 ring-red-300' : ''}`}
                  data-problem={cardBad ? 'true' : undefined}>
                  {/* Header — the whole 外出 in one line */}
                  <div className="flex items-center gap-2 px-3 py-3 sm:px-4">
                    <button type="button" onClick={() => toggleCard(o.id)} aria-expanded={isOpen}
                      className="flex flex-1 min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-left">
                      <span className="text-sm font-bold text-warmgray-800">{en ? `Outing ${oi + 1}` : `外出${'①②③④⑤⑥⑦⑧⑨⑩'[oi] ?? oi + 1}`}</span>
                      <span className="badge-teal">{category(o, en)}</span>
                      <span className="min-w-0 text-xs text-warmgray-500 break-words">{stopNames(o, en).join(' → ')}</span>
                    </button>
                    <strong className="text-sm tabular-nums text-warmgray-800 shrink-0">{yen(outingTotal(o))}</strong>
                    <ActionMenu title={en ? 'Outing actions' : '外出の操作'} items={[
                      ...otherDays.map((d) => ({
                        icon: 'copy' as const,
                        label: en ? `Copy to ${dayLabel(d.date, true)}` : `${dayLabel(d.date, false)}にコピー`,
                        onClick: () => setDays(value.days.map((x) => (x.id === d.id ? { ...x, outings: withOuting(x.outings, o) } : x))),
                      })),
                      { icon: 'calendar' as const, label: en ? 'Copy to a new day' : '新しい訪問日にコピー', onClick: () => {
                        const last = value.days[value.days.length - 1]?.date ?? '';
                        setDays([...value.days, { ...blankDay(last ? nextDate(last) : ''), outings: [clonedOuting(o)] }]);
                      } },
                      { icon: 'copy' as const, label: en ? 'Duplicate on this day' : 'この日に複製', onClick: () => updateDay(di, (d) => ({ ...d, outings: withOuting(d.outings, o) })) },
                      ...(day.outings.length > 1 ? [{ icon: 'trash' as const, label: en ? 'Delete outing' : 'この外出を削除', danger: true, divider: true,
                        onClick: () => updateDay(di, (d) => ({ ...d, outings: d.outings.filter((_, i) => i !== oi) })) }] : []),
                    ]} />
                    <button type="button" onClick={() => toggleCard(o.id)} aria-label={isOpen ? (en ? 'Collapse' : '閉じる') : (en ? 'Expand' : '開く')}
                      className="p-1 text-warmgray-400 hover:text-warmgray-700">
                      <Icon name="chevron-down" className={`w-4 h-4 transition-transform ${isOpen ? 'rotate-180' : ''}`} />
                    </button>
                  </div>

                  <Collapse open={isOpen}>
                    <div className="border-t border-warmgray-100 px-3 pb-4 pt-3 space-y-4 sm:px-4">
                      <div className="grid gap-3 sm:grid-cols-2">
                        <PlacePicker path={`${op}.start`} label={en ? 'Start' : '出発地点'} value={o.start} en={en} kinds={places} bad={fieldBad(`${op}.start`)} onChange={(p) => updateOuting(di, oi, (x) => ({ ...x, start: p }))}
                          direct={isDirectStart(o)} directLabel={en ? 'Direct from home' : '直行'} onDirect={(b) => updateOuting(di, oi, (x) => ({ ...x, direct_start: b || undefined }))} />
                        <PlacePicker path={`${op}.end`} label={en ? 'End' : '終了地点'} value={o.end} en={en} kinds={places} bad={fieldBad(`${op}.end`)} onChange={(p) => updateOuting(di, oi, (x) => ({ ...x, end: p }))}
                          direct={isDirectEnd(o)} directLabel={en ? 'Direct to home' : '直帰'} onDirect={(b) => updateOuting(di, oi, (x) => ({ ...x, direct_end: b || undefined }))} />
                      </div>

                      {/* Journey timeline */}
                      <ol className="relative ml-1 border-l-2 border-warmgray-200 pl-3 space-y-2 sm:ml-2 sm:pl-5">
                        <li className="list-none"><Stop kind="start" title={stopNames(o, en)[0]} sub={en ? 'Start' : '出発'} /></li>
                        {o.segments.map((seg, si) => {
                          const sp = `${op}.segments[${si + 1}]`;
                          const visit = o.visits[si];
                          return (
                            <li key={seg.id} className="space-y-1.5 list-none" data-path={sp}>
                              <div className="space-y-1">
                                {seg.legs.map((leg, li) => (
                                  <LegEditor key={leg.id} leg={leg} phase={phase} en={en} path={`${sp}.legs[${li + 1}]`}
                                    open={openLegId === leg.id}
                                    onToggle={() => setOpenLegId(openLegId === leg.id ? null : leg.id)}
                                    commuterPass={commuterPass}
                                    settings={settings}
                                    problems={legProblems(`${sp}.legs[${li + 1}]`)}
                                    onChange={(next) => updateOuting(di, oi, (x) => setLeg(x, si, li, next))}
                                    onReverse={() => updateOuting(di, oi, (x) => addLeg(x, si, reversedLeg(leg)))}
                                    onDuplicate={() => updateOuting(di, oi, (x) => addLeg(x, si, clonedLeg(leg)))}
                                    onClear={() => updateOuting(di, oi, (x) => setLeg(x, si, li, clearedLeg(leg)))}
                                    onRemove={seg.legs.length > 1 ? () => updateOuting(di, oi, (x) => dropLeg(x, si, li)) : undefined}
                                  />
                                ))}
                                <button type="button" className="ml-2 text-xs font-semibold text-ringo-600 hover:text-ringo-700"
                                  onClick={() => { const l = blankLeg(firstMode); updateOuting(di, oi, (x) => addLeg(x, si, l)); setOpenLegId(l.id); }}>
                                  ＋ {en ? 'Add a leg (e.g. bus after train)' : '区間を追加（乗り継ぎ）'}
                                </button>
                              </div>
                              {visit ? (
                                <VisitStop en={en} index={si} path={`${op}.visits[${si + 1}]`}
                                  name={visit.name} purpose={visit.purpose} appointment={visit.appointment ?? ''}
                                  badName={fieldBad(`${op}.visits[${si + 1}].name`)} badPurpose={fieldBad(`${op}.visits[${si + 1}].purpose`)}
                                  onChange={(patch) => updateOuting(di, oi, (x) => ({ ...x, visits: x.visits.map((v, k) => (k === si ? { ...v, ...patch } : v)) }))}
                                  onRemove={o.visits.length > 1 ? () => updateOuting(di, oi, (x) => removeVisit(x, si)) : undefined}
                                  onInsertAfter={() => updateOuting(di, oi, (x) => insertVisit(x, si))}
                                />
                              ) : (
                                <Stop kind="end" title={stopNames(o, en)[stopNames(o, en).length - 1]} sub={en ? 'Return' : '帰着'} />
                              )}
                            </li>
                          );
                        })}
                      </ol>

                      <OutingExtras en={en} o={o} onChange={(patch) => updateOuting(di, oi, (x) => ({ ...x, ...patch }))} />

                      {o.segments[o.segments.length - 1].legs.every((l) => !l.from && !l.to) && o.segments[0].legs.some((l) => l.from || l.to) && (
                        <div className="flex flex-wrap items-center gap-2">
                          <button type="button" className="btn-outline btn-sm" onClick={() => updateOuting(di, oi, autoReturn)}>
                            <Icon name="arrow-back" className="w-3.5 h-3.5" />{en ? 'Fill the return route' : '帰路を自動作成'}
                          </button>
                          {/* Said next to it because 「逆方向を追加」 sounds the same: that one copies a
                              single leg in place; this fills the whole way back. */}
                          <span className="text-[11px] text-warmgray-500">{en ? 'Fills the way back automatically' : '帰りの経路を自動入力'}</span>
                        </div>
                      )}
                    </div>
                  </Collapse>
                </article>
              );
            })}

            <button type="button" onClick={() => addOuting(di)} data-path={`days[${di + 1}].outings`}
              className="w-full rounded-xl border border-dashed border-ringo-200 bg-white/40 py-2.5 text-sm font-semibold text-ringo-600 hover:bg-ringo-50/50">
              ＋ {en ? 'Add another outing on this day' : '同じ日に外出を追加'}
            </button>

            {phase === 'settlement' && allowanceOn(settings) && (
              <div className="flex flex-wrap items-center gap-3 rounded-xl border border-teal-100 bg-teal-50/50 px-4 py-2.5">
                <span className="text-sm font-semibold text-teal-800">{en ? 'Daily allowance' : '日当'}</span>
                <SegmentedControl<AllowanceDays> tone="teal" ariaLabel={en ? 'Daily allowance days' : '日当の日数'}
                  value={day.allowance_days ?? 0}
                  onChange={(n) => updateDay(di, (d) => ({ ...d, allowance_days: n }))}
                  options={[
                    { value: 0, label: en ? 'None' : 'なし' },
                    { value: 0.5, label: en ? 'Half' : '半日' },
                    { value: 1, label: en ? 'Full' : '1日' },
                  ]} />
                <span className="text-xs text-teal-700 tabular-nums">× {yen(rateFor(day.date) ?? 0)}</span>
                <strong className="ml-auto text-sm text-teal-800 tabular-nums">{yen(dayAllowance(day, rateFor(day.date), phase, settings))}</strong>
              </div>
            )}
            </div>
          </section>
        );
      })}

      <button type="button" onClick={addDay} data-path="days"
        className="w-full rounded-2xl border-2 border-dashed border-warmgray-200 bg-white/30 py-3 text-sm font-semibold text-warmgray-600 hover:border-ringo-200 hover:text-ringo-600">
        ＋ {en ? 'Add another date' : '訪問日を追加'}
      </button>

      {phase === 'ringi' && needsSpecialConfirm(value) && (
        <ConfirmBox en={en} checked={!!value.confirm_no_special}
          onChange={(v) => onChange({ ...value, confirm_no_special: v })} bad={showProblems && !value.confirm_no_special} />
      )}
    </div>
  );
}

// ── Pieces ────────────────────────────────────────────────────────────────────

function setLeg(o: Outing, si: number, li: number, next: Leg): Outing {
  return { ...o, segments: o.segments.map((s, k) => (k === si ? { ...s, legs: s.legs.map((l, j) => (j === li ? next : l)) } : s)) };
}
function addLeg(o: Outing, si: number, leg: Leg): Outing {
  return { ...o, segments: o.segments.map((s, k) => (k === si ? { ...s, legs: [...s.legs, leg] } : s)) };
}
function dropLeg(o: Outing, si: number, li: number): Outing {
  return { ...o, segments: o.segments.map((s, k) => (k === si ? { ...s, legs: s.legs.filter((_, j) => j !== li) } : s)) };
}
/** Scroll the new item into view once React has painted it, and focus its first field. */
function focusLater(id: string) {
  requestAnimationFrame(() => requestAnimationFrame(() => {
    const el = document.getElementById(id);
    if (!el) return;
    el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    el.querySelector<HTMLElement>('input, button')?.focus({ preventScroll: true });
  }));
}

function PlacePicker({ label, value, onChange, en, kinds, bad, path, direct, directLabel, onDirect }: {
  path: string;
  label: string; value: Place; onChange: (p: Place) => void; en: boolean; kinds: PlaceKind[]; bad: boolean;
  /** 直行 / 直帰 chip: forced on for 自宅, otherwise the applicant's call. */
  direct: boolean; directLabel: string; onDirect: (on: boolean) => void;
}) {
  const forced = value.kind === 'home';
  /* The current kind stays offered even if the builder switched it off later. */
  const options = kinds.includes(value.kind) ? kinds : [...kinds, value.kind];
  return (
    <div className={`space-y-1.5 ${bad ? 'rounded-lg ring-1 ring-red-300 p-1.5' : ''}`} data-problem={bad ? 'true' : undefined} data-path={path}>
      <span className="label">{label}</span>
      <div className="flex flex-wrap items-center gap-2">
        <SegmentedControl ariaLabel={label} value={value.kind}
          onChange={(k) => onChange({ kind: k, name: k === 'other' ? value.name : undefined })}
          options={options.map((k) => ({ value: k, label: placeKindLabel(k, en) }))} />
        {value.kind === 'other' && (
          <input value={value.name ?? ''} onChange={(e) => onChange({ ...value, name: e.target.value })}
            placeholder={en ? 'Place name' : '場所の名称'} className="input flex-1 min-w-[8rem]" />
        )}
        <button type="button" aria-pressed={direct} disabled={forced} onClick={() => onDirect(!direct)}
          title={forced ? (en ? 'Home is always direct' : '自宅の場合は常に' + directLabel)
                        : (en ? 'Tick when you went directly, even if the claimed route ends at the office' : '経路が会社までの場合でも、' + directLabel + 'した場合はオンにします')}
          className={`inline-flex items-center gap-1 rounded-full border px-3 py-1.5 text-xs font-bold transition-colors min-h-[36px] ${
            direct ? 'border-teal-300 bg-teal-50 text-teal-700' : 'border-warmgray-200 bg-white text-warmgray-400 hover:text-warmgray-700'
          } ${forced ? 'cursor-default' : ''}`}>
          <span aria-hidden="true">{direct ? '✓' : '+'}</span>{directLabel}
        </button>
      </div>
    </div>
  );
}

const GROW = 'resize-none overflow-hidden [field-sizing:content]';
const oneLine = (v: string) => v.replace(/\r?\n/g, ' ');
const noEnter = (e: KeyboardEvent) => { if (e.key === 'Enter') e.preventDefault(); };

function Dot({ tone }: { tone: 'start' | 'visit' | 'end' }) {
  const c = tone === 'visit' ? 'bg-ringo-500 ring-ringo-100' : 'bg-warmgray-400 ring-warmgray-100';
  return <span className={`absolute -left-[19px] sm:-left-[27px] mt-1.5 h-3 w-3 rounded-full ring-4 ${c}`} aria-hidden="true" />;
}

function Stop({ kind, title, sub }: { kind: 'start' | 'end'; title: string; sub: string }) {
  return (
    <div className="relative py-1">
      <Dot tone={kind} />
      <span className="text-[11px] font-semibold text-warmgray-400 mr-2">{sub}</span>
      <span className="text-sm font-bold text-warmgray-800">{title}</span>
    </div>
  );
}

function VisitStop({ en, index, path, name, purpose, appointment, badName, badPurpose, onChange, onRemove, onInsertAfter }: {
  path: string;
  en: boolean; index: number; name: string; purpose: string; appointment: string; badName: boolean; badPurpose: boolean;
  onChange: (p: { name?: string; purpose?: string; appointment?: string }) => void; onRemove?: () => void; onInsertAfter: () => void;
}): ReactNode {
  return (
    <div className="relative rounded-xl border border-ringo-100 bg-ringo-50/40 px-3 py-2.5" data-problem={badName || badPurpose ? 'true' : undefined} data-path={path}>
      <Dot tone="visit" />
      <div className="flex items-center justify-between gap-2 mb-1.5">
        <span className="text-[11px] font-bold text-ringo-600">{en ? `Visit ${index + 1}` : `訪問 ${index + 1}`}</span>
        <span className="flex items-center gap-2">
          <button type="button" onClick={onInsertAfter} className="text-[11px] font-semibold text-ringo-600 hover:text-ringo-700">
            ＋ {en ? 'Next visit' : '次の訪問先'}
          </button>
          {onRemove && (
            <button type="button" onClick={onRemove} aria-label={en ? 'Remove visit' : '訪問先を削除'} className="text-warmgray-400 hover:text-red-500">
              <Icon name="x" className="w-3.5 h-3.5" />
            </button>
          )}
        </span>
      </div>
      <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_9.5rem]">
        {/* 訪問先 / 訪問目的: one-line textareas that grow with the text (field-sizing), so a
            long name stays readable on a phone instead of scrolling inside a cut-off input.
            Newlines are not part of the value — Enter is ignored, pasted breaks become spaces. */}
        <textarea rows={1} value={name} onChange={(e) => onChange({ name: oneLine(e.target.value) })} onKeyDown={noEnter} aria-label={en ? 'Visit' : '訪問先'} data-path={`${path}.name`}
          placeholder={en ? 'Where (e.g. A City Hall)' : '訪問先（例：A市役所）'}
          className={`input ${GROW} font-semibold ${badName ? 'border-red-300 bg-red-50/40' : ''}`} />
        {/* アポイント時刻 — optional; shown beside the visit in the approval table */}
        <div className="w-40 sm:w-auto" aria-label={en ? 'Appointment time' : 'アポイント時刻'} title={en ? 'Appointment time' : 'アポイント時刻'}>
          <TimePicker value={appointment} onChange={(v) => onChange({ appointment: v || undefined })} step={5} />
        </div>
        <textarea rows={1} value={purpose} onChange={(e) => onChange({ purpose: oneLine(e.target.value) })} onKeyDown={noEnter} aria-label={en ? 'Purpose' : '訪問目的'} data-path={`${path}.purpose`}
          placeholder={en ? 'Purpose' : '訪問目的（例：打合せ）'}
          className={`input ${GROW} sm:col-span-2 ${badPurpose ? 'border-red-300 bg-red-50/40' : ''}`} />
      </div>
    </div>
  );
}

/* One sentence, whatever triggered it (a route not entered yet, or 新幹線 etc. used): the
   approval itself happens on this route, so it is 事前承認, not a separate 別途承認. The
   server's message (customForms/outing.ts) uses the same words. */
function ConfirmBox({ en, checked, onChange, bad }: { en: boolean; checked: boolean; onChange: (v: boolean) => void; bad: boolean }) {
  return (
    <div className={`rounded-2xl border-2 px-4 py-3 space-y-2 ${bad ? 'border-red-300 bg-red-50/70' : 'border-amber-300 bg-amber-50/70'}`} data-problem={bad ? 'true' : undefined} data-path="confirm_no_special">
      <p className="text-sm font-bold text-amber-800">{en ? 'Please confirm before submitting' : '提出前の確認'}</p>
      <p className="text-xs text-amber-900">
        {en ? 'Is there no use of transport that needs prior approval (shinkansen, limited express, airplane, highway bus, expressway)?'
            : '事前承認が必要な交通手段（新幹線・特急・飛行機・高速バス・高速道路）の利用はありませんか。'}
      </p>
      <label className="flex items-center gap-2 text-sm font-semibold text-amber-900 cursor-pointer">
        <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="w-4 h-4 accent-amber-600" />
        {en ? 'I have checked this' : '確認しました'}
      </label>
    </div>
  );
}

/** その他費用 / 領収書等 / 備考 of one 外出 — collapsed to one quiet line until used. */
function OutingExtras({ en, o, onChange }: { en: boolean; o: Outing; onChange: (p: Partial<Outing>) => void }) {
  const used = (Number(o.other_cost) || 0) > 0 || !!o.receipt || !!o.note?.trim();
  const [open, setOpen] = useState(used);
  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} className="text-xs font-semibold text-ringo-600 hover:text-ringo-700">
        ＋ {en ? 'Other costs / receipt / note' : 'その他費用・領収書・備考'}
      </button>
    );
  }
  return (
    <div className="rounded-xl border border-warmgray-200 bg-white/60 p-3 space-y-3">
      <div className="grid gap-3 sm:grid-cols-[10rem_minmax(0,1fr)]">
        <label className="block">
          <span className="label">{en ? 'Other costs' : 'その他費用'}</span>
          <div className="relative">
            <NumberInput value={o.other_cost ?? ''} onChange={(v) => onChange({ other_cost: v })}
              className="input pr-8 text-right tabular-nums" placeholder="0" />
            <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs text-warmgray-400">円</span>
          </div>
        </label>
        <label className="block">
          <span className="label">{en ? 'Note' : '備考'}</span>
          <input value={o.note ?? ''} onChange={(e) => onChange({ note: e.target.value || undefined })} className="input" />
        </label>
      </div>
      <div>
        <span className="label">{en ? 'Receipt (optional)' : '領収書等（任意）'}</span>
        <EvidenceInput compact value={o.receipt} onChange={(v) => onChange({ receipt: v || undefined })} fieldName="outing_receipt" fileCategory="receipts" />
      </div>
    </div>
  );
}
