/**
 * Per-phase condition cut-offs.
 *
 *   npx tsx src/services/approvalChainService.conditions.test.ts
 *
 * Two behaviours that were broken and must stay fixed:
 *   1. A cut-off truncates ONLY its own phase. A stage build spans several phases
 *      (SETTLEMENT + SETTLE_MGR + CONFIRM), and the old `break` deleted the
 *      acknowledgment steps that sort after the settlement stop slot.
 *   2. Several rules can be in force at once — 稟議 capped at 承認5 AND 精算 capped at
 *      精算5 — where the old code returned only the first matching rule.
 */
import assert from 'node:assert/strict';
import {
  buildChain, resolvePhaseStops,
  type ConditionRule, type PhaseStops, type SlotType,
} from './approvalChainService';

// ── fixtures ──────────────────────────────────────────────────────────────────
// A realistic pattern: 6 ringi + 6 settlement + 精算管理 + 3 確認必須, all assigned.
type Assignment = Parameters<typeof buildChain>[0][number];

const slot = (code: string, type: SlotType, order: number): Assignment => ({
  id: code, slot_id: code, slot_code: code, label_ja: code,
  slot_type: type, sort_order: order, approver_id: 'user-' + code,
});

const ASSIGNMENTS: Assignment[] = [
  ...[1, 2, 3, 4, 5, 6].map((n) => slot(`ringi_${n}`, 'RINGI', n)),
  ...[1, 2, 3, 4, 5, 6].map((n) => slot(`settle_${n}`, 'SETTLEMENT', 10 + n)),
  slot('settle_mgr', 'SETTLE_MGR', 20),
  ...[1, 2, 3].map((n) => slot(`confirm_${n}`, 'CONFIRM', 30 + n)),
];

const stops = (...entries: Array<[SlotType, string, number]>): PhaseStops =>
  new Map(entries.map(([t, slotId, sortOrder]) => [t, { slotId, sortOrder }]));

const codes = (filter: SlotType[] | null, s: PhaseStops): string[] =>
  buildChain(ASSIGNMENTS, s, filter).map((x) => x.label);

// ── 1. no conditions = nothing truncated ──────────────────────────────────────
assert.deepEqual(
  codes(['RINGI'], new Map()),
  ['ringi_1', 'ringi_2', 'ringi_3', 'ringi_4', 'ringi_5', 'ringi_6'],
);

// ── 2. 「5以降不要」 on 稟議 — the actual requirement ──────────────────────────
assert.deepEqual(
  codes(['RINGI'], stops(['RINGI', 'ringi_5', 5])),
  ['ringi_1', 'ringi_2', 'ringi_3', 'ringi_4', 'ringi_5'],
  'stop slot itself is included, later slots of that phase are dropped',
);

// ── 3. THE REGRESSION: a settlement cut-off must not eat 精算管理 / 確認必須 ───
// stageFilterFor('SETTLEMENT') returns all three phases in ONE build, and the old
// `break` ended the whole loop.
{
  const got = codes(['SETTLEMENT', 'SETTLE_MGR', 'CONFIRM'], stops(['SETTLEMENT', 'settle_5', 15]));
  assert.deepEqual(got, [
    'settle_1', 'settle_2', 'settle_3', 'settle_4', 'settle_5',
    'settle_mgr', 'confirm_1', 'confirm_2', 'confirm_3',
  ], 'acknowledgment phases survive a settlement cut-off');
  assert.ok(got.includes('settle_mgr'), '精算管理 must never be removed by a 精算 rule');
  assert.equal(got.filter((c) => c.startsWith('confirm_')).length, 3, '確認必須 all survive');
}

// Same hazard on a pattern-1 ringi build, which is ['RINGI','CONFIRM'].
assert.deepEqual(
  codes(['RINGI', 'CONFIRM'], stops(['RINGI', 'ringi_3', 3])),
  ['ringi_1', 'ringi_2', 'ringi_3', 'confirm_1', 'confirm_2', 'confirm_3'],
);

// ── 4. TWO phases capped at once — impossible before ──────────────────────────
assert.deepEqual(
  codes(null, stops(['RINGI', 'ringi_5', 5], ['SETTLEMENT', 'settle_5', 15])),
  ['ringi_1', 'ringi_2', 'ringi_3', 'ringi_4', 'ringi_5',
   'settle_1', 'settle_2', 'settle_3', 'settle_4', 'settle_5',
   'settle_mgr', 'confirm_1', 'confirm_2', 'confirm_3'],
);

// ── 5. an ack phase can be capped by a rule that targets it directly ──────────
assert.deepEqual(
  codes(['CONFIRM'], stops(['CONFIRM', 'confirm_1', 31])),
  ['confirm_1'],
);

// ── 6. step_order stays contiguous after truncation ───────────────────────────
{
  const built = buildChain(ASSIGNMENTS, stops(['RINGI', 'ringi_2', 2]), ['RINGI', 'CONFIRM']);
  assert.deepEqual(built.map((s) => s.step_order), [1, 2, 3, 4, 5], 'no gaps in step_order');
  assert.deepEqual(
    built.map((s) => s.action_type),
    ['APPROVE', 'APPROVE', 'CONFIRM', 'CONFIRM', 'CONFIRM'],
    'acknowledge-only phases keep action_type CONFIRM',
  );
}

// ── 7. an empty approver slot is still skipped ────────────────────────────────
{
  const withHole = ASSIGNMENTS.map((a) =>
    a.slot_code === 'ringi_2' ? { ...a, approver_id: null } : a);
  assert.deepEqual(
    buildChain(withHole, stops(['RINGI', 'ringi_3', 3]), ['RINGI']).map((s) => s.label),
    ['ringi_1', 'ringi_3'],
  );
}

// ══ conflict resolution ═══════════════════════════════════════════════════════
const rule = (o: Partial<ConditionRule>): ConditionRule => ({
  condition_type: 'AMOUNT_LT', condition_value: '10000', user_id: null,
  stop_at_slot_id: null, stop_slot_type: null, stop_sort_order: null,
  skip_phase: null, amount_field_name: null, ...o,
});

// One rule per phase, both matching → both recorded.
{
  const s = resolvePhaseStops([
    rule({ stop_at_slot_id: 'ringi_5', stop_slot_type: 'RINGI', stop_sort_order: 5 }),
    rule({ stop_at_slot_id: 'settle_5', stop_slot_type: 'SETTLEMENT', stop_sort_order: 15 }),
  ], 5000, null, null);
  assert.equal(s.size, 2);
  assert.equal(s.get('RINGI')?.slotId, 'ringi_5');
  assert.equal(s.get('SETTLEMENT')?.slotId, 'settle_5');
}

// Non-matching rules are ignored (amount 50000 is not < 10000).
assert.equal(
  resolvePhaseStops(
    [rule({ stop_at_slot_id: 'ringi_5', stop_slot_type: 'RINGI', stop_sort_order: 5 })],
    50000, null, null,
  ).size, 0);

// Two matching rules on the SAME phase → the LONGER chain wins (more oversight).
for (const order of [0, 1]) {
  const rules = [
    rule({ stop_at_slot_id: 'ringi_2', stop_slot_type: 'RINGI', stop_sort_order: 2 }),
    rule({ stop_at_slot_id: 'ringi_5', stop_slot_type: 'RINGI', stop_sort_order: 5 }),
  ];
  if (order) rules.reverse();     // result must not depend on row order
  assert.equal(
    resolvePhaseStops(rules, 5000, null, null).get('RINGI')?.slotId, 'ringi_5',
    'a tie must resolve toward MORE approvers, whatever order the rows arrive in',
  );
}

// A user-specific rule beats a global one for its phase — even a shorter one.
for (const order of [0, 1]) {
  const rules = [
    rule({ stop_at_slot_id: 'ringi_5', stop_slot_type: 'RINGI', stop_sort_order: 5 }),
    rule({ stop_at_slot_id: 'ringi_2', stop_slot_type: 'RINGI', stop_sort_order: 2, user_id: 'u1' }),
  ];
  if (order) rules.reverse();
  assert.equal(
    resolvePhaseStops(rules, 5000, null, null).get('RINGI')?.slotId, 'ringi_2',
    'per-applicant override wins regardless of row order',
  );
}

// Dept / role rules feed the same machinery.
assert.equal(
  resolvePhaseStops([rule({
    condition_type: 'DEPT_IN', condition_value: 'd1,d2',
    stop_at_slot_id: 'ringi_4', stop_slot_type: 'RINGI', stop_sort_order: 4,
  })], 0, 'd2', null).get('RINGI')?.slotId, 'ringi_4');

assert.equal(
  resolvePhaseStops([rule({
    condition_type: 'ROLE_IN', condition_value: 'MEMBER',
    stop_at_slot_id: 'ringi_4', stop_slot_type: 'RINGI', stop_sort_order: 4,
  })], 0, null, 'MANAGER').size, 0, 'role mismatch does not cut the chain');

// ══ fail closed on a missing dept / role ══════════════════════════════════════
// A condition SHORTENS the chain, so an unknown value must match NOTHING. The NOT_IN pair
// used to read `!departmentId || …`, so an applicant with no department or no role set skipped
// approvers because their record was incomplete.
{
  const cut = { stop_at_slot_id: 'ringi_4', stop_slot_type: 'RINGI' as SlotType, stop_sort_order: 4 };
  const cases: Array<[ConditionRule['condition_type'], string, string | null, string | null]> = [
    ['DEPT_NOT_IN', 'd1', null, 'MEMBER'],     // no department
    ['ROLE_NOT_IN', 'MEMBER', 'd1', null],     // no role
    ['DEPT_IN',     'd1', null, 'MEMBER'],
    ['ROLE_IN',     'MEMBER', 'd1', null],
  ];
  for (const [type, value, dept, role] of cases) {
    assert.equal(
      resolvePhaseStops([rule({ condition_type: type, condition_value: value, ...cut })], 0, dept, role).size,
      0, `${type} must not match when the applicant's value is missing`,
    );
  }
  // Still matches normally when the value IS known and genuinely not in the list.
  assert.equal(
    resolvePhaseStops([rule({ condition_type: 'DEPT_NOT_IN', condition_value: 'd1', ...cut })],
      0, 'd2', null).get('RINGI')?.slotId, 'ringi_4');
  assert.equal(
    resolvePhaseStops([rule({ condition_type: 'ROLE_NOT_IN', condition_value: 'MEMBER', ...cut })],
      0, null, 'MANAGER').get('RINGI')?.slotId, 'ringi_4');
  // An empty list is a half-configured rule, NOT "everyone is excluded". Left unguarded a
  // NOT_IN rule with nothing selected is vacuously true and shortens every applicant's route.
  for (const type of ['DEPT_IN', 'DEPT_NOT_IN'] as const) {
    assert.equal(
      resolvePhaseStops([rule({ condition_type: type, condition_value: '', ...cut })],
        0, 'd1', null).size, 0, `${type} with an empty list must match nobody`);
  }
  for (const type of ['ROLE_IN', 'ROLE_NOT_IN'] as const) {
    assert.equal(
      resolvePhaseStops([rule({ condition_type: type, condition_value: '  ,  ', ...cut })],
        0, null, 'MEMBER').size, 0, `${type} with a blank list must match nobody`);
  }
  // A non-numeric threshold fails closed in both directions.
  for (const type of ['AMOUNT_LT', 'AMOUNT_GTE'] as const) {
    assert.equal(
      resolvePhaseStops([rule({ condition_type: type, condition_value: 'MEMBER', ...cut })],
        5000, null, null).size, 0, `${type} with a non-numeric value must not match`);
  }
}

// ══ whole-phase skip ══════════════════════════════════════════════════════════
// A stops entry with slotId null = run NONE of that phase.
const skip = (...phases: SlotType[]): PhaseStops =>
  new Map(phases.map((p) => [p, { slotId: null, sortOrder: -1 }]));

// Skipping 精算 entirely must still leave 精算管理 and 確認必須 running.
assert.deepEqual(
  codes(['SETTLEMENT', 'SETTLE_MGR', 'CONFIRM'], skip('SETTLEMENT')),
  ['settle_mgr', 'confirm_1', 'confirm_2', 'confirm_3'],
  'a skipped phase contributes no steps, neighbours untouched',
);

// Not even the FIRST approver of the skipped phase runs — that was the whole gap.
assert.deepEqual(codes(['RINGI'], skip('RINGI')), []);

// Two phases skipped at once.
assert.deepEqual(
  codes(null, skip('RINGI', 'SETTLEMENT')),
  ['settle_mgr', 'confirm_1', 'confirm_2', 'confirm_3'],
);

{
  const s = resolvePhaseStops([rule({ skip_phase: 'SETTLEMENT' })], 5000, null, null);
  assert.equal(s.get('SETTLEMENT')?.slotId, null, 'a skip rule records a null slot');

  // Conflict: a real slot stop must BEAT a full skip, because resolving a conflict may never
  // remove MORE approvers than the strictest rule intends.
  for (const order of [0, 1]) {
    const rules = [
      rule({ skip_phase: 'RINGI' }),
      rule({ stop_at_slot_id: 'ringi_3', stop_slot_type: 'RINGI', stop_sort_order: 3 }),
    ];
    if (order) rules.reverse();
    assert.equal(
      resolvePhaseStops(rules, 5000, null, null).get('RINGI')?.slotId, 'ringi_3',
      'slot stop beats a full skip regardless of row order',
    );
  }
}

// ══ per-rule amount source ════════════════════════════════════════════════════
// Two AMOUNT rules on one form can compare against different fields.
{
  const amounts = new Map([['', 50000], ['page_count', 5]]);
  const s = resolvePhaseStops([
    rule({ condition_value: '10000', stop_at_slot_id: 'ringi_5', stop_slot_type: 'RINGI', stop_sort_order: 5 }),
    rule({ condition_value: '10', amount_field_name: 'page_count', skip_phase: 'SETTLEMENT' }),
  ], amounts, null, null);
  assert.equal(s.has('RINGI'), false, '50,000 is not < 10,000 — no ringi cut-off');
  assert.equal(s.get('SETTLEMENT')?.slotId, null, 'page_count 5 < 10 — settlement skipped');
}

// ══ dept_scope — ANDing a criterion with a department (migration 100) ═════════
// The requirement this exists for: 「保健のSM未満と美容は、5以降不要」.
// 保健情報部 = 'hoken', 美容決済部 = 'biyou', 総務部 = 'soumu'.
// SM = 副部長 SUB_MANAGER, so 「SM未満」 = the ranks below it.
{
  const BELOW_SM = 'SUB_MANAGER_TSUKI,LEADER,SUB_LEADER,CHIEF,MEMBER';
  const cut = { stop_at_slot_id: 'ringi_4', stop_slot_type: 'RINGI' as const, stop_sort_order: 5 };
  const rules = [
    // 保健のSM未満
    rule({ condition_type: 'ROLE_IN', condition_value: BELOW_SM, dept_scope: 'hoken', ...cut }),
    // 美容（役職不問）
    rule({ condition_type: 'DEPT_IN', condition_value: 'biyou', ...cut }),
  ];
  const cutsAt4 = (dept: string | null, role: string | null) =>
    resolvePhaseStops(rules, 0, dept, role).get('RINGI')?.slotId === 'ringi_4';

  assert.equal(cutsAt4('hoken', 'MEMBER'), true, '保健の一般 → 承認4で打ち切り');
  assert.equal(cutsAt4('hoken', 'GM'), false, '保健でもSM以上は全ルート');
  assert.equal(cutsAt4('biyou', 'PRESIDENT'), true, '美容は役職を問わず打ち切り');
  // The whole point of the column: the same rank elsewhere keeps its approvers.
  assert.equal(cutsAt4('soumu', 'MEMBER'), false, '総務の一般は短縮されない');
  // Fail closed, like every other branch in matchesCondition.
  assert.equal(cutsAt4(null, 'MEMBER'), false, '部署不明の申請者は短縮されない');

  // NULL / empty scope = every department, so rules written before 100 are untouched.
  for (const scope of [null, '', '  ,  ']) {
    assert.equal(
      resolvePhaseStops(
        [rule({ condition_type: 'ROLE_IN', condition_value: 'MEMBER', dept_scope: scope, ...cut })],
        0, 'soumu', 'MEMBER',
      ).size, 1, `dept_scope=${JSON.stringify(scope)} means unscoped`);
  }
}

// ══ ALWAYS — an unconditional cut-off (出張伺いのGMどまり) ══════════════════════
{
  const cut = (slot: string, phase: 'RINGI' | 'SETTLEMENT', order: number) =>
    ({ stop_at_slot_id: slot, stop_slot_type: phase, stop_sort_order: order });

  // Fires for every applicant, whatever the amount, department or role — including an
  // applicant whose record is incomplete, which every OTHER type deliberately refuses.
  for (const [dept, role] of [['d1', 'MEMBER'], [null, null]] as Array<[string | null, string | null]>) {
    const s = resolvePhaseStops(
      [rule({ condition_type: 'ALWAYS', condition_value: '1', ...cut('ringi_2', 'RINGI', 2) })],
      0, dept, role);
    assert.equal(s.get('RINGI')?.slotId, 'ringi_2', `ALWAYS fires for dept=${dept} role=${role}`);
  }

  // Both phases, which is how 「GMどまり」 is expressed: GM holds 承認2 and 精算3.
  const s = resolvePhaseStops([
    rule({ condition_type: 'ALWAYS', condition_value: '1', ...cut('ringi_2', 'RINGI', 2) }),
    rule({ condition_type: 'ALWAYS', condition_value: '1', ...cut('settle_3', 'SETTLEMENT', 10) }),
  ], 0, null, null);
  assert.equal(s.get('RINGI')?.slotId, 'ringi_2');
  assert.equal(s.get('SETTLEMENT')?.slotId, 'settle_3');
  assert.equal(s.has('SETTLE_MGR'), false, '精算管理 is untouched by a 精算 cut-off');

  // A SCOPED ALWAYS is still gated by its department — the scope check runs first.
  const scoped = [rule({
    condition_type: 'ALWAYS', condition_value: '1', dept_scope: 'd1', ...cut('ringi_2', 'RINGI', 2),
  })];
  assert.equal(resolvePhaseStops(scoped, 0, 'd1', null).size, 1, 'in scope');
  assert.equal(resolvePhaseStops(scoped, 0, 'd2', null).size, 0, 'out of scope');
  assert.equal(resolvePhaseStops(scoped, 0, null, null).size, 0, 'unknown dept fails closed');
}

// ══ slot_type reaches the step, so 代理承認 works for slots added LATER ═══════════
// The proxy rule keys on approval_steps.slot_type (stepGate → proxyCoveringStep). That column is
// filled from ResolvedStep.stage, which buildChain copies from slot.slot_type — so a 確認必須4
// an admin creates tomorrow is excluded from 代理承認 with no code change. If buildChain ever
// stops propagating it, new 確認必須 holders silently regain proxy over the whole route.
{
  const built = buildChain(ASSIGNMENTS, new Map(), null);
  const byLabel = new Map(built.map((s) => [s.label, s]));

  for (const [label, slotType] of [
    ['ringi_1',     'RINGI'],
    ['settle_1',    'SETTLEMENT'],
    ['settle_mgr',  'SETTLE_MGR'],
    ['confirm_1',   'CONFIRM'],
  ] as const) {
    assert.equal(byLabel.get(label)?.stage, slotType,
      `${label} must carry slot_type ${slotType} through to the inserted step`);
  }

  // The two ack phases must stay DISTINGUISHABLE: both are action_type='CONFIRM', and keying the
  // proxy rule on action_type wrongly stripped 精算管理 — which is on the settlement path.
  assert.equal(byLabel.get('settle_mgr')?.action_type, 'CONFIRM');
  assert.equal(byLabel.get('confirm_1')?.action_type, 'CONFIRM');
  assert.notEqual(byLabel.get('settle_mgr')?.stage, byLabel.get('confirm_1')?.stage,
    '精算管理 and 確認必須 must not collapse into one slot_type');
}

console.log('approvalChainService conditions: all checks passed');
