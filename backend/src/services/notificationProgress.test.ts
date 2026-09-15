/**
 * Self-check: the 承認進捗 figures in emails and Google Chat messages.
 * Run: npx tsx src/services/notificationProgress.test.ts   (non-zero on failure)
 *
 * The count said 「ステップ 3 / 4」 for routes with three approvals, and described the
 * 稟議 phase in settlement notifications. Two causes, both pinned here:
 *   1. acknowledge-only steps (精算管理 / 確認必須) were in the denominator, so the
 *      figure counted work that never gates the application and could never reach
 *      n/n;
 *   2. the query was hardcoded to the RINGI phase.
 *
 * Shapes below are taken from real rows in the dev database.
 */
import assert from 'node:assert/strict';
import { summarizeRouteProgress, type StepRow } from './notificationService';

const step = (
  order: number, stage: string, action: string, status: string, label: string,
): StepRow => ({
  step_order: order, stage, action_type: action, status, label, approver_name: 'X',
});

function main(): void {
  /* OVT-2026-000003 as it stands in the DB: two approvals and one circulation,
     nothing acted on yet. The old code reported 0 / 3. */
  const withAck = [
    step(1, 'RINGI', 'APPROVE', 'PENDING', '承認3'),
    step(2, 'RINGI', 'APPROVE', 'WAITING', '承認6'),
    step(3, 'RINGI', 'CONFIRM', 'WAITING', '確認必須1'),
  ];
  let p = summarizeRouteProgress(withAck);
  assert.equal(p.route_progress, 'ステップ 0 / 2', 'the ack must not be in the denominator');
  assert.equal(p.route_dots, '◎○', 'and not in the dots either — they must match the count');
  assert.equal(p.route_ack_pending, '1', 'it is reported separately instead');
  assert.equal(p.current_step, '承認3');
  assert.equal(p.route_phase, '稟議');

  /* All approvals done, the ack still open: the phase IS complete, and saying
     「2 / 2」 with an ack outstanding is the truth — the ack does not block. */
  p = summarizeRouteProgress([
    step(1, 'RINGI', 'APPROVE', 'APPROVED', '承認3'),
    step(2, 'RINGI', 'APPROVE', 'APPROVED', '承認6'),
    step(3, 'RINGI', 'CONFIRM', 'WAITING',  '確認必須1'),
  ]);
  assert.equal(p.route_progress, 'ステップ 2 / 2');
  assert.equal(p.route_remaining, '0');
  assert.equal(p.route_step_number, '2', 'clamped — this used to render 3 of 2');

  /* A settlement notification must describe the SETTLEMENT phase, not the 稟議 one
     that finished earlier. */
  const twoPhase = [
    step(1, 'RINGI',      'APPROVE', 'APPROVED', '承認1'),
    step(2, 'RINGI',      'APPROVE', 'APPROVED', '承認2'),
    step(3, 'SETTLEMENT', 'APPROVE', 'APPROVED', '精算1'),
    step(4, 'SETTLEMENT', 'APPROVE', 'PENDING',  '精算2'),
    step(5, 'SETTLEMENT', 'APPROVE', 'WAITING',  '精算3'),
    step(6, 'SETTLEMENT', 'CONFIRM', 'WAITING',  '精算管理'),
  ];
  p = summarizeRouteProgress(twoPhase);
  assert.equal(p.route_progress, 'ステップ 1 / 3', 'the 精算 phase, and its acks excluded');
  assert.equal(p.route_phase, '精算');
  assert.equal(p.current_step, '精算2');
  assert.equal(p.route_dots, '●◎○');

  /* Resubmission after 差し戻し: only the latest round is described. step_order
     encodes the round in its hundreds digit. */
  p = summarizeRouteProgress([
    step(1,   'RINGI', 'APPROVE', 'RETURNED', '承認1'),
    step(101, 'RINGI', 'APPROVE', 'APPROVED', '承認1'),
    step(102, 'RINGI', 'APPROVE', 'PENDING',  '承認2'),
  ]);
  assert.equal(p.route_progress, 'ステップ 1 / 2', 'round 1 only');
  assert.equal(p.current_step, '承認2');

  /* A NULL stage is legacy data and means RINGI; it must not be a third phase. */
  p = summarizeRouteProgress([
    { ...step(1, 'RINGI', 'APPROVE', 'APPROVED', '承認1'), stage: null },
    { ...step(2, 'RINGI', 'APPROVE', 'PENDING',  '承認2'), stage: null },
  ]);
  assert.equal(p.route_progress, 'ステップ 1 / 2');

  /* Nothing to say rather than a wrong number. */
  assert.deepEqual(summarizeRouteProgress([]), {});

  console.log('notificationProgress: all checks passed');
}

main();
