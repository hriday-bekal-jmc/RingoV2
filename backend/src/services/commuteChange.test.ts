/**
 * Self-check: 通勤変更届 — every combination of 電車通勤 and 車・自転車・徒歩 (migration 136).
 * Run: npx tsx src/services/commuteChange.test.ts   (exits non-zero on failure)
 *
 * The 支給額 formula is READ OUT OF migration 136, so this tests exactly what ships —
 * a copy of the formula pasted here would pass while the migration drifted. Amounts
 * are checked against an independent ORACLE: the agreed rule written as plain JS, not
 * derived from the formula, so a wrong formula cannot agree with itself.
 *
 * The agreed rule: each side's monthly amount is its 定期代 (floor of 3ヶ月 ÷ 3) when
 * 電車通勤, or its 距離別通勤手当 when 車/自転車/徒歩; each half is prorated by working
 * days and rounded up; the TOTAL is capped at 支給上限額.
 *
 * Pure: no database. The engine is the real applyComputedFormData.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { applyComputedFormData } from './formValidation';
import { bandFor, sideAllowance, type Band } from './commuteRates';

const SQL = fs.readFileSync(path.join(__dirname, '../../migrations/136_commute_change_all_modes.sql'), 'utf8');
const FORMULA = /'(Math\.min\(Math\.ceil\(\(old_monthly \+ _old_allowance\)[^']*)'/.exec(SQL)?.[1];
assert.ok(FORMULA, 'could not find the 支給額 formula in migration 136');

/* Migration 113's 大阪 seed, verbatim — cap 25,000. */
const OSAKA: Band[] = [
  { min_km: 0,  max_km: 10,   amount_yen: 4200 },
  { min_km: 10, max_km: 15,   amount_yen: 7100 },
  { min_km: 15, max_km: 25,   amount_yen: 12900 },
  { min_km: 25, max_km: 35,   amount_yen: 18700 },
  { min_km: 35, max_km: 45,   amount_yen: 24400 },
  { min_km: 45, max_km: null, amount_yen: 25000 },
];
const CAP = 25000;

/* The same structure 136 produces: a mode per side, train fields hidden unless 電車. */
const TRAIN = (side: string) => ({ field: `${side}_mode`, equals: 'TRAIN' });
const SCHEMA = {
  fields: [
    { name: 'old_mode', type: 'select' }, { name: 'new_mode', type: 'select' },
    ...(['old', 'new'] as const).flatMap((s) => [
      { name: `${s}_routes`, type: 'repeat_group', conditional_on: TRAIN(s),
        fields: [{ name: 'pass', type: 'number', sum_target: `${s}_total_3m` }] },
      { name: `${s}_total_3m`, type: 'number', computed: true, conditional_on: TRAIN(s) },
      { name: `${s}_monthly`, type: 'number', computed: true, conditional_on: TRAIN(s),
        formula: `Math.floor(${s}_total_3m / 3)` },
      { name: `${s}_distance`, type: 'number' },
    ]),
    { name: 'scheduled_work_days', type: 'number', computed: true, formula: '_scheduled_work_days' },
    { name: 'days_before_change',  type: 'number', computed: true, formula: '_days_before_change' },
    { name: 'days_after_change',   type: 'number', computed: true,
      formula: 'Math.max(scheduled_work_days - days_before_change, 0)' },
    { name: 'payment_amount', type: 'number', computed: true, formula: FORMULA },
    ...['_commute_cap', '_old_allowance', '_new_allowance', '_scheduled_work_days', '_days_before_change']
      .map((name) => ({ name, type: 'number', computed: true, hidden: true })),
  ],
} as never;

type Side = { mode: string; pass?: number; km?: number };

/** The rule, independently. */
function oracle(S: number, B: number, o: Side, n: Side): number {
  const month = (x: Side) => (x.mode === 'TRAIN' ? Math.floor((x.pass ?? 0) / 3) : bandFor(OSAKA, x.km ?? null));
  return Math.min(Math.ceil(month(o) * B / S) + Math.ceil(month(n) * Math.max(S - B, 0) / S), CAP);
}

/** The engine, with the context exactly as computeContext builds it. */
function pay(S: number, B: number, data: Record<string, unknown>): Record<string, unknown> {
  const ctx = {
    _commute_cap: CAP, _scheduled_work_days: S, _days_before_change: B,
    _old_allowance: sideAllowance(data.old_mode, (data.old_distance as number) ?? null, OSAKA),
    _new_allowance: sideAllowance(data.new_mode, (data.new_distance as number) ?? null, OSAKA),
  };
  return applyComputedFormData(SCHEMA, data, ctx as never) as Record<string, unknown>;
}

const route = (pass: number) => [{ pass }];
function form(o: Side, n: Side): Record<string, unknown> {
  const d: Record<string, unknown> = { old_mode: o.mode, new_mode: n.mode };
  for (const [k, x] of [['old', o], ['new', n]] as const) {
    if (x.mode === 'TRAIN') d[`${k}_routes`] = route(x.pass ?? 0); else d[`${k}_distance`] = x.km;
  }
  return d;
}

let n = 0;
const test = (name: string, fn: () => void) => { fn(); n++; console.log('  ok  ' + name); };
const check = (S: number, B: number, o: Side, nn: Side) =>
  assert.equal(pay(S, B, form(o, nn)).payment_amount, oracle(S, B, o, nn));

console.log('the six cases');

test('1  電車 → 電車 matches the spec sheet (22 days, 3 / 19, passes 35,980 / 34,960)', () => {
  check(22, 3, { mode: 'TRAIN', pass: 35980 }, { mode: 'TRAIN', pass: 34960 });
  /* And it is exactly what the pre-136 formula paid: 1,636 + 10,064. */
  assert.equal(pay(22, 3, form({ mode: 'TRAIN', pass: 35980 }, { mode: 'TRAIN', pass: 34960 })).payment_amount, 11700);
});
test('2  電車 → 車', () => check(20, 8, { mode: 'TRAIN', pass: 60000 }, { mode: 'DRIVE', km: 12.3 }));
test('3  車 → 自転車 (both by distance)', () => check(20, 10, { mode: 'DRIVE', km: 5 }, { mode: 'BICYCLE', km: 30 }));
test('4  徒歩 → 電車', () => check(20, 5, { mode: 'WALK', km: 3 }, { mode: 'TRAIN', pass: 75000 }));

test('5  電車 → 車: the day split decides whether the total hits 上限', () => {
  const o = { mode: 'TRAIN', pass: 90000 }, nn = { mode: 'DRIVE', km: 40 };   // 30,000 → 24,400
  check(20, 2, o, nn); check(20, 3, o, nn);
  assert.equal(pay(20, 2, form(o, nn)).payment_amount, 24960, 'B=2: 3,000 + 21,960 — under the cap');
  assert.equal(pay(20, 3, form(o, nn)).payment_amount, CAP,   'B=3: 4,500 + 20,740 = 25,240 — capped');
});
test('6  車 → 電車: the day split decides whether the total hits 上限', () => {
  const o = { mode: 'DRIVE', km: 40 }, nn = { mode: 'TRAIN', pass: 90000 };   // 24,400 → 30,000
  check(20, 18, o, nn); check(20, 17, o, nn);
  assert.equal(pay(20, 18, form(o, nn)).payment_amount, 24960, 'B=18: under the cap');
  assert.equal(pay(20, 17, form(o, nn)).payment_amount, CAP,   'B=17: capped');
});

console.log('values the client must not be able to steer');

test('a 車 side ignores stale route rows AND a posted total (the empty-sum fix)', () => {
  const out = pay(20, 10, {
    ...form({ mode: 'DRIVE', km: 5 }, { mode: 'DRIVE', km: 30 }),
    old_routes: route(300000), new_routes: route(300000),     // left over from when it was 電車
    old_total_3m: 300000, new_total_3m: 300000, old_monthly: 100000, new_monthly: 100000,
  });
  assert.equal(out.old_total_3m, 0, 'a hidden table sums to 0, not to what the client sent');
  assert.equal(out.payment_amount, oracle(20, 10, { mode: 'DRIVE', km: 5 }, { mode: 'DRIVE', km: 30 }));
});
test('a 電車 side pays nothing extra for a stale distance', () => {
  const out = pay(20, 10, { ...form({ mode: 'TRAIN', pass: 60000 }, { mode: 'TRAIN', pass: 60000 }), old_distance: 40 });
  assert.equal(out.payment_amount, oracle(20, 10, { mode: 'TRAIN', pass: 60000 }, { mode: 'TRAIN', pass: 60000 }));
});

console.log('sideAllowance — the server-side gate');

test('電車, an unknown mode, or no distance pays no 距離別通勤手当', () => {
  assert.equal(sideAllowance('TRAIN', 40, OSAKA), 0);
  assert.equal(sideAllowance(undefined, 40, OSAKA), 0);
  assert.equal(sideAllowance('ROCKET', 40, OSAKA), 0, 'anything not listed is not paid by distance');
  assert.equal(sideAllowance('DRIVE', null, OSAKA), 0);
});
test('車 / 自転車 / 徒歩 all use the same band, decimals included', () => {
  for (const m of ['DRIVE', 'BICYCLE', 'WALK']) assert.equal(sideAllowance(m, 12.3, OSAKA), 7100, m);
  assert.equal(sideAllowance('DRIVE', 9.99, OSAKA), 4200, 'just under 10 km');
  assert.equal(sideAllowance('DRIVE', 10, OSAKA), 7100, 'exactly 10 km moves up a band');
});

console.log(`\n${n} checks passed`);
