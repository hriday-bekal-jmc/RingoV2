import assert from 'node:assert/strict';
import {
  applicationSearchFilter, auditActorFilter, auditEntityFilter,
  isFullId, looksLikeId, type Filter,
} from './adminSearch';

const UUID = 'cd8ccad5-230b-4728-9a0c-0305e82c3301';
const ACTOR_EXPR = 'COALESCE(l.actor_id, NULL)';

/**
 * Every filter must reference exactly the slots it supplies params for. Off-by-one here
 * silently shifts every LATER filter's parameter (dept/status/date), which is the worst
 * class of bug in a hand-built WHERE: no error, just wrong rows.
 */
function assertSlotsAligned(f: Filter | null, startIdx: number, label: string): void {
  assert.ok(f, `${label}: expected a filter`);
  for (let i = 0; i < f.params.length; i++) {
    assert.ok(f.sql.includes(`$${startIdx + i}`), `${label}: sql never uses $${startIdx + i}`);
  }
  const beyond = startIdx + f.params.length;
  assert.ok(!f.sql.includes(`$${beyond}`), `${label}: sql uses $${beyond} but supplies no param`);
}

// ── Shape detection ───────────────────────────────────────────────────────────
assert.equal(looksLikeId(UUID), true);
assert.equal(looksLikeId(`  ${UUID}  `), true, 'pasted ids carry whitespace');
assert.equal(looksLikeId(UUID.toUpperCase()), true);
// The regression that returned 0 件: an admin pastes only the first chunk.
assert.equal(looksLikeId('cd8ccad5-230b-4728'), true);
assert.equal(looksLikeId('cd8ccad5-230b'), true);
assert.equal(looksLikeId('cd8ccad5-'), true);

assert.equal(looksLikeId('20260806'), false, 'plain number is 8 hex digits — needs the dash');
assert.equal(looksLikeId('cd8ccad5'), false, 'no dash yet: still a text search');
assert.equal(looksLikeId('BT-2026-000021'), false, '申請番号 is not hex');
assert.equal(looksLikeId('田中'), false);
assert.equal(looksLikeId(`${UUID}0`), false, 'longer than a uuid');
assert.equal(looksLikeId('h-bekal@jmc-ltd.co.jp'), false);

// Only a COMPLETE uuid may reach a ::uuid cast — a partial one aborts the query as a 500.
assert.equal(isFullId(UUID), true);
assert.equal(isFullId(` ${UUID} `), true);
assert.equal(isFullId('cd8ccad5-230b-4728'), false);
assert.equal(isFullId(UUID.slice(0, -1)), false);
assert.equal(isFullId('BT-2026-000021'), false);

// ── 申請一覧 search box ────────────────────────────────────────────────────────
assert.equal(applicationSearchFilter('', 1), null);
assert.equal(applicationSearchFilter('   ', 1), null);

// Text term: one slot, and email folded in so an address needs no special field.
const txt = applicationSearchFilter('田中', 3);
assert.ok(txt);
assert.equal(txt.idLookup, false);
assert.deepEqual(txt.params, ['%田中%']);
assert.ok(txt.sql.includes('u.email ILIKE $3'));
assertSlotsAligned(txt, 3, 'app text');

// 申請番号 stays a text search.
const num = applicationSearchFilter('BT-2026-000021', 1);
assert.ok(num);
assert.equal(num.idLookup, false);
assert.ok(num.sql.includes('a.application_number ILIKE $1'));

// Id term: prefix LIKE on all four ids AND the text predicates — deciding "this is an id"
// must never be able to HIDE a row.
for (const term of [UUID, 'cd8ccad5-230b-4728', 'cd8ccad5-230b']) {
  const f = applicationSearchFilter(term, 3);
  assert.ok(f);
  assert.equal(f.idLookup, true, `${term} should be an id lookup`);
  assert.deepEqual(f.params, [`%${term}%`, `${term}%`]);
  for (const col of ['a.id', 'a.applicant_id', 'a.template_id', 'a.template_version_id']) {
    assert.ok(f.sql.includes(`${col}::text LIKE $4`), `${term}: missing ${col}`);
  }
  assert.ok(f.sql.includes('a.application_number ILIKE $3'), `${term}: text predicates must survive`);
  assertSlotsAligned(f, 3, `app id ${term}`);
}

// ── 監査ログ 実行者 ───────────────────────────────────────────────────────────
assert.equal(auditActorFilter('', 1, ACTOR_EXPR), null);

const actorName = auditActorFilter('田中', 2, ACTOR_EXPR);
assert.ok(actorName);
assert.equal(actorName.idLookup, false);
assert.deepEqual(actorName.params, ['%田中%']);
assertSlotsAligned(actorName, 2, 'actor name');

const actorId = auditActorFilter(UUID, 2, ACTOR_EXPR);
assert.ok(actorId);
assert.equal(actorId.idLookup, true);
assert.ok(actorId.sql.includes('actor.full_name ILIKE $2'), 'name match must survive');
assert.ok(actorId.sql.includes(`${ACTOR_EXPR}::text LIKE $3`));
assertSlotsAligned(actorId, 2, 'actor id');

// ── 監査ログ 申請 ─────────────────────────────────────────────────────────────
assert.equal(auditEntityFilter('  ', 1), null);

const entFull = auditEntityFilter(UUID, 4);
assert.ok(entFull);
assert.ok(entFull.sql.includes('l.entity_id = $4::uuid'), 'full id keeps idx_audit_entity');
assert.deepEqual(entFull.params, [UUID], 'no wildcards on the indexed path');
assertSlotsAligned(entFull, 4, 'entity full');

const entPrefix = auditEntityFilter('cd8ccad5-230b', 4);
assert.ok(entPrefix);
assert.ok(!entPrefix.sql.includes('::uuid'), 'a prefix must NEVER reach a ::uuid cast');
assert.ok(entPrefix.sql.includes('l.entity_id::text LIKE $4'));
assert.deepEqual(entPrefix.params, ['cd8ccad5-230b%']);

// 申請番号 typed into the 申請 box — the case that used to 500.
const entNum = auditEntityFilter('BT-2026-000021', 4);
assert.ok(entNum);
assert.ok(!entNum.sql.includes('::uuid'));
assert.ok(entNum.sql.includes('app.application_number ILIKE $4'));
assert.deepEqual(entNum.params, ['%BT-2026-000021%']);

// ── Combined: actor then entity, as the audit router chains them ──────────────
// This is what caught a real bug — building both filters with the same idx collides.
{
  let idx = 1;
  const chained: Filter[] = [];
  for (const build of [
    () => auditActorFilter(UUID, idx, ACTOR_EXPR),   // consumes 2 slots
    () => auditEntityFilter(UUID, idx),              // must therefore start at $3
  ]) {
    const f = build();
    assert.ok(f);
    assertSlotsAligned(f, idx, `chained @${idx}`);
    chained.push(f);
    idx += f.params.length;
  }
  assert.ok(chained[1].sql.includes('$3::uuid'), 'entity filter must start after the actor slots');
  assert.equal(idx, 4, 'two filters consumed 3 slots total');
}

console.log('adminSearch: all checks passed');
