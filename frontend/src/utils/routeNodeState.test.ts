/**
 * Runnable check for the route's "now" marker:
 *   npx tsx src/utils/routeNodeState.test.ts
 */
import { routeNodeState, type NodeStateStep } from './routeNodeState';

const assert = {
  equal(a: unknown, b: unknown, msg = '') {
    if (a !== b) throw new Error(`${msg}\n  actual:   ${a}\n  expected: ${b}`);
  },
};

const currentCount = (steps: NodeStateStep[], cur?: number) =>
  steps.filter((s) => routeNodeState(s, cur).isCurrent).length;

function main(): void {
  /* A returned-and-resubmitted route: round 0 ran to step 3 and was sent back, round 1 is
     now at its second step. THE REGRESSION: by step_order, order 101 < 202 made round 1's
     own steps look "done", and orders 1..3 looked pending-but-earlier. */
  const resubmitted: NodeStateStep[] = [
    { step_order: 1,   status: 'APPROVED' },
    { step_order: 2,   status: 'APPROVED' },
    { step_order: 3,   status: 'RETURNED' },
    { step_order: 101, status: 'APPROVED' },
    { step_order: 102, status: 'PENDING'  },
    { step_order: 103, status: 'WAITING'  },
  ];
  assert.equal(currentCount(resubmitted, 102), 1, 'exactly one node is "now"');
  assert.equal(routeNodeState(resubmitted[4], 102).isCurrent, true, '102 is the live step');
  assert.equal(routeNodeState(resubmitted[2], 102).isDone, false, 'RETURNED is not done');
  assert.equal(routeNodeState(resubmitted[0], 102).isDone, true, 'round-0 approvals stay done');
  /* The old order comparison would have called this one done — it is the live step. */
  assert.equal(routeNodeState(resubmitted[4], 102).isDone, false);

  /* THE TIEBREAKER. An acknowledgment stays open by design while a blocking approval is
     also pending — confirmed against the dev database, not hypothetical. Exactly one box
     may blink, or the approver cannot tell whose turn it is. */
  const withOpenAck: NodeStateStep[] = [
    { step_order: 2, status: 'PENDING' },   // blocking approval — the real "now"
    { step_order: 5, status: 'PENDING' },   // 確認必須, owed but not blocking
  ];
  assert.equal(currentCount(withOpenAck, 2), 1, 'an open ack must not also blink');
  assert.equal(routeNodeState(withOpenAck[1], 2).isCurrent, false);

  /* No currentStep (the detail page does not pass one): every PENDING step is marked,
     which is the honest answer when nobody told us which one leads. */
  assert.equal(currentCount(withOpenAck, undefined), 2);

  /* Route PREVIEWS carry no status at all — they have not run. Falls back to the order
     comparison, so nothing about preview rendering changes. */
  const preview: NodeStateStep[] = [{ step_order: 1 }, { step_order: 2 }, { step_order: 3 }];
  assert.equal(currentCount(preview, 2), 1);
  assert.equal(routeNodeState(preview[0], 2).isDone, true);
  assert.equal(routeNodeState(preview[2], 2).isDone, false);
  /* A preview with no currentStep either (NewApplication / Settlement) emphasises nothing. */
  assert.equal(currentCount(preview, undefined), 0, 'a bare preview must highlight nothing');
  assert.equal(preview.filter((s) => routeNodeState(s).isDone).length, 0);

  /* Statuses that are neither pending nor approved are neither current nor done. */
  for (const status of ['REJECTED', 'RETURNED', 'WAITING', 'SKIPPED', 'CANCELLED']) {
    const st = { step_order: 7, status };
    assert.equal(routeNodeState(st, 7).isCurrent, false, `${status} must not be current`);
    assert.equal(routeNodeState(st, 7).isDone, false, `${status} must not be done`);
  }

  console.log('routeNodeState: all checks passed');
}

main();
