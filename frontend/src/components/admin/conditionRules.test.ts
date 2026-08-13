/**
 * Runnable check for the condition describer:  npx tsx src/components/admin/conditionRules.test.ts
 *
 * The wording IS the feature here — an admin decides whether a rule is right by reading the
 * sentence, so a describer that quietly words two different rules the same way is worse than no
 * summary at all. Pure functions, no DOM, no runner needed.
 */
import {
  describeCondition, describeEffect, conditionTypeDef, conditionWarnings,
  type ConditionCtx, type ConditionLike, type Seg,
} from './conditionRules';

/* Local, so this file needs no node types and stays inside the app's own typecheck —
   the frontend tsconfig has `types: ["vite/client"]` only. */
const assert = {
  equal(actual: unknown, expected: unknown, msg = '') {
    if (actual !== expected) throw new Error(`${msg}\n  actual:   ${actual}\n  expected: ${expected}`);
  },
  deepEqual(actual: unknown, expected: unknown, msg = '') {
    const [a, b] = [JSON.stringify(actual), JSON.stringify(expected)];
    if (a !== b) throw new Error(`${msg}\n  actual:   ${a}\n  expected: ${b}`);
  },
  ok(v: unknown, msg = 'expected truthy') { if (!v) throw new Error(msg); },
};

const text = (segs: Seg[]) => segs.map((s) => s.t).join('');

const SLOTS: Record<string, { label: string; phase: string }> = {
  ringi_4:  { label: '承認4', phase: 'RINGI' },
  settle_4: { label: '精算4', phase: 'SETTLEMENT' },
};
const DEPTS: Record<string, string> = { hoken: '保健情報部', biyou: '美容決済部' };

const ctx: ConditionCtx = {
  deptName:   (id) => DEPTS[id] ?? id,
  slot:       (id) => SLOTS[id],
  phaseLabel: (p)  => (p === 'RINGI' ? '承認（稟議）' : p === 'SETTLEMENT' ? '精算' : p),
  amountFieldLabel: (c) => c.amount_field_name ?? '合計金額',
  roleName:   (code) => ({ CHIEF: '主任', MEMBER: '一般' } as Record<string, string>)[code] ?? code,
};

const rule = (o: Partial<ConditionLike>): ConditionLike => ({
  condition_type: 'AMOUNT_LT', condition_value: '10000', stop_at_slot_id: 'ringi_4', ...o,
});

// ── the rules from the actual form list ──────────────────────────────────────

// 「1万円未満なら5以降不要」— the threshold is comma-formatted, and the field it reads is named.
assert.equal(
  text(describeCondition(rule({}), ctx)),
  '金額（合計金額）が 10,000円 未満 のとき、承認（稟議） は 承認4 まで承認し、以降を省略',
);

// 「美容は5以降不要」
assert.equal(
  text(describeCondition(rule({ condition_type: 'DEPT_IN', condition_value: 'biyou' }), ctx)),
  '部署が 美容決済部 のいずれか のとき、承認（稟議） は 承認4 まで承認し、以降を省略',
);

// 「保健のSM未満」 — the scope reads as its own clause, not blurred into the role list. Wording
// them together is what made this rule get entered as a bare role list in the first place.
assert.equal(
  text(describeCondition(rule({
    condition_type: 'ROLE_IN', condition_value: 'CHIEF,MEMBER', dept_scope: 'hoken',
  }), ctx)),
  '保健情報部 の申請者で、役職が 主任・一般 のいずれか のとき、承認（稟議） は 承認4 まで承認し、以降を省略',
);

// The same criterion aimed at the settlement phase — the sentence must name the OTHER phase,
// since 承認4 and 精算4 are the pair an admin is checking against each other.
assert.equal(
  text(describeCondition(rule({ stop_at_slot_id: 'settle_4' }), ctx)),
  '金額（合計金額）が 10,000円 未満 のとき、精算 は 精算4 まで承認し、以降を省略',
);

// Whole-phase skip.
assert.equal(
  text(describeEffect({ condition_type: 'DEPT_IN', condition_value: 'biyou', skip_phase: 'SETTLEMENT' }, ctx)),
  '精算 を承認なしで通過',
);

// Values the admin picked are emphasised; the connective words are not.
assert.deepEqual(
  describeCondition(rule({ condition_type: 'DEPT_IN', condition_value: 'biyou' }), ctx)
    .filter((s) => s.b).map((s) => s.t),
  ['美容決済部', '承認（稟議）', '承認4'],
);

// ── ALWAYS: 出張伺いのGMどまり ────────────────────────────────────────────────
// No 「…のとき」 clause, because there is no condition to state.
assert.equal(
  text(describeCondition({ condition_type: 'ALWAYS', condition_value: '1', stop_at_slot_id: 'ringi_4' }, ctx)),
  '常に 承認（稟議） は 承認4 まで承認し、以降を省略',
);
// A scoped ALWAYS does read as a clause — it applies to some applicants, not all.
assert.equal(
  text(describeCondition({ condition_type: 'ALWAYS', condition_value: '1', stop_at_slot_id: 'settle_4', dept_scope: 'biyou' }, ctx)),
  '美容決済部 の申請者は、精算 は 精算4 まで承認し、以降を省略',
);
// It always applies, so it is never "unset" — but an unscoped one is worth stating plainly.
{
  const w = conditionWarnings(
    { condition_type: 'ALWAYS', condition_value: '1', stop_at_slot_id: 'ringi_4' },
    { slotInAnyPattern: () => true, hasAmountSource: false });
  assert.equal(w.length, 1, 'no 未設定 / no 金額項目 warning for an unconditional rule');
  assert.ok(w[0].includes('無条件'));
}

// ── forward compatibility ────────────────────────────────────────────────────
// A type this build has never heard of must stay readable and editable, never crash the page
// and never be silently rewritten into something else.
{
  const def = conditionTypeDef('SOMETHING_NEW');
  assert.equal(def.known, false);
  assert.equal(def.family, 'RAW', 'unknown types fall back to a raw text editor');
  assert.equal(
    text(describeCondition(rule({ condition_type: 'SOMETHING_NEW', condition_value: 'x' }), ctx)),
    'SOMETHING_NEW = x のとき、承認（稟議） は 承認4 まで承認し、以降を省略',
  );
  assert.ok(conditionWarnings(rule({ condition_type: 'SOMETHING_NEW', condition_value: 'x' }), {
    slotInAnyPattern: () => true, hasAmountSource: true,
  }).some((w) => w.includes('未対応')));
}

// ── rules that can never fire are called out, not left looking configured ────
{
  const warn = (c: Partial<ConditionLike>, o?: Partial<{ slotInAnyPattern: (id: string) => boolean; hasAmountSource: boolean }>) =>
    conditionWarnings(rule(c), { slotInAnyPattern: () => true, hasAmountSource: true, ...o });

  assert.equal(warn({}).length, 0, 'a sound rule warns about nothing');
  assert.ok(warn({ condition_type: 'ROLE_IN', condition_value: '' })[0].includes('未設定'));
  assert.ok(warn({}, { hasAmountSource: false })[0].includes('金額項目'));
  assert.ok(warn({ stop_at_slot_id: null })[0].includes('打ち切り先'));
  assert.ok(warn({}, { slotInAnyPattern: () => false })[0].includes('ルートに含まれていない'));
  // A scope on a DEPT rule is a second copy of the same fact — the server drops it, so say so.
  assert.ok(warn({ condition_type: 'DEPT_IN', condition_value: 'biyou', dept_scope: 'hoken' })
    .some((w) => w.includes('対象部署')));
}

console.log('conditionRules: all checks passed');
