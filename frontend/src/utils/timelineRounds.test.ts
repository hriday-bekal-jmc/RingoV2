/**
 * Runnable check for round headers in the 承認タイムライン:
 *   npx tsx src/utils/timelineRounds.test.ts
 *
 * `step_order` carries the resubmit round in its hundreds digit (round 1 = 101+), so
 * the timeline groups steps by `floor(order / 100)` and labels each group
 * 初回申請 / 再提出 #n.
 *
 * The bug being pinned: the render loop skipped collapsed-out steps BEFORE updating
 * its round bookkeeping, so a boundary falling inside the hidden window advanced
 * nothing and emitted no header. The first visible step of a resubmission then
 * appeared with no 再提出 label — precisely the reported 「差し戻しを受けて再申請をした
 * 状態での承認タイムラインに分かりにくい。再申請できているか不安になる」.
 */
import { visibleRoundHeaders, roundOf, rewindTargetOrder } from './timelineRounds';

/* Local, so this file needs no node types and stays inside the app's own typecheck. */
const assert = {
  equal(a: unknown, b: unknown, msg = '') {
    if (a !== b) throw new Error(`${msg}\n  actual:   ${a}\n  expected: ${b}`);
  },
  deepEqual(a: unknown, b: unknown, msg = '') {
    const [x, y] = [JSON.stringify(a), JSON.stringify(b)];
    if (x !== y) throw new Error(`${msg}\n  actual:   ${x}\n  expected: ${y}`);
  },
};

/** The window ApplicationDetail draws when collapsed: focus ± 2. */
const windowAround = (focus: number, len: number, w = 2): Set<number> => {
  const s = new Set<number>();
  for (let i = Math.max(0, focus - w); i <= Math.min(len - 1, focus + w); i++) s.add(i);
  return s;
};

function main(): void {
  /* The round encoding itself. */
  assert.equal(roundOf(1), 0, 'first submission is round 0');
  assert.equal(roundOf(5), 0);
  assert.equal(roundOf(101), 1, 'the hundreds digit is the round');
  assert.equal(roundOf(203), 2);

  /* A single round needs no separators at all. */
  assert.deepEqual(visibleRoundHeaders([1, 2, 3, 4, 5], null), []);
  assert.deepEqual(visibleRoundHeaders([1], null), []);
  assert.deepEqual(visibleRoundHeaders([], null), []);

  /* Two rounds, nothing collapsed: one header at the first step of each. */
  const orders = [1, 2, 3, 4, 5, 101, 102, 103];
  assert.deepEqual(visibleRoundHeaders(orders, null), [
    { index: 0, round: 0 },   // 初回申請
    { index: 5, round: 1 },   // 再提出 #1
  ]);

  /* THE REGRESSION. Collapsed around the pending step at index 6, so 4..8 are drawn.
     Index 4 is round 0 but its own boundary is hidden, so it must still be labelled
     rather than appearing as an unexplained orphan above the resubmission. */
  assert.deepEqual(visibleRoundHeaders(orders, windowAround(6, orders.length)), [
    { index: 4, round: 0 },
    { index: 5, round: 1 },
  ]);

  /* Collapsed entirely INSIDE round 1 — the boundary is never drawn, yet the visible
     steps must still say which round they are. This returned [] before the fix, so a
     resubmission was indistinguishable from a first submission. */
  const headers = visibleRoundHeaders(orders, windowAround(7, orders.length));
  assert.equal(headers.length, 1, `expected one header, got ${JSON.stringify(headers)}`);
  assert.deepEqual(headers[0], { index: 5, round: 1 });

  /* Same, but not even the round's first step is visible. */
  assert.deepEqual(visibleRoundHeaders(orders, new Set([6, 7])), [{ index: 6, round: 1 }]);

  /* Three rounds: every drawn boundary gets its own header. */
  const three = [1, 2, 101, 102, 201, 202];
  assert.deepEqual(visibleRoundHeaders(three, null), [
    { index: 0, round: 0 },
    { index: 2, round: 1 },
    { index: 4, round: 2 },
  ]);

  /* Once per step, never twice: the first visible step of a round satisfies both
     rules and must not emit a duplicate header. */
  assert.deepEqual(visibleRoundHeaders(three, new Set([2, 3])), [{ index: 2, round: 1 }]);

  /* ── rewindTargetOrder ────────────────────────────────────────────────────
     Decides whether a round divider says 再提出N or 差し戻し（承認2へ）. Getting it
     wrong tells the applicant they resubmitted something they never touched. */
  const st = (o: number, status: string, to?: number | null) =>
    ({ step_order: o, status, returned_to_order: to });

  /* Round 0 is the original submission — never a rewind. */
  assert.equal(rewindTargetOrder([st(1, 'APPROVED')], 0), null);

  /* A rewind: round 0's RETURNED step names its target. */
  assert.equal(
    rewindTargetOrder([st(1, 'APPROVED'), st(2, 'APPROVED'), st(3, 'RETURNED', 2),
                       st(101, 'SKIPPED'), st(102, 'PENDING')], 1),
    2, '差し戻し先を名乗る');

  /* A resubmission: returned_to_order is NULL, which is also every pre-124 row. */
  assert.equal(
    rewindTargetOrder([st(1, 'APPROVED'), st(2, 'RETURNED', null), st(101, 'PENDING')], 1),
    null, '申請者への差し戻し＝再提出');
  assert.equal(
    rewindTargetOrder([{ step_order: 2, status: 'RETURNED' }, { step_order: 101, status: 'PENDING' }], 1),
    null, 'カラム未設定の既存行は再提出扱い');

  /* Only round N-1 is consulted — an older rewind must not relabel a later round. */
  assert.equal(
    rewindTargetOrder([st(3, 'RETURNED', 2), st(101, 'SKIPPED'), st(103, 'RETURNED', null),
                       st(201, 'PENDING')], 2),
    null, '古い差し戻しは後のラウンドに波及しない');

  console.log('timelineRounds: all checks passed');
}

main();
