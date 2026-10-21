/**
 * 給与月度 — which pay period a date belongs to. Client copy.
 *
 * MUST stay identical to backend/src/services/payPeriod.ts, which recomputes this
 * on submit; this copy exists only so the field fills in as the user picks a date.
 * Same arrangement as formulaEval, for the same reason: there is no shared package
 * between the two halves of this repo.
 *
 * The company month runs 前月21日〜当月20日, so the 21st belongs to the NEXT 月度.
 */
export function payPeriodLabel(dateValue: unknown): string {
  if (typeof dateValue !== 'string' || !dateValue) return '';
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(dateValue.trim());
  if (!m) return '';
  let y = Number(m[1]);
  let mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return '';
  if (d >= 21) {
    mo += 1;
    if (mo > 12) { mo = 1; y += 1; }
  }
  return `${y}年${mo}月度`;
}

/**
 * The period a 月度 covers: 前月21日 〜 当月20日, as 'YYYY-MM-DD' strings.
 * Mirrors backend/src/services/payPeriod.ts — keep the two identical.
 *
 * 2026年9月度 = 2026-08-21 〜 2026-09-20; 2026年10月度 = 2026-09-21 〜 2026-10-20.
 */
export function payPeriodRange(dateValue: unknown): { start: string; end: string } | null {
  if (typeof dateValue !== 'string' || !dateValue) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(dateValue.trim());
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  /* Start month: the 21st of THIS month when the date is already past the 20th,
     otherwise the 21st of the previous month. */
  const start = new Date(Date.UTC(y, mo - 1 + (d >= 21 ? 0 : -1), 21));
  const end   = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 20));
  const iso = (dt: Date): string => dt.toISOString().slice(0, 10);
  return { start: iso(start), end: iso(end) };
}

/** 「8/21〜9/20」 — the span, for a label that must leave no doubt what was counted. */
export function payPeriodSpanLabel(range: { start: string; end: string }): string {
  const md = (s: string) => `${Number(s.slice(5, 7))}/${Number(s.slice(8, 10))}`;
  return `${md(range.start)}〜${md(range.end)}`;
}
