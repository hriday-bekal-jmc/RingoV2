/**
 * 申請番号 allocation — the ONLY place a number is minted.
 *
 * WHY THIS IS ONE FUNCTION
 * There used to be three copies (applicationRoutes twice, approvalRoutes once), each with
 * `?? 'RNG'` as a fallback prefix. `applications.application_number` is globally UNIQUE but
 * the counter is keyed per template, so two templates sharing a prefix each kept their own
 * counter and both minted PREFIX-YEAR-000001. The second one hit a unique violation, the
 * transaction rolled back — taking the counter increment with it — and every retry produced
 * the same number. Submitting that form was permanently impossible (a real production
 * outage: 立替 had prefix 'RNG', the same string every prefix-less form fell back to).
 *
 * Two rules now enforce it:
 *   1. NO FALLBACK PREFIX. A template without an explicit prefix refuses to mint a number
 *      and says so. A shared default is how the collision was manufactured in the first
 *      place, and it fails at the worst possible moment — mid-submit.
 *   2. The counter can never issue a number that already exists: it is seeded (and on reuse
 *      raised) to just past the highest number actually present for that prefix and year.
 *      This is what makes prefix REUSE safe — rename a form's prefix away and back, or hand
 *      a freed prefix to a different form, and numbering resumes after the last one used.
 *
 * Uniqueness of the prefix itself is enforced by a unique index (migration 091) and by
 * form-template create/patch returning 409, so rule 2 is defence in depth, not the plan.
 */
import type pg from 'pg';

/** Thrown as a 400 so the applicant sees a fixable message, not a generic save failure. */
function missingPrefixError(code: string | null): Error & { status: number } {
  return Object.assign(
    new Error(
      `フォーム「${code ?? '不明'}」に申請番号プレフィックスが設定されていません。` +
      '管理者パネル → フォーム設定で設定してください。',
    ),
    { status: 400 as const },
  );
}

/*
 * Highest sequence already issued for this prefix+year. The prefix is sanitised to [A-Z0-9]
 * on write, so it is safe to interpolate into the regex below.
 */
const MAX_ISSUED = `
  COALESCE((
    SELECT MAX(split_part(x.application_number, '-', 3)::int)
      FROM applications x
     WHERE x.application_number ~ ('^' || $3 || '-' || $2::text || '-[0-9]+$')
  ), 0)`;

/**
 * Allocate the next number for an application's template. Atomic: the upsert both reserves
 * and returns the sequence value, so two concurrent submits cannot receive the same one.
 */
export async function nextApplicationNumber(client: pg.PoolClient, appId: string): Promise<string> {
  const year = new Date().getFullYear();

  const tmplRes = await client.query(
    `SELECT ft.code, ft.app_number_prefix, ft.app_number_digits
       FROM applications a
       JOIN form_templates ft ON ft.id = a.template_id
      WHERE a.id = $1`,
    [appId],
  );
  const row = tmplRes.rows[0] as
    { code: string; app_number_prefix: string | null; app_number_digits: number | null } | undefined;

  const prefix = (row?.app_number_prefix ?? '').trim();
  if (!prefix) throw missingPrefixError(row?.code ?? null);

  // Digits only pads the display; a wrong width cannot collide, so a default is harmless.
  const digits = row?.app_number_digits ?? 6;

  const seqRes = await client.query(
    `INSERT INTO application_number_sequences (template_id, year, prefix, last_seq)
     SELECT a.template_id, $2::int, $3::text, GREATEST(1, ${MAX_ISSUED} + 1)
       FROM applications a WHERE a.id = $1
     ON CONFLICT (template_id, year, prefix) DO UPDATE
       SET last_seq = GREATEST(application_number_sequences.last_seq + 1, ${MAX_ISSUED} + 1)
     RETURNING last_seq`,
    [appId, year, prefix],
  );
  const seq: number = seqRes.rows[0].last_seq;
  return `${prefix}-${year}-${String(seq).padStart(digits, '0')}`;
}

/**
 * Assign a number on DRAFT exit if the application has none yet. Caller must hold a row lock
 * (FOR UPDATE) on the application to prevent concurrent assignment.
 */
export async function ensureApplicationNumber(client: pg.PoolClient, appId: string): Promise<string> {
  const existing = await client.query(
    `SELECT application_number FROM applications WHERE id = $1`,
    [appId],
  );
  const current = existing.rows[0]?.application_number as string | null | undefined;
  if (current) return current;

  const appNumber = await nextApplicationNumber(client, appId);
  await client.query(
    `UPDATE applications
        SET application_number = $1, updated_at = CURRENT_TIMESTAMP
      WHERE id = $2 AND application_number IS NULL`,
    [appNumber, appId],
  );
  return appNumber;
}
