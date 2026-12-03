/**
 * 日付ごとの小計 for a repeat_group (`subtotal_by` = the row column to group on, e.g. 在宅勤務申請's
 * 日付). Display only: every number column is summed per distinct key, plus a grand total. The
 * stored data is untouched, and a server-side grand total (sum_target) stays authoritative.
 *
 * Self-check: npx tsx src/utils/repeatSubtotals.test.ts
 */
export interface SubtotalGroup { key: string; count: number; sums: Record<string, number> }

interface ColLike { name: string; type: string; auto_number?: unknown }

/** Columns that get summed: plain numbers (a 001/1,2,3 row number is not a quantity). */
export function subtotalColumns<T extends ColLike>(fields: T[] | undefined): T[] {
  return (fields ?? []).filter((f) => f.type === 'number' && !f.auto_number);
}

/* 0.1 + 0.2 must read 0.3: hours like 1.5 / 0.25 are summed, and float noise would show. */
const round = (n: number) => Math.round(n * 100) / 100;

export function subtotalsBy(
  rows: Array<Record<string, unknown>>,
  key: string,
  cols: ColLike[],
): { groups: SubtotalGroup[]; total: SubtotalGroup } {
  const map = new Map<string, SubtotalGroup>();
  const total: SubtotalGroup = { key: '', count: 0, sums: Object.fromEntries(cols.map((c) => [c.name, 0])) };
  for (const row of rows) {
    const k = String(row[key] ?? '');
    const g = map.get(k) ?? { key: k, count: 0, sums: Object.fromEntries(cols.map((c) => [c.name, 0])) };
    g.count += 1; total.count += 1;
    for (const c of cols) {
      const n = Number(row[c.name]);
      if (row[c.name] === '' || row[c.name] == null || !Number.isFinite(n)) continue;
      g.sums[c.name] = round(g.sums[c.name] + n);
      total.sums[c.name] = round(total.sums[c.name] + n);
    }
    map.set(k, g);
  }
  /* Sorted by key (ISO dates sort as strings); rows with no date last, not first. */
  const groups = [...map.values()].sort((a, b) =>
    a.key === b.key ? 0 : a.key === '' ? 1 : b.key === '' ? -1 : a.key < b.key ? -1 : 1);
  return { groups, total };
}
