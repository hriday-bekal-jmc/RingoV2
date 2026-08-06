/**
 * Admin search-box term handling.
 *
 * WHY: every admin screen displays UUIDs (申請ID / テンプレートID / 申請者ID) but the search
 * box only matched full_name / title_ja / application_number, so a copied id returned zero
 * rows — the ids were decoration. Matching them makes each displayed id a pivot: paste a
 * template id for every application on that form, a version id for everything locked to
 * that version, an applicant id for that person's whole history.
 *
 * Two rules learned the hard way:
 *   1. Match id PREFIXES. Nobody quotes 36 characters; they paste the first chunk
 *      ("cd8ccad5-230b-4728"). An anchored full-uuid regex returned 0 件 for exactly the
 *      input an admin actually types.
 *   2. Never make the search EXCLUSIVE. A term that merely looks like an id is still
 *      OR'd with the text predicates, so guessing wrong can only add rows, never hide
 *      them. Search must not have a silent "wrong branch" failure mode.
 *
 * Lives in its own module (not inline in the router) so the branch is testable without
 * booting Express and the db pool.
 */

/**
 * Could this be the start of a uuid? Requires 8 leading hex chars AND a dash, then only
 * hex/dashes. The dash requirement is what stops a plain numeric term like "20260806"
 * (8 valid hex digits!) from being read as an id.
 */
const UUID_PREFIX_RE = /^[0-9a-f]{8}-[0-9a-f-]*$/i;

const MAX_UUID_LEN = 36;

export function looksLikeId(raw: string): boolean {
  const s = raw.trim();
  return s.length <= MAX_UUID_LEN && UUID_PREFIX_RE.test(s);
}

const FULL_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * A complete uuid, safe to hand to a `$n::uuid` cast. Worth distinguishing from a prefix on
 * tables that grow without bound (audit_logs): equality keeps the index, `::text LIKE` does
 * not. Anything reaching a `::uuid` cast MUST pass this — Postgres aborts the whole query
 * with "invalid input syntax for type uuid", which surfaces as a 500, not an empty result.
 */
export function isFullId(raw: string): boolean {
  return FULL_UUID_RE.test(raw.trim());
}

/** What the caller must add to its params list, and by how much to advance `idx`. */
export interface Filter { sql: string; params: string[]; idLookup: boolean }

/**
 * 監査ログ 実行者 box: a name OR a user id, OR'd so guessing wrong cannot hide rows.
 * `actorExpr` is the caller's actor column/expression (audit rows keep the actor in either
 * the column or legacy metadata).
 */
export function auditActorFilter(raw: string, idx: number, actorExpr: string): Filter | null {
  const s = raw.trim();
  if (!s) return null;
  if (!looksLikeId(s)) {
    return { sql: `actor.full_name ILIKE $${idx}`, params: [`%${s}%`], idLookup: false };
  }
  return {
    idLookup: true,
    params: [`%${s}%`, `${s}%`],
    sql: `(actor.full_name ILIKE $${idx} OR ${actorExpr}::text LIKE $${idx + 1})`,
  };
}

/**
 * 監査ログ 申請 box: full app id, id prefix, or 申請番号.
 *
 * Exclusive on purpose — unlike the 申請 list, this is a single-record drill-down, so mixing
 * in a text match would dilute it. The full-id case keeps `= $n::uuid` because audit_logs
 * grows without bound and idx_audit_entity is the only thing making that lookup cheap.
 */
export function auditEntityFilter(raw: string, idx: number): Filter | null {
  const s = raw.trim();
  if (!s) return null;
  if (isFullId(s))     return { sql: `l.entity_id = $${idx}::uuid`,    params: [s],       idLookup: true };
  if (looksLikeId(s))  return { sql: `l.entity_id::text LIKE $${idx}`, params: [`${s}%`], idLookup: true };
  return { sql: `app.application_number ILIKE $${idx}`, params: [`%${s}%`], idLookup: false };
}

/**
 * SQL predicate for the 申請 list search box, or null for a blank term.
 *
 * `idx` is the next positional parameter number. Returns the params to push in order, so
 * the caller advances its counter by `params.length` — never a hardcoded 1.
 */
export function applicationSearchFilter(
  raw: string,
  idx: number,
): Filter | null {
  const s = raw.trim();
  if (!s) return null;

  // email is part of the plain text search: an admin holding an address should not have to
  // know it is a different kind of term than a name.
  const text = `(u.full_name ILIKE $${idx}
                 OR u.email ILIKE $${idx}
                 OR t.title_ja ILIKE $${idx}
                 OR a.application_number ILIKE $${idx})`;
  const params = [`%${s}%`];

  if (!looksLikeId(s)) return { sql: text, params, idLookup: false };

  // ponytail: `::text LIKE` forfeits the PK/FK indexes, but it is ONE predicate shape for
  // both a full id and a prefix, and applications is small (measured ~1 ms seq scan).
  // If this table grows, add an expression index on (id::text) or branch full-length
  // terms back to `= $n::uuid`.
  const p = `$${idx + 1}`;
  params.push(`${s}%`);
  return {
    idLookup: true,
    params,
    sql: `(${text}
            OR a.id::text LIKE ${p}
            OR a.applicant_id::text LIKE ${p}
            OR a.template_id::text LIKE ${p}
            OR a.template_version_id::text LIKE ${p})`,
  };
}
