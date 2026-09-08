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
