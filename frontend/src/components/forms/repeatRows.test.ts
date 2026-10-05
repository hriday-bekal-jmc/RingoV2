/**
 * Runnable check for row duplication in a repeat group:
 *   npx tsx src/components/forms/repeatRows.test.ts
 *
 * Why this is tested when the button next to it is not: every way of getting this
 * wrong is SILENT.
 *
 *  - Append instead of insert → the copy appears at the bottom of a long list and
 *    the user thinks nothing happened.
 *  - Forget `clears` → two rows name the same 担当者, each with its own 代休 answer.
 *    That is the exact data problem 一行につき担当者一人まで was raised to fix, so
 *    the feature would quietly recreate it.
 *  - Shallow copy → the copy SHARES any nested array/object with its source, so
 *    editing one row edits the other. Invisible until someone edits a copied row,
 *    and then it looks like data corruption rather than a bug.
 */
import { duplicateRowAt } from './repeatRows';

/* Local, so this file needs no node types and stays inside the app's own typecheck. */
const assert = {
  equal(a: unknown, b: unknown, msg = '') {
    if (a !== b) throw new Error(`${msg}\n  actual:   ${a}\n  expected: ${b}`);
  },
  deepEqual(a: unknown, b: unknown, msg = '') {
    const [x, y] = [JSON.stringify(a), JSON.stringify(b)];
    if (x !== y) throw new Error(`${msg}\n  actual:   ${x}\n  expected: ${y}`);
  },
  ok(v: unknown, msg = '') {
    if (!v) throw new Error(msg || 'expected truthy');
  },
};

const row = (date: string, person: string) => ({
  work_date: date, start_time: '07:00', end_time: '10:00',
  task: 'インターネット回線停止', work_location: '本社',
  person, compensatory_leave: 'yes', compensatory_leave_date: '2026-10-12',
});

function main(): void {
  const rows = [row('2026-10-05', '谷岡'), row('2026-10-06', '土居')];

  /* ── Inserted BELOW its source, not appended ──────────────────────────────── */
  const dup = duplicateRowAt(rows, 0, ['person'], 50);
  assert.equal(dup.length, 3);
  assert.deepEqual(dup.map((r) => r.work_date),
    ['2026-10-05', '2026-10-05', '2026-10-06'], 'the copy sits directly below row 1');

  /* ── 担当者 cleared, everything else carried over ─────────────────────────── */
  assert.equal(dup[1].person, '', '担当者 must not be inherited');
  assert.equal(dup[1].work_date, '2026-10-05');
  assert.equal(dup[1].start_time, '07:00');
  assert.equal(dup[1].task, 'インターネット回線停止');
  assert.equal(dup[1].work_location, '本社');
  assert.equal(dup[1].compensatory_leave, 'yes');
  assert.equal(dup[1].compensatory_leave_date, '2026-10-12');

  /* ── The source row is untouched ──────────────────────────────────────────── */
  assert.equal(dup[0].person, '谷岡', 'the original keeps its 担当者');
  assert.equal(rows.length, 2, 'the input array is not mutated');

  /* ── Duplicating the LAST row still inserts after it ──────────────────────── */
  const last = duplicateRowAt(rows, 1, ['person'], 50);
  assert.deepEqual(last.map((r) => r.person), ['谷岡', '土居', ''], 'copy follows row 2');

  /* ── No clears named → a verbatim copy ────────────────────────────────────── */
  assert.equal(duplicateRowAt(rows, 0, [], 50)[1].person, '谷岡');
  assert.equal(duplicateRowAt(rows, 0, undefined, 50)[1].person, '谷岡');

  /* ── THE ALIASING TRAP. A shallow copy would share this nested array. ─────── */
  const nested = [{ person: '谷岡', files: ['a.pdf'], meta: { note: 'x' } }];
  const nd = duplicateRowAt(nested, 0, ['person']);
  (nd[1].files as string[]).push('b.pdf');
  (nd[1].meta as { note: string }).note = 'changed';
  assert.deepEqual(nd[0].files, ['a.pdf'], 'editing the copy must not touch the original array');
  assert.equal((nd[0].meta as { note: string }).note, 'x', '…nor the original object');

  /* ── Guards: the caller never has to check ────────────────────────────────── */
  assert.equal(duplicateRowAt(rows, 0, ['person'], 2), rows, 'at max_rows, nothing happens');
  assert.equal(duplicateRowAt(rows, 5, ['person']), rows, 'index past the end is a no-op');
  assert.equal(duplicateRowAt(rows, -1, ['person']), rows, 'negative index is a no-op');
  assert.ok(duplicateRowAt(rows, 0, ['person']).length === 3, 'no max_rows means no cap');

  /* ── Clearing a field the row does not have is harmless ───────────────────── */
  const odd = duplicateRowAt([{ a: 1 }], 0, ['nope']);
  assert.deepEqual(odd[1], { a: 1, nope: '' });

  console.log('repeatRows: all checks passed');
}

main();
