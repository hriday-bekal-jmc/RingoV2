// Shared date-basis SQL fragment for accounting settlement filters.
// Used by both the list endpoint (accountingRoutes) and the CSV export
// worker so "what you see is what you export" stays true by construction.

export type SettlementDateBasis = 'submitted' | 'approved' | 'transfer';

const EXPR: Record<SettlementDateBasis, string> = {
  // 精算提出日 — existing default behavior, unchanged.
  submitted: `COALESCE(a.settlement_submitted_at, s.created_at)`,
  // 最終承認日 — last SETTLEMENT-stage approval. No stored column; computed
  // live via subquery. Fine at this data volume (see settlement_approved_at
  // migration note below if it ever needs an index).
  approved: `(SELECT MAX(ast.acted_at) FROM approval_steps ast
              WHERE ast.application_id = a.id AND ast.stage = 'SETTLEMENT' AND ast.status = 'APPROVED')`,
  // 振込日 — rows without a transfer_date naturally fall outside any range filter.
  transfer: `s.transfer_date`,
};

export function parseDateBasis(raw: unknown): SettlementDateBasis {
  return raw === 'approved' || raw === 'transfer' ? raw : 'submitted';
}

export function dateBasisExpr(basis: SettlementDateBasis): string {
  return EXPR[basis];
}

// ── Two independent date-range filters (最終承認日 + 振込日) ────────────────────
// The accounting screen filters on the approval date AND the transfer date at
// the same time, each with its own from/to. This builder appends the matching
// SQL to a caller-owned params array so list, count, and CSV export all produce
// byte-identical WHERE clauses ("what you see is what you export").
export interface SettlementDateFilters {
  approvedFrom?: string | null;
  approvedTo?:   string | null;
  transferFrom?: string | null;
  transferTo?:   string | null;
}

function asDate(v: unknown): string | null {
  // Only accept YYYY-MM-DD; anything else is ignored (defence-in-depth — values
  // are also bound as params, never interpolated).
  return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null;
}

export function parseDateFilters(q: Record<string, unknown>): SettlementDateFilters {
  return {
    approvedFrom: asDate(q.approved_from),
    approvedTo:   asDate(q.approved_to),
    transferFrom: asDate(q.transfer_from),
    transferTo:   asDate(q.transfer_to),
  };
}

/**
 * Appends "AND <expr>::date >= $n::date ..." fragments for whichever bounds are
 * set, pushing each bound onto `params` (so placeholder numbers stay correct no
 * matter what else the caller already put in the array). Returns '' when none set.
 */
export function appendDateFilters(f: SettlementDateFilters, params: unknown[]): string {
  const parts: string[] = [];
  const bind = (v: string) => { params.push(v); return `$${params.length}`; };
  if (f.approvedFrom) parts.push(`${EXPR.approved}::date >= ${bind(f.approvedFrom)}::date`);
  if (f.approvedTo)   parts.push(`${EXPR.approved}::date <= ${bind(f.approvedTo)}::date`);
  if (f.transferFrom) parts.push(`${EXPR.transfer}::date >= ${bind(f.transferFrom)}::date`);
  if (f.transferTo)   parts.push(`${EXPR.transfer}::date <= ${bind(f.transferTo)}::date`);
  return parts.length ? ' AND ' + parts.join(' AND ') : '';
}
