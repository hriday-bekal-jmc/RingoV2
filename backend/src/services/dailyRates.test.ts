/**
 * Self-check: 日当 with 適用開始日 (テストが必要なケース ①).
 * Run: npx tsx src/services/dailyRates.test.ts   (exits non-zero on failure)
 */
import assert from 'node:assert/strict';
import { rateOn, dailyAllowanceAmount, firstTripDate, transportTotals } from './dailyRates';

const base = 2000;
const history = [{ effective_from: '2026-11-21', amount: 2200 }];

/* The sheet: 11/20 → 2000, 11/21 and after → 2200. */
assert.equal(rateOn('2026-11-20', base, history), 2000, '11/20 は旧単価');
assert.equal(rateOn('2026-11-21', base, history), 2200, '11/21 から新単価');
assert.equal(rateOn('2026-12-01', base, history), 2200, '以降も新単価');
assert.equal(rateOn(null, base, history), 2000, '日付なしは基本単価');
assert.equal(rateOn('2026-11-21', base, []), 2000, '履歴なし = これまで通り');

/* Several changes, any order: the latest one on or before the date wins. */
const many = [{ effective_from: '2027-04-01', amount: 2500 }, { effective_from: '2026-11-21', amount: 2200 }];
assert.equal(rateOn('2027-03-31', base, many), 2200);
assert.equal(rateOn('2027-04-01', base, many), 2500);

/* A trip 11/19–11/22 across the change: 2000 + 2000 + 2200 + 2200. */
const trip = [
  { travel_date: '2026-11-19', day_type: '1' },
  { travel_date: '2026-11-20', day_type: '1' },
  { travel_date: '2026-11-21', day_type: '1' },
  { travel_date: '2026-11-22', day_type: '1' },
];
assert.equal(dailyAllowanceAmount(trip, base, history, '2026-11-19'), 8400, '日付ごとの単価で合計');

/* 半日, なし, and a forged value. */
assert.equal(dailyAllowanceAmount([
  { travel_date: '2026-11-20', day_type: '0.5' },
  { travel_date: '2026-11-21', day_type: '0.5' },
  { travel_date: '2026-11-22', day_type: '0' },
  { travel_date: '2026-11-23', day_type: '5' },
], base, history, null), 2100, '0.5×2000 + 0.5×2200, 不正値は0');

/* Undated row → priced at the trip's first day, not today. */
assert.equal(dailyAllowanceAmount([{ day_type: '1' }], base, history, '2026-11-20'), 2000);
assert.equal(dailyAllowanceAmount([{ day_type: '1' }], base, history, '2026-11-25'), 2200);
assert.equal(dailyAllowanceAmount(undefined, base, history, null), 0, '行なし = 0');

/* First day: 出発日, else the earliest row. */
assert.equal(firstTripDate({ departure_date: '2026-11-20' }), '2026-11-20');
assert.equal(firstTripDate({ daily_allowances: [{ travel_date: '2026-11-22' }, { travel_date: '2026-11-19' }] }), '2026-11-19');
assert.equal(firstTripDate({}), null);

/* 交通費精算: server-side totals, each entry's 日当 at the rate on its 日付. */
{
  const fields = [
    { name: 'date', type: 'date', entry_field: true },
    { name: 'routes', type: 'route_entry', entry_field: true },
    { name: 'allowance_days', type: 'allowance_days', entry_field: true },
    { name: 'other_expense', type: 'number', entry_field: true },
  ];
  const data = {
    entries: [
      { id: 'a', date: '2026-11-20', allowance_days: 1, other_expense: 300,
        routes: [{ fare: 500, round_trip: true }, { fare: 200 }] },
      { id: 'b', date: '2026-11-21', allowance_days: 0.5, routes: [{ fare: 1000 }] },
    ],
    /* Forged client totals — must be replaced. */
    allowance_total: 999999, grand_total: 999999,
  };
  const t = transportTotals(fields, data, base, history)!;
  assert.equal(t.transport_total, 500 * 2 + 200 + 1000, '往復は2倍');
  assert.equal(t.allowance_total, 2000 + 1100, '11/20 全日2000 + 11/21 半日 0.5×2200');
  assert.equal(t.other_total, 300);
  assert.equal(t.grand_total, 2200 + 3100 + 300);
  assert.equal((t.entries[1] as { allowance_rate: number }).allowance_rate, 2200, 'entry carries its rate');

  const custom = transportTotals(
    fields.map((f) => (f.type === 'allowance_days' ? { ...f, rate_source: 'custom', custom_rate: 1500 } : f)),
    data, base, history)!;
  assert.equal(custom.allowance_total, 1500 + 750, 'custom rate wins over history');
  assert.equal(transportTotals(fields, { title: 'x' }, base, history), null, 'not an entries form');
}

console.log('dailyRates: all checks passed');
