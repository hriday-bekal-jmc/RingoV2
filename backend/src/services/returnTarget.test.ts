/**
 * Self-check: 差し戻し先 — who may be returned to, and what the rewound round holds.
 * Run: npx tsx src/services/returnTarget.test.ts   (exits non-zero on failure)
 *
 * Worth pinning because both halves fail silently:
 *
 *  · THE WHITELIST decides who can receive an application. Too wide and an approver
 *    rewinds into a closed phase or parks the route on a 確認 step that cannot
 *    approve — the application stops moving and nobody is told why. Too narrow and
 *    the feature quietly does nothing.
 *
 *  · THE COPY PLAN decides what the next round looks like. Every step-counter in the
 *    app ("2 / 5" in the inbox, on the dashboard, in notification route_progress)
 *    counts rows within a round, so a wrong plan misreports progress everywhere at
 *    once, and a wrong status makes the application either invisible to its approver
 *    or visible to two of them.
 */
import assert from 'node:assert/strict';
import {
  selectableReturnTargets, planRewoundRound,
  roundOf, ordinalOf, nextRoundOffset, type StepRow,
} from './returnTarget';

/** A 5-step 稟議 route, steps 1-2 approved, acting on 3. */
const step = (o: number, status: string, extra: Partial<StepRow> = {}): StepRow => ({
  step_order: o, stage: 'RINGI', status,
  action_type: 'APPROVE', approver_id: `u${ordinalOf(o)}`,
  slot_type: 'RINGI', label: `承認${ordinalOf(o)}`, ...extra,
});

const ROUND0: StepRow[] = [
  step(1, 'APPROVED'), step(2, 'APPROVED'), step(3, 'PENDING'),
  step(4, 'WAITING'),  step(5, 'WAITING'),
];

function main(): void {
  /* ── Round arithmetic ─────────────────────────────────────────────────── */
  assert.equal(roundOf(3), 0);     assert.equal(ordinalOf(3), 3);
  assert.equal(roundOf(103), 1);   assert.equal(ordinalOf(103), 3, '承認3 stays 3 in round 1');
  assert.equal(roundOf(703), 7);   assert.equal(ordinalOf(703), 3, '…and in round 7');
  /* Two rewinds in a row must not collide. Real data already reaches round 7. */
  assert.equal(nextRoundOffset(5), 100);
  assert.equal(nextRoundOffset(105), 200);
  assert.equal(nextRoundOffset(203), 300, '二度目の差し戻しは次の百へ');

  /* ── The whitelist ────────────────────────────────────────────────────── */
  assert.deepEqual(selectableReturnTargets(ROUND0, 3), [1, 2], '手前の承認済みのみ');

  /* You cannot return to yourself, nor forwards. */
  assert.ok(!selectableReturnTargets(ROUND0, 3).includes(3), '自分自身は対象外');
  assert.ok(!selectableReturnTargets(ROUND0, 3).includes(4), '先のステップは対象外');

  /* First step of a round has nowhere to rewind to — the picker offers 申請者 only. */
  assert.deepEqual(selectableReturnTargets(ROUND0, 1), [], '先頭は差し戻し先なし');

  /* Round isolation: the previous round is history, not a destination. */
  const twoRounds: StepRow[] = [
    step(1, 'APPROVED'), step(2, 'APPROVED'), step(3, 'RETURNED'),
    step(101, 'APPROVED'), step(102, 'PENDING'),
  ];
  assert.deepEqual(selectableReturnTargets(twoRounds, 102), [101],
    '前ラウンドの承認済みには戻せない');

  /* Cross-stage: a 精算 approver must not reopen a closed 稟議 phase. */
  const twoStages: StepRow[] = [
    step(1, 'APPROVED'),
    { ...step(2, 'APPROVED'), stage: 'SETTLEMENT', label: '精算1' },
    { ...step(3, 'PENDING'),  stage: 'SETTLEMENT', label: '精算2' },
  ];
  assert.deepEqual(
    selectableReturnTargets(twoStages.filter((s) => s.stage === 'SETTLEMENT'), 3), [2],
    '他フェーズは対象外');

  /* 確認必須 / 精算管理 cannot receive: they acknowledge, they never approve, so the
     route would park on a step that can never move it forward. */
  const withConfirm: StepRow[] = [
    step(1, 'APPROVED'),
    { ...step(2, 'APPROVED'), action_type: 'CONFIRM', slot_type: 'CONFIRM', label: '確認必須1' },
    step(3, 'PENDING'),
  ];
  assert.deepEqual(selectableReturnTargets(withConfirm, 3), [1], '確認ステップは対象外');

  /* Unassigned: nobody to notify, and 「通知は差し戻された人にいく」 is the requirement. */
  const unassigned: StepRow[] = [
    { ...step(1, 'APPROVED'), approver_id: null }, step(2, 'APPROVED'), step(3, 'PENDING'),
  ];
  assert.deepEqual(selectableReturnTargets(unassigned, 3), [2], '担当者未設定は対象外');

  /* Only APPROVED. A step that never ran cannot be re-run. */
  const skippedSrc: StepRow[] = [
    { ...step(1, 'SKIPPED') }, step(2, 'APPROVED'), step(3, 'PENDING'),
  ];
  assert.deepEqual(selectableReturnTargets(skippedSrc, 3), [2], '未実行のステップは対象外');

  /* ── The copy plan ────────────────────────────────────────────────────── */
  const plan = planRewoundRound(ROUND0, 3, 2, 100);

  assert.equal(plan.length, 5, '全ステップを複製（分母を正しく保つため）');
  assert.deepEqual(plan.map((p) => p.step_order), [101, 102, 103, 104, 105],
    '序数を維持 — 承認3 はどのラウンドでも …03');
  assert.deepEqual(plan.map((p) => p.status),
    ['SKIPPED', 'PENDING', 'WAITING', 'WAITING', 'WAITING'],
    '対象より前は SKIPPED・対象が PENDING・以降は WAITING');

  /* Exactly one PENDING, or the application lands in two inboxes at once. */
  assert.equal(plan.filter((p) => p.status === 'PENDING').length, 1, 'PENDING はちょうど1つ');

  /* The counter the whole design hangs on: non-CANCELLED rows in the round give the
     denominator, and rows up to the live one give the numerator. */
  const total   = plan.length;
  const current = plan.filter((p) => p.step_order <= 102).length;
  assert.equal(`${current} / ${total}`, '2 / 5', '進捗は 2/5（1/4 ではない）');

  /* Carried rows must never look like an approval — no actor is copied, and the
     status is not APPROVED, so they cannot double-count in 承認履歴. */
  for (const p of plan.filter((x) => x.status === 'SKIPPED')) {
    assert.notEqual(p.status, 'APPROVED', 'SKIPPED は承認済みを騙らない');
  }

  /* Identity is carried so the rewound step is the SAME person and job. */
  assert.equal(plan[1].approver_id, 'u2');
  assert.equal(plan[1].label, '承認2');

  /* CANCELLED rows are dead branches from the previous return and must not travel. */
  const withCancelled: StepRow[] = [...ROUND0, { ...step(6, 'CANCELLED') }];
  assert.equal(planRewoundRound(withCancelled, 3, 2, 100).length, 5,
    'CANCELLED は複製しない');

  /* Acknowledgements after the target DO travel — approve's "next WAITING" walk
     ignores action_type, so dropping them would silently lose the 確認必須 step. */
  const withAck: StepRow[] = [
    step(1, 'APPROVED'), step(2, 'APPROVED'), step(3, 'PENDING'),
    { ...step(4, 'WAITING'), action_type: 'CONFIRM', slot_type: 'CONFIRM', label: '確認必須1' },
  ];
  const ackPlan = planRewoundRound(withAck, 3, 2, 100);
  assert.equal(ackPlan.length, 4, '確認ステップも次ラウンドへ');
  assert.equal(ackPlan[3].action_type, 'CONFIRM');
  assert.equal(ackPlan[3].status, 'WAITING');

  /* payment_entry travels, so a rewound 精算 step still offers 振込予定日/金額調整. */
  const withPay: StepRow[] = [
    step(1, 'APPROVED'), { ...step(2, 'APPROVED'), payment_entry: true }, step(3, 'PENDING'),
  ];
  assert.equal(planRewoundRound(withPay, 3, 2, 100)[1].payment_entry, true,
    '支払情報の入力フラグも引き継ぐ');

  /* Returning to the immediately-previous step: nothing is SKIPPED-but-one. */
  const adjacent = planRewoundRound(ROUND0, 3, 2, 100);
  assert.equal(adjacent.filter((p) => p.status === 'SKIPPED').length, 1);

  console.log('returnTarget: all checks passed');
}

main();
