/**
 * 申請 → 精算 lifecycle rules — which end-of-life action is allowed in which state.
 * One module so the routes (authority) and the API's `actions` flags (what the UI
 * offers) can never disagree.
 *
 *   申請取り消し  (cancel)          — withdraw the WHOLE request; archived, purged after 30 days.
 *                                    Only before anything was approved: an approved 稟議 is a
 *                                    record and is never deleted. Settlement-only forms
 *                                    (pattern 2) have no 稟議, so they stay cancellable.
 *   精算取り消し  (withdraw)        — applicant takes the 精算 back → 未精算 (APPROVED). Any
 *                                    time until 完了, including 精算承認済 (spec: whenever
 *                                    they want). A returned 精算 is already in their hands
 *                                    (resend or close), so it is not offered there.
 *   未精算のまま完了 (close unsettled) — approved but it never happened → COMPLETED with
 *                                    settlement_waived_at; can never be settled again.
 *
 * Pattern ids: 1 = 稟議 only, 2 = 精算 only, 3 = 稟議 → 精算.
 */

export interface LifecycleState {
  status: string;
  pattern_id: number | null;
  /** RETURNED and the returned step is in the SETTLEMENT stage. */
  settlement_returned: boolean;
}

export interface LifecycleActions {
  cancel: boolean;
  withdraw_settlement: boolean;
  close_unsettled: boolean;
}

const SETTLEMENT_ONLY = 2;
const RINGI_THEN_SETTLEMENT = 3;

export function canCancelApplication(s: LifecycleState): boolean {
  if (s.pattern_id === SETTLEMENT_ONLY) {
    return ['PENDING_SETTLEMENT', 'RETURNED', 'SETTLEMENT_APPROVED'].includes(s.status);
  }
  return s.status === 'PENDING_APPROVAL' || (s.status === 'RETURNED' && !s.settlement_returned);
}

export function canWithdrawSettlement(s: LifecycleState): boolean {
  return s.pattern_id === RINGI_THEN_SETTLEMENT
    && (s.status === 'PENDING_SETTLEMENT' || s.status === 'SETTLEMENT_APPROVED');
}

export function canCloseUnsettled(s: LifecycleState): boolean {
  return s.pattern_id === RINGI_THEN_SETTLEMENT
    && (['APPROVED', 'PENDING_SETTLEMENT', 'SETTLEMENT_APPROVED'].includes(s.status)
        || (s.status === 'RETURNED' && s.settlement_returned));
}

export const lifecycleActions = (s: LifecycleState): LifecycleActions => ({
  cancel:              canCancelApplication(s),
  withdraw_settlement: canWithdrawSettlement(s),
  close_unsettled:     canCloseUnsettled(s),
});

/** SQL expression for `settlement_returned`, given the applications alias. */
export const SETTLEMENT_RETURNED_SQL = (alias: string) => `(${alias}.status = 'RETURNED' AND EXISTS (
  SELECT 1 FROM approval_steps sr
  WHERE sr.application_id = ${alias}.id AND sr.stage = 'SETTLEMENT' AND sr.status = 'RETURNED'))`;
