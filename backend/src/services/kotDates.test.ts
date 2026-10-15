/**
 * Self-check: KOT 連携の純粋ロジック.
 * Run: npx tsx src/services/kotService.test.ts   (exits non-zero on failure)
 *
 * No token and no network needed — and that is the point. These four rules are the
 * ones that decide whether a request succeeds, and each fails in a way nobody would
 * notice until it mattered:
 *
 *  · THE BLACKOUT. KOT refuses reads 08:30-10:00 and 17:30-18:30 JST, which is exactly
 *    when a Japanese office approves things. Get the boundary wrong and approvers see
 *    raw 403s for two and a half hours a day; get the timezone wrong and the check is
 *    simply never true on a UTC server.
 *  · THE 62-DAY CAP. A range over it is rejected outright, so a long trip would return
 *    nothing at all rather than something partial.
 *  · THE MONTH LIST. 申請 are addressed by year-month, so a trip across a month
 *    boundary silently loses half its schedule records if only one month is asked for.
 *  · MERGING. Quota is 500 requests per 5 minutes per company. Four intervals in one
 *    week must cost one request, not four.
 */
import assert from 'node:assert/strict';
import { isKotBlackout, monthsFor, chunkRanges, daysIn, MAX_RANGE_DAYS } from './kotDates';
import type { Interval } from './claimDates';

/** A fixed instant, expressed as JST wall-clock. Built in UTC so the result does not
 *  depend on the timezone of the machine running the test. */
const jst = (h: number, m: number): Date =>
  new Date(Date.UTC(2026, 4, 15, h - 9, m, 0));

function main(): void {
  /* ── Blackout, boundary by boundary ───────────────────────────────────────── */
  assert.equal(isKotBlackout(jst(8, 29)), false, '08:29 はまだ使える');
  assert.equal(isKotBlackout(jst(8, 30)), true,  '08:30 ちょうどから停止');
  assert.equal(isKotBlackout(jst(9, 30)), true,  '朝の停止時間帯');
  assert.equal(isKotBlackout(jst(9, 59)), true,  '09:59 はまだ停止');
  assert.equal(isKotBlackout(jst(10, 0)), false, '10:00 ちょうどで再開');
  assert.equal(isKotBlackout(jst(17, 29)), false, '17:29 は使える');
  assert.equal(isKotBlackout(jst(17, 30)), true,  '夕方の停止開始');
  assert.equal(isKotBlackout(jst(18, 29)), true,  '18:29 はまだ停止');
  assert.equal(isKotBlackout(jst(18, 30)), false, '18:30 で再開');
  assert.equal(isKotBlackout(jst(3, 0)),  false, '深夜は使える');
  assert.equal(isKotBlackout(jst(13, 0)), false, '昼は使える');

  /* The windows belong to KOT, not to us. A server on UTC must still refuse at 09:00
     JST — this is the assert that fails if someone reaches for local wall-clock. */
  assert.equal(isKotBlackout(new Date('2026-05-15T00:30:00Z')), true,
    'UTC 00:30 = JST 09:30 → 停止中');
  assert.equal(isKotBlackout(new Date('2026-05-15T09:30:00Z')), false,
    'UTC 09:30 = JST 18:30 → 再開済み');

  /* ── monthsFor ────────────────────────────────────────────────────────────── */
  assert.deepEqual(monthsFor([{ from: '2026-05-07', to: '2026-05-19' }]), ['2026-05']);
  /* The case that silently loses half the 申請 records. */
  assert.deepEqual(monthsFor([{ from: '2026-05-28', to: '2026-06-02' }]), ['2026-05', '2026-06'],
    '月をまたぐ出張は両方の年月を取る');
  assert.deepEqual(monthsFor([{ from: '2026-12-30', to: '2027-01-02' }]), ['2026-12', '2027-01'],
    '年をまたいでも正しい');
  /* Two intervals in one month must not cost two calls against a 500/5min quota. */
  assert.deepEqual(
    monthsFor([{ from: '2026-05-01', to: '2026-05-02' }, { from: '2026-05-20', to: '2026-05-21' }]),
    ['2026-05'], '同じ月は1回だけ');
  assert.deepEqual(monthsFor([]), []);
  assert.deepEqual(monthsFor([{ from: '2026-01-01', to: '2026-03-31' }]),
    ['2026-01', '2026-02', '2026-03'], '長い期間は全月');

  /* ── chunkRanges — merging and the 62-day cap ─────────────────────────────── */
  assert.deepEqual(chunkRanges([]), []);
  assert.deepEqual(chunkRanges([{ from: '2026-05-07', to: '2026-05-19' }]),
    [{ from: '2026-05-07', to: '2026-05-19' }], '短い期間はそのまま1件');

  /* Four intervals in one week → one request. */
  assert.deepEqual(
    chunkRanges([
      { from: '2026-05-11', to: '2026-05-11' }, { from: '2026-05-13', to: '2026-05-13' },
      { from: '2026-05-12', to: '2026-05-12' }, { from: '2026-05-14', to: '2026-05-15' },
    ]),
    [{ from: '2026-05-11', to: '2026-05-15' }], '連続・隣接する日はまとめて1リクエスト');

  /* A real gap must stay two requests — merging across it would pull weeks of
     attendance nobody asked for. */
  assert.deepEqual(
    chunkRanges([{ from: '2026-05-01', to: '2026-05-02' }, { from: '2026-08-01', to: '2026-08-02' }]),
    [{ from: '2026-05-01', to: '2026-05-02' }, { from: '2026-08-01', to: '2026-08-02' }],
    '離れた期間は別々');

  /* Overlapping intervals (a 出張 and a 交通費 inside it) are one range. */
  assert.deepEqual(
    chunkRanges([{ from: '2026-05-07', to: '2026-05-19' }, { from: '2026-05-10', to: '2026-05-12' }]),
    [{ from: '2026-05-07', to: '2026-05-19' }], '包含される期間は吸収される');

  /* The cap. 2026-01-01 → 2026-06-30 is 181 days: must split, and every piece must be
     within the limit or KOT rejects it outright. */
  {
    const parts = chunkRanges([{ from: '2026-01-01', to: '2026-06-30' }]);
    assert.ok(parts.length >= 3, '62日を超える期間は分割する');
    for (const p of parts) {
      const span = (Date.parse(`${p.to}T00:00:00Z`) - Date.parse(`${p.from}T00:00:00Z`))
                   / 86400000 + 1;
      assert.ok(span <= MAX_RANGE_DAYS, `各区間は${MAX_RANGE_DAYS}日以内（実際 ${span}）`);
    }
    assert.equal(parts[0].from, '2026-01-01', '先頭は元の開始日');
    assert.equal(parts.at(-1)!.to, '2026-06-30', '末尾は元の終了日');
    /* No gaps and no overlaps, or days go missing between the pieces. */
    for (let i = 1; i < parts.length; i++) {
      const prevEnd = Date.parse(`${parts[i - 1].to}T00:00:00Z`);
      const thisStart = Date.parse(`${parts[i].from}T00:00:00Z`);
      assert.equal(thisStart - prevEnd, 86400000, '区間の継ぎ目に抜けも重複もない');
    }
  }
  /* Exactly 62 days must NOT split — an off-by-one here doubles every request. */
  assert.equal(chunkRanges([{ from: '2026-01-01', to: '2026-03-03' }]).length, 1,
    'ちょうど62日は分割しない');

  /* ── daysIn — the rows the approver sees ──────────────────────────────────── */
  assert.deepEqual(daysIn([{ from: '2026-05-07', to: '2026-05-09' }]),
    ['2026-05-07', '2026-05-08', '2026-05-09']);
  assert.deepEqual(
    daysIn([{ from: '2026-05-07', to: '2026-05-08' }, { from: '2026-05-08', to: '2026-05-09' }]),
    ['2026-05-07', '2026-05-08', '2026-05-09'], '重なった日は1行だけ');
  assert.deepEqual(daysIn([]), []);
  assert.deepEqual(daysIn([{ from: '2026-02-28', to: '2026-03-01' }]),
    ['2026-02-28', '2026-03-01'], '2026年は閏年ではない');

  console.log('kotDates: all checks passed');
}

main();
