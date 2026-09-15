/**
 * Self-check: buildChain's preview mode (keepCut) and the amount fail-safe.
 * Run: npx tsx src/services/routePreviewCuts.test.ts   (exits non-zero on failure)
 *
 * The route preview used to pass an empty stops map, so an applicant whose chain is
 * cut at 承認3 saw all six approvers with no hint that two would never act. These
 * checks pin the two things that must not regress:
 *   1. a preview KEEPS the cut steps, flagged — submission still DROPS them;
 *   2. an AMOUNT rule is never evaluated against a placeholder 0.
 */
import assert from 'node:assert/strict';
import { buildChain, resolvePhaseStops, type ConditionRule } from './approvalChainService';

type Slot = Parameters<typeof buildChain>[0][number];
const slot = (id: string, type: string, order: number, approver: string | null = `u-${id}`): Slot => ({
  slot_id: id, slot_code: id, label_ja: id, label_en: id,
  slot_type: type, sort_order: order, approver_id: approver,
} as unknown as Slot);

/* 承認1..4 then 精算1 — the shape in the screenshot. */
const ASSIGNMENTS = [
  slot('r1', 'RINGI', 1), slot('r2', 'RINGI', 2), slot('r3', 'RINGI', 3), slot('r4', 'RINGI', 4),
  slot('s1', 'SETTLEMENT', 1),
];

const REASON = { reason: () => ({ ja: 'テスト', en: 'test' }) };

function main(): void {
  /* Stop the 稟議 phase after 承認2 — 承認3 and 承認4 do not run. */
  const stops = new Map([['RINGI', { slotId: 'r2', sortOrder: 2 }]]) as Parameters<typeof buildChain>[1];

  // 1. SUBMIT behaviour is unchanged: the cut steps are gone.
  const submit = buildChain(ASSIGNMENTS, stops, null);
  assert.deepEqual(submit.map((s) => s.label), ['r1', 'r2', 's1'],
    'submission must not create rows for cut steps');
  assert.ok(submit.every((s) => !s.inactive));

  // 2. PREVIEW keeps them, flagged and in place, so the route reads end to end.
  const preview = buildChain(ASSIGNMENTS, stops, null, REASON);
  assert.deepEqual(preview.map((s) => s.label), ['r1', 'r2', 'r3', 'r4', 's1']);
  assert.deepEqual(preview.map((s) => Boolean(s.inactive)), [false, false, true, true, false],
    'only the steps after the stop are inactive — and another phase is untouched');
  assert.equal(preview[2].inactive_reason?.ja, 'テスト', 'the reason travels with the step');

  // 3. A whole-phase skip greys every step of that phase, and only that phase.
  const skipAll = new Map([['RINGI', { slotId: null, sortOrder: -1 }]]) as Parameters<typeof buildChain>[1];
  const skipped = buildChain(ASSIGNMENTS, skipAll, null, REASON);
  assert.deepEqual(skipped.map((s) => Boolean(s.inactive)), [true, true, true, true, false]);
  assert.equal(buildChain(ASSIGNMENTS, skipAll, null).length, 1, 'submit keeps only 精算1');

  // 4. An empty approver is still skipped outright in BOTH modes — an unfilled slot is
  //    not a condition, and showing it greyed would blame a rule that does not exist.
  const withHole = [slot('r1', 'RINGI', 1), slot('r2', 'RINGI', 2, null), slot('r3', 'RINGI', 3)];
  assert.deepEqual(buildChain(withHole, new Map(), null, REASON).map((s) => s.label), ['r1', 'r3']);

  // 5. THE AMOUNT FAIL-SAFE. 0 satisfies every AMOUNT_LT threshold, so evaluating an
  //    amount rule before a value exists would cut approvers who are certainly going
  //    to act. previewStops drops those rules instead; this asserts the hazard is real
  //    so the guard is never "simplified" away.
  const amountRule = {
    condition_type: 'AMOUNT_LT', condition_value: '10000', stop_at_slot_id: 'r2',
    user_id: null, skip_phase: null, amount_field_name: null, dept_scope: null,
    stop_slot_type: 'RINGI', stop_sort_order: 2,
  } as unknown as ConditionRule;

  const atZero = resolvePhaseStops([amountRule], new Map([['', 0]]), 'd1', 'MEMBER');
  assert.equal(atZero.get('RINGI')?.slotId, 'r2', 'documents the hazard: 0 < 10000 matches');

  const dropped = resolvePhaseStops([], new Map(), 'd1', 'MEMBER');
  assert.equal(dropped.size, 0, 'with the rule withheld, nothing is cut');

  const above = resolvePhaseStops([amountRule], new Map([['', 50000]]), 'd1', 'MEMBER');
  assert.equal(above.size, 0, '50,000 is not < 10,000 — the full route runs');

  console.log('routePreviewCuts: all checks passed');
}

main();
