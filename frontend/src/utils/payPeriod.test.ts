/**
 * Runnable check:  npx tsx src/utils/payPeriod.test.ts
 *
 * 給与月度 runs 前月21日〜当月20日, and the day count over that span is a DIVISOR in
 * 通勤変更届's 支給額 — so an off-by-one boundary here is an off-by-one payment.
 *
 * This file is the CLIENT copy of backend/src/services/payPeriod.ts. The two must
 * agree; the backend recomputes on submit, so a drifted client silently shows the user
 * one 月度 and files another. The spec cases below are the ones written down in the
 * requirement, asserted on both sides.
 */
import { payPeriodLabel, payPeriodRange, payPeriodSpanLabel } from './payPeriod';

/* Local, so this file needs no node types and stays inside the app's own typecheck —
   the frontend tsconfig has `types: ["vite/client"]` only. */
const assert = {
  equal(actual: unknown, expected: unknown, msg = '') {
    if (actual !== expected) throw new Error(`${msg}\n  actual:   ${actual}\n  expected: ${expected}`);
  },
};

let n = 0;
const test = (name: string, fn: () => void) => { fn(); n++; console.log('  ok  ' + name); };
const span = (d: string) => {
  const r = payPeriodRange(d);
  return r ? `${r.start}〜${r.end}` : null;
};

console.log('payPeriodRange — the cases from the requirement');

test('2026年9月の所定労働日数は、8月21日〜9月20日で計算', () => {
  assert.equal(span('2026-09-01'), '2026-08-21〜2026-09-20');
  assert.equal(span('2026-09-20'), '2026-08-21〜2026-09-20', 'the 20th is the LAST day of its 月度');
});

test('2026年10月の所定労働日数は、9月21日〜10月20日で計算', () => {
  assert.equal(span('2026-10-01'), '2026-09-21〜2026-10-20');
  assert.equal(span('2026-09-21'), '2026-09-21〜2026-10-20', 'the 21st starts the NEXT 月度');
});

console.log('payPeriodRange — boundaries');

test('the 20/21 boundary is where the 月度 turns over', () => {
  assert.equal(span('2026-09-20'), '2026-08-21〜2026-09-20');
  assert.equal(span('2026-09-21'), '2026-09-21〜2026-10-20');
});

test('it crosses the year end', () => {
  assert.equal(span('2026-12-21'), '2026-12-21〜2027-01-20');
  assert.equal(span('2027-01-05'), '2026-12-21〜2027-01-20');
  assert.equal(span('2026-01-05'), '2025-12-21〜2026-01-20');
});

test('February is not special — the span is 21st to 20th, never month length', () => {
  assert.equal(span('2026-03-01'), '2026-02-21〜2026-03-20');
  assert.equal(span('2028-03-01'), '2028-02-21〜2028-03-20', 'leap year too');
});

test('the label agrees with the range it returns', () => {
  // A date on the 21st belongs to next month's 月度; both functions must say so.
  assert.equal(payPeriodLabel('2026-09-21'), '2026年10月度');
  assert.equal(span('2026-09-21'), '2026-09-21〜2026-10-20');
  assert.equal(payPeriodLabel('2026-09-20'), '2026年9月度');
  assert.equal(span('2026-09-20'), '2026-08-21〜2026-09-20');
});

test('unparseable input yields null, never a wrong month', () => {
  for (const bad of ['', '2026-13-01', 'abc', null, undefined, 42, '2026-09-32']) {
    assert.equal(payPeriodRange(bad), null, `should reject ${String(bad)}`);
  }
});

console.log('payPeriodSpanLabel');

test('reads as a human span, unpadded', () => {
  assert.equal(payPeriodSpanLabel({ start: '2026-08-21', end: '2026-09-20' }), '8/21〜9/20');
  assert.equal(payPeriodSpanLabel({ start: '2026-12-21', end: '2027-01-20' }), '12/21〜1/20');
});

console.log(`\n${n} checks passed`);
