/**
 * Self-check for the step gate. Flow-critical: it decides whether an owed 確認
 * survives past the point where the money already moved.
 * Run: npx tsx src/services/stepGate.test.ts   (exits non-zero on failure)
 */
import assert from 'node:assert/strict';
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

console.log('stepGate: all assertions passed');
