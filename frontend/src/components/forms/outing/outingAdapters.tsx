/**
 * 外出届 ↔ the app's shared form plumbing (forms/custom/registry).
 *
 *   OutingBody  — rendered INSIDE DynamicForm, below the builder's header fields
 *                 (件名 …). DynamicForm owns submit / draft / preview / errors; this
 *                 only edits the module's own keys (v, days, confirm_no_special).
 *   OutingView  — the read view: detail page, approval, preview, admin modal, print.
 *
 * The 日当 shown while editing is the applicant's current rate; the server prices each
 * day by the rate on its date and the preview shows that. Read views use the rate the
 * server stamped on each day (allowance_rate), so a record never re-prices itself.
 */
import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { useAuth } from '../../../context/AuthContext';
import OutingForm from './OutingForm';
import OutingDetail from './OutingDetail';
import OutingSummary from './OutingSummary';
import {
  blankDay, totals, problems, upgradeLeg, type OutingData, type OutingSettings, type Phase, type Day,
} from './outingModel';
import { useKotAttendance } from '../../common/useKotAttendance';
import { outingDiff, type OutingDiff } from './outingDiff';

type Data = Record<string, unknown>;

/** The module's keys out of a whole form-data object (drafts may be half-filled). */
export function asOuting(v: Data | null | undefined): OutingData {
  /* Legs saved under the old 11 modes open as the 5 modes + flags (upgradeLeg). */
  const days = (Array.isArray(v?.days) ? (v!.days as Day[]) : []).map((d) => ({
    ...d,
    outings: (d.outings ?? []).map((o) => ({ ...o, segments: (o.segments ?? []).map((s) => ({ ...s, legs: (s.legs ?? []).map(upgradeLeg) })) })),
  }));
  return { v: 1, days, ...(v?.confirm_no_special === true ? { confirm_no_special: true } : {}) };
}
export const OUTING_KEYS = ['v', 'days', 'confirm_no_special'] as const;
export const emptyOuting = (): Data => ({ v: 1, days: [blankDay('')] });

/** Where the right-rail summary goes: page asides render <div id={FORM_ASIDE_SLOT} />. */
export const FORM_ASIDE_SLOT = 'form-aside-slot';

export interface OutingBodyProps {
  value: Data;
  onChange: (patch: Data) => void;
  phase: Phase;
  settings?: OutingSettings;
  showProblems: boolean;
  onShowProblems: () => void;
}

export function OutingBody({ value, onChange, phase, settings, showProblems, onShowProblems }: OutingBodyProps) {
  const { user } = useAuth();
  const rate = user?.daily_allowance_rate ?? null;
  const rateFor = useMemo(() => () => rate, [rate]);
  const data = useMemo(() => asOuting(value), [value]);
  /* Once per change, shared by the form (marks, navigator status) and the rail (stepper). */
  const probs = useMemo(() => problems(data, phase, settings), [data, phase, settings]);
  /* The aside renders after the form, so look for its slot once mounted. */
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  useEffect(() => { setSlot(document.getElementById(FORM_ASIDE_SLOT)); }, []);
  const summary = <OutingSummary data={data} phase={phase} rateFor={rateFor} settings={settings} onShowProblems={onShowProblems} problems={probs} />;
  return (
    <>
      <OutingForm value={data} phase={phase} rateFor={rateFor} settings={settings} showProblems={showProblems} problems={probs}
        commuterPass={user?.commuter_pass ?? null}
        onChange={(next) => onChange({ v: 1, days: next.days, confirm_no_special: next.confirm_no_special === true })} />
      {/* Sticky rail on pages that offer it; inline elsewhere. */}
      {slot ? createPortal(summary, slot) : <div className="lg:hidden">{summary}</div>}
    </>
  );
}

export function outingAmount(value: Data, phase: Phase, settings: OutingSettings | undefined, rate: number | null): number {
  return totals(asOuting(value), phase, () => rate, settings).grand;
}

export function outingProblems(value: Data, phase: Phase, settings?: OutingSettings) {
  return problems(asOuting(value), phase, settings);
}

/** 稟議 → 精算: the 精算 starts as a copy of what was applied for. */
export function seedOutingSettlement(ringi: Data): Data {
  /* Ids are KEPT: each 精算 item then knows which 稟議 item it was copied from, which is
     what the 申請／精算 差分 matches on (outingDiff.ts). Ids only need to be unique within
     one blob, and 稟議 and 精算 are separate blobs. */
  const o = structuredClone(asOuting(ringi));
  return { v: 1, days: o.days };
}

/** 「コピーして新規申請」: same outings, new dates to pick; amounts / evidence / 日当 cleared. */
export function copyOuting(source: Data): Data {
  const o = seedOutingSettlement(source) as { days: Day[] };
  for (const d of o.days) {
    d.date = '';
    delete d.allowance_days;
    for (const x of d.outings) {
      delete x.other_cost; delete x.receipt;
      for (const s of x.segments) for (const l of s.legs) { l.fare = ''; delete l.evidence; }
    }
  }
  return { v: 1, days: o.days };
}

/** 申請／精算の差分 for the registry: counts for the page's chip + the marks for OutingView. */
export function diffOuting(ringi: Data, settlement: Data) {
  const data = outingDiff(asOuting(ringi), asOuting(settlement));
  return { changed: data.changed, added: data.added, data };
}

export function OutingView({ formData, phase = 'ringi', compact, applicationId, diff, diffOnly }: {
  formData: Data; phase?: Phase; compact?: boolean; applicationId?: string; diff?: unknown; diffOnly?: boolean;
}) {
  const data = asOuting(formData);
  /* Subscribes only — the approval panel's 「KOTから取得」 does the fetching, so each
     訪問日 shows its KOT line exactly when (and to whom) that panel has data. */
  const kot = useKotAttendance(applicationId).byDate;
  const rates = new Map(data.days.map((d) => [d.date, (d as Day & { allowance_rate?: number }).allowance_rate ?? null]));
  return <OutingDetail data={data} phase={phase} rateFor={(date) => rates.get(date) ?? null} compact={compact} kot={applicationId ? kot : undefined}
    diff={diff as OutingDiff | undefined} diffOnly={diffOnly} />;
}
