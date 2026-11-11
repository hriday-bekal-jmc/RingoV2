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
  /** The form AS CONFIGURED NOW — decides which dates take part. */
  claim_schema: { fields?: ClaimField[] } | null;
  claim_settlement_schema: { fields?: ClaimField[] } | null;
  /** The version the application was submitted under — only for its row preview. */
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
 * ── WHICH FORM SETTING COUNTS: THE CURRENT ONE ─────────────────────────────────
 * Participation (which fields are 利用日) is read from the form AS CONFIGURED NOW
 * (`form_templates`), not from the version the application was submitted under; the
 * date VALUES still come from each application's own data.
 *
 * It used to be the version-locked schema, so turning 重複チェック off on a form only
 * affected NEW submissions — applications filed while it was on kept taking part
 * forever. That is exactly what the test sheet reported (「PC持ち出しが重複条件チェックに
 * ないが、チェックされる」): the form was not in the 対象フォーム list yet its old
 * applications still raised warnings. The admin's switch is a statement about the
 * form, so it now applies to all of its applications at once — off means off. A field
 * renamed since simply has no value under its current name and claims nothing, which
 * is the same rule applied consistently.
 */
export async function findDuplicateClaims(
  client: pg.PoolClient | { query: pg.ClientBase['query'] },
  opts: { applicantId: string; intervals: Interval[]; excludeId?: string | null },
): Promise<DuplicateHit[]> {
  if (opts.intervals.length === 0) return [];

  const { rows } = await client.query(
    `SELECT a.id, a.application_number, a.status,
            t.title_ja AS template_name, t.component_type,
            t.schema_definition AS claim_schema,
            t.settlement_schema AS claim_settlement_schema,
            COALESCE(v.schema_definition, t.schema_definition) AS schema_definition,
            COALESCE(v.settlement_schema, t.settlement_schema) AS settlement_schema,
            a.form_data, a.settlement_data
       FROM applications a
       JOIN form_templates t ON t.id = a.template_id
       LEFT JOIN form_template_versions v ON v.id = a.template_version_id
      WHERE a.applicant_id = $1
        AND a.status NOT IN ('DRAFT', 'CANCELLED', 'REJECTED')
        /* 未精算のまま完了 (144): approved but it never happened — claims no dates. */
        AND a.settlement_waived_at IS NULL
        AND ($2::uuid IS NULL OR a.id <> $2)
        /* Cheap pre-filter on the form AS CONFIGURED NOW: a form with no assigned 利用日
           never matches — including every application filed while it still had one. */
        AND (t.schema_definition::text LIKE '%claim_date%'
          OR t.settlement_schema::text LIKE '%claim_date%')
      ORDER BY a.created_at DESC`,
    [opts.applicantId, opts.excludeId ?? null],
  );

  const out: DuplicateHit[] = [];
  for (const r of rows as CandidateRow[]) {
    /* Both phases: a 精算 can carry its own marked dates, and on a single-phase form
       the settlement side is simply empty. */
    const theirs = [
      ...claimedIntervals(r.claim_schema?.fields, r.form_data, r.component_type),
      ...claimedIntervals(r.claim_settlement_schema?.fields, r.settlement_data, r.component_type),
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

/**
 * The days an application claims, judged by its form AS CONFIGURED NOW (see above) —
 * for the record's own side: the detail-page notice and the pre-submit check. A form
 * whose 重複チェック is off claims nothing, so it neither warns nor is warned about.
 */
export async function currentClaimIntervals(
  client: pg.PoolClient | { query: pg.ClientBase['query'] },
  templateId: string,
  formData: Record<string, unknown> | null | undefined,
  settlementData: Record<string, unknown> | null | undefined,
): Promise<Interval[]> {
  const t = (await client.query(
    `SELECT component_type, schema_definition, settlement_schema FROM form_templates WHERE id = $1`,
    [templateId],
  )).rows[0] as { component_type: string | null; schema_definition: { fields?: ClaimField[] } | null;
                  settlement_schema: { fields?: ClaimField[] } | null } | undefined;
  if (!t) return [];
  return [
    ...claimedIntervals(t.schema_definition?.fields, formData, t.component_type),
    ...claimedIntervals(t.settlement_schema?.fields, settlementData, t.component_type),
  ];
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
