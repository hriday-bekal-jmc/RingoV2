/**
 * 利用日の抽出 — which days an application actually claims.
 *
 * Pure. No database, no Express. The routes hand it a schema and a form_data and get
 * back a list of inclusive date intervals, so the duplicate check is an interval
 * intersection and the rules can be pinned by claimDates.test.ts without a fixture.
 *
 * ── A DATE COUNTS ONLY WHEN AN ADMIN ASSIGNED IT ────────────────────────────
 * Opt-in. An unconfigured date contributes nothing, so a form joins the comparison
 * only once someone has said which of its dates means 利用日.
 *
 * That is not caution for its own sake. Comparing every date turns the notice into
 * noise: 誕生日 never moves, 申請日 is stamped with the filing date, 変更予定日 is an
 * effective date. Nine BUSINESS_TRIP rows carry an `application_date` and four share
 * 2026-05-28 purely because they were filed that morning, with their actual trips
 * months apart. A warning that is always wrong trains people to click through the one
 * that is right — so breadth is the expensive mistake here, not the cheap one.
 *
 * `start` + `end` at the same level form ONE interval. Ranges are the normal case, not
 * an edge case: every 出張伺い in the data is multi-day, spans of 1 to 12 days.
 */

export interface Interval {
  /** inclusive, YYYY-MM-DD */
  from: string;
  to:   string;
}

export interface ClaimField {
  name:        string;
  type?:       string;
  /**
   * How this date takes part in the duplicate check.
   *
   * UNSET MEANS NOT COMPARED. A date takes part only once an admin assigns it in the
   * form builder, which is what keeps 誕生日, 申請日 and 変更予定日 out without anyone
   * having to think of them.
   *
   * 'none' is an explicit "not compared" and behaves identically to unset; it exists so
   * an admin can record that a date was considered and rejected.
   */
  claim_date?: 'single' | 'start' | 'end' | 'none';
  entry_field?: boolean;
  fields?:     ClaimField[];
}

const ISO = /^\d{4}-\d{2}-\d{2}$/;

const asDate = (v: unknown): string | null =>
  typeof v === 'string' && ISO.test(v) ? v : null;

/** Lexicographic comparison is correct for zero-padded ISO dates, and avoids dragging
 *  a timezone into a question that has none — "did these two claims touch the same
 *  calendar day" is not an instant-in-time question. */
const ordered = (a: string, b: string): Interval =>
  a <= b ? { from: a, to: b } : { from: b, to: a };

/**
 * Intervals from ONE level of fields against ONE data object.
 *
 * A level is the top of the form, or a single repeat-group row, or a single
 * transportation entry — anywhere a `start` and an `end` belong to each other. Pairing
 * across levels would marry a trip's 出発日 to some row's date.
 */
function levelIntervals(fields: readonly ClaimField[], data: Record<string, unknown>): Interval[] {
  const out: Interval[] = [];
  let start: string | null = null;
  let end:   string | null = null;

  for (const f of fields) {
    /* Only real date fields. A text field holding something date-shaped is not a
       claimed day, and the schema is the only thing that knows the difference. */
    /* Only real date fields, and only ones an admin assigned. Unset and 'none' both
       mean "not compared" — 'none' survives as an explicit statement by an admin who
       turned a date off deliberately. */
    if (f.type !== 'date') continue;
    if (!f.claim_date || f.claim_date === 'none') continue;
    const v = asDate(data[f.name]);
    if (!v) continue;
    if (f.claim_date === 'start') start ??= v;
    else if (f.claim_date === 'end') end ??= v;
    else out.push({ from: v, to: v });   // 'single'
  }

  if (start && end) out.push(ordered(start, end));
  /* A lone start or end cannot describe a period. Ignored rather than guessed at —
     treating it as a single day would silently claim one day of a two-week trip, and
     the form builder already warns the admin about the missing half. */
  return out;
}

/**
 * Every day this application claims, as inclusive intervals.
 *
 * Handles the four shapes that occur in the data:
 *   · top level — departure_date / return_date, expense_date
 *   · field_group children — they live FLAT in form_data, so they are folded into the
 *     top level, which is also what makes a group's start/end pair up correctly
 *   · repeat_group rows — form_data[group][i][child]; each row is its own level
 *   · component_type 'transportation' — the schema marks `date` as entry_field, but the
 *     values live in form_data.entries[]. The same escape hatch grand_total already
 *     needs in rowPreview.ts; without it the spec's own example resolves to nothing.
 */
export function claimedIntervals(
  schemaFields:  readonly ClaimField[] | null | undefined,
  formData:      Record<string, unknown> | null | undefined,
  componentType?: string | null,
): Interval[] {
  const fields = schemaFields ?? [];
  const data   = formData ?? {};
  if (fields.length === 0) return [];

  /* Flatten field_group: its children have no nesting in form_data, so they share the
     top level — and a 期間 group's start/end must pair with each other. */
  const flat: ClaimField[] = [];
  const groups: ClaimField[] = [];
  for (const f of fields) {
    if (f.type === 'field_group' && Array.isArray(f.fields)) flat.push(...f.fields);
    else if (f.type === 'repeat_group' && Array.isArray(f.fields)) groups.push(f);
    else flat.push(f);
  }

  const out: Interval[] = [];

  /* 交通費精算 and friends: entry_field dates are per entry, not per application. */
  if (componentType === 'transportation' && Array.isArray(data.entries)) {
    const entryFields = flat.filter((f) => f.entry_field);
    for (const row of data.entries as unknown[]) {
      if (row && typeof row === 'object') {
        out.push(...levelIntervals(entryFields, row as Record<string, unknown>));
      }
    }
    /* Non-entry fields still read from the top level. */
    out.push(...levelIntervals(flat.filter((f) => !f.entry_field), data));
  } else {
    out.push(...levelIntervals(flat, data));
  }

  for (const g of groups) {
    const rows = data[g.name];
    if (!Array.isArray(rows)) continue;
    for (const row of rows) {
      if (row && typeof row === 'object') {
        out.push(...levelIntervals(g.fields ?? [], row as Record<string, unknown>));
      }
    }
  }

  return out;
}

/** Do these two claims touch the same calendar day? Returns the overlapping spans. */
export function intersectIntervals(a: readonly Interval[], b: readonly Interval[]): Interval[] {
  const out: Interval[] = [];
  for (const x of a) {
    for (const y of b) {
      const from = x.from > y.from ? x.from : y.from;
      const to   = x.to   < y.to   ? x.to   : y.to;
      if (from <= to) out.push({ from, to });
    }
  }
  /* De-duplicated: two marked fields can describe the same span, and the notice should
     say a day once. */
  const seen = new Set<string>();
  return out.filter((i) => {
    const k = `${i.from}|${i.to}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}
