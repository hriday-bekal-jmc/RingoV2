/**
 * 移動区間 (one leg) — server side, shared by every custom form that records travel
 * (外出届 now; 出張 later). Client twin: frontend components/forms/transit/transitModel.ts
 * — keep MODES / pass / special / free rules in step.
 *
 * Five modes (spec 2026-11-17): 飛行機・電車・バス・車・その他, with flags for what used to
 * be separate modes — 新幹線 / 特急 on 電車, 高速バス on バス, 高速道路 (+IC) on 車.
 * Old values are mapped on the way in, so a draft saved before the change still saves.
 */
import { randomUUID } from 'node:crypto';

export const MODES = ['airplane', 'train', 'bus', 'car', 'other'] as const;
export type Mode = typeof MODES[number];
const PASS = new Set<Mode>(['train', 'bus']);
/** Old 11-mode value → new mode + flag. */
const LEGACY: Record<string, { mode: Mode; flag?: 'shinkansen' | 'express' }> = {
  shinkansen: { mode: 'train', flag: 'shinkansen' }, express: { mode: 'train', flag: 'express' },
  company_car: { mode: 'car' }, private_car: { mode: 'car' }, rental_car: { mode: 'car' },
  taxi: { mode: 'other' }, walk: { mode: 'other' },
};

export interface Leg {
  id: string;
  /** '' = not chosen yet. */
  mode: Mode | '';
  /** その他: the 内容; otherwise the start point. */
  from: string;
  to: string;
  fare: number | '';
  shinkansen?: boolean; express?: boolean;
  highway_bus?: boolean;
  highway?: boolean; ic_in?: string; ic_out?: string;
  pass: { use: 'none' | 'all' | 'partial'; from?: string; to?: string };
  evidence?: string;
}

/** Builder settings (schema.custom_settings) that concern legs. */
export interface TransitSettings { modes?: Mode[]; evidence_required?: boolean }

export const TEXT_MAX = 200;
const EVIDENCE_MAX = 4000;

type Obj = Record<string, unknown>;
export const obj = (v: unknown): Obj => (v && typeof v === 'object' && !Array.isArray(v) ? v as Obj : {});
export const str = (v: unknown, max = TEXT_MAX): string => (typeof v === 'string' ? v.slice(0, max) : '');
export const id  = (v: unknown): string => (typeof v === 'string' && v && v.length <= 64 ? v : randomUUID());
export const opt = (v: unknown, max = TEXT_MAX): string | undefined => (str(v, max) || undefined);
/** A non-negative whole yen amount, or '' for "not entered". */
export const yenOrBlank = (v: unknown): number | '' => {
  const n = Number(v);
  return v === '' || v == null || !Number.isFinite(n) ? '' : Math.max(0, Math.round(n));
};

/** Whitelisted, coerced leg. Never throws. */
export function normalizeLeg(v: unknown): Leg {
  const l = obj(v);
  const raw = typeof l.mode === 'string' ? l.mode : '';
  const legacy = LEGACY[raw];
  const mode: Mode | '' = legacy ? legacy.mode : (MODES as readonly string[]).includes(raw) ? raw as Mode : '';
  const p = obj(l.pass);
  const use = mode && PASS.has(mode) && (p.use === 'all' || p.use === 'partial') ? p.use : 'none';
  const out: Leg = {
    id: id(l.id), mode, from: str(l.from), to: mode === 'other' ? '' : str(l.to), fare: yenOrBlank(l.fare),
    pass: use === 'partial' ? { use, from: str(p.from), to: str(p.to) } : { use },
  };
  if (mode === 'train') {
    if (l.shinkansen === true || legacy?.flag === 'shinkansen') out.shinkansen = true;
    if (l.express === true || legacy?.flag === 'express') out.express = true;
  }
  if (mode === 'bus' && l.highway_bus === true) out.highway_bus = true;
  if (mode === 'car' && l.highway === true) {
    out.highway = true;
    out.ic_in = opt(l.ic_in);
    out.ic_out = opt(l.ic_out);
  }
  const ev = opt(l.evidence, EVIDENCE_MAX);
  if (ev) out.evidence = ev;
  return out;
}

/** Settings from the schema, coerced (an admin-edited JSON is still input). */
export function transitSettings(raw: unknown): TransitSettings {
  const s = obj(raw);
  const out: TransitSettings = {};
  if (Array.isArray(s.modes)) {
    const modes = s.modes.filter((m): m is Mode => (MODES as readonly string[]).includes(m as string));
    if (modes.length) out.modes = modes;
  }
  if (s.evidence_required === false) out.evidence_required = false;
  return out;
}

const railSurcharge = (l: Leg) => l.mode === 'train' && (!!l.shinkansen || !!l.express);
/** 定期 covers the whole leg — never the 新幹線・特急 charge. */
export const isFreeLeg = (l: Leg) => !!l.mode && PASS.has(l.mode) && l.pass.use === 'all' && !railSurcharge(l);
export const legFare = (l: Leg) => (isFreeLeg(l) ? 0 : Number(l.fare) || 0);
export const isSpecialLeg = (l: Leg) =>
  l.mode === 'airplane' || railSurcharge(l) || !!l.highway_bus || !!l.highway;

export type LegProblem = 'mode' | 'mode_missing' | 'route' | 'ic' | 'fare' | 'pass' | 'evidence';
/** Same rules as the client (transitModel.legProblems). */
export function legProblems(l: Leg, phase: 'ringi' | 'settlement', s: TransitSettings): LegProblem[] {
  const out: LegProblem[] = [];
  if (l.mode && s.modes && !s.modes.includes(l.mode)) out.push('mode');
  if (phase !== 'settlement') return out;
  if (!l.mode) out.push('mode_missing');
  if (!l.from.trim() || (l.mode !== 'other' && !l.to.trim())) out.push('route');
  if (l.mode === 'car' && l.highway && (!l.ic_in?.trim() || !l.ic_out?.trim())) out.push('ic');
  if (!isFreeLeg(l) && l.fare === '') out.push('fare');
  if (l.pass.use === 'partial' && (!l.pass.from?.trim() || !l.pass.to?.trim())) out.push('pass');
  if (s.evidence_required !== false && legFare(l) > 0 && !l.evidence?.trim()) out.push('evidence');
  return out;
}

export const LEG_PROBLEM_TEXT: Record<LegProblem, { ja: string; en: string }> = {
  mode:         { ja: 'この交通手段はこのフォームでは使用できません', en: 'this transport is not allowed for this form' },
  mode_missing: { ja: '交通手段を選択してください', en: 'choose the transport' },
  route:        { ja: '区間・内容を入力してください', en: 'enter the route / details' },
  ic:           { ja: '利用開始IC・利用終了ICを入力してください', en: 'enter both expressway ICs' },
  fare:         { ja: '金額を入力してください', en: 'enter the amount' },
  pass:         { ja: '定期の区間を入力してください', en: 'enter the commuter-pass section' },
  evidence:     { ja: '証左（ファイルまたはURL）を添付してください', en: 'attach evidence (file or URL)' },
};
