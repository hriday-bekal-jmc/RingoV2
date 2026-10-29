/**
 * 日当 with 適用開始日 — display mirror of backend/src/services/dailyRates.ts.
 * The rate for a date is the latest change on or before it, else the base. The server
 * recomputes on submit; this only decides what the form SHOWS while typing.
 */
export interface RateRow { effective_from: string; amount: number }

export function rateOn(date: string | null | undefined, base: number | null, history: readonly RateRow[]): number | null {
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return base;
  let best: RateRow | null = null;
  for (const h of history) {
    if (h.effective_from <= date && (!best || h.effective_from > best.effective_from)) best = h;
  }
  return best ? best.amount : base;
}
