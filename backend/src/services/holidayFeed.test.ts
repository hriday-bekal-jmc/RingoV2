/**
 * Runnable check:  npx tsx src/services/holidayFeed.test.ts
 *
 * This is the gate between a third-party feed and the calendar that decides 所定労働日数,
 * which is a DIVISOR in 通勤変更届's 支給額. A wrong holiday is a wrong payment, and a
 * validated year is allowed to DELETE dates it no longer lists — so every rejection below
 * is load-bearing. A year that fails validation must write nothing at all.
 */
import assert from 'node:assert/strict';
import { validateFeed, MIN_HOLIDAYS } from './holidayFeed';

/** A plausible year: enough entries to clear MIN_HOLIDAYS. */
function goodYear(year = 2028, n = MIN_HOLIDAYS): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < n; i++) {
    const month = String((i % 12) + 1).padStart(2, '0');
    const day = String((i % 28) + 1).padStart(2, '0');
    out[`${year}-${month}-${day}`] = '祝日';
  }
  return out;
}

let n = 0;
const test = (name: string, fn: () => void) => { fn(); n++; console.log('  ok  ' + name); };
const rejects = (year: number, raw: unknown, why: string) =>
  assert.throws(() => validateFeed(year, raw), `should reject: ${why}`);

console.log('validateFeed — accepts a real year');

test('the real shape parses, trimmed', () => {
  const feed = { ...goodYear(2028), '2028-01-01': '  元日  ' };
  const m = validateFeed(2028, feed);
  assert.equal(m.get('2028-01-01'), '元日', 'label is trimmed');
  assert.ok(m.size >= MIN_HOLIDAYS);
});

console.log('validateFeed — refuses anything that could corrupt the calendar');

test('a year containing another year is refused whole', () => {
  // Otherwise syncing 2028 would see 2029 dates as "not in 2028" and delete them as stale.
  rejects(2028, { ...goodYear(2028), '2029-01-01': '元日' }, 'mixed years');
});

test('an emptied feed is refused — this is what protects against a wipe', () => {
  rejects(2028, {}, 'empty');
  rejects(2028, goodYear(2028, 3), 'implausibly few');
});

test('a flooded feed is refused', () => {
  rejects(2028, goodYear(2028, 60), 'implausibly many');
});

test('a non-date key is refused', () => {
  const f = goodYear(2028) as Record<string, string>;
  delete f['2028-01-01'];
  rejects(2028, { ...f, 'DROP TABLE': '元日' }, 'non-date key');
  rejects(2028, { ...f, '2028-1-1': '元日' }, 'unpadded date');
});

test('an impossible date is refused', () => {
  /* Date.parse is NOT enough here: it rolls 2028-02-31 over to 2028-03-02 and reports
     success. Such a date would reach Postgres, be rejected as out of range, and abort the
     whole year's transaction — so one bad entry would stop that year syncing for good. */
  rejects(2028, { ...goodYear(2028), '2028-02-31': '元日' }, '31 February');
  rejects(2028, { ...goodYear(2028), '2028-04-31': '元日' }, '31 April');
  rejects(2028, { ...goodYear(2028), '2028-13-01': '元日' }, 'month 13');
});

test('a genuine leap day is still accepted', () => {
  // 2028 IS a leap year — the round-trip check must not over-reject.
  const m = validateFeed(2028, { ...goodYear(2028), '2028-02-29': '祝日' });
  assert.equal(m.get('2028-02-29'), '祝日');
});

test('a label that would not fit the column is refused', () => {
  rejects(2028, { ...goodYear(2028), '2028-12-25': 'あ'.repeat(81) }, 'label > 80 chars');
  rejects(2028, { ...goodYear(2028), '2028-12-25': '   ' }, 'blank label');
});

test('a non-string value is refused', () => {
  rejects(2028, { ...goodYear(2028), '2028-12-25': 123 }, 'number value');
  rejects(2028, { ...goodYear(2028), '2028-12-25': { a: 1 } }, 'object value');
});

test('a wholly wrong payload is refused', () => {
  for (const raw of [null, [], 'text', 42]) rejects(2028, raw, `not an object: ${String(raw)}`);
});

console.log(`\n${n} checks passed`);
