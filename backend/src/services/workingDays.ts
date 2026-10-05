/**
 * 所定労働日数 — counting working days against the 会社休日 calendar.
 *
 * This is the thing migrations 106 and 107 refused to guess at:
 *
 *   "Counting weekdays only would be wrong in any month containing a holiday,
 *    and these numbers are divisors for a payment."
 *
 * So it counts weekdays MINUS the dates in `company_holidays`, and the range it
 * walks comes from payPeriod.payPeriodRange() — 前月21日〜当月20日 — so the boundary
 * rule still lives in exactly one place.
 *
 * Mirrored in frontend/src/utils/workingDays.ts for the live preview. The server
 * value is the record; the client's is a convenience, same as every other computed
 * field here.
 */
import type pg from 'pg';

/**
 * The calendar as two sets: days that are NOT worked, and weekend days that ARE.
 *
 * `workdays` exists because the weekend is a RULE, not data — and a company that
 * works a Saturday needs that day counted, or 所定労働日数 comes out one short and
 * the 支給額 divisor with it.
 */
export interface Calendar {
  /** 祝日 + 会社休日 — never worked. */
  holidays: ReadonlySet<string>;
  /** 土日出勤 — a Sat/Sun that IS worked. Beats the weekend rule. */
  workdays: ReadonlySet<string>;
}

/**
 * Precedence, most specific first:
 *   1. an explicit 土日出勤 is worked, whatever day of the week it is
 *   2. an explicit 祝日 / 会社休日 is not
 *   3. otherwise, Mon-Fri is worked and Sat/Sun is not
 *
 * 1 beats 2 only in the sense that a date cannot hold both — the table's primary
 * key is the date, so a day is one kind or none.
 */
export function isWorkingDay(ymd: string, cal: Calendar): boolean {
  if (cal.workdays.has(ymd)) return true;
  if (cal.holidays.has(ymd)) return false;
  /* Parsed as UTC so the answer never depends on the server's timezone — a date
     string has no time, and local parsing would shift it across a day boundary
     for anyone east or west of the machine. */
  const d = new Date(`${ymd}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return false;
  const dow = d.getUTCDay();
  return dow !== 0 && dow !== 6;
}

/**
 * Working days in `[from, to]` — both ends INCLUSIVE, because 前月21日〜当月20日 is
 * an inclusive period and the 20th is a working day like any other.
 *
 * `holidays` is a set of 'YYYY-MM-DD'. A holiday that falls on a weekend is not
 * subtracted twice: the weekend check already excluded it.
 */
export function countWorkingDays(from: string, to: string, cal: Calendar): number {
  const start = new Date(`${from}T00:00:00Z`);
  const end   = new Date(`${to}T00:00:00Z`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return 0;
  if (end < start) return 0;

  let n = 0;
  for (const d = new Date(start); d <= end; d.setUTCDate(d.getUTCDate() + 1)) {
    if (isWorkingDay(d.toISOString().slice(0, 10), cal)) n += 1;
  }
  return n;
}

/**
 * Working days BEFORE a change takes effect — `[from, changeDate)`, end exclusive.
 *
 * The change date itself belongs to the new commute, which is what makes
 * 変更後の日数 = 所定労働日数 − 変更前の日数 add up. The GAS walks the same period
 * asking "is this a working day, and is it before the change date?".
 */
export function countWorkingDaysBefore(
  from: string, changeDate: string, cal: Calendar,
): number {
  const change = new Date(`${changeDate}T00:00:00Z`);
  if (Number.isNaN(change.getTime())) return 0;
  change.setUTCDate(change.getUTCDate() - 1);
  return countWorkingDays(from, change.toISOString().slice(0, 10), cal);
}

/** The calendar rows in a range, split by what they mean. */
export async function loadCalendar(
  client: pg.PoolClient, from: string, to: string,
): Promise<Calendar> {
  const r = await client.query(
    `SELECT to_char(holiday_date, 'YYYY-MM-DD') AS d, kind
       FROM company_holidays
      WHERE holiday_date BETWEEN $1::date AND $2::date`,
    [from, to],
  );
  const holidays = new Set<string>();
  const workdays = new Set<string>();
  for (const row of r.rows as { d: string; kind: string }[]) {
    (row.kind === 'WORKDAY' ? workdays : holidays).add(row.d);
  }
  return { holidays, workdays };
}
