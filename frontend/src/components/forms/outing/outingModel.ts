/**
 * 外出届 — the data model and every rule the screens need, with no React in it.
 *
 *   day → 外出 (start / end place) → visits (訪問先 + 目的) → segments → legs
 *
 * A 外出 is a journey: start → visit 1 → … → visit n → end. The route between two
 * consecutive stops is a SEGMENT, and a segment holds one or more LEGS (電車 then バス).
 * So `segments.length === visits.length + 1` always — `syncSegments` keeps it true when
 * visits are added or removed, so the journey never has a gap or an orphan leg.
 *
 * Money shown here is a live display only; the server recomputes it (customForms/outing)
 * and is the record. 定期 全区間 and 徒歩 cost nothing, whatever was typed.
 */

import {
  MODES, MODE_META, modeMeta, upgradeLeg, isSpecialLeg, legFare, legProblems, blankLeg, reversedLeg, clonedLeg, clearedLeg, newId, yen, LEG_PROBLEM_TEXT,
  type Mode, type PassUse, type Leg, type Phase, type TransitSettings,
} from '../transit/transitModel';
export {
  MODES, MODE_META, modeMeta, upgradeLeg, isSpecialLeg, legFare, blankLeg, reversedLeg, clonedLeg, clearedLeg, newId, yen,
  type Mode, type PassUse, type Leg, type Phase, type TransitSettings,
};

export type PlaceKind = 'office' | 'home' | 'other';
export interface Place { kind: PlaceKind; name?: string }

export interface Segment { id: string; legs: Leg[] }
/** appointment: アポイント時刻 'HH:MM' (optional). */
export interface Visit { id: string; name: string; purpose: string; appointment?: string }
/** other_cost / receipt / note: その他費用 (counted in the total), 領収書等, 備考.
 *  direct_start / direct_end: 直行 / 直帰 ticked by hand — e.g. 直帰 while the fare is claimed
 *  only to 会社 because the 定期 covers 会社⇄自宅. 自宅 as start / end implies them anyway. */
export interface Outing {
  id: string; start: Place; end: Place; visits: Visit[]; segments: Segment[];
  other_cost?: number | ''; receipt?: string; note?: string;
  direct_start?: boolean; direct_end?: boolean;
}
export type AllowanceDays = 0 | 0.5 | 1;
/** 同行者 — colleague (id from the directory) or an outside person (name only, 外部追加).
 *  Optional, per day, record only: no notification, no effect on amounts. */
export interface Companion { id?: string; name: string }
export interface Day { id: string; date: string; allowance_days?: AllowanceDays; outings: Outing[]; companions?: Companion[] }

/** 「田中 太郎、山田様」 — '' when none. */
export const companionNames = (d: Day): string => (d.companions ?? []).map((c) => c.name.trim()).filter(Boolean).join('、');
/** Picker value (JSON string or array) → stored companions; bad input → []. */
export function toCompanions(v: unknown): Companion[] {
  let a: unknown = v;
  if (typeof v === 'string') { try { a = JSON.parse(v); } catch { return []; } }
  if (!Array.isArray(a)) return [];
  return a.flatMap((x) => {
    const o = (x ?? {}) as { id?: unknown; name?: unknown };
    const name = typeof o.name === 'string' ? o.name.trim() : '';
    if (!name) return [];
    return [typeof o.id === 'string' && o.id ? { id: o.id, name } : { name }];
  });
}
export interface OutingData { v: 1; days: Day[]; confirm_no_special?: boolean }

/** Builder-editable settings (schema.custom_settings) — server twin in customForms/outing.ts. */
export interface OutingSettings extends TransitSettings {
  /** 日当 at 精算. Default true. */
  allowance?: boolean;
  /** Start / end choices; unset = all. */
  places?: PlaceKind[];
}
export const allowanceOn = (s?: OutingSettings) => s?.allowance !== false;

// ── Places & stops ────────────────────────────────────────────────────────────

export const PLACE_KINDS: PlaceKind[] = ['office', 'home', 'other'];
export const allowedPlaces = (s?: OutingSettings): PlaceKind[] =>
  s?.places?.length ? PLACE_KINDS.filter((k) => s.places!.includes(k)) : PLACE_KINDS;
const PLACE_LABEL: Record<PlaceKind, { ja: string; en: string }> = {
  office: { ja: '会社', en: 'Office' },
  home:   { ja: '自宅', en: 'Home' },
  other:  { ja: 'その他', en: 'Other' },
};
export const placeKindLabel = (k: PlaceKind, en: boolean) => (en ? PLACE_LABEL[k].en : PLACE_LABEL[k].ja);
export const placeLabel = (p: Place, en: boolean) =>
  p.kind === 'other' && p.name?.trim() ? p.name.trim() : placeKindLabel(p.kind, en);

/** start → visits → end, as display names. */
export const stopNames = (o: Outing, en: boolean): string[] =>
  [placeLabel(o.start, en), ...o.visits.map((v) => v.name.trim() || (en ? '(visit)' : '（訪問先）')), placeLabel(o.end, en)];

/** 直行 / 直帰: 自宅 at that end, or ticked by hand (the route may stop at 会社 / a station). */
export const isDirectStart = (o: Outing) => o.start.kind === 'home' || !!o.direct_start;
export const isDirectEnd = (o: Outing) => o.end.kind === 'home' || !!o.direct_end;

/** 直行 / 直帰 / 直行・直帰 / 会社発着 … — the 区分 approvers scan for. */
export function category(o: Outing, en: boolean): string {
  const fromHome = isDirectStart(o), toHome = isDirectEnd(o);
  if (fromHome && toHome) return en ? 'Direct both ways' : '直行・直帰';
  if (fromHome) return en ? 'Direct from home' : '直行';
  if (toHome) return en ? 'Direct to home' : '直帰';
  if (o.start.kind === 'office' && o.end.kind === 'office') return en ? 'Office round trip' : '会社発着';
  return en ? `${placeLabel(o.start, en)} → ${placeLabel(o.end, en)}` : `${placeLabel(o.start, en)}発・${placeLabel(o.end, en)}着`;
}

// ── Construction ──────────────────────────────────────────────────────────────

export const blankVisit = (): Visit => ({ id: newId(), name: '', purpose: '' });
export const blankOuting = (): Outing => {
  const o: Outing = { id: newId(), start: { kind: 'office' }, end: { kind: 'office' }, visits: [blankVisit()], segments: [] };
  return syncSegments(o);
};
export const blankDay = (date: string): Day => ({ id: newId(), date, outings: [blankOuting()] });

/**
 * Keep exactly one segment per gap between stops. New gaps get one empty leg (so the
 * row is there to fill); surplus segments are dropped from the END, which is where a
 * removed visit's route went (removeVisit splices the right one first).
 */
export function syncSegments(o: Outing): Outing {
  const need = o.visits.length + 1;
  const segments = o.segments.slice(0, need);
  while (segments.length < need) segments.push({ id: newId(), legs: [blankLeg()] });
  return { ...o, segments };
}

/** Insert a visit after index `at` (−1 = first) and split the route there. */
export function insertVisit(o: Outing, at: number): Outing {
  const visits = [...o.visits];
  visits.splice(at + 1, 0, blankVisit());
  const segments = [...o.segments];
  segments.splice(at + 2, 0, { id: newId(), legs: [blankLeg()] });
  return { ...o, visits, segments };
}

/** Remove visit `i`; its arriving and leaving routes merge into one (the arriving one stays). */
export function removeVisit(o: Outing, i: number): Outing {
  if (o.visits.length <= 1) return o;
  const visits = o.visits.filter((_, k) => k !== i);
  const segments = o.segments.filter((_, k) => k !== i + 1);
  return { ...o, visits, segments };
}

// ── Copy helpers ──────────────────────────────────────────────────────────────

export const clonedOuting = (o: Outing): Outing => ({
  ...o, id: newId(),
  start: { ...o.start }, end: { ...o.end },
  visits: o.visits.map((v) => ({ ...v, id: newId() })),
  segments: o.segments.map((s) => ({ id: newId(), legs: s.legs.map(clonedLeg) })),
});

/** Nothing typed or chosen yet — what 「＋同じ日に外出を追加」 / a new day starts with. */
export function isBlankOuting(o: Outing): boolean {
  const blankPlace = (p: Place) => p.kind === 'office' && !p.name?.trim();
  const blankLegOf = (l: Leg) => !l.mode && !l.from.trim() && !l.to.trim() && !Number(l.fare)
    && !l.evidence && l.pass.use === 'none' && !l.shinkansen && !l.express && !l.highway_bus && !l.highway;
  return blankPlace(o.start) && blankPlace(o.end)
    && !Number(o.other_cost) && !o.receipt && !o.note?.trim()
    && o.visits.every((v) => !v.name.trim() && !v.purpose.trim() && !v.appointment)
    && o.segments.every((s) => s.legs.every(blankLegOf));
}

/** Add a copy of `o` to a day. Copying is additive — it never touches an entered 外出 —
    but an untouched blank one is dropped, so the copy doesn't land next to an empty card
    the user then has to delete. */
export const withOuting = (outings: Outing[], o: Outing): Outing[] =>
  [...outings.filter((x) => !isBlankOuting(x)), clonedOuting(o)];

/** Days in date order; a day without a date yet goes last. Stable, so equal dates keep order. */
export const sortDays = (days: Day[]): Day[] => {
  const k = (d: Day) => d.date || '9999-99-99';
  return [...days].sort((a, b) => (k(a) < k(b) ? -1 : k(a) > k(b) ? 1 : 0));
};

/**
 * 「他の日にコピー」 — copy `outings` to every date in `dates`. A date that already has a day
 * gets them appended (withOuting: additive, drops an untouched blank card); a new date gets a
 * new day, which also takes `from`'s 同行者 and 日当 (copying a whole day). Evidence is never
 * copied (clonedLeg); untouched blank 外出 are not copied. Result is sorted.
 */
export function copyToDates(days: Day[], all: Outing[], dates: string[], from?: Day): Day[] {
  const outings = all.filter((o) => !isBlankOuting(o));
  if (!outings.length) return days;
  let next = [...days];
  for (const date of dates) {
    const at = next.findIndex((d) => d.date === date);
    if (at >= 0) {
      next[at] = { ...next[at], outings: outings.reduce((acc, o) => withOuting(acc, o), next[at].outings) };
    } else {
      const d: Day = { ...blankDay(date), outings: outings.map(clonedOuting) };
      if (from?.companions?.length) d.companions = from.companions.map((c) => ({ ...c }));
      if (from?.allowance_days !== undefined) d.allowance_days = from.allowance_days;
      next = [...next, d];
    }
  }
  return sortDays(next);
}

/** 帰路を自動作成 — fill the LAST segment with the first segment's legs, reversed. */
export function autoReturn(o: Outing): Outing {
  const first = o.segments[0]?.legs.filter((l) => l.from || l.to) ?? [];
  if (first.length === 0) return o;
  const back = [...first].reverse().map(reversedLeg);
  const segments = o.segments.map((s, i) => (i === o.segments.length - 1 ? { ...s, legs: back } : s));
  return { ...o, segments };
}

// ── Money ─────────────────────────────────────────────────────────────────────

export const otherCost = (o: Outing) => Math.max(0, Number(o.other_cost) || 0);
/** 交通費 + その他費用 of one 外出. */
export const outingTotal = (o: Outing) => o.segments.reduce((s, seg) => s + seg.legs.reduce((a, l) => a + legFare(l), 0), 0) + otherCost(o);
export const dayTransport = (d: Day) => d.outings.reduce((s, o) => s + outingTotal(o), 0);
export const dayAllowance = (d: Day, rate: number | null, phase: Phase, s?: OutingSettings) =>
  phase === 'settlement' && allowanceOn(s) ? Math.round((d.allowance_days ?? 0) * (rate ?? 0)) : 0;

export function totals(data: OutingData, phase: Phase, rateFor: (date: string) => number | null, s?: OutingSettings) {
  const days = data.days.map((d) => {
    const transport = dayTransport(d);
    const allowance = dayAllowance(d, rateFor(d.date), phase, s);
    return { id: d.id, transport, allowance, total: transport + allowance };
  });
  const transport = days.reduce((s, d) => s + d.transport, 0);
  const allowance = days.reduce((s, d) => s + d.allowance, 0);
  return { days, transport, allowance, grand: transport + allowance };
}

// ── Checks (display; the server enforces the same rules) ─────────────────────

export interface Problem { path: string; ja: string; en: string }

/** 「11/20 外出① 訪問1」 — where a problem path points, in the words the screen uses. */
export function problemWhere(data: OutingData, path: string, en: boolean): string {
  if (path === 'confirm_no_special') return en ? 'Confirmation' : '提出前の確認';
  const n = (k: string) => { const m = new RegExp(`${k}\\[(\\d+)\\]`).exec(path); return m ? Number(m[1]) : 0; };
  const [d, o, v, s, l] = [n('days'), n('outings'), n('visits'), n('segments'), n('legs')];
  const parts: string[] = [];
  const date = data.days[d - 1]?.date;
  if (d) parts.push(date ? `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}` : (en ? `Date ${d}` : `訪問日${d}`));
  if (o) parts.push(en ? `Outing ${o}` : `外出${'①②③④⑤⑥⑦⑧⑨⑩'[o - 1] ?? o}`);
  if (v) parts.push(en ? `Visit ${v}` : `訪問${v}`);
  if (s) parts.push(en ? `Route ${s}${l ? `-${l}` : ''}` : `経路${s}${l ? `-${l}` : ''}`);
  if (/\.start$/.test(path)) parts.push(en ? 'Start' : '出発地点');
  if (/\.end$/.test(path)) parts.push(en ? 'End' : '終了地点');
  return parts.join(' ');
}
const LEG_TEXT = LEG_PROBLEM_TEXT;

/** Route not entered, or something that needs separate approval → confirm at 申請. */
export function needsSpecialConfirm(data: OutingData): boolean {
  return data.days.some((d) => d.outings.some((o) => o.segments.some((s) =>
    s.legs.length === 0 || s.legs.every((l) => !l.from && !l.to) || s.legs.some(isSpecialLeg))));
}

export function problems(data: OutingData, phase: Phase, s?: OutingSettings): Problem[] {
  const out: Problem[] = [];
  if (data.days.length === 0) out.push({ path: 'days', ja: '訪問日を追加してください', en: 'Add a date' });
  const dates = new Set<string>();
  const places = allowedPlaces(s);
  data.days.forEach((d, di) => {
    const dp = `days[${di + 1}]`;
    if (!d.date) out.push({ path: `${dp}.date`, ja: '訪問日を入力してください', en: 'Enter the date' });
    else if (dates.has(d.date)) out.push({ path: `${dp}.date`, ja: '同じ訪問日が重複しています', en: 'Duplicate date' });
    dates.add(d.date);
    if (d.outings.length === 0) out.push({ path: `${dp}.outings`, ja: '外出を追加してください', en: 'Add an outing' });
    d.outings.forEach((o, oi) => {
      const op = `${dp}.outings[${oi + 1}]`;
      if (o.visits.length === 0) out.push({ path: `${op}.visits`, ja: '訪問先を追加してください', en: 'Add a visit' });
      for (const [k, p] of [['start', o.start], ['end', o.end]] as const) {
        if (!places.includes(p.kind)) out.push({ path: `${op}.${k}`, ja: 'この出発地・帰着地は選べません', en: 'Place not allowed' });
        else if (p.kind === 'other' && !p.name?.trim()) out.push({ path: `${op}.${k}`, ja: '場所の名称が未入力', en: 'Place name missing' });
      }
      o.visits.forEach((v, vi) => {
        if (!v.name.trim()) out.push({ path: `${op}.visits[${vi + 1}].name`, ja: '訪問先が未入力', en: 'Visit missing' });
        if (!v.purpose.trim()) out.push({ path: `${op}.visits[${vi + 1}].purpose`, ja: '訪問目的が未入力', en: 'Purpose missing' });
      });
      o.segments.forEach((seg, si) => {
        if (phase === 'settlement' && seg.legs.length === 0) {
          out.push({ path: `${op}.segments[${si + 1}]`, ja: '移動手段が未入力', en: 'Transport missing' });
        }
        seg.legs.forEach((l, li) => {
          const lp = `${op}.segments[${si + 1}].legs[${li + 1}]`;
          for (const k of legProblems(l, phase, s)) {
            const t = LEG_TEXT[k];
            out.push({ path: `${lp}.${k}`, ja: t.ja, en: t.en });
          }
        });
      });
    });
  });
  if (phase === 'ringi' && needsSpecialConfirm(data) && !data.confirm_no_special) {
    out.push({ path: 'confirm_no_special', ja: '確認欄にチェックしてください', en: 'Tick the confirmation' });
  }
  return out;
}

/**
 * One day at a glance (calendar dot / list icon): 'empty' = nothing entered yet, 'problem' =
 * something to fix, else 'ok'. `special` = 新幹線・特急・飛行機・高速 used (要承認).
 * `di` is the day's index; problem paths are 1-based (days[1] …).
 */
export type DayStatus = 'ok' | 'problem' | 'empty';
export function dayStatus(d: Day, di: number, probs: Problem[]): { status: DayStatus; special: boolean } {
  const dp = `days[${di + 1}]`;
  const special = d.outings.some((o) => o.segments.some((s) => s.legs.some(isSpecialLeg)));
  if (d.outings.every(isBlankOuting)) return { status: 'empty', special };
  const bad = probs.some((p) => p.path === dp || p.path.startsWith(`${dp}.`));
  return { status: bad ? 'problem' : 'ok', special };
}

// ── Formatting ────────────────────────────────────────────────────────────────

const WD_JA = ['日', '月', '火', '水', '木', '金', '土'];
const WD_EN = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export function dayLabel(date: string, en: boolean): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) return en ? 'No date' : '日付未設定';
  const dt = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return en
    ? `${WD_EN[dt.getDay()]}, ${Number(m[2])}/${Number(m[3])}`
    : `${Number(m[2])}月${Number(m[3])}日（${WD_JA[dt.getDay()]}）`;
}
