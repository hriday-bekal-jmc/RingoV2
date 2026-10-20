/**
 * Runnable check:  npx tsx src/config/persistPolicy.test.ts
 *
 * This is the cross-user cache leak, pinned. The bug was that one browser kept a
 * single `ringo_rq_cache` blob for every account that ever signed in, so B could
 * paint A's data. The two things that now prevent it are a per-identity key and a
 * narrower set of what is allowed on disk at all — both asserted here.
 *
 * Pure functions, no DOM, no runner needed.
 */
import { persistKeyFor, shouldPersistKey } from './persistPolicy';

/* Local, so this file needs no node types and stays inside the app's own typecheck —
   the frontend tsconfig has `types: ["vite/client"]` only. */
const assert = {
  equal(actual: unknown, expected: unknown, msg = '') {
    if (actual !== expected) throw new Error(`${msg}\n  actual:   ${actual}\n  expected: ${expected}`);
  },
  ok(v: unknown, msg = 'expected truthy') { if (!v) throw new Error(msg); },
};

let n = 0;
const test = (name: string, fn: () => void) => { fn(); n++; console.log('  ok  ' + name); };

console.log('persistKeyFor — the blob belongs to exactly one account');

test('two users never share a key', () => {
  assert.ok(persistKeyFor('user-a') !== persistKeyFor('user-b'), 'A and B must not collide');
});

test('signed-out boot gets its own namespace, not the last user\'s', () => {
  assert.equal(persistKeyFor(null), 'ringo_rq_cache:anon');
  assert.ok(persistKeyFor(null) !== persistKeyFor('user-a'));
});

test('the same user returns to the same key — this is what keeps them fast', () => {
  assert.equal(persistKeyFor('user-a'), persistKeyFor('user-a'));
});

test('no key is the bare legacy name', () => {
  // The old shared key. If this ever comes back, every account reads one blob again.
  for (const uid of ['user-a', null]) assert.ok(persistKeyFor(uid) !== 'ringo_rq_cache');
});

console.log('shouldPersistKey — what may outlive the session');

test('record-level personal data is never written', () => {
  for (const k of [
    ['application', 'abc-123'],
    ['unsettledApps'],
    ['search', 'q'],
    ['auditLogs', 1],
    ['kot', 'status'],
    ['commute', 'context'],
    ['admin', 'applications', { page: 1 }],
  ]) assert.equal(shouldPersistKey(k), false, `must NOT persist: ${JSON.stringify(k)}`);
});

test('infinite lists stay excluded — a stale first page reads as "no data"', () => {
  for (const k of ['accountingSettlements', 'myApplications', 'approvalHistory', 'pendingApprovals'])
    assert.equal(shouldPersistKey([k]), false, `must NOT persist: ${k}`);
});

test('org metadata still persists — this is where instant paint comes from', () => {
  for (const k of [
    ['templates'],
    ['form-templates', 'TRAVEL'],
    ['dashboard'],
    ['commute', 'calendar'],   // sibling of the excluded ['commute','context']
    ['admin', 'users'],        // sibling of the excluded ['admin','applications']
  ]) assert.equal(shouldPersistKey(k), true, `should persist: ${JSON.stringify(k)}`);
});

console.log(`\n${n} checks passed`);
