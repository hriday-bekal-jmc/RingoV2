/**
 * Self-check for the step gate. Flow-critical: it decides whether an owed 確認
 * survives past the point where the money already moved.
 * Run: npx tsx src/services/stepGate.test.ts   (exits non-zero on failure)
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { canActOnStatus, stepActionable, ROUTE_ACTIVE_STATUSES, ACK_TAIL_STATUSES } from './stepGate';

// 1. Mid-route: everything is actionable.
for (const st of ROUTE_ACTIVE_STATUSES) {
  assert.equal(canActOnStatus(st, 'APPROVE'), true, `${st} must allow approve`);
  assert.equal(canActOnStatus(st, 'CONFIRM'), true, `${st} must allow confirm`);
}

// 2. After the route finalized: acknowledgments survive, real approvals do NOT.
//    This is the whole point — 精算管理 only starts working once the app is in
//    精算管理一覧 (SETTLEMENT_APPROVED), and accounting may already have closed it.
for (const st of ACK_TAIL_STATUSES) {
  assert.equal(canActOnStatus(st, 'CONFIRM'), true,  `${st} must still allow 確認`);
  assert.equal(canActOnStatus(st, 'APPROVE'), false, `${st} must NOT allow a new approval`);
}

// 3. Dead applications ask for no acknowledgment — nothing is actionable.
for (const st of ['REJECTED', 'CANCELLED', 'DRAFT', 'RETURNED', 'APPROVED']) {
  assert.equal(canActOnStatus(st, 'CONFIRM'), false, `${st} must not be confirmable`);
  assert.equal(canActOnStatus(st, 'APPROVE'), false, `${st} must not be approvable`);
}

// 4. Null/unknown action_type is treated as a real approval (fail closed).
assert.equal(canActOnStatus('COMPLETED', null), false);
assert.equal(canActOnStatus('PENDING_SETTLEMENT', null), true);

// 5. The SQL form mirrors the predicate and uses the alias it was given.
const sql = stepActionable('s');
assert.ok(sql.includes("s.action_type = 'CONFIRM'"), 'must gate on the step alias');
assert.ok(sql.includes("'SETTLEMENT_APPROVED'") && sql.includes("'COMPLETED'"), 'ack tail present');
assert.ok(sql.includes("'PENDING_APPROVAL'") && sql.includes("'PENDING_SETTLEMENT'"), 'active present');
assert.ok(!sql.includes("'REJECTED'") && !sql.includes("'CANCELLED'"), 'dead statuses excluded');
assert.ok(stepActionable('ps').includes('ps.action_type'), 'alias is honoured');

/* 6. 代理承認 is RETIRED — this is now a guard against it coming back.
 *
 * The old assertions pinned `proxyCoveringStep` and required exactly three call sites to
 * apply it, because a badge that counts what the list will not show is its own bug. The
 * feature is gone, so the useful assertion inverts: NO proxy predicate should exist.
 *
 * A proxy predicate is recognisable by the covering step it looked for — a WAITING step
 * LATER in the chain. `status = 'WAITING'` alone is not enough: the file also cancels
 * downstream WAITING steps and picks the next one, and neither is an authority question.
 *
 * Worth keeping rather than deleting: the thing that made this subtle the first time was a
 * FOURTH copy in dashboardRoutes.ts that no test covered and that silently drifted. So this
 * check now reads both files.
 */
{
  // Paths relative to the repo root: run as `npx tsx src/services/stepGate.test.ts`.
  for (const file of ['src/routes/approvalRoutes.ts', 'src/routes/dashboardRoutes.ts']) {
    const lines = readFileSync(file, 'utf8').split('\n');
    const found = lines
      .map((line, i) => ({ line, i }))
      .filter(({ line, i }) =>
        line.includes("'WAITING'") && /step_order\s*>/.test(lines.slice(i, i + 4).join('\n')));

    assert.equal(
      found.length, 0,
      `${file}: 代理承認 was removed, but a proxy predicate came back around line ${(found[0]?.i ?? -1) + 1}`,
    );
  }
}

console.log('stepGate: all assertions passed');
