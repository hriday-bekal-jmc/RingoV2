/**
 * Counting days against the 会社休日 calendar.
 *
 * This is the thing migrations 106 and 107 refused to guess at:
 *
 *   "Counting weekdays only would be wrong in any month containing a holiday,
 *    and these numbers are divisors for a payment."
 *
 * ── WHY AN EXCLUSION SET AND NOT A MODE ──────────────────────────────────────
 * 所定労働日数 wants weekends, 祝日 and 会社休日 all gone. 出張日数 wants none of them
 * gone — a 出張 over a weekend is still three days away from home. 休暇申請 wants
 * something in between, and the next form will want a combination nobody has
 * written down yet.
 *
 * Expressing that as a named mode means a ladder — 暦日 / 平日 / 営業日 / 所定労働日 —
 * that is missing a rung the moment someone wants 祝日 counted but 会社休日 not. So
 * the basis is a SET of what does not count, which covers all eight combinations
 * with no ladder to extend. Empty set = 暦日, every day counts, which is what every
 * schema without the prop already does.
 *
 * 土日出勤 (WORKDAY) is not in the set. It re-adds a weekend day whenever WEEKEND is
 * excluded, and means nothing when it is not — that is the whole point of migration
 * 118, not a basis to choose between.
 *
 * Mirrored in frontend/src/utils/workingDays.ts for the live preview. The server
 * value is the record; the client's is a convenience, same as every other computed
 * field here.
 */
import type pg from 'pg';

/** The kinds that make a day not count. 土日出勤 is an override, not an exclusion. */
export type DayExclusion = 'WEEKEND' | 'PUBLIC' | 'COMPANY';

/** 所定労働日数 — everything off. The basis commuteRoutes and 通勤変更届 count by. */
export const WORKING_DAYS: readonly DayExclusion[] = ['WEEKEND', 'PUBLIC', 'COMPANY'];

/**
 * The calendar: what each dated row means.
 *
 * `holidays` is a Map rather than a Set because PUBLIC and COMPANY are separately
 * excludable — a form may count 祝日 and skip 会社休日. `.has()` still reads the same,
 * so the "is this day off at all" question costs nothing extra.
 *
 * `workdays` exists because the weekend is a RULE, not data — and a company that
 * works a Saturday needs that day counted, or 所定労働日数 comes out one short and
 * the 支給額 divisor with it.
 */
export interface Calendar {
  /** 祝日 / 会社休日, by kind — never worked unless the basis counts that kind. */
  holidays: ReadonlyMap<string, 'PUBLIC' | 'COMPANY'>;
  /** 土日出勤 — a Sat/Sun that IS worked. Beats the weekend rule. */
  workdays: ReadonlySet<string>;
}

/**
 * Does `ymd` count, given a basis?
 *
 * Precedence, most specific first:
 *   1. an explicit 土日出勤 counts — but only when weekends are excluded at all;
 *      on a 暦日 basis every day already counts and the override is a no-op
 *   2. an explicit 祝日 / 会社休日 does not, IF the basis excludes that kind
 *   3. otherwise Sat/Sun does not when WEEKEND is excluded, and weekdays always do
 *
 * A day cannot be both a holiday and a 土日出勤 — the table's primary key is the
 * date, so it holds one kind or none.
 */
export function countsAsDay(
  ymd: string, cal: Calendar, excludes: readonly DayExclusion[],
): boolean {
  /* Parsed as UTC so the answer never depends on the server's timezone — a date
     string has no time, and local parsing would shift it across a day boundary
     for anyone east or west of the machine. */
  const d = new Date(`${ymd}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return false;

  const noWeekend = excludes.includes('WEEKEND');
  if (noWeekend && cal.workdays.has(ymd)) return true;

  const kind = cal.holidays.get(ymd);
  if (kind && excludes.includes(kind)) return false;

  if (!noWeekend) return true;
  const dow = d.getUTCDay();
  return dow !== 0 && dow !== 6;
}

/** 所定労働日数's question: is this day worked? Every exclusion on. */
export function isWorkingDay(ymd: string, cal: Calendar): boolean {
  return countsAsDay(ymd, cal, WORKING_DAYS);
}

/**
 * Days in `[from, to]` — both ends INCLUSIVE, because 前月21日〜当月20日 is an
 * inclusive period and the 20th is a day like any other, and because 出張日数 counts
 * both the 出発日 and the 帰着日.
 *
 * A holiday that falls on a weekend is not subtracted twice: the weekend check
 * already excluded it.
 */
export function countDays(
  from: string, to: string, cal: Calendar, excludes: readonly DayExclusion[],
): number {
  const start = new Date(`${from}T00:00:00Z`);
  const end   = new Date(`${to}T00:00:00Z`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return 0;
  if (end < start) return 0;
  /* This loops a day at a time, and both ends come from a form. `9999-12-31` is a
     valid date string, so without a bound one submission spins 3.6M iterations on
     every write. Ten years is far past any 出張 or 休暇 and keeps the walk cheap;
     beyond it the span is nonsense, and 0 is the same answer an inverted range
     already gives. */
  if (end.getTime() - start.getTime() > 3660 * 86400000) return 0;

  let n = 0;
  for (const d = new Date(start); d <= end; d.setUTCDate(d.getUTCDate() + 1)) {
    if (countsAsDay(d.toISOString().slice(0, 10), cal, excludes)) n += 1;
  }
  return n;
}

/** countDays on the 所定労働日 basis. */
export function countWorkingDays(from: string, to: string, cal: Calendar): number {
  return countDays(from, to, cal, WORKING_DAYS);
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

/** An empty calendar — weekends still apply, nothing else does. */
export const EMPTY_CALENDAR: Calendar = { holidays: new Map(), workdays: new Set() };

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
  const holidays = new Map<string, 'PUBLIC' | 'COMPANY'>();
  const workdays = new Set<string>();
  for (const row of r.rows as { d: string; kind: string }[]) {
    if (row.kind === 'WORKDAY') workdays.add(row.d);
    else holidays.set(row.d, row.kind === 'PUBLIC' ? 'PUBLIC' : 'COMPANY');
  }
  return { holidays, workdays };
}
