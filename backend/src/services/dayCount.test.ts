/**
 * Self-check: 休暇申請's 合計日数, including half days.
 * Run: npx tsx src/services/dayCount.test.ts   (exits non-zero on failure)
 *
 * 合計日数 is the number a leave balance is debited by, so an off-by-half here is an
 * off-by-half in someone's remaining 有休 — it belongs in a test rather than in a
 * click-through.
 *
 * Two things are being pinned:
 *
 *  1. THE HALF DAYS. 取得単位 (`half_mode_field`) names WHICH end is the half rather
 *     than just saying one of them is — 「午前休 / 2.5日」 on a three-day request does
 *     not tell an approver which day was short. `start` and `end` cost 0.5 each,
 *     `both` costs 1.0.
 *
 *     AM-vs-PM on a single day still works because 開始日 = 終了日 there: naming the
 *     start day means from noon (午後休), naming the end day means until noon (午前休).
 *
 *     That same collapse is the trap. On a one-day span the day named is the same day
 *     either way, so ANY half mode means 0.5 — `both` must NOT subtract twice and
 *     leave 0, which would read as "no leave taken".
 *
 *  2. THAT NOTHING ELSE MOVED. date_diff is shared by four templates — 出張日数 in
 *     002/010, 在宅 in 096, and this form. The subtraction is opt-in, so a schema
 *     declaring no `half_mode_field` must still produce whole days no matter what
 *     other fields hold. That assertion is the point of the last case.
 *
 * Mirrors frontend/src/components/forms/StandardInput.tsx ComputedNumberDisplay, which
 * runs the same arithmetic for the live display. The server value is authoritative.
 */
import assert from 'node:assert/strict';
import { applyComputedFormData } from './formValidation';
import { EMPTY_CALENDAR, type Calendar } from './workingDays';

/* A miniature of LEAVE_REQUEST's period_group after migration 110. */
const LEAVE = {
  fields: [
    { name: 'leave_type', type: 'select', label: '休暇区分' },
    { name: 'start_date', type: 'date', label: '開始日' },
    { name: 'end_date', type: 'date', label: '終了日', default_from: 'start_date' },
    { name: 'total_days', type: 'number', label: '合計日数', computed: true,
      date_diff_from: 'start_date', date_diff_to: 'end_date',
      half_mode_field: 'half_mode' },
    { name: 'half_mode', type: 'select', label: '取得単位',
      conditional_on: { field: 'leave_type', equals: 'paid' } },
  ],
};

/* 出張 shape: same date_diff rule, NO half_mode_field declared. */
const TRIP = {
  fields: [
    { name: 'departure_date', type: 'date', label: '出発日' },
    { name: 'return_date', type: 'date', label: '帰着日' },
    { name: 'half_mode', type: 'select', label: '取得単位' },
    { name: 'trip_duration', type: 'number', label: '出張日数', computed: true,
      date_diff_from: 'departure_date', date_diff_to: 'return_date' },
  ],
};

/** `mode` is 取得単位: 'full' | 'start' | 'end' | 'both', or undefined to omit. */
const days = (start: string, end: string, mode?: string): unknown =>
  applyComputedFormData(LEAVE, {
    leave_type: 'paid', start_date: start, end_date: end,
    ...(mode === undefined ? {} : { half_mode: mode }),
  }).total_days;

function main(): void {
  /* ── Multi-day: which end is the half ─────────────────────────────────────── */
  assert.equal(days('2026-07-01', '2026-07-03', 'full'), 3, '3日すべて全日');
  assert.equal(days('2026-07-01', '2026-07-03', 'start'), 2.5, '開始日の午後から');
  assert.equal(days('2026-07-01', '2026-07-03', 'end'), 2.5, '終了日の午前まで');
  assert.equal(days('2026-07-01', '2026-07-03', 'both'), 2.0, '両端が半休');
  /* Two days, both ends half = one whole day of leave. */
  assert.equal(days('2026-07-01', '2026-07-02', 'both'), 1.0, '2日で両端半休');

  /* ── Single day: 開始日 = 終了日, so naming either end halves THAT day ────── */
  assert.equal(days('2026-07-01', '2026-07-01', 'start'), 0.5, '1日の午後休');
  assert.equal(days('2026-07-01', '2026-07-01', 'end'), 0.5, '1日の午前休');
  /* THE TRAP: `both` names the same day twice. Subtracting twice would give 0 and
     read as "no leave taken" — the one wrong answer that looks like a valid one. */
  assert.equal(days('2026-07-01', '2026-07-01', 'both'), 0.5, 'never 0 on a single day');

  /* ── 全日 and "not chosen" must both mean whole days ──────────────────────── */
  assert.equal(days('2026-07-01', '2026-07-01', 'full'), 1);
  assert.equal(days('2026-07-01', '2026-07-01', ''), 1, 'empty is not a half');
  assert.equal(days('2026-07-01', '2026-07-01'), 1, 'absent is not a half');
  assert.equal(days('2026-07-01', '2026-07-01', 'nonsense'), 1, 'an unknown mode is not a half');

  /* Switching 休暇区分 away from 有休 clears 取得単位 on the client, so the server sees
     no value and a half cannot survive the switch. This is what makes 「有休 only」
     free: there is no second rule keying on leave_type. */
  assert.equal(
    applyComputedFormData(LEAVE, {
      leave_type: 'doron', start_date: '2026-07-01', end_date: '2026-07-01',
    }).total_days, 1, 'ドロン cannot be a half day');

  /* ── Edges ────────────────────────────────────────────────────────────────── */
  /* Inverted range clamps at 0 — never -0.5, which would read as a credit. */
  assert.equal(days('2026-07-03', '2026-07-01', 'both'), 0, 'inverted range stays 0');
  /* A blank date leaves the field alone rather than writing a wrong number. */
  assert.equal(days('', '2026-07-03', 'start'), undefined, 'no dates, no value');
  /* A long span takes 0.5 off the named end only — not off every day. */
  assert.equal(days('2026-07-01', '2026-07-31', 'start'), 30.5, 'one half, one end');
  /* Month and year boundaries, since Date.parse does the arithmetic. */
  assert.equal(days('2026-02-27', '2026-03-02', 'full'), 4, 'crosses a month end');
  assert.equal(days('2026-12-31', '2027-01-01', 'end'), 1.5, 'crosses a year end');

  /* ── The client is not trusted ────────────────────────────────────────────── */
  assert.equal(
    applyComputedFormData(LEAVE, {
      leave_type: 'paid', start_date: '2026-07-01', end_date: '2026-07-01',
      half_mode: 'start', total_days: 99,
    }).total_days, 0.5, 'a posted total_days is overwritten');

  /* ── The other three date_diff templates are untouched ────────────────────── */
  const trip = applyComputedFormData(TRIP, {
    departure_date: '2026-07-01', return_date: '2026-07-03', half_mode: 'both',
  });
  assert.equal(trip.trip_duration, 3,
    'a schema declaring no half_mode_field counts whole days even when a sibling says both');

  /* ── date_diff_excludes ─────────────────────────────────────────────── */
  /* Mon 7/6 → Sun 7/12. 7/8 is a Wednesday, so a holiday on it cannot be mistaken
     for the weekend rule firing. */
  const CAL: Calendar = {
    holidays: new Map([['2026-07-08', 'PUBLIC'], ['2026-07-09', 'COMPANY']]),
    workdays: new Set(['2026-07-11']),
  };
  const withEx = (ex?: ('WEEKEND' | 'PUBLIC' | 'COMPANY')[]) => ({
    fields: [
      { name: 'start_date', type: 'date', label: '開始日' },
      { name: 'end_date', type: 'date', label: '終了日' },
      { name: 'n', type: 'number', label: '日数', computed: true,
        date_diff_from: 'start_date', date_diff_to: 'end_date',
        ...(ex ? { date_diff_excludes: ex } : {}) },
    ],
  });
  const count = (ex?: ('WEEKEND' | 'PUBLIC' | 'COMPANY')[], cal: Calendar = CAL) =>
    applyComputedFormData(
      withEx(ex), { start_date: '2026-07-06', end_date: '2026-07-12' }, { _calendar: cal },
    ).n;

  /* THE REGRESSION GUARD. No prop at all, and an empty array, must both be 暦日 —
     this is what the four templates that predate the prop compute, and a change
     here is a change to every 出張日数 already approved. */
  assert.equal(count(undefined), 7, 'no prop = 暦日, unchanged');
  assert.equal(count([]), 7, 'empty set = 暦日');
  /* …and 暦日 must not even consult the calendar. */
  assert.equal(count(undefined, EMPTY_CALENDAR), 7, '暦日 needs no calendar');

  assert.equal(count(['WEEKEND']), 6, '平日 5, plus the 土日出勤');
  assert.equal(count(['WEEKEND', 'PUBLIC']), 5, '祝日 7/8 dropped');
  assert.equal(count(['WEEKEND', 'COMPANY']), 5, '会社休日 7/9 dropped, 祝日 kept');
  assert.equal(count(['WEEKEND', 'PUBLIC', 'COMPANY']), 4, '所定労働日');
  /* PUBLIC alone, weekends counted — the combination a mode enum has no rung for. */
  assert.equal(count(['PUBLIC']), 6, '祝日 only');

  /* No context at all. A write path that passed none falls back to 暦日-with-weekends
     rather than 0 — an overcount gets reported, a silent zero does not. */
  assert.equal(
    applyComputedFormData(
      withEx(['WEEKEND', 'PUBLIC', 'COMPANY']),
      { start_date: '2026-07-06', end_date: '2026-07-12' },
    ).n, 5, 'no calendar still counts weekdays, never 0');

  /* The calendar is CONSUMED, never stored — writing it into form_data would put the
     whole holiday table in every application row. */
  const out = applyComputedFormData(
    withEx(['WEEKEND']), { start_date: '2026-07-06', end_date: '2026-07-12' }, { _calendar: CAL },
  );
  assert.equal('_calendar' in out, false, '_calendar never reaches form_data');

  /* Half days are orthogonal to the basis — one subtraction, applied after. */
  const halfWorking = applyComputedFormData({
    fields: [
      { name: 'start_date', type: 'date', label: '開始日' },
      { name: 'end_date', type: 'date', label: '終了日' },
      { name: 'half_mode', type: 'select', label: '取得単位' },
      { name: 'n', type: 'number', label: '日数', computed: true,
        date_diff_from: 'start_date', date_diff_to: 'end_date',
        half_mode_field: 'half_mode',
        date_diff_excludes: ['WEEKEND', 'PUBLIC', 'COMPANY'] as const as ('WEEKEND' | 'PUBLIC' | 'COMPANY')[] },
    ],
  }, { start_date: '2026-07-06', end_date: '2026-07-12', half_mode: 'start' }, { _calendar: CAL });
  assert.equal(halfWorking.n, 3.5, '4 所定労働日 with a half start');

  console.log('dayCount: all checks passed');
}

main();
