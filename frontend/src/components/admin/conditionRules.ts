/**
 * 承認条件 — one registry describing every condition type, in one place.
 *
 * WHY THIS FILE EXISTS
 * The conditions editor used to decide three separate things with three separate ad-hoc
 * `condition_type.startsWith('AMOUNT') ? … : startsWith('DEPT') ? … : …` chains: which dropdown
 * label to show, which value editor to render, and how to word the "what this does" sentence.
 * Adding a condition type meant finding all three (and the one that got missed was invisible —
 * the rule saved fine and simply rendered as the wrong thing).
 *
 * A type is now ONE entry here. The editor, the effect sentence, and the read-only overview all
 * read the same entry, so a new type shows up correctly everywhere or nowhere.
 *
 * FORWARD COMPATIBILITY
 * `conditionTypeDef` never returns undefined: a type this build does not know about (a newer
 * backend, a half-deployed release) falls back to a raw text editor and says so. The rule stays
 * readable, stays editable, and — the part that matters — round-trips unchanged instead of being
 * silently rewritten into something else on the next save.
 *
 * TO ADD A CONDITION TYPE
 *   1. backend: extend the DB CHECK, the zod enum, and `matchesCondition`
 *   2. here: one `CONDITION_TYPES` entry
 *   3. nothing else
 */
import type { OptionTone } from '../forms/CustomSelect';

/** A sentence fragment. `b` = emphasised (the value the admin chose). */
export interface Seg { t: string; b?: boolean }

export const csv = (v?: string | null): string[] =>
  (v ?? '').split(',').map((s) => s.trim()).filter(Boolean);

/** Shape shared by the editor's draft rows and the rows the API returns. */
export interface ConditionLike {
  condition_type:     string;
  condition_value:    string;
  stop_at_slot_id?:   string | null;
  skip_phase?:        string | null;
  amount_field_name?: string | null;
  dept_scope?:        string | null;
  user_id?:           string | null;
  user_name?:         string | null;
  pattern_id?:        string | null;
  pattern_name?:      string | null;
}

/** Everything a description needs to turn ids into names. */
export interface ConditionCtx {
  deptName:  (id: string) => string;
  /* Roles are DB rows an admin can add (POST /admin/roles), so their labels are looked up the
     same way department names are. A hardcoded map here showed 「チーフ・メンバー」 for the roles
     the org chart calls 主任・一般, and could not name a role added after this build shipped. */
  roleName:  (code: string) => string;
  /** Label of the field an AMOUNT rule reads — the explicit override, else the phase's amount_field. */
  amountFieldLabel: (c: ConditionLike, phase: string) => string | null;
  slot:      (id: string) => { label: string; phase: string } | undefined;
  phaseLabel: (phase: string) => string;
}

/**
 * `family` picks the value editor, because condition_value holds three incompatible things:
 * a number, department ids, role codes. RAW is the fallback for an unknown type.
 */
// NONE = the type needs no value at all (ALWAYS), so no editor is rendered for it.
export type ConditionFamily = 'AMOUNT' | 'DEPT' | 'ROLE' | 'NONE' | 'RAW';

export interface ConditionTypeDef {
  label:  string;
  family: ConditionFamily;
  group:  string;
  tone:   OptionTone;
  /** Known to this build? False = fallback entry, editable but not understood. */
  known:  boolean;
  /** Can this value ever match? An empty list / non-numeric threshold never fires. */
  isConfigured: (value: string) => boolean;
  /** The criterion clause alone — 「金額が 10,000円 未満」. Scope and effect are added around it. */
  describe: (c: ConditionLike, ctx: ConditionCtx, phase: string) => Seg[];
}

const money = (v: string): string => {
  const n = Number(v);
  return Number.isFinite(n) ? `${n.toLocaleString('ja-JP')}円` : v;
};

const listSeg = (names: string[]): Seg => ({ t: names.join('・'), b: true });

/** 「金額（旅費合計）」 — naming the field matters, a form can hold several numbers. */
const amountSubject = (c: ConditionLike, ctx: ConditionCtx, phase: string): string => {
  const f = ctx.amountFieldLabel(c, phase);
  return f ? `金額（${f}）` : '金額';
};

export const CONDITION_TYPES: Record<string, ConditionTypeDef> = {
  /* An unconditional cut-off — the form's route is simply shorter (出張伺いのGMどまり).
     Before this existed the only way to say 「常に」 was a criterion that happens to always
     hold, e.g. AMOUNT_GTE 0, which then sat in this screen reading as a money rule. */
  ALWAYS: {
    label: '常に適用（無条件）', family: 'NONE', group: '無条件', tone: 'warm', known: true,
    isConfigured: () => true,
    describe: () => [{ t: '常に' }],
  },
  AMOUNT_LT: {
    label: '金額 <', family: 'AMOUNT', group: '金額', tone: 'mustard', known: true,
    isConfigured: (v) => Number.isFinite(Number(v)) && v.trim() !== '',
    describe: (c, ctx, phase) => [
      { t: `${amountSubject(c, ctx, phase)}が ` },
      { t: money(c.condition_value), b: true },
      { t: ' 未満' },
    ],
  },
  AMOUNT_GTE: {
    label: '金額 ≥', family: 'AMOUNT', group: '金額', tone: 'mustard', known: true,
    isConfigured: (v) => Number.isFinite(Number(v)) && v.trim() !== '',
    describe: (c, ctx, phase) => [
      { t: `${amountSubject(c, ctx, phase)}が ` },
      { t: money(c.condition_value), b: true },
      { t: ' 以上' },
    ],
  },
  DEPT_IN: {
    label: '部署が含まれる', family: 'DEPT', group: '部署', tone: 'indigo', known: true,
    isConfigured: (v) => csv(v).length > 0,
    describe: (c, ctx) => [
      { t: '部署が ' }, listSeg(csv(c.condition_value).map(ctx.deptName)), { t: ' のいずれか' },
    ],
  },
  DEPT_NOT_IN: {
    label: '部署が含まれない', family: 'DEPT', group: '部署', tone: 'indigo', known: true,
    isConfigured: (v) => csv(v).length > 0,
    describe: (c, ctx) => [
      { t: '部署が ' }, listSeg(csv(c.condition_value).map(ctx.deptName)), { t: ' 以外' },
    ],
  },
  ROLE_IN: {
    label: '役職が含まれる', family: 'ROLE', group: '役職', tone: 'emerald', known: true,
    isConfigured: (v) => csv(v).length > 0,
    describe: (c, ctx) => [
      { t: '役職が ' }, listSeg(csv(c.condition_value).map(ctx.roleName)), { t: ' のいずれか' },
    ],
  },
  ROLE_NOT_IN: {
    label: '役職が含まれない', family: 'ROLE', group: '役職', tone: 'emerald', known: true,
    isConfigured: (v) => csv(v).length > 0,
    describe: (c, ctx) => [
      { t: '役職が ' }, listSeg(csv(c.condition_value).map(ctx.roleName)), { t: ' 以外' },
    ],
  },
};


/** Never undefined — an unknown type stays visible and editable rather than breaking the page. */
export function conditionTypeDef(type: string): ConditionTypeDef {
  return CONDITION_TYPES[type] ?? {
    label: type, family: 'RAW', group: 'その他', tone: 'warm', known: false,
    isConfigured: (v) => v.trim() !== '',
    describe: (c) => [{ t: `${type} = ` }, { t: c.condition_value, b: true }],
  };
}

/** Which phase a rule targets — the cut-off only truncates its own phase. */
export function targetPhase(c: ConditionLike, ctx: ConditionCtx): string {
  return c.skip_phase ?? (c.stop_at_slot_id ? ctx.slot(c.stop_at_slot_id)?.phase : null) ?? 'RINGI';
}

/** 「精算 を承認なしで通過」 / 「承認（稟議）は 承認4 まで承認し、以降を省略」 */
export function describeEffect(c: ConditionLike, ctx: ConditionCtx): Seg[] {
  if (c.skip_phase) {
    return [{ t: ctx.phaseLabel(c.skip_phase), b: true }, { t: ' を承認なしで通過' }];
  }
  const s = c.stop_at_slot_id ? ctx.slot(c.stop_at_slot_id) : undefined;
  if (!s) return [{ t: '打ち切り先が未設定' }];
  return [
    { t: ctx.phaseLabel(s.phase), b: true }, { t: ' は ' },
    { t: s.label, b: true }, { t: ' まで承認し、以降を省略' },
  ];
}

/**
 * The whole rule as one sentence: scope, criterion, effect.
 *
 * `dept_scope` is rendered FIRST and as a separate clause because it is an AND, not part of the
 * criterion — 「保健情報部 の申請者で、役職が … のとき」 reads as the two facts it actually is.
 * Written as one blurred phrase it looks like a single role rule, which is precisely the
 * misreading that made 「保健のSM未満」 get entered as a bare role list.
 */
export function describeCondition(c: ConditionLike, ctx: ConditionCtx): Seg[] {
  const def   = conditionTypeDef(c.condition_type);
  const phase = targetPhase(c, ctx);
  const scope = csv(c.dept_scope);
  const scopeSegs: Seg[] = scope.length > 0
    ? [listSeg(scope.map(ctx.deptName)), { t: ' の申請者で、' }]
    : [];
  /* An unconditional rule has no 「…のとき」 clause to read — 「常に のとき、」 is not Japanese.
     A SCOPED ALWAYS still does: 「美容決済部 の申請者は、…」. */
  if (def.family === 'NONE') {
    return scope.length > 0
      ? [listSeg(scope.map(ctx.deptName)), { t: ' の申請者は、' }, ...describeEffect(c, ctx)]
      : [{ t: '常に ' }, ...describeEffect(c, ctx)];
  }
  return [
    ...scopeSegs,
    ...def.describe(c, ctx, phase),
    { t: ' のとき、' },
    ...describeEffect(c, ctx),
  ];
}

/** Reasons a saved rule can never fire. Empty = the rule is sound. */
export function conditionWarnings(
  c: ConditionLike,
  opts: { slotInAnyPattern: (id: string) => boolean; hasAmountSource: boolean },
): string[] {
  const def  = conditionTypeDef(c.condition_type);
  const out: string[] = [];
  if (!def.known)                              out.push('このバージョンの管理画面では未対応の条件タイプです。');
  if (!def.isConfigured(c.condition_value))    out.push('条件の値が未設定のため、この条件は一致しません。');
  if (def.family === 'NONE' && csv(c.dept_scope).length === 0)
    out.push('この条件はすべての申請者に適用されます（無条件）。');
  if (def.family === 'AMOUNT' && !opts.hasAmountSource)
    out.push('比較する金額項目がありません。フォームビルダーで金額項目を指定してください。');
  if (!c.skip_phase && !c.stop_at_slot_id)     out.push('打ち切り先が指定されていません。');
  if (c.stop_at_slot_id && !opts.slotInAnyPattern(c.stop_at_slot_id))
    out.push('打ち切り先スロットが現在のルートに含まれていないため、作動しません。');
  if (csv(c.dept_scope).length > 0 && def.family === 'DEPT')
    out.push('部署条件に対象部署を重ねても意味がありません（保存時に無視されます）。');
  return out;
}
