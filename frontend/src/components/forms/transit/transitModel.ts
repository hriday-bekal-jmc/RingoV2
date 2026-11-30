/**
 * 移動区間 (one leg of a journey) — shared by every form that records travel.
 *
 * 外出届 uses it today; the 出張 version (宿泊 / パック料金) and, later, 交通費精算 are
 * meant to reuse it rather than grow a second leg model. Nothing here knows about
 * 外出 / days / visits. Server twin: backend services/customForms/transit.ts — keep
 * MODES / pass / special / free rules in step.
 *
 * FIVE modes (spec 2026-11-17): 飛行機・電車・バス・車・その他. What used to be separate
 * modes are flags on these: 新幹線 / 特急 on 電車, 高速バス on バス, 高速道路 (+IC) on 車;
 * タクシー・駐車場代・徒歩 are その他. `upgradeLeg` maps the old values so a draft saved
 * before the change still opens.
 *
 * Per-form knobs live in the form schema (`custom_settings`, edited in the builder).
 */

export type Phase = 'ringi' | 'settlement';

export const MODES = ['airplane', 'train', 'bus', 'car', 'other'] as const;
export type Mode = typeof MODES[number];

export type PassUse = 'none' | 'all' | 'partial';
export interface Leg {
  id: string;
  /** '' = not chosen yet (「選択してください」). */
  mode: Mode | '';
  /** その他: the 内容 (what it was); otherwise the start point. */
  from: string;
  /** Unused for その他. */
  to: string;
  fare: number | '';
  /** 電車 */
  shinkansen?: boolean;
  express?: boolean;
  /** バス */
  highway_bus?: boolean;
  /** 車: 高速道路 + 利用開始IC / 利用終了IC */
  highway?: boolean;
  ic_in?: string;
  ic_out?: string;
  pass: { use: PassUse; from?: string; to?: string };
  /** 証左 — newline-joined /api/files/<id> or URLs (utils/evidenceValue). */
  evidence?: string;
}

/** Builder-editable settings for the travel part of a form (schema.custom_settings). */
export interface TransitSettings {
  /** Modes offered; unset = all. */
  modes?: Mode[];
  /** 証左 required at 精算 for a paid leg. Default true. */
  evidence_required?: boolean;
}

interface ModeMeta {
  ja: string; en: string;
  icon: 'train' | 'bus' | 'plane' | 'car' | 'route';
  /** Labels for the two ends of a leg; その他 has one field only. */
  ends: { ja: [string, string]; en: [string, string] };
  /** 定期券 can cover it. */
  pass: boolean;
}

export const MODE_META: Record<Mode, ModeMeta> = {
  airplane: { ja: '飛行機', en: 'Airplane', icon: 'plane', ends: { ja: ['出発空港', '到着空港'], en: ['From airport', 'To airport'] }, pass: false },
  train:    { ja: '電車',   en: 'Train',    icon: 'train', ends: { ja: ['乗車駅', '降車駅'], en: ['From station', 'To station'] }, pass: true },
  bus:      { ja: 'バス',   en: 'Bus',      icon: 'bus',   ends: { ja: ['乗車バス停', '降車バス停'], en: ['From stop', 'To stop'] }, pass: true },
  car:      { ja: '車',     en: 'Car',      icon: 'car',   ends: { ja: ['出発地', '到着地'], en: ['From', 'To'] }, pass: false },
  other:    { ja: 'その他', en: 'Other',    icon: 'route', ends: { ja: ['交通手段・費用の内容', ''], en: ['What it was', ''] }, pass: false },
};
const NO_MODE: ModeMeta = { ja: '未選択', en: 'Not chosen', icon: 'route', ends: { ja: ['出発地', '到着地'], en: ['From', 'To'] }, pass: false };
export const modeMeta = (m: Mode | '') => (m && MODE_META[m]) || NO_MODE;
/** その他 records one 内容 instead of from / to. */
export const singleEnd = (l: Leg) => l.mode === 'other';

/** Old 11-mode values → the 5 modes + flags (drafts saved before the change). */
export function upgradeLeg(l: Leg): Leg {
  const old = l.mode as string;
  if (old === 'shinkansen') return { ...l, mode: 'train', shinkansen: true };
  if (old === 'express') return { ...l, mode: 'train', express: true };
  if (old === 'company_car' || old === 'private_car' || old === 'rental_car') return { ...l, mode: 'car' };
  if (old === 'taxi' || old === 'walk') return { ...l, mode: 'other' };
  return l;
}

export const allowedModes = (s?: TransitSettings): readonly Mode[] =>
  s?.modes?.length ? MODES.filter((m) => s.modes!.includes(m)) : MODES;
export const evidenceRequired = (s?: TransitSettings) => s?.evidence_required !== false;

/** 新幹線・特急 charges are never covered by a 定期券. */
const railSurcharge = (l: Leg) => l.mode === 'train' && (!!l.shinkansen || !!l.express);

/** Needs separate approval (飛行機・新幹線・特急・高速バス・高速道路) → the 申請 confirmation. */
export const isSpecialLeg = (l: Leg) =>
  l.mode === 'airplane' || railSurcharge(l) || (l.mode === 'bus' && !!l.highway_bus) || (l.mode === 'car' && !!l.highway);

/** No cost: 定期 covers the whole leg (and no 新幹線・特急 on top). */
export const isFreeLeg = (l: Leg) => !!l.mode && modeMeta(l.mode).pass && l.pass.use === 'all' && !railSurcharge(l);
/** What a leg costs: 0 when free, else the typed fare. */
export const legFare = (l: Leg) => (isFreeLeg(l) ? 0 : Math.max(0, Number(l.fare) || 0));

/** The hint under the amount — says what to type. */
export function fareHint(l: Leg, en: boolean): string {
  if (railSurcharge(l)) return en ? 'Include the shinkansen / limited-express charge (excluding the pass part)' : '新幹線・特急料金を含む金額（定期券利用分を除く）';
  if (l.mode === 'car' && l.highway) return en ? 'Include the expressway toll' : '高速料金を含む金額';
  if (isFreeLeg(l)) return en ? 'Covered by the pass — no cost' : '全区間で定期券を利用・費用なし';
  if (l.pass.use === 'partial') return en ? 'Amount excluding the pass section' : '定期券利用分を除いた金額';
  return '';
}

export const newId = () => (globalThis.crypto?.randomUUID?.() ?? `id-${Math.random().toString(36).slice(2)}`);
export const blankLeg = (mode: Mode | '' = '', from = '', to = ''): Leg =>
  ({ id: newId(), mode, from, to, fare: '', pass: { use: 'none' } });

/* Every copy — 逆方向, 複製, 帰路を自動作成, 外出の別の日へのコピー — goes through one of the
   two functions below, so this is the one place that decides what a copy carries.
   証左 is NEVER copied: a receipt / route screenshot proves ONE journey, and a copied leg
   that already looks "evidenced" is how the wrong file reaches the approver. The amount
   is kept — a return or repeat trip usually costs the same, and it stays editable. */
const withoutEvidence = ({ evidence: _drop, ...rest }: Leg): Leg => rest;

/** 逆方向 — same mode, ends swapped, a new leg (amount kept, 証左 not). */
export const reversedLeg = (l: Leg): Leg => withoutEvidence({
  ...l, id: newId(), from: singleEnd(l) ? l.from : l.to, to: singleEnd(l) ? '' : l.from,
  ic_in: l.ic_out, ic_out: l.ic_in,
  pass: { ...l.pass, from: l.pass.to, to: l.pass.from },
});
export const clonedLeg = (l: Leg): Leg => withoutEvidence({ ...l, id: newId(), pass: { ...l.pass } });
/** 区間をクリア — empty the leg but keep its place (and id, so it stays open in the editor).
 *  A route needs at least one leg, so the last one cannot be deleted; this is its undo. */
export const clearedLeg = (l: Leg): Leg => ({ ...blankLeg(), id: l.id });

/** Problem keys for one leg — the same rules the server applies (customForms/transit.ts). */
export function legProblems(l: Leg, phase: Phase, s?: TransitSettings): string[] {
  const out: string[] = [];
  if (l.mode && !allowedModes(s).includes(l.mode)) out.push('mode');
  if (phase !== 'settlement') return out;
  if (!l.mode) out.push('mode_missing');
  if (!l.from.trim() || (!singleEnd(l) && !l.to.trim())) out.push('route');
  if (l.mode === 'car' && l.highway && (!l.ic_in?.trim() || !l.ic_out?.trim())) out.push('ic');
  if (!isFreeLeg(l) && l.fare === '') out.push('fare');
  if (l.pass.use === 'partial' && (!l.pass.from?.trim() || !l.pass.to?.trim())) out.push('pass');
  if (evidenceRequired(s) && legFare(l) > 0 && !l.evidence?.trim()) out.push('evidence');
  return out;
}

export const LEG_PROBLEM_TEXT: Record<string, { ja: string; en: string }> = {
  mode:         { ja: 'この交通手段は使用できません', en: 'This transport is not allowed' },
  mode_missing: { ja: '交通手段が未選択', en: 'Transport not chosen' },
  route:        { ja: '区間・内容が未入力', en: 'Route / details missing' },
  ic:           { ja: '利用開始IC・利用終了ICが未入力', en: 'Expressway ICs missing' },
  fare:         { ja: '金額が未入力', en: 'Amount missing' },
  pass:         { ja: '定期の区間が未入力', en: 'Pass section missing' },
  evidence:     { ja: '証左が未添付', en: 'Evidence missing' },
};

export const yen = (n: number) => `${n.toLocaleString('ja-JP')}円`;
