/**
 * When is a PENDING approval_step still actionable?
 *
 * Real approvals (承認) only act while the application is mid-route. Acknowledgment
 * steps (精算管理 / 確認必須, action_type='CONFIRM') are non-blocking by design
 * (migration 090): the stage finalizes without them, so by the time their turn comes
 * the app is ALREADY 精算承認済 — sitting in 精算管理一覧 — or even 完了 because
 * accounting closed it.
 *
 * Those steps must stay visible and actionable there. Otherwise:
 *   - 精算管理 can never acknowledge, since their work starts only once the app
 *     reaches the accounting page, and
 *   - the owed 確認 sticks in that person's 確認依頼 count forever, un-clearable.
 *
 * Pure module on purpose — no express/db imports — so the self-check can run it.
 */

/** Statuses where the approval route is still running. */
export const ROUTE_ACTIVE_STATUSES = ['PENDING_APPROVAL', 'PENDING_SETTLEMENT'];

/**
 * Post-route statuses where an owed acknowledgment survives.
 * REJECTED / CANCELLED are deliberately absent: a dead application asks for no
 * acknowledgment, and leaving one pending would be a task nobody can resolve.
 */
export const ACK_TAIL_STATUSES = ['SETTLEMENT_APPROVED', 'COMPLETED'];

export function canActOnStatus(appStatus: string, actionType: string | null): boolean {
  if (ROUTE_ACTIVE_STATUSES.includes(appStatus)) return true;
  return actionType === 'CONFIRM' && ACK_TAIL_STATUSES.includes(appStatus);
}

const sqlList = (v: string[]): string => v.map((s) => `'${s}'`).join(',');

/**
 * SQL form of canActOnStatus for the pending-inbox / count queries.
 * `a` must be the applications alias; pass the approval_steps alias.
 * Values are module constants, never user input — no injection surface.
 */
export const stepActionable = (step: string): string =>
  `(a.status IN (${sqlList(ROUTE_ACTIVE_STATUSES)})
     OR (${step}.action_type = 'CONFIRM' AND a.status IN (${sqlList(ACK_TAIL_STATUSES)})))`;

