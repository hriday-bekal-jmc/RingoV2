// Standard amount cell for list rows (History + Approvals, desktop + mobile).
//
// One fixed layout everywhere so the column never reflows or reorders. Which
// line is which (申請 top / 精算 bottom) is stated ONCE in the column header
// (AMOUNT_LEGEND) instead of repeated on every row:
//   • ringi/settlement pair  → 申請 (top, muted) over 精算 (bottom; amber if it
//     differs, "—" until the settlement is submitted). Fixed order, always.
//   • single amount (ringi-only form, or a settlement total with no ringi
//     counterpart) → one bold value.
//   • nothing → "—".
//
// Driven by row_preview.numbers from the backend (rowPreview.ts): an entry with
// compare_value is a ringi↔settlement pair (compare_value = 申請, value = 精算).

interface NumPreview {
  value:          number | null;
  compare_value?: number | null;
  is_different:   boolean;
}

const fmt = (n: number | null | undefined) => (n != null ? n.toLocaleString() : '—');

// Column-header legend so rows don't need per-line labels. Render inside the
// amount <th> / header cell.
export const amountLegend = (lang: string) => (lang === 'en' ? 'Est. / Final' : '申請 / 精算');

export default function AmountPreview({
  numbers,
}: {
  numbers?: NumPreview[] | null;
}) {
  if (!numbers || numbers.length === 0) {
    return <span className="text-xs text-warmgray-400 tabular-nums">—</span>;
  }

  return (
    <div className="flex flex-col items-end gap-1 text-right">
      {numbers.map((n, i) =>
        n.compare_value !== undefined && n.compare_value !== null ? (
          <div key={i} className="flex flex-col items-end leading-tight">
            <span className="text-[11px] tabular-nums text-warmgray-400">{fmt(n.compare_value)}</span>
            <span className={`text-xs font-bold tabular-nums ${n.is_different ? 'text-amber-600' : 'text-warmgray-800'}`}>{fmt(n.value)}</span>
          </div>
        ) : (
          <span key={i} className="text-xs font-bold tabular-nums text-warmgray-700">{fmt(n.value)}</span>
        ),
      )}
    </div>
  );
}
