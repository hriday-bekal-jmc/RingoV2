/**
 * Runnable check for 社内 / 社外 / 合計人数:
 *   npx tsx src/components/forms/participantCounts.test.ts
 *
 * Worth pinning for two reasons.
 *
 *  1. MONEY. レクリエーション's 補助申請額 is 人数 × 2000, so a miscount is a wrong
 *     subsidy, and a NaN renders blank — which reads as "no subsidy" rather than as
 *     a fault, so nobody reports it.
 *
 *  2. The internal/external rule is an IMPLICIT property of how UserPickerInput
 *     stores people — directory picks carry an id, 外部追加 names do not — and is
 *     stated nowhere else in the codebase. If that storage shape ever changes, this
 *     is the thing that notices.
 */
import { participantCounts } from './participantCounts';

/* Local, so this file needs no node types and stays inside the app's own typecheck. */
const assert = {
  deepEqual(a: unknown, b: unknown, msg = '') {
    const [x, y] = [JSON.stringify(a), JSON.stringify(b)];
    if (x !== y) throw new Error(`${msg}\n  actual:   ${x}\n  expected: ${y}`);
  },
};

const employee = (id: string, name: string) => ({ id, name, email: `${id}@jmc.co.jp` });
const guest = (name: string) => ({ name });

function main(): void {
  /* ── The shape the field actually holds: a JSON string ────────────────────── */
  const mixed = JSON.stringify([
    employee('u1', '谷岡'), employee('u2', '土居'), employee('u3', '椋本'),
    guest('取引先 佐藤'), guest('取引先 鈴木'),
  ]);
  assert.deepEqual(participantCounts(mixed), { total: 5, internal: 3, external: 2 });

  /* ── Each extreme ─────────────────────────────────────────────────────────── */
  assert.deepEqual(participantCounts(JSON.stringify([employee('u1', 'A')])),
    { total: 1, internal: 1, external: 0 }, 'employees only');
  assert.deepEqual(participantCounts(JSON.stringify([guest('X'), guest('Y')])),
    { total: 2, internal: 0, external: 2 }, '外部追加 only');

  /* ── An already-parsed array works too (the live picker passes one) ───────── */
  assert.deepEqual(participantCounts([employee('u1', 'A'), guest('B')]),
    { total: 2, internal: 1, external: 1 });

  /* ── THE EDGE THAT DECIDES THE RULE. An empty or null id is 外部追加, not an
         employee — a blank string is truthy-adjacent enough to be got wrong. ─── */
  assert.deepEqual(participantCounts([{ id: '', name: 'A' }]),
    { total: 1, internal: 0, external: 1 }, 'id:"" is external');
  assert.deepEqual(participantCounts([{ id: null, name: 'A' }]),
    { total: 1, internal: 0, external: 1 }, 'id:null is external');
  assert.deepEqual(participantCounts([{ id: '   ', name: 'A' }]),
    { total: 1, internal: 0, external: 1 }, 'a whitespace id is external');

  /* ── Nothing yields zeros, never NaN ──────────────────────────────────────── */
  for (const empty of ['', '   ', undefined, null, '[]', 'not json', '{}', 42]) {
    const c = participantCounts(empty);
    assert.deepEqual(c, { total: 0, internal: 0, external: 0 }, `input ${JSON.stringify(empty)}`);
  }

  /* ── Junk inside the array is ignored rather than counted ─────────────────── */
  assert.deepEqual(participantCounts([employee('u1', 'A'), null, 'nope', 7]),
    { total: 1, internal: 1, external: 0 }, 'non-objects are not people');

  /* ── The invariant, on every case above: internal + external === total ────── */
  for (const input of [mixed, [employee('u1', 'A'), guest('B'), guest('C')], '[]', 'junk']) {
    const { total, internal, external } = participantCounts(input);
    if (internal + external !== total) {
      throw new Error(`内訳が合計に一致しません: ${internal} + ${external} !== ${total}`);
    }
  }

  console.log('participantCounts: all checks passed');
}

main();
