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
import { bandFor, housingAllowance, loadCommuteRateTable, loadRatesForLocation, parseDistanceKm, ruleDate, sideAllowance, type HousingRule } from './commuteRates';
import { getHomePoint, isMapsEnabled } from './mapsService';
import { inZone } from './housingZone';
import { commuteMapUrl } from './mapsUrl';
import { rateOn, dailyAllowanceAmount, firstTripDate, type RateRow } from './dailyRates';
import { payPeriodRange } from './payPeriod';
import {
  countWorkingDays, countWorkingDaysBefore, loadCalendar, EMPTY_CALENDAR, type Calendar,
} from './workingDays';

/**
 * The applicant's own 日当 (yen/day).
 *
 * Migration 103 made `users.daily_allowance_rate` NOT NULL DEFAULT 2000, so a missing
 * row means the user is gone — not that a default is wanted. Returning 0 in that case
 * is deliberate: an underpayment gets reported, an invented rate does not.
 */
async function applicantDailyRate(client: pg.PoolClient, applicantId: string): Promise<{ base: number; history: RateRow[] }> {
  /* One round trip: the base rate plus its dated changes (migration 140). */
  const r = await client.query(
    `SELECT u.daily_allowance_rate::int AS daily_rate,
            COALESCE((SELECT json_agg(json_build_object(
                        'effective_from', to_char(h.effective_from, 'YYYY-MM-DD'), 'amount', h.amount))
                        FROM user_daily_rates h WHERE h.user_id = u.id), '[]'::json) AS history
       FROM users u WHERE u.id = $1`,
    [applicantId],
  );
  return {
    base:    (r.rows[0]?.daily_rate as number | undefined) ?? 0,
    history: (r.rows[0]?.history as RateRow[] | undefined) ?? [],
  };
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
  /* `old_mode`/`old_distance`/`new_mode`/`new_distance` are read by name for the same
     reason — 通勤変更届 from migration 136, one pair per side. The rate table is loaded
     once and every distance is banded from it in code. */
  const [dailyRate, rates, calendar] = await Promise.all([
    applicantDailyRate(client, applicantId),
    /* Rules in effect on the form's 変更日 (else today) — migration 141. */
    loadCommuteRateTable(client, applicantId, ruleDate(data?.change_date)),
    loadSpanCalendar(client, data),
  ]);
  const workDays = resolveWorkDays(data?.change_date, calendar);
  /* 日当 by date (テストが必要なケース ①). _daily_rate = the rate on the trip's first day
     (display + the settlement's daily_rate_applied snapshot); the money is
     _daily_allowance_amount, each 日当明細 row priced by its own 日付. ALWAYS set, so a
     client-posted _daily_allowance_amount can never survive. */
  const firstDay = firstTripDate(data);
  /* 変更後の勤務地 (テストが必要なケース ② Case 2, migration 142): when the applicant is
     moving 拠点 (高知 → 大阪), the 変更後 side uses THAT location's bands and office, and
     the 支給上限額 is the 変更後 location's — rules as of 変更日. Unset or not a real
     勤務地 → the applicant's current one, which is every form before 142. */
  const newRates = (await loadRatesForLocation(client, data?.new_work_location as string | undefined,
    ruleDate(data?.change_date))) ?? rates;

  return {
    _daily_rate:          rateOn(firstDay, dailyRate.base, dailyRate.history),
    _daily_allowance_amount: dailyAllowanceAmount(data?.daily_allowances, dailyRate.base, dailyRate.history, firstDay),
    _commute_cap:         newRates.cap,
    /* Versions before 136: one distance, not gated by a mode (there was none). */
    _commute_allowance:   bandFor(rates.bands, parseDistanceKm(data?.home_distance)),
    _old_allowance:       sideAllowance(data?.old_mode, parseDistanceKm(data?.old_distance), rates.bands),
    _new_allowance:       sideAllowance(data?.new_mode, parseDistanceKm(data?.new_distance), newRates.bands),
    _scheduled_work_days: workDays.scheduled,
    _days_before_change:  workDays.before,
    _calendar:            calendar,
    _daily_rates:         dailyRate,
    ...routeMaps(data, rates.office_address, newRates.office_address),
    ...(await housing(data, rates.housing, rates.office_address)),
  };
}

/**
 * 経路地図 (通勤変更届 `{side}_route_map`, migration 139) — built HERE so the link an
 * approver clicks is never one the applicant typed: ctx overwrites the submitted value.
 *
 * Only for records that ARE the change form (they carry old_mode / new_mode) — context
 * is merged into every form's data, and other forms must not grow these keys. On those
 * records both keys are ALWAYS set ('' when that side has no route), so a client-sent
 * link can never survive.
 */
function routeMaps(
  data: Record<string, unknown> | undefined, oldOffice: string | null, newOffice: string | null,
): Pick<ComputeContext, 'old_route_map' | 'new_route_map'> {
  if (!data || !('old_mode' in data || 'new_mode' in data)) return {};
  /* 変更後 measures to the 変更後の勤務地's office when one is chosen. */
  const side = (s: 'old' | 'new') =>
    commuteMapUrl(data[`${s}_home_address`], s === 'old' ? oldOffice : newOffice, data[`${s}_mode`], data[`${s}_toll`] === 'AVOID');
  return { old_route_map: side('old'), new_route_map: side('new') };
}

/**
 * 入社時申請 住宅手当 — エリア from the 勤務地's エリア地図 (migration 160): the server
 * locates 現住所 itself (same cached Routes call as 直線距離) and checks it against the
 * zone, so neither the エリア nor the home point is ever taken from the client. Only for
 * records that carry housing_allowance (context is merged into every form's data). Both
 * keys ALWAYS set there, so a client-sent エリア or amount can never survive. A lookup
 * failure (Maps off, address not found) = home not located = 未設定, not an error.
 */
async function housing(
  data: Record<string, unknown> | undefined, rule: HousingRule | null, officeAddress: string | null,
): Promise<Pick<ComputeContext, '_housing_allowance' | 'housing_area'>> {
  if (!data || !('housing_allowance' in data)) return {};
  let inside: boolean | null = null;
  const address = typeof data.current_address === 'string' ? data.current_address.trim() : '';
  if (data.housing_allowance === 'yes' && rule?.zone && address && officeAddress && isMapsEnabled()) {
    try {
      const p = await getHomePoint(address, officeAddress);
      inside = inZone(rule.zone, p.lat, p.lng);
    } catch (err) {
      console.warn('[housing] home not located:', (err as Error).message);
    }
  }
  const r = housingAllowance(rule, data.housing_allowance, inside);
  return { _housing_allowance: r.amount, housing_area: r.area };
}

/**
 * 経路地図 at READ time — for a 通勤変更届 whose stored link is missing (saved before
 * the link existed, or by a server that had not reloaded). Same builder, same offices
 * as the write path, so the detail page shows the link the save would have stored.
 */
export async function routeMapsFor(
  client: pg.PoolClient, applicantId: string, data: Record<string, unknown> | undefined,
): Promise<Pick<ComputeContext, 'old_route_map' | 'new_route_map'>> {
  if (!data || !('old_mode' in data || 'new_mode' in data)) return {};
  const rates = await loadCommuteRateTable(client, applicantId, ruleDate(data.change_date));
  const newRates = (await loadRatesForLocation(client, data.new_work_location as string | undefined,
    ruleDate(data.change_date))) ?? rates;
  return routeMaps(data, rates.office_address, newRates.office_address);
}

const YMD = /^\d{4}-\d{2}-\d{2}$/;

/**
 * One calendar load covering everything this write could ask about.
 *
 * Two things need a calendar now: 通勤変更届's 月度 (前月21日〜当月20日 around 変更日)
 * and any `date_diff_excludes` field, whose span is whatever dates are on the form.
 * Loading them separately would mean two queries on every write to answer one
 * question, so the range is the union and the result is shared.
 *
 * The scan is over TOP-LEVEL values only. A date_diff field and the two date fields
 * it names are always flat — a repeat_group row cannot declare one, because the
 * computed field resolves against its own siblings — so descending into rows would
 * widen the range for dates no basis can ever count.
 *
 * No dates and no 変更日 means no query at all: an empty draft costs nothing.
 */
async function loadSpanCalendar(
  client: pg.PoolClient, data: Record<string, unknown> | undefined,
): Promise<Calendar> {
  const dates: string[] = [];
  for (const v of Object.values(data ?? {})) {
    if (typeof v === 'string' && YMD.test(v)) dates.push(v);
  }

  /* 月度 boundaries reach outside the dates on the form — 変更日 of the 5th looks back
     to the 21st of the previous month — so the pay period is folded in rather than
     assumed to be inside the span. */
  const range = payPeriodRange(data?.change_date);
  if (range) dates.push(range.start, range.end);
  if (dates.length === 0) return EMPTY_CALENDAR;

  /* Lexicographic min/max is chronological for YYYY-MM-DD, which is the whole
     reason the column is read with to_char in that format. */
  let from = dates[0];
  let to   = dates[0];
  for (const d of dates) {
    if (d < from) from = d;
    if (d > to)   to   = d;
  }
  return loadCalendar(client, from, to);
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
function resolveWorkDays(
  changeDate: unknown, cal: Calendar,
): { scheduled: number; before: number } {
  const range = payPeriodRange(changeDate);
  if (!range || typeof changeDate !== 'string') return { scheduled: 0, before: 0 };

  return {
    scheduled: countWorkingDays(range.start, range.end, cal),
    before:    countWorkingDaysBefore(range.start, changeDate, cal),
  };
}
