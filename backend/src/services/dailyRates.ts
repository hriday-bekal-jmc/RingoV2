/**
 * 日当 with 適用開始日 — 「11/21〜 2200円」 (テストが必要なケース ①).
 *
 * The rate for a DATE is the latest `user_daily_rates` row whose effective_from is on or
 * before it; before the first row, `users.daily_allowance_rate` (the base) applies. With
 * no history rows everything is exactly as before this change.
 *
 * 出張精算 prices EACH 日当明細 row by the rate on its own 日付, so a trip 11/20–11/22
 * with a change on 11/21 pays 2000 + 2200 + 2200. The total reaches the form as the
 * server-only `_daily_allowance_amount` (computeContext); the client cannot supply it.
 *
 * Reproducibility: past rates never change, because only FUTURE history rows may be
 * deleted (admin route). Each row's 日付 is in the stored record, so any past
 * settlement can be re-priced from the history and get the same answer.
 */
export interface RateRow { effective_from: string; amount: number }

const YMD = /^\d{4}-\d{2}-\d{2}$/;

/** Rate in effect on `date` (YYYY-MM-DD). `history` in any order. */
export function rateOn(date: string | null | undefined, base: number, history: readonly RateRow[]): number {
  if (!date || !YMD.test(date)) return base;
  let best: RateRow | null = null;
  for (const h of history) {
    if (h.effective_from <= date && (!best || h.effective_from > best.effective_from)) best = h;
  }
  return best ? best.amount : base;
}

/** 日当区分 is a select of 0 / 0.5 / 1. Anything else counts as 0 — a posted "5"
 *  must not quintuple a day. */
function dayFactor(v: unknown): number {
  const n = Number(v);
  return n === 0.5 || n === 1 ? n : 0;
}

/**
 * Σ 日当区分 × rate(日付) over the 日当明細 rows. A row without a 日付 is priced at
 * `fallbackDate` (the trip's first day), never silently at today's rate.
 */
export function dailyAllowanceAmount(
  rows: unknown, base: number, history: readonly RateRow[], fallbackDate: string | null,
): number {
  if (!Array.isArray(rows)) return 0;
  let total = 0;
  for (const r of rows) {
    if (!r || typeof r !== 'object') continue;
    const row = r as Record<string, unknown>;
    const date = typeof row.travel_date === 'string' && YMD.test(row.travel_date) ? row.travel_date : fallbackDate;
    total += dayFactor(row.day_type) * rateOn(date, base, history);
  }
  return Math.round(total);
}

/**
 * 交通費精算 (component_type 'transportation') totals, recomputed on the SERVER.
 *
 * The form computes these in the browser and used to have them stored verbatim — the
 * money accounting pays was a client claim. This mirrors the form's arithmetic
 * exactly (TransportationForm.calcTotals: 往復 counts the fare twice; the first
 * `number` entry field is その他; 日当 = 日当支給日数 × rate) with one change: the rate
 * is the one in effect on EACH entry's 日付 (テストが必要なケース ①), unless the schema
 * fixes a custom rate. Each entry is stamped with `allowance_rate` so the record keeps
 * the rate it was priced at. Returns null when the data is not an entries form.
 */
export function transportTotals(
  flatFields: readonly { name: string; type: string; entry_field?: boolean; rate_source?: string; custom_rate?: number }[],
  data: Record<string, unknown>,
  base: number,
  history: readonly RateRow[],
): { entries: unknown[]; transport_total: number; allowance_total: number; other_total: number; grand_total: number } | null {
  if (!Array.isArray(data.entries)) return null;
  const entryFields = flatFields.filter((f) => f.entry_field);
  const dateF  = entryFields.find((f) => f.type === 'date');
  const routeF = entryFields.find((f) => f.type === 'route_entry');
  const allowF = entryFields.find((f) => f.type === 'allowance_days');
  const otherF = entryFields.find((f) => f.type === 'number');
  const money = (v: unknown) => Math.max(0, Number(v) || 0);

  let transport_total = 0, allowance_total = 0, other_total = 0;
  const entries = (data.entries as unknown[]).map((raw) => {
    if (!raw || typeof raw !== 'object') return raw;
    const e = raw as Record<string, unknown>;
    const routes = routeF && Array.isArray(e[routeF.name]) ? e[routeF.name] as Record<string, unknown>[] : [];
    transport_total += routes.reduce((s, r) => s + money(r?.fare) * (r?.round_trip ? 2 : 1), 0);
    other_total += otherF ? money(e[otherF.name]) : 0;
    if (!allowF) return e;
    const date = dateF && typeof e[dateF.name] === 'string' ? e[dateF.name] as string : null;
    const rate = allowF.rate_source === 'custom' && allowF.custom_rate != null
      ? Number(allowF.custom_rate) || 0
      : rateOn(date, base, history);
    allowance_total += dayFactor(e[allowF.name]) * rate;
    return { ...e, allowance_rate: rate };
  });
  transport_total = Math.round(transport_total);
  allowance_total = Math.round(allowance_total);
  other_total     = Math.round(other_total);
  return { entries, transport_total, allowance_total, other_total, grand_total: transport_total + allowance_total + other_total };
}

/** The trip's first day: 出発日, else the earliest dated 日当明細 row, else null. */
export function firstTripDate(data: Record<string, unknown> | undefined): string | null {
  const dep = data?.departure_date;
  if (typeof dep === 'string' && YMD.test(dep)) return dep;
  const rows = Array.isArray(data?.daily_allowances) ? data!.daily_allowances as Record<string, unknown>[] : [];
  const dates = rows.map((r) => r?.travel_date).filter((d): d is string => typeof d === 'string' && YMD.test(d)).sort();
  return dates[0] ?? null;
}
