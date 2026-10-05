/**
 * Runnable check for which 交通費精算 entry fields reach the generic renderer:
 *   npx tsx src/components/forms/transportExtras.test.ts
 *
 * THE BUG THIS GUARDS. 領収書 is `type: "file"` and belongs in this bucket, which
 * `TransportationDetail` used to print as a raw string — so an approver saw
 * 「領収書等（任意）：/api/files/af11d8…」 and, with no attachments section anywhere
 * else on the page, had no way to open the receipt at all.
 *
 * The render side now routes through `FieldValueContent`, which is checked by eye.
 * What is checked HERE is membership, because both ways of getting it wrong are
 * silent: leave `file` out of the bucket and the receipt is printed as text; add
 * `file` to the exclusion list while "tidying" and the receipt disappears from the
 * page completely. Neither throws.
 */
import { extraEntryFields } from './transportExtras';

/* Local, so this file needs no node types and stays inside the app's own typecheck. */
const assert = {
  ok(v: unknown, msg = '') {
    if (!v) throw new Error(msg || 'expected truthy');
  },
  deepEqual(a: unknown, b: unknown, msg = '') {
    const [x, y] = [JSON.stringify(a), JSON.stringify(b)];
    if (x !== y) throw new Error(`${msg}\n  actual:   ${x}\n  expected: ${y}`);
  },
};

/* TRANSPORT_EXPENSE's entry fields as migration 078 ships them. */
const ENTRY = [
  { name: 'date', type: 'date' },
  { name: 'destination', type: 'text' },
  { name: 'purpose', type: 'text' },
  { name: 'routes', type: 'route_entry' },
  { name: 'allowance_days', type: 'allowance_days' },
  { name: 'other_expense', type: 'number' },
  { name: 'receipt', type: 'file' },
  { name: 'note', type: 'text' },
];

/* The names TransportationDetail positions itself, by name rather than type. */
const POSITIONED = new Set(['date', 'destination', 'purpose', 'note']);

function main(): void {
  const extras = extraEntryFields(ENTRY, POSITIONED).map((f) => f.name);

  /* THE REGRESSION: the receipt must reach the generic renderer. */
  assert.ok(extras.includes('receipt'), `領収書 must render — got ${JSON.stringify(extras)}`);

  /* On the real schema it is the ONLY extra; everything else is placed by hand. */
  assert.deepEqual(extras, ['receipt']);

  /* Nothing the card lays out itself may be duplicated down here. */
  for (const n of ['date', 'destination', 'purpose', 'note', 'routes', 'allowance_days', 'other_expense']) {
    assert.ok(!extras.includes(n), `${n} is positioned already and must not repeat`);
  }

  /* A future admin-added field reaches the renderer without any code change —
     that is the point of the bucket. */
  const withNew = extraEntryFields(
    [...ENTRY, { name: 'approval_memo', type: 'textarea' }, { name: 'category', type: 'select' }],
    POSITIONED,
  ).map((f) => f.name);
  assert.deepEqual(withNew, ['receipt', 'approval_memo', 'category']);

  /* Exclusion is by TYPE for the laid-out types and by NAME for the rest, so a
     second file field or a renamed receipt still renders. */
  const renamed = extraEntryFields([{ name: 'ryoshusho', type: 'file' }], POSITIONED).map((f) => f.name);
  assert.deepEqual(renamed, ['ryoshusho']);

  /* An empty schema is not a crash. */
  assert.deepEqual(extraEntryFields([], POSITIONED), []);

  console.log('transportExtras: all checks passed');
}

main();
