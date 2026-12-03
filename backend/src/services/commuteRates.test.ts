/**
 * Self-check: 距離別通勤手当 band boundaries.
 * Run: npx tsx src/services/commuteRates.test.ts   (exits non-zero on failure)
 *
 * The bands are money, and the whole risk is in the edges. `min_km` is inclusive,
 * `max_km` exclusive, `max_km NULL` means "and above" — so exactly 10.00 km belongs
 * to the 10〜15 band, not to the 〜10 one. Get that backwards and everyone at a
 * round-number distance is paid the wrong rate, which is the kind of error that
 * looks plausible on screen and is only caught in payroll.
 *
 * `bandFor` mirrors the SQL in resolveCommuteRates. The query is authoritative; this
 * pins the RULE it implements so the boundaries can be checked without a database.
 */
import assert from 'node:assert/strict';
import { bandFor, housingAllowance, parseDistanceKm, type Band } from './commuteRates';

/* Migration 113's seed, verbatim. */
const KOCHI: Band[] = [
  { min_km: 0,  max_km: 10,   amount_yen: 4200 },
  { min_km: 10, max_km: 15,   amount_yen: 7100 },
  { min_km: 15, max_km: 25,   amount_yen: 12000 },
  { min_km: 25, max_km: 35,   amount_yen: 12000 },
  { min_km: 35, max_km: 45,   amount_yen: 12000 },
  { min_km: 45, max_km: null, amount_yen: 12000 },
];
const OSAKA: Band[] = [
  { min_km: 0,  max_km: 10,   amount_yen: 4200 },
  { min_km: 10, max_km: 15,   amount_yen: 7100 },
  { min_km: 15, max_km: 25,   amount_yen: 12900 },
  { min_km: 25, max_km: 35,   amount_yen: 18700 },
  { min_km: 35, max_km: 45,   amount_yen: 24400 },
  { min_km: 45, max_km: null, amount_yen: 25000 },
];
const TOKYO: Band[] = [
  ...OSAKA.slice(0, 5),
  { min_km: 45, max_km: null, amount_yen: 28000 },
];

function main(): void {
  /* ── The sheet, read straight across ──────────────────────────────────────── */
  assert.equal(bandFor(TOKYO, 5),  4200);
  assert.equal(bandFor(TOKYO, 12), 7100);
  assert.equal(bandFor(TOKYO, 20), 12900);
  assert.equal(bandFor(TOKYO, 30), 18700);
  assert.equal(bandFor(TOKYO, 40), 24400);
  assert.equal(bandFor(TOKYO, 50), 28000);

  /* ── THE BOUNDARIES. min inclusive, max exclusive. ────────────────────────── */
  assert.equal(bandFor(TOKYO, 9.99), 4200,  'just under 10 is the first band');
  assert.equal(bandFor(TOKYO, 10),   7100,  'exactly 10 moves UP a band');
  assert.equal(bandFor(TOKYO, 14.99), 7100);
  assert.equal(bandFor(TOKYO, 15),   12900, 'exactly 15');
  assert.equal(bandFor(TOKYO, 24.99), 12900);
  assert.equal(bandFor(TOKYO, 25),   18700, 'exactly 25');
  assert.equal(bandFor(TOKYO, 34.99), 18700);
  assert.equal(bandFor(TOKYO, 35),   24400, 'exactly 35');
  assert.equal(bandFor(TOKYO, 44.99), 24400);
  assert.equal(bandFor(TOKYO, 45),   28000, 'exactly 45 enters the open band');
  assert.equal(bandFor(TOKYO, 9999), 28000, 'the open band has no ceiling');

  /* ── 高知 flattens at 12,000 from 15km up ─────────────────────────────────── */
  for (const km of [15, 25, 35, 45, 100]) {
    assert.equal(bandFor(KOCHI, km), 12000, `高知 at ${km}km`);
  }
  assert.equal(bandFor(KOCHI, 12), 7100, '…but the lower bands still differ');

  /* ── 大阪 and 東京 are identical until the last band ──────────────────────── */
  for (const km of [5, 12, 20, 30, 40]) {
    assert.equal(bandFor(OSAKA, km), bandFor(TOKYO, km), `大阪/東京 agree at ${km}km`);
  }
  assert.equal(bandFor(OSAKA, 50), 25000);
  assert.equal(bandFor(TOKYO, 50), 28000, 'and diverge only at 45km+');

  /* ── Zero is a real distance, not "missing" ───────────────────────────────── */
  assert.equal(bandFor(TOKYO, 0), 4200, 'living next door still earns the first band');

  /* ── No distance, and no bands, resolve to 0 rather than guessing ─────────── */
  assert.equal(bandFor(TOKYO, null), 0, 'no distance => no allowance');
  assert.equal(bandFor([], 20), 0, "a location with no bands must not borrow another's");

  /* ── parseDistanceKm: what actually arrives from a form ───────────────────── */
  assert.equal(parseDistanceKm(12.4), 12.4);
  assert.equal(parseDistanceKm('12.4'), 12.4, 'JSON round-trips numbers as strings');
  assert.equal(parseDistanceKm(' 12.4 '), 12.4);
  assert.equal(parseDistanceKm(0), 0, 'zero is a value, not an absence');
  assert.equal(parseDistanceKm(''), null);
  assert.equal(parseDistanceKm(null), null);
  assert.equal(parseDistanceKm(undefined), null);
  assert.equal(parseDistanceKm('abc'), null, 'junk must not become 0 and match band 1');
  assert.equal(parseDistanceKm(-5), null, 'a negative distance is not the cheapest band');
  assert.equal(parseDistanceKm(Infinity), null);
  assert.equal(parseDistanceKm(NaN), null);

  /* The two together: junk in must not pay the first band. */
  assert.equal(bandFor(TOKYO, parseDistanceKm('abc')), 0);
  assert.equal(bandFor(TOKYO, parseDistanceKm(-5)), 0);

  /* 住宅手当 (migration 153): 近距離 = at or within the boundary; anything unset → 未設定 */
  const RULE = { boundary_km: 10, near_yen: 10000, far_yen: 20000 };
  assert.deepEqual(housingAllowance(RULE, 'yes', 9.9),  { area: 'near', amount: 10000 });
  assert.deepEqual(housingAllowance(RULE, 'yes', 10),   { area: 'near', amount: 10000 }, 'boundary itself is 近距離');
  assert.deepEqual(housingAllowance(RULE, 'yes', 10.1), { area: 'far',  amount: 20000 });
  assert.deepEqual(housingAllowance(RULE, 'none', 5),   { area: '', amount: 0 }, '住宅手当 無 → nothing');
  assert.deepEqual(housingAllowance(RULE, 'yes', null), { area: '', amount: 0 }, 'no distance yet');
  assert.deepEqual(housingAllowance(null, 'yes', 5),    { area: '', amount: 0 }, 'admin left it blank');
  assert.deepEqual(housingAllowance({ boundary_km: null, near_yen: 1, far_yen: 2 }, 'yes', 5), { area: '', amount: 0 }, 'no boundary → no tier guessed');
  assert.deepEqual(housingAllowance({ boundary_km: 10, near_yen: null, far_yen: null }, 'yes', 5), { area: 'near', amount: 0 }, 'boundary set, amount blank');

  console.log('commuteRates: all checks passed');
}

main();
