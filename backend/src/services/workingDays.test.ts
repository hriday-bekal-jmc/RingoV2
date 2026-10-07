/**
 * Self-check: 所定労働日数 / 変更前の日数.
 * Run: npx tsx src/services/workingDays.test.ts   (exits non-zero on failure)
 *
 * These two numbers are DIVISORS in 支給額:
 *
 *   ceil(old_monthly * days_before / scheduled) + ceil(new_monthly * days_after / scheduled)
 *
 * so an off-by-one does not look like a bug — it looks like a slightly different
 * payment. Migrations 106 and 107 left both hand-entered rather than count weekdays
 * and be wrong in any month with a holiday; this is what replaced that, so the
 * holiday handling is the part worth pinning.
 */
import assert from 'node:assert/strict';
import {
  countDays, countWorkingDays, countWorkingDaysBefore, isWorkingDay,
  EMPTY_CALENDAR, type Calendar,
} from './workingDays';
import { payPeriodRange } from './payPeriod';

/** No calendar rows at all — weekends still apply. */
const none = EMPTY_CALENDAR;
/** 会社休日 — the kind an admin adds by hand. */
const off  = (...d: string[]): Calendar =>
  ({ holidays: new Map(d.map((x) => [x, 'COMPANY' as const])), workdays: new Set<string>() });
/** 祝日 — the seeded kind, separately excludable from 会社休日. */
const pub  = (...d: string[]): Calendar =>
  ({ holidays: new Map(d.map((x) => [x, 'PUBLIC' as const])), workdays: new Set<string>() });
/** Only 土日出勤 overrides. */
const on   = (...d: string[]): Calendar =>
  ({ holidays: new Map(), workdays: new Set(d) });

function main(): void {
  /* ── Weekends ─────────────────────────────────────────────────────────────── */
  assert.equal(isWorkingDay('2026-07-06', none), true,  'Monday');
  assert.equal(isWorkingDay('2026-07-10', none), true,  'Friday');
  assert.equal(isWorkingDay('2026-07-11', none), false, 'Saturday');
  assert.equal(isWorkingDay('2026-07-12', none), false, 'Sunday');

  /* ── A full 月度 with no holidays ─────────────────────────────────────────── */
  /* 2026-06-21 (Sun) 〜 2026-07-20 (Mon). */
  const plain = countWorkingDays('2026-06-21', '2026-07-20', none);
  assert.equal(plain, 21, 'weekdays in 2026年7月度');

  /* ── The same period WITH 海の日 on 2026-07-20 ────────────────────────────── */
  const umi = off('2026-07-20');
  assert.equal(countWorkingDays('2026-06-21', '2026-07-20', umi), 20,
    'a holiday on the LAST day of the period must be subtracted');

  /* ── A holiday on a weekend must NOT be subtracted twice ──────────────────── */
  /* 2026-05-03 憲法記念日 is a Sunday — already excluded as a weekend. */
  const span = { from: '2026-04-21', to: '2026-05-20' };
  const weekendsOnly = countWorkingDays(span.from, span.to, none);
  assert.equal(
    countWorkingDays(span.from, span.to, off('2026-05-03')),
    weekendsOnly,
    'a Sunday holiday changes nothing — it was never a working day',
  );
  /* …while its 振替休日 on Wednesday 2026-05-06 does. */
  assert.equal(
    countWorkingDays(span.from, span.to, off('2026-05-06')),
    weekendsOnly - 1,
    'the 振替休日 is a weekday and must be subtracted',
  );

  /* ── Both ends inclusive ──────────────────────────────────────────────────── */
  assert.equal(countWorkingDays('2026-07-06', '2026-07-06', none), 1, 'one working day');
  assert.equal(countWorkingDays('2026-07-11', '2026-07-11', none), 0, 'one Saturday');
  assert.equal(countWorkingDays('2026-07-06', '2026-07-10', none), 5, 'Mon-Fri inclusive');

  /* ── 変更前の日数 is end-EXCLUSIVE ────────────────────────────────────────── */
  /* The change date belongs to the NEW commute, which is what makes
     変更後 = 所定労働日数 − 変更前 add up rather than double-count the day. */
  assert.equal(countWorkingDaysBefore('2026-07-06', '2026-07-10', none), 4,
    'Mon-Thu, not counting Friday itself');
  assert.equal(countWorkingDaysBefore('2026-07-06', '2026-07-06', none), 0,
    'a change on the first day means no days before it');

  /* THE INVARIANT the 支給額 formula depends on. */
  const range = payPeriodRange('2026-07-10');
  assert.ok(range, 'payPeriodRange must resolve');
  const holidays = off('2026-07-20');
  const scheduled = countWorkingDays(range!.start, range!.end, holidays);
  const before    = countWorkingDaysBefore(range!.start, '2026-07-10', holidays);
  const after     = scheduled - before;
  assert.ok(after >= 0, '変更後の日数 must never be negative');
  assert.equal(before + after, scheduled, '変更前 + 変更後 must equal 所定労働日数');

  /* ── The 月度 boundary: the 21st rolls into the next period ───────────────── */
  assert.deepEqual(payPeriodRange('2026-07-20'), { start: '2026-06-21', end: '2026-07-20' });
  assert.deepEqual(payPeriodRange('2026-07-21'), { start: '2026-07-21', end: '2026-08-20' });
  /* A change ON the first day of its own period: everything is "after". */
  const r2 = payPeriodRange('2026-07-21')!;
  assert.equal(countWorkingDaysBefore(r2.start, '2026-07-21', none), 0);

  /* ── Junk resolves to 0 rather than throwing or looping ───────────────────── */
  assert.equal(countWorkingDays('not-a-date', '2026-07-20', none), 0);
  assert.equal(countWorkingDays('2026-07-20', 'not-a-date', none), 0);
  assert.equal(countWorkingDays('2026-07-20', '2026-06-21', none), 0, 'reversed range');
  assert.equal(countWorkingDaysBefore('2026-06-21', 'nope', none), 0);
  assert.equal(isWorkingDay('nonsense', none), false);

  /* ── 土日出勤: a weekend that IS worked ───────────────────────────────────── */
  /* The weekend is a RULE, not data, so without an explicit override a company
     that works a Saturday is counted one day short — and that day is a divisor. */
  assert.equal(isWorkingDay('2026-07-11', none), false, 'Saturday, normally off');
  assert.equal(isWorkingDay('2026-07-11', on('2026-07-11')), true, '…but worked when declared');

  const satWorked = on('2026-07-11');
  assert.equal(countWorkingDays('2026-07-06', '2026-07-12', none), 5, 'Mon-Fri only');
  assert.equal(countWorkingDays('2026-07-06', '2026-07-12', satWorked), 6, 'plus the worked Saturday');

  /* A WORKDAY on a weekday is a no-op — it was already working. */
  assert.equal(
    countWorkingDays('2026-07-06', '2026-07-10', on('2026-07-08')), 5,
    'declaring a Wednesday as worked changes nothing',
  );

  /* 変更前の日数 honours the override too, or the two halves stop adding up. */
  assert.equal(countWorkingDaysBefore('2026-07-06', '2026-07-13', none), 5);
  assert.equal(countWorkingDaysBefore('2026-07-06', '2026-07-13', satWorked), 6);

  /* A date is ONE kind — the table's PK is the date — so holidays and workdays
     cannot both claim it. If a caller builds a calendar that does, the override
     wins, which is the safer way round: it counts a day rather than losing one. */
  assert.equal(
    isWorkingDay('2026-07-11', {
      holidays: new Map([['2026-07-11', 'COMPANY' as const]]),
      workdays: new Set(['2026-07-11']),
    }),
    true,
    'a contradictory calendar resolves to worked, not lost',
  );

  /* ── The exclusion set ─────────────────────────────────────────────────── */
  /* Mon 7/6 → Sun 7/12: 7 calendar days, 5 weekdays. 7/8 is a Wednesday, used as
     the 祝日 / 会社休日 in these cases so the holiday and weekend rules cannot be
     confused for one another. */
  const WK = { from: '2026-07-06', to: '2026-07-12' };
  const d = (cal: Calendar, ex: ('WEEKEND' | 'PUBLIC' | 'COMPANY')[]) =>
    countDays(WK.from, WK.to, cal, ex);

  /* THE DEFAULT. An empty set is 暦日 — this is what every schema without the prop
     gets, and it must equal the plain (to - from) + 1 the old code did. */
  assert.equal(d(none, []), 7, '暦日: every day counts');
  assert.equal(d(pub('2026-07-08'), []), 7, '暦日 ignores the calendar entirely');

  assert.equal(d(none, ['WEEKEND']), 5, '平日: Mon-Fri');
  assert.equal(d(pub('2026-07-08'), ['WEEKEND']), 5,
    '平日 counts 祝日 — PUBLIC is not excluded');

  /* The two single-kind bases. These are the combinations a mode enum could not
     express without growing a rung each. */
  assert.equal(d(pub('2026-07-08'), ['WEEKEND', 'PUBLIC']), 4, '祝日 dropped');
  assert.equal(d(pub('2026-07-08'), ['WEEKEND', 'COMPANY']), 5,
    '会社休日 excluded, but 7/8 is a 祝日 — still counts');
  assert.equal(d(off('2026-07-08'), ['WEEKEND', 'COMPANY']), 4, '会社休日 dropped');
  assert.equal(d(off('2026-07-08'), ['WEEKEND', 'PUBLIC']), 5,
    '祝日 excluded, but 7/8 is a 会社休日 — still counts');

  /* All three = 所定労働日, and must agree with countWorkingDays. */
  const all = ['WEEKEND', 'PUBLIC', 'COMPANY'] as const;
  assert.equal(d(off('2026-07-08'), [...all]), 4);
  assert.equal(d(off('2026-07-08'), [...all]),
    countWorkingDays(WK.from, WK.to, off('2026-07-08')),
    'countWorkingDays is the all-exclusions case, not a second rule');

  /* A 土日出勤 re-adds its day — but only where weekends were dropped. On 暦日
     the day was already counted and the override must not double it. */
  assert.equal(d(on('2026-07-11'), ['WEEKEND']), 6, 'worked Saturday added back');
  assert.equal(d(on('2026-07-11'), []), 7, '暦日: override is a no-op, not a 9th day');

  /* A holiday that lands on a weekend is not subtracted twice. 7/12 is a Sunday. */
  assert.equal(d(off('2026-07-12'), [...all]), 5,
    'a 会社休日 on a Sunday costs nothing extra');

  /* The span bound. Both ends come from a form, and countDays loops a day at a
     time — without this a single submission walks millions of iterations. */
  assert.equal(countDays('2000-01-01', '9999-12-31', none, ['WEEKEND']), 0,
    'absurd span refused rather than walked');
  assert.equal(countDays('2026-07-06', '2036-07-05', none, []) > 0, true,
    'ten years is still inside the bound');

  console.log('workingDays: all checks passed');
}

main();
