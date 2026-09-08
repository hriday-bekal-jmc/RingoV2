/**
 * Self-check: 給与月度 boundaries.
 * Run: npx tsx src/services/payPeriod.test.ts   (exits non-zero on failure)
 *
 * The company month is 前月21日〜当月20日. Every value here is a boundary, because
 * the boundary is the only part that can be wrong — and it decides which month a
 * commute change is paid in.
 */
import assert from 'node:assert/strict';
import { payPeriodLabel, payPeriodRange } from './payPeriod';

function main(): void {
  // The spec sheet's own example: 2026/7/24 -> 2026年8月度.
  assert.equal(payPeriodLabel('2026-07-24'), '2026年8月度');

  // Either side of the 21st.
  assert.equal(payPeriodLabel('2026-07-20'), '2026年7月度', '20th is still this 月度');
  assert.equal(payPeriodLabel('2026-07-21'), '2026年8月度', '21st flips to the next');

  // December rolls the year, which a naive month+1 gets wrong.
  assert.equal(payPeriodLabel('2026-12-21'), '2027年1月度');
  assert.equal(payPeriodLabel('2026-12-20'), '2026年12月度');

  // Junk must yield nothing rather than a plausible wrong month.
  for (const bad of ['', '2026-07', 'not-a-date', '2026-13-01', undefined, null, 42]) {
    assert.equal(payPeriodLabel(bad as never), '', `must reject ${String(bad)}`);
  }

  // The period the 月度 covers.
  assert.deepEqual(payPeriodRange('2026-07-24'), { start: '2026-07-21', end: '2026-08-20' });
  assert.deepEqual(payPeriodRange('2026-07-20'), { start: '2026-06-21', end: '2026-07-20' });
  assert.deepEqual(payPeriodRange('2026-01-05'), { start: '2025-12-21', end: '2026-01-20' },
                   'January reaches back into the previous year');
  assert.equal(payPeriodRange('nope'), null);

  console.log('payPeriod: all checks passed');
}

main();
