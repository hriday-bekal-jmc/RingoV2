/**
 * Self-check for the step gate. Flow-critical: it decides whether an owed 確認
 * survives past the point where the money already moved.
 * Run: npx tsx src/services/stepGate.test.ts   (exits non-zero on failure)
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { canActOnStatus, stepActionable, ROUTE_ACTIVE_STATUSES, ACK_TAIL_STATUSES, proxyCoveringStep } from './stepGate';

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

// 6. 代理承認 — a 確認必須 slot confers no authority over the approvals before it.
//    `stage` is only RINGI | SETTLEMENT, so a 確認必須 step sits in stage RINGI with a HIGHER
//    step_order than every 承認 step; on "same stage, later step_order" alone its holder was
//    offered 代理承認 for the whole route ahead of them.
//    Keyed on slot_type, NOT action_type: 精算管理 carries action_type='CONFIRM' as well but is
//    on the settlement path and must keep its 代理承認.
assert.equal(proxyCoveringStep('ms'), "COALESCE(ms.slot_type, '') <> 'CONFIRM'");
assert.equal(proxyCoveringStep(''),   "COALESCE(slot_type, '') <> 'CONFIRM'", 'unaliased form for single-table queries');
assert.ok(!proxyCoveringStep('ms').includes('action_type'), 'must not key on action_type — that catches 精算管理');

// Every place that asks "may this actor proxy?" must apply it. Three call sites answer the same
// question — the badge count, the 代理承認 list, and the write-side check — and a badge that
// counts what the list will not show, or a list that offers what the server will refuse, is the
// exact drift this fix is about.
{
  // Path relative to the repo root: this file is run as `npx tsx src/services/stepGate.test.ts`.
  const src   = readFileSync('src/routes/approvalRoutes.ts', 'utf8');
  const lines = src.split('\n');
  // A proxy predicate is recognisable by the covering step it looks for: a WAITING step LATER in
  // the chain. `status = 'WAITING'` alone is not enough — the file also cancels downstream WAITING
  // steps and picks the next one, and neither is an authority question.
  const found = lines
    .map((line, i) => ({ line, i }))
    .filter(({ line, i }) =>
      line.includes("'WAITING'") && /step_order\s*>/.test(lines.slice(i, i + 4).join('\n')));

  assert.equal(found.length, 3, `expected 3 proxy predicates in approvalRoutes, found ${found.length}`);
  for (const { i } of found) {
    assert.ok(
      lines.slice(i, i + 6).join('\n').includes('proxyCoveringStep'),
      `proxy predicate at approvalRoutes.ts:${i + 1} does not exclude acknowledgement steps`,
    );
  }
}

console.log('stepGate: all assertions passed');
