/**
 * 給与月度 — which pay period a date belongs to.
 *
 * The company's month runs 前月21日 〜 当月20日, so a date on or after the 21st
 * belongs to the NEXT month's 月度. Ported from the 交通費変更申請書 spreadsheet's
 * calculateTransportationForm, which is the rule payroll actually applies:
 *
 *     if (changeDate.getDate() >= 21) { m += 1; if (m > 12) { m = 1; y += 1; } }
 *
 * Kept as its own module because the frontend needs the identical rule for its
 * live preview (frontend/src/utils/payPeriod.ts) and because it is the sort of
 * boundary logic that is worth one test rather than three call sites guessing.
 *
 * Deliberately NOT the working-day count. Counting 所定労働日数 needs to know which
 * days are 会社休日 / 祝日, and nothing in this database holds that; those fields
 * stay hand-entered. This module only answers "which 月度?", which is pure date
 * arithmetic.
 */

/** Parsed Y/M/D of a 'YYYY-MM-DD' (or ISO) date string. Null if unusable. */
function parseYmd(value: string): { y: number; m: number; d: number } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value.trim());
  if (!m) return null;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  return { y, m: mo, d };
}

/**
 * '2026-07-24' -> '2026年8月度'   (24th >= 21, so it falls in the next 月度)
 * '2026-07-20' -> '2026年7月度'
 * '2026-12-21' -> '2027年1月度'   (year rolls over)
 * Returns '' for anything unparseable, so a half-typed date shows nothing rather
 * than a wrong month.
 */
export function payPeriodLabel(dateValue: unknown): string {
  if (typeof dateValue !== 'string' || !dateValue) return '';
  const p = parseYmd(dateValue);
  if (!p) return '';
  let { y, m } = p;
  if (p.d >= 21) {
    m += 1;
    if (m > 12) { m = 1; y += 1; }
  }
  return `${y}年${m}月度`;
}

/**
 * The period a 月度 covers: 前月21日 〜 当月20日, as 'YYYY-MM-DD' strings.
 * Not used by the form yet — it is what a working-day count would iterate over,
 * and it is here so the boundary rule lives in exactly one place when that lands.
 */
export function payPeriodRange(dateValue: unknown): { start: string; end: string } | null {
  if (typeof dateValue !== 'string' || !dateValue) return null;
  const p = parseYmd(dateValue);
  if (!p) return null;
  /* Start month: the 21st of THIS month when the date is already past the 20th,
     otherwise the 21st of the previous month. */
  const startMonthOffset = p.d >= 21 ? 0 : -1;
  const start = new Date(Date.UTC(p.y, p.m - 1 + startMonthOffset, 21));
  const end   = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 20));
  const iso = (dt: Date): string => dt.toISOString().slice(0, 10);
  return { start: iso(start), end: iso(end) };
}
