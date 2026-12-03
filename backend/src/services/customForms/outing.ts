/**
 * 外出届 (component_type 'outing') — server side of the custom form.
 *
 *   days → 外出 (start / end place) → visits (訪問先 + 目的) → segments → legs
 *
 * `segments.length === visits.length + 1`: the route between each pair of
 * consecutive stops (start → visit 1 → … → end). The browser keeps that true
 * (frontend outing/outingModel.ts); `normalize` re-imposes it, so a crafted payload
 * cannot store an orphan leg. Legs are the shared 移動区間 (./transit).
 *
 * 件名 and any other field an admin adds in the builder are HEADER fields
 * (headerFields): the normal field engine stores and validates them. This module owns
 * only its own keys: v, days, confirm_no_special and the totals.
 *
 * Everything the client sends is untrusted:
 *   · normalize whitelists keys, bounds every array and string, coerces numbers;
 *   · compute re-prices: 定期 全区間 / 徒歩 = 0, 日当 = 0 / 0.5 / 1 × the applicant's
 *     rate ON THAT DATE (dailyRates.rateOn — same history 交通費精算 uses), and stamps
 *     `allowance_rate` per day so a later rate change never re-prices this record;
 *   · validate is the same rule set as outingModel.problems(), with JA + EN messages
 *     that name the day / 外出 / leg to fix.
 *
 * Builder settings (schema.custom_settings): modes, evidence_required, allowance, places.
 */
import { rateOn } from '../dailyRates';
import type { ValidationError } from '../formValidation';
import type { CustomFormModule, CustomPhase } from './index';
import {
  normalizeLeg, legFare, isSpecialLeg, legProblems, transitSettings, obj, str, id, opt, yenOrBlank,
  LEG_PROBLEM_TEXT, type Leg, type TransitSettings,
} from './transit';

// ── Shape ──────────────────────────────────────────────────────────────────────

const PLACE_KINDS = ['office', 'home', 'other'] as const;
type PlaceKind = typeof PLACE_KINDS[number];
interface Place { kind: PlaceKind; name?: string }
interface Segment { id: string; legs: Leg[] }
/** appointment: アポイント時刻 'HH:MM'. */
interface Visit { id: string; name: string; purpose: string; appointment?: string }
/** その他費用 (counted in the total), 領収書等, 備考. */
/** direct_start / direct_end: 直行 / 直帰 ticked by hand (the route may end at 会社).
 *  Display / KOT only — no effect on any amount. */
interface Outing {
  id: string; start: Place; end: Place; visits: Visit[]; segments: Segment[];
  other_cost?: number | ''; receipt?: string; note?: string;
  direct_start?: true; direct_end?: true;
}
/** 同行者 — colleague (directory id) or outside person (name only). Record only. */
interface Companion { id?: string; name: string }
interface Day {
  id: string; date: string; allowance_days?: 0 | 0.5 | 1; outings: Outing[]; companions?: Companion[];
  /* server-computed */
  allowance_rate?: number; transport_total?: number; allowance_total?: number; day_total?: number;
}
export interface OutingData {
  v: 1; days: Day[]; confirm_no_special?: boolean;
  /* server-computed */
  transport_total?: number; allowance_total?: number; grand_total?: number;
}

export interface OutingSettings extends TransitSettings { allowance?: boolean; places?: PlaceKind[] }
export function outingSettings(raw: unknown): OutingSettings {
  const s = obj(raw);
  const out: OutingSettings = transitSettings(raw);
  if (s.allowance === false) out.allowance = false;
  if (Array.isArray(s.places)) {
    const places = s.places.filter((p): p is PlaceKind => (PLACE_KINDS as readonly string[]).includes(p as string));
    if (places.length) out.places = places;
  }
  return out;
}

/* Bounds: generous for real use (a month of daily outings), small enough that a
   crafted payload cannot bloat the JSONB. */
const MAX = { days: 31, outings: 10, visits: 20, legs: 20, companions: 30 };
const arr = (v: unknown, max: number): unknown[] => (Array.isArray(v) ? v.slice(0, max) : []);
const YMD = /^\d{4}-\d{2}-\d{2}$/;
const HM = /^([01]\d|2[0-3]):[0-5]\d$/;

function place(v: unknown): Place {
  const p = obj(v);
  const kind: PlaceKind = p.kind === 'home' || p.kind === 'other' ? p.kind : 'office';
  return kind === 'other' ? { kind, name: str(p.name) } : { kind };
}

function outing(v: unknown): Outing {
  const o = obj(v);
  const visits = arr(o.visits, MAX.visits).map((x) => {
    const vv = obj(x);
    const v: Visit = { id: id(vv.id), name: str(vv.name), purpose: str(vv.purpose) };
    if (typeof vv.appointment === 'string' && HM.test(vv.appointment)) v.appointment = vv.appointment;
    return v;
  });
  /* One segment per gap between stops — padded or trimmed to fit the visits. */
  const segments = arr(o.segments, visits.length + 1).map((x) => {
    const s = obj(x);
    return { id: id(s.id), legs: arr(s.legs, MAX.legs).map(normalizeLeg) };
  });
  while (segments.length < visits.length + 1) segments.push({ id: id(null), legs: [] });
  const out: Outing = { id: id(o.id), start: place(o.start), end: place(o.end), visits, segments };
  const other = yenOrBlank(o.other_cost);
  if (other !== '') out.other_cost = other;
  const receipt = opt(o.receipt, 4000);
  if (receipt) out.receipt = receipt;
  const note = opt(o.note, 500);
  if (note) out.note = note;
  if (o.direct_start === true) out.direct_start = true;
  if (o.direct_end === true) out.direct_end = true;
  return out;
}

/** Whitelisted, bounded, coerced copy of the module's own keys. Never throws:
 *  drafts are saved through here too, half-filled. */
export function normalize(data: Record<string, unknown>): OutingData {
  const days = arr(data.days, MAX.days).map((x) => {
    const d = obj(x);
    const a = Number(d.allowance_days);
    const day: Day = {
      id: id(d.id),
      date: typeof d.date === 'string' && YMD.test(d.date) ? d.date : '',
      outings: arr(d.outings, MAX.outings).map(outing),
    };
    if (a === 0 || a === 0.5 || a === 1) day.allowance_days = a;
    const companions = arr(d.companions, MAX.companions).flatMap((x): Companion[] => {
      const c = obj(x);
      const name = opt(c.name, 100)?.trim();
      if (!name) return [];
      return [typeof c.id === 'string' && /^[0-9a-f-]{36}$/i.test(c.id) ? { id: c.id, name } : { name }];
    });
    if (companions.length) day.companions = companions;
    return day;
  });
  const out: OutingData = { v: 1, days };
  if (data.confirm_no_special === true) out.confirm_no_special = true;
  return out;
}

export function needsSpecialConfirm(d: OutingData): boolean {
  return d.days.some((day) => day.outings.some((o) => o.segments.some((s) =>
    s.legs.length === 0 || s.legs.every((l) => !l.from && !l.to) || s.legs.some(isSpecialLeg))));
}

// ── Rules ──────────────────────────────────────────────────────────────────────

const md = (date: string) => (date ? `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}` : '');
const err = (field: string, ja: string, en: string): ValidationError => ({ field, message: ja, message_en: en });

function rules(d: OutingData, phase: CustomPhase, s: OutingSettings): ValidationError[] {
  const out: ValidationError[] = [];
  if (d.days.length === 0) out.push(err('days', '訪問日を1日以上追加してください', 'Add at least one date'));

  const seen = new Set<string>();
  d.days.forEach((day, di) => {
    const dp = `days[${di + 1}]`;
    const dj = day.date ? `訪問日 ${md(day.date)}` : `訪問日${di + 1}`;
    const de = day.date ? `Date ${md(day.date)}` : `Date ${di + 1}`;
    if (!day.date) out.push(err(`${dp}.date`, `${dj}: 日付を入力してください`, `${de}: enter the date`));
    else if (seen.has(day.date)) out.push(err(`${dp}.date`, `${dj}: 同じ訪問日が重複しています`, `${de}: duplicate date`));
    seen.add(day.date);
    if (day.outings.length === 0) out.push(err(`${dp}.outings`, `${dj}: 外出を1件以上追加してください`, `${de}: add an outing`));

    day.outings.forEach((o, oi) => {
      const op = `${dp}.outings[${oi + 1}]`;
      const oj = `${dj} 外出${oi + 1}`, oe = `${de} outing ${oi + 1}`;
      if (o.visits.length === 0) out.push(err(`${op}.visits`, `${oj}: 訪問先を1件以上追加してください`, `${oe}: add a visit`));
      for (const [pk, p] of [['start', o.start], ['end', o.end]] as const) {
        const pj = pk === 'start' ? '出発地' : '帰着地', pe = pk === 'start' ? 'start' : 'end';
        if (s.places && !s.places.includes(p.kind)) out.push(err(`${op}.${pk}`, `${oj}: この${pj}はこのフォームでは選べません`, `${oe}: this ${pe} place is not allowed`));
        else if (p.kind === 'other' && !p.name?.trim()) out.push(err(`${op}.${pk}`, `${oj}: ${pj}の名称を入力してください`, `${oe}: name the ${pe} place`));
      }
      o.visits.forEach((v, vi) => {
        const vp = `${op}.visits[${vi + 1}]`;
        if (!v.name.trim()) out.push(err(`${vp}.name`, `${oj} 訪問先${vi + 1}: 訪問先を入力してください`, `${oe} visit ${vi + 1}: enter the place`));
        if (!v.purpose.trim()) out.push(err(`${vp}.purpose`, `${oj} 訪問先${vi + 1}: 訪問目的を入力してください`, `${oe} visit ${vi + 1}: enter the purpose`));
      });

      o.segments.forEach((seg, si) => {
        if (phase === 'settlement' && seg.legs.length === 0) {
          out.push(err(`${op}.segments[${si + 1}]`, `${oj} 経路${si + 1}: 移動手段を入力してください`, `${oe} route ${si + 1}: add how you travelled`));
        }
        seg.legs.forEach((l, li) => {
          const lp = `${op}.segments[${si + 1}].legs[${li + 1}]`;
          for (const k of legProblems(l, phase, s)) {
            const t = LEG_PROBLEM_TEXT[k];
            out.push(err(`${lp}.${k}`, `${oj} 経路${si + 1}-${li + 1}: ${t.ja}`, `${oe} route ${si + 1}-${li + 1}: ${t.en}`));
          }
        });
      });
    });
  });

  if (phase === 'ringi' && needsSpecialConfirm(d) && !d.confirm_no_special) {
    out.push(err('confirm_no_special',
      '事前承認が必要な交通手段（新幹線・特急・飛行機・高速バス・高速道路）の利用はありませんか。確認欄にチェックしてください',
      'Is there no use of transport that needs prior approval (shinkansen, limited express, airplane, highway bus, expressway)? Tick the confirmation'));
  }
  return out;
}

// ── Module ─────────────────────────────────────────────────────────────────────

export const outingForm: CustomFormModule = {
  headerFields: true,

  compute(data, { dailyRates, settings, phase }) {
    const d = normalize(data);
    const s = outingSettings(settings);
    let transport = 0, allowance = 0;
    for (const day of d.days) {
      /* 日当 is a 精算 item: at 申請 it is never priced, whatever was sent — otherwise a
         crafted 申請 inflates the amount the route's AMOUNT conditions read. */
      if (s.allowance === false || phase === 'ringi') delete day.allowance_days;
      /* 交通費 + その他費用 of every 外出 that day. */
      day.transport_total = day.outings.reduce((sum, o) =>
        sum + o.segments.reduce((a, seg) => a + seg.legs.reduce((b, l) => b + legFare(l), 0), 0) + (Number(o.other_cost) || 0), 0);
      day.allowance_rate = rateOn(day.date, dailyRates.base, dailyRates.history);
      day.allowance_total = Math.round((day.allowance_days ?? 0) * day.allowance_rate);
      day.day_total = day.transport_total + day.allowance_total;
      transport += day.transport_total;
      allowance += day.allowance_total;
    }
    return { ...d, transport_total: transport, allowance_total: allowance, grand_total: transport + allowance };
  },

  validate: (data, { phase, settings }) => rules(normalize(data), phase, outingSettings(settings)),

  /* Every 訪問日 is a claimed day — duplicate check + KOT 勤怠. */
  claimLevels: (_fields, data) => normalize(data).days.map((day) => ({
    fields: [{ name: 'date', type: 'date', claim_date: 'single' as const }],
    data: { date: day.date },
  })),
};
