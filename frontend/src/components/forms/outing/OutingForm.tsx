/**
 * 外出届 — input for 申請 (phase="ringi") and 精算 (phase="settlement").
 *
 * Built for a month of data: the <OutingNavigator> on top (calendar + day list, each day with
 * its amount and status) picks ONE 訪問日, and only that day is edited below it, with ◀ ▶ in
 * its sticky header. Inside the day the shapes are as before:
 *   外出    → a card whose header is one line: 外出① ・ 区分 ・ 自宅 → A市役所 → 会社 ・ 480円
 *   journey → a vertical timeline in travel order: stop, its legs, next stop …
 * Days are kept in date order. Totals and the problem stepper live in <OutingSummary>
 * (sticky right rail).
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
import OutingNavigator from './OutingNavigator';
import CopyToDatesDialog from './CopyToDatesDialog';
import {
  allowedPlaces, allowanceOn, toCompanions, placeKindLabel, stopNames, category, isDirectStart, isDirectEnd, blankDay, blankOuting, blankLeg, withOuting,
  insertVisit, removeVisit, reversedLeg, clonedLeg, clearedLeg, autoReturn, outingTotal, dayAllowance, isBlankOuting,
  needsSpecialConfirm, totals, dayStatus, sortDays, copyToDates, dayLabel, yen,
  type OutingData, type Day, type Outing, type Leg, type Phase, type Place, type PlaceKind, type AllowanceDays, type OutingSettings, type Problem,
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
  /** problems(value, phase, settings) — computed once by the caller, shared with the rail. */
  problems: Problem[];
}

const nextDate = (d: string) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d);
  if (!m) return '';
  const dt = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + 1);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
};

export default function OutingForm({ value, onChange, phase, rateFor, commuterPass, showProblems = false, settings, problems }: OutingFormProps) {
  const { lang } = useLang();
  const en = lang === 'en';
  const [openLegId, setOpenLegId] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [selectedId, setSelectedId] = useState<string | undefined>(() => value.days[0]?.id);
  /** 「他の日にコピー」 dialog: what is being copied (a whole day carries its 同行者・日当). */
  const [copying, setCopying] = useState<{ outings: Outing[]; whole?: Day } | null>(null);
  const firstMode = allowedModes(settings)[0];
  const places = allowedPlaces(settings);

  /* The selected day; a deleted / replaced day falls back to the first. */
  const found = value.days.findIndex((d) => d.id === selectedId);
  const di = found >= 0 ? found : 0;
  const day = value.days[di];

  const t = useMemo(() => totals(value, phase, rateFor, settings), [value, phase, rateFor, settings]);
  const navItems = useMemo(() => value.days.map((d, i) => ({ day: d, total: t.days[i]?.total ?? 0, ...dayStatus(d, i, problems) })), [value.days, t, problems]);

  const setDays = (days: Day[]) => onChange({ ...value, days });
  const updateDay = (i: number, fn: (d: Day) => Day) => setDays(value.days.map((d, k) => (k === i ? fn(d) : d)));
  const updateOuting = (i: number, oi: number, fn: (o: Outing) => Outing) =>
    updateDay(i, (d) => ({ ...d, outings: d.outings.map((o, k) => (k === oi ? fn(o) : o)) }));
  const toggleCard = (id: string) => setCollapsed((s) => {
    const n = new Set(s);
    if (n.has(id)) n.delete(id); else n.add(id);
    return n;
  });

  /** Show another day: fold nothing, close the open leg, and bring the editor's top into view
      if the user had scrolled down into the previous day. */
  const select = (id: string) => {
    if (id === day?.id) return;
    setSelectedId(id);
    setOpenLegId(null);
    requestAnimationFrame(() => {
      const el = document.getElementById(`day-${id}`);
      if (el && el.getBoundingClientRect().top < 0) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  };

  /** Add an outing and fold the day's finished ones, so the new card is where the eye lands. */
  const addOuting = () => {
    const fresh = blankOuting();
    setCollapsed(new Set(day.outings.map((o) => o.id)));
    updateDay(di, (d) => ({ ...d, outings: [...d.outings, fresh] }));
    focusLater(`outing-${fresh.id}`);
  };
  /** Add a 訪問日 on `date`. An untouched day without a date (a new form) takes it instead. */
  const addOn = (date: string) => {
    const blank = value.days.find((d) => !d.date && d.outings.every(isBlankOuting));
    if (blank) {
      setDays(sortDays(value.days.map((d) => (d.id === blank.id ? { ...d, date } : d))));
      select(blank.id);
      return;
    }
    const d = blankDay(date);
    setDays(sortDays([...value.days, d]));
    select(d.id);
  };
  const addDay = () => {
    const last = [...value.days].reverse().find((d) => d.date)?.date ?? '';
    const taken = new Set(value.days.map((d) => d.date));
    let date = last ? nextDate(last) : '';
    while (date && taken.has(date)) date = nextDate(date);
    addOn(date);
  };
  const removeDay = () => {
    const next = value.days.filter((_, i) => i !== di);
    setDays(next);
    setSelectedId(next[Math.min(di, next.length - 1)]?.id);
  };

  /* 「確認が必要な項目」 / a blocked submit asks to go to one problem: select its 訪問日,
     open its 外出 card and its leg if folded, then scroll to the element whose data-path is
     the problem's (or its nearest parent), focus the input and flash it, so the user sees
     exactly which field is stopping the submit. */
  useEffect(() => {
    const onGoto = (e: Event) => {
      const path = String((e as CustomEvent).detail?.path ?? '');
      const idx = (k: string) => { const m = new RegExp(`${k}\\[(\\d+)\\]`).exec(path); return m ? Number(m[1]) - 1 : -1; };
      const target = value.days[idx('days')];
      const switching = !!target && target.id !== day?.id;
      if (target) setSelectedId(target.id);
      const o = target?.outings[idx('outings')];
      if (o) setCollapsed((c) => { const n = new Set(c); n.delete(o.id); return n; });
      const leg = o?.segments[idx('segments')]?.legs[idx('legs')];
      if (leg) setOpenLegId(leg.id);
      /* after the day has rendered and the card / leg have expanded (Collapse animates ~250ms) */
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
      }, leg || o || switching ? 320 : 0);
    };
    window.addEventListener(GOTO_PROBLEM_EVENT, onGoto);
    return () => window.removeEventListener(GOTO_PROBLEM_EVENT, onGoto);
  }, [value, day?.id]);

  const legProblems = (prefix: string) =>
    showProblems ? problems.filter((p) => p.path.startsWith(prefix)).map((p) => p.path.slice(prefix.length + 1)) : [];
  const fieldBad = (path: string) => showProblems && problems.some((p) => p.path === path);

  const prev = value.days[di - 1], next = value.days[di + 1];
  const canCopy = !!day && !day.outings.every(isBlankOuting);
  const dayMenu = day ? [
    ...(canCopy ? [{ icon: 'calendar' as const, label: en ? 'Copy this day to other dates…' : 'この日を他の日にコピー…', onClick: () => setCopying({ outings: day.outings, whole: day }) }] : []),
    ...(value.days.length > 1 ? [{ icon: 'trash' as const, label: en ? 'Delete this day' : 'この訪問日を削除', danger: true, divider: true, onClick: removeDay }] : []),
  ] : [];
  const arrow = (target: Day | undefined, dir: 'prev' | 'next') => {
    const bad = target && navItems[value.days.indexOf(target)]?.status === 'problem';
    return (
      <button type="button" disabled={!target} onClick={() => target && select(target.id)}
        aria-label={dir === 'prev' ? (en ? 'Previous date' : '前の訪問日') : (en ? 'Next date' : '次の訪問日')}
        title={target ? dayLabel(target.date, en) : undefined}
        className="relative grid h-9 w-9 shrink-0 place-items-center rounded-xl border border-warmgray-200 bg-white text-warmgray-600 hover:border-ringo-300 hover:text-ringo-600 disabled:opacity-30 disabled:hover:border-warmgray-200 disabled:hover:text-warmgray-600">
        <Icon name="chevron-down" className={`h-4 w-4 ${dir === 'prev' ? 'rotate-90' : '-rotate-90'}`} />
        {bad && <span className="absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-amber-500 ring-2 ring-white" aria-hidden="true" />}
      </button>
    );
  };

  return (
    <div className="space-y-4">
      <OutingNavigator items={navItems} selectedId={day?.id} onSelect={select} onAddDate={addOn} en={en} />

      {day && (
        /* ── The selected 訪問日. Everything that belongs to the day (date, its 外出 cards,
           「同じ日に外出を追加」, 日当) sits inside one tinted border; the 外出 cards stay white
           on top of it. No overflow-hidden: the ⋯ menus inside must not be clipped. ── */
        <section key={day.id} id={`day-${day.id}`} data-path={`days[${di + 1}]`}
          className="rounded-3xl border border-ringo-100 bg-ringo-50/30 scroll-mt-4 animate-fade-up" aria-label={dayLabel(day.date, en)}>
          {/* Header — ONE line, sticky while you work down the day: ◀ date n/N ▶ · total · ⋯ */}
          <div className="sticky top-0 z-10 flex items-center gap-2 rounded-t-3xl border-b border-ringo-100 bg-surface-50/95 px-3 py-2 backdrop-blur sm:px-4">
            {arrow(prev, 'prev')}
            <div className="min-w-0 flex-1 text-center sm:text-left sm:pl-1">
              <span className="block truncate text-base font-bold text-warmgray-800">{dayLabel(day.date, en)}</span>
              <span className="block text-[11px] text-warmgray-500 tabular-nums">{di + 1} / {value.days.length}
                <span className="ml-2 sm:hidden">{yen(t.days[di]?.total ?? 0)}</span>
              </span>
            </div>
            <span className="hidden shrink-0 text-xs text-warmgray-500 sm:inline">{en ? 'Day total' : '日計'}
              <strong className="ml-1.5 text-base text-warmgray-800 tabular-nums">{yen(t.days[di]?.total ?? 0)}</strong>
            </span>
            {arrow(next, 'next')}
            {dayMenu.length > 0 && <ActionMenu title={en ? 'Day actions' : '訪問日の操作'} items={dayMenu} />}
          </div>
          <div className="space-y-3 p-2.5 sm:p-4">
            <div className="flex flex-wrap items-center gap-2 px-1" data-path={`days[${di + 1}].date`}>
              <span className="text-xs font-semibold text-warmgray-500">{en ? 'Visit date' : '訪問日'}</span>
              <div className="w-44"><CalendarPicker value={day.date} onChange={(v) => setDays(sortDays(value.days.map((d, k) => (k === di ? { ...d, date: v } : d))))} /></div>
              {fieldBad(`days[${di + 1}].date`) && <span className="text-xs font-semibold text-red-600">{en ? 'Check the date' : '日付を確認してください'}</span>}
            </div>

            {/* 同行者（任意）— per day, record only. Colleagues from the directory, outside
                people via the picker's 外部追加. */}
            <div className="px-1 space-y-1" data-path={`days[${di + 1}].companions`}>
              <span className="text-xs font-semibold text-warmgray-500">
                {en ? 'Accompanied by (optional)' : '同行者（任意）'}
              </span>
              <UserPickerInput key={day.id}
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
                      { icon: 'calendar' as const, label: en ? 'Copy to other dates…' : '別の日にコピー…', onClick: () => setCopying({ outings: [o] }) },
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

            <button type="button" onClick={addOuting} data-path={`days[${di + 1}].outings`}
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
      )}

      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={addDay} data-path="days"
          className="flex-1 rounded-2xl border-2 border-dashed border-warmgray-200 bg-white/30 py-3 text-sm font-semibold text-warmgray-600 hover:border-ringo-200 hover:text-ringo-600">
          ＋ {en ? 'Add the next date' : '次の訪問日を追加'}
        </button>
        {canCopy && (
          <button type="button" onClick={() => setCopying({ outings: day.outings, whole: day })}
            className="flex-1 rounded-2xl border-2 border-dashed border-warmgray-200 bg-white/30 py-3 text-sm font-semibold text-warmgray-600 hover:border-ringo-200 hover:text-ringo-600">
            <Icon name="copy" className="mr-1.5 inline h-4 w-4 align-[-3px]" />{en ? 'Copy this day to other dates' : 'この日を他の日にコピー'}
          </button>
        )}
      </div>

      {phase === 'ringi' && needsSpecialConfirm(value) && (
        <ConfirmBox en={en} checked={!!value.confirm_no_special}
          onChange={(v) => onChange({ ...value, confirm_no_special: v })} bad={showProblems && !value.confirm_no_special} />
      )}

      {copying && day && (
        <CopyToDatesDialog en={en} sourceDate={day.date} existing={new Set(value.days.map((d) => d.date).filter(Boolean))}
          title={copying.whole
            ? (en ? `Copy ${dayLabel(day.date, true)} to…` : `${dayLabel(day.date, false)}をコピー`)
            : (en ? 'Copy this outing to…' : 'この外出を他の日にコピー')}
          onClose={() => setCopying(null)}
          onCopy={(dates) => { setDays(copyToDates(value.days, copying.outings, dates, copying.whole)); setCopying(null); }} />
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
