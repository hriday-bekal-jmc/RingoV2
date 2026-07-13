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
