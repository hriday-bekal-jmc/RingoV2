/**
 * Every server-supplied formula variable, built in ONE place.
 *
 * ── WHY THIS EXISTS ───────────────────────────────────────────────────────────
 * `applyComputedFormData` takes an optional `context` argument holding the values a
 * client must not be able to supply — `_daily_rate` and, from the 通勤手当 work, the
 * commute cap and band amount. Before this module, each write path built that object
 * by hand, and the three settlement paths did while the four 稟議 paths did not.
 *
 * That asymmetry is dangerous rather than merely untidy, because of how the formula
 * engine fails:
 *
 *   • `evalFormula` substitutes an UNKNOWN variable with `0` and the whole evaluation
 *     is wrapped in a try/catch that also returns `0`. A missing context value does
 *     not throw, does not warn, and does not leave the field alone.
 *   • `applyComputedFormData` OVERWRITES computed fields. So omitting the context does
 *     not skip the 日当 — it rewrites 日当合計 to 0, and every total that references it
 *     collapses too, including the amount_field accounting pays from.
 *
 * That already happened once: 精算の再提出 after a 差し戻し omitted the rate, and a
 * correct settlement silently zeroed itself on resubmission.
 *
 * So the rule is: no route builds a context literal. Every call to
 * applyComputedFormData on a write path takes the result of this function, and the
 * question "does this path pass a context?" has exactly one answer.
 *
 * ── WHY IT TAKES `data` ───────────────────────────────────────────────────────
 * Not every server value depends only on who the applicant is. The 通勤手当 band is a
 * function of the distance ON THE FORM, so the lookup needs the submitted data. It
 * still cannot be spoofed: the resolved amount is computed here from the raw distance
 * and merged AFTER the whitelist, so a client that posts `_commute_allowance` directly
 * is overwritten regardless of how the object is built.
 */
import type pg from 'pg';
import type { ComputeContext } from './formValidation';
import { parseDistanceKm, resolveCommuteRates } from './commuteRates';
import { payPeriodRange } from './payPeriod';
import { countWorkingDays, countWorkingDaysBefore, loadCalendar } from './workingDays';

/**
 * The applicant's own 日当 (yen/day).
 *
 * Migration 103 made `users.daily_allowance_rate` NOT NULL DEFAULT 2000, so a missing
 * row means the user is gone — not that a default is wanted. Returning 0 in that case
 * is deliberate: an underpayment gets reported, an invented rate does not.
 */
async function applicantDailyRate(client: pg.PoolClient, applicantId: string): Promise<number> {
  const r = await client.query(
    `SELECT daily_allowance_rate::int AS daily_rate FROM users WHERE id = $1`,
    [applicantId],
  );
  return (r.rows[0]?.daily_rate as number | undefined) ?? 0;
}

/**
 * Build the context for one write.
 *
 * `data` is the raw submitted form_data / settlement_data — untrusted, read only to
 * derive values the server then computes itself.
 */
export async function buildComputeContext(
  client: pg.PoolClient,
  applicantId: string,
  data: Record<string, unknown> | undefined,
): Promise<ComputeContext> {
  /* `home_distance` is 通勤変更届's own field name. Reading it by name here rather
     than from a schema prop keeps the lookup to one query on every form — the
     alternative, scanning the schema for a "distance" marker, would cost a schema
     walk on every write to buy a generality nothing has asked for. */
  const distanceKm = parseDistanceKm(data?.home_distance);
  const [dailyRate, commute, workDays] = await Promise.all([
    applicantDailyRate(client, applicantId),
    resolveCommuteRates(client, applicantId, distanceKm),
    resolveWorkDays(client, data?.change_date),
  ]);

  return {
    _daily_rate:          dailyRate,
    _commute_cap:         commute.cap,
    _commute_allowance:   commute.allowance,
    _scheduled_work_days: workDays.scheduled,
    _days_before_change:  workDays.before,
  };
}

/**
 * 所定労働日数 and 変更前の日数 for 通勤変更届's 変更日.
 *
 * Migrations 106 and 107 left both hand-entered because nothing here knew which
 * days were holidays. `company_holidays` (116) is that calendar, and
 * payPeriodRange() supplies the 前月21日〜当月20日 boundary it walks, so the rule
 * still lives in one place.
 *
 * No 変更日 yet (an empty draft) returns zeros rather than a guess. The schema's
 * 支給額 formula divides by Math.max(scheduled, 1), so a zero cannot divide by zero
 * — it yields no payment, which is the right answer for a form with no date on it.
 */
async function resolveWorkDays(
  client: pg.PoolClient, changeDate: unknown,
): Promise<{ scheduled: number; before: number }> {
  const range = payPeriodRange(changeDate);
  if (!range || typeof changeDate !== 'string') return { scheduled: 0, before: 0 };

  const cal = await loadCalendar(client, range.start, range.end);
  return {
    scheduled: countWorkingDays(range.start, range.end, cal),
    before:    countWorkingDaysBefore(range.start, changeDate, cal),
  };
}
