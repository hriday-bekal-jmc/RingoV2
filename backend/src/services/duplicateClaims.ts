import type pg from 'pg';
import { claimedIntervals, intersectIntervals, type Interval, type ClaimField } from './claimDates';
import { extractRowPreview, type RowPreview } from './rowPreview';

/**
 * 申請間の重複チェック — other applications by the same person covering the same days.
 *
 * One place, used by both surfaces: the applicant's warning at submit and the
 * approver's notice on the detail page. They must agree — a warning the applicant
 * clicked through and an approver then cannot see is worse than neither.
 *
 * ── SCOPE ────────────────────────────────────────────────────────────────────
 * Same applicant, any template that an admin marked with a `claim_date` (see
 * claimDates.ts). The pool is flat on purpose: marking IS the opt-in, so 有休 and
 * 在宅勤務 never take part and produce no noise.
 *
 * DRAFT / CANCELLED / REJECTED are excluded — none of them claims money. COMPLETED is
 * deliberately INCLUDED: a duplicate that was already paid is the worst kind, and the
 * one this feature exists to catch.
 *
 * Nothing is stored. The answer is computed on read so it stays true when the other
 * application is later cancelled or rejected.
 */

export interface DuplicateHit {
  id:                 string;
  application_number: string | null;
  template_name:      string;
  status:             string;
  /** The days that actually clash, not either whole range. */
  overlaps:           Interval[];
  /** 件名 / 金額, so the reader can tell a real duplicate from unrelated same-day work
   *  without opening it. Same summary the application lists already show. */
  row_preview:        RowPreview;
}

interface CandidateRow {
  id: string;
  application_number: string | null;
  status: string;
  template_name: string;
  component_type: string | null;
  schema_definition: { fields?: ClaimField[] } | null;
  settlement_schema: { fields?: ClaimField[] } | null;
  form_data: Record<string, unknown> | null;
  settlement_data: Record<string, unknown> | null;
}

/**
 * Every other application of this applicant whose claimed days intersect `intervals`.
 *
 * `excludeId` keeps an application from matching itself when this runs on a stored row.
 *
 * Candidates are read with their VERSION-LOCKED schema (`COALESCE(v…, t…)`), the same
 * way the detail endpoint does: an application submitted before a field was marked is
 * judged by the schema it was actually submitted under, so marking a date later cannot
 * retroactively rewrite what an old application claimed.
 */
export async function findDuplicateClaims(
  client: pg.PoolClient | { query: pg.ClientBase['query'] },
  opts: { applicantId: string; intervals: Interval[]; excludeId?: string | null },
): Promise<DuplicateHit[]> {
  if (opts.intervals.length === 0) return [];

  const { rows } = await client.query(
    `SELECT a.id, a.application_number, a.status,
            t.title_ja AS template_name, t.component_type,
            COALESCE(v.schema_definition, t.schema_definition) AS schema_definition,
            COALESCE(v.settlement_schema, t.settlement_schema) AS settlement_schema,
            a.form_data, a.settlement_data
       FROM applications a
       JOIN form_templates t ON t.id = a.template_id
       LEFT JOIN form_template_versions v ON v.id = a.template_version_id
      WHERE a.applicant_id = $1
        AND a.status NOT IN ('DRAFT', 'CANCELLED', 'REJECTED')
        AND ($2::uuid IS NULL OR a.id <> $2)
        /* Cheap pre-filter: a template with no assigned 利用日 can never match, so this
           keeps the per-row interval work off every application the applicant ever
           filed. Correct because the check is opt-in — the key is present exactly when
           a form takes part. */
        AND (COALESCE(v.schema_definition, t.schema_definition)::text LIKE '%claim_date%'
          OR COALESCE(v.settlement_schema, t.settlement_schema)::text LIKE '%claim_date%')
      ORDER BY a.created_at DESC`,
    [opts.applicantId, opts.excludeId ?? null],
  );

  const out: DuplicateHit[] = [];
  for (const r of rows as CandidateRow[]) {
    /* Both phases: a 精算 can carry its own marked dates, and on a single-phase form
       the settlement side is simply empty. */
    const theirs = [
      ...claimedIntervals(r.schema_definition?.fields, r.form_data, r.component_type),
      ...claimedIntervals(r.settlement_schema?.fields, r.settlement_data, r.component_type),
    ];
    const overlaps = intersectIntervals(opts.intervals, theirs);
    if (overlaps.length === 0) continue;

    out.push({
      id: r.id,
      application_number: r.application_number,
      template_name: r.template_name,
      status: r.status,
      overlaps,
      /* rowPreview has its own, richer field type; the cast is safe because both read
         the same untyped jsonb and neither writes. */
      row_preview: extractRowPreview(
        r.schema_definition as never, r.form_data,
        r.settlement_schema as never, r.settlement_data,
      ),
    });
  }
  return out;
}

/** The intervals a not-yet-saved submission would claim. Used by the pre-submit check,
 *  where there is no stored row to read from. */
export function intervalsForSubmission(
  schema: { fields?: ClaimField[] } | null | undefined,
  formData: Record<string, unknown> | null | undefined,
  componentType?: string | null,
): Interval[] {
  return claimedIntervals(schema?.fields, formData, componentType);
}
