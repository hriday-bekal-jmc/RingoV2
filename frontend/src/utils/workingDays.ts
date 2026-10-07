/**
 * Mirror of backend/src/services/workingDays.ts.
 *
 * The server value is the record — applyComputedFormData recomputes every day count
 * on write and that number is what gets stored. This copy exists so the figure moves
 * as the applicant picks dates, the same arrangement payPeriod.ts already uses.
 *
 * Two callers:
 *   • ComputedNumberDisplay — the live 日数 preview for `date_diff_excludes`
 *   • HolidayCalendar       — 所定労働日 N日 in the admin month grid
 *
 * The second is why this is a module rather than ten lines inside the input: the
 * admin grid had its own copy of the precedence rule, so "which days count" was
 * written down three times across the two sides. Now it is once per side.
 *
 * Keep in step with the server file. If the precedence changes there, it changes
 * here — and the backend's workingDays.test.ts is the one that decides.
 */

/** The kinds that make a day not count. 土日出勤 is an override, not an exclusion. */
export type DayExclusion = 'WEEKEND' | 'PUBLIC' | 'COMPANY';

/** 所定労働日数 — everything off. */
export const WORKING_DAYS: readonly DayExclusion[] = ['WEEKEND', 'PUBLIC', 'COMPANY'];

export interface Calendar {
  holidays: ReadonlyMap<string, 'PUBLIC' | 'COMPANY'>;
  workdays: ReadonlySet<string>;
}

export const EMPTY_CALENDAR: Calendar = { holidays: new Map(), workdays: new Set() };

/**
 * Precedence, most specific first:
 *   1. a 土日出勤 counts — but only where weekends are excluded at all; on 暦日 the
 *      day already counted and the override must not add a second one
 *   2. a 祝日 / 会社休日 does not, IF the basis excludes that kind
 *   3. otherwise Sat/Sun drops when WEEKEND is excluded; weekdays always count
 *
 * UTC throughout — a date string has no time, and local parsing would shift it a
 * day for anyone east or west of the server.
 */
export function countsAsDay(
  ymd: string, cal: Calendar, excludes: readonly DayExclusion[],
): boolean {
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

/** Days in `[from, to]`, both ends inclusive. Same span bound as the server. */
export function countDays(
  from: string, to: string, cal: Calendar, excludes: readonly DayExclusion[],
): number {
  const start = new Date(`${from}T00:00:00Z`);
  const end   = new Date(`${to}T00:00:00Z`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return 0;
  if (end < start) return 0;
  if (end.getTime() - start.getTime() > 3660 * 86400000) return 0;

  let n = 0;
  for (const d = new Date(start); d <= end; d.setUTCDate(d.getUTCDate() + 1)) {
    if (countsAsDay(d.toISOString().slice(0, 10), cal, excludes)) n += 1;
  }
  return n;
}

/** The API shape of GET /commute/calendar, turned into the sets above. */
export function toCalendar(
  raw: { holidays?: [string, 'PUBLIC' | 'COMPANY'][]; workdays?: string[] } | undefined,
): Calendar {
  if (!raw) return EMPTY_CALENDAR;
  return { holidays: new Map(raw.holidays ?? []), workdays: new Set(raw.workdays ?? []) };
}

/** 暦日 label for an exclusion set — used by the form builder and helper text. */
export function basisLabel(ex: readonly DayExclusion[] | undefined, en = false): string {
  if (!ex?.length) return en ? 'calendar days' : '暦日';
  const all = (['WEEKEND', 'PUBLIC', 'COMPANY'] as const).every((k) => ex.includes(k));
  if (all) return en ? 'working days' : '所定労働日';
  if (ex.length === 1 && ex[0] === 'WEEKEND') return en ? 'weekdays' : '平日';
  return en ? 'custom basis' : 'カスタム';
}
