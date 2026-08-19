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

/**
 * 代理承認 — does holding step `mine` let the actor approve on behalf of pending step `pending`?
 *
 * The idea is "someone further along the route covers for the assignee who is holding it up".
 * The rule was only "same stage, later step_order", which quietly included 確認必須: `stage` is
 * just RINGI | SETTLEMENT (there is no CONFIRM stage), so a 確認必須 step sits in stage RINGI
 * beside the 承認 steps with a HIGHER step_order. Its holder therefore looked "downstream of
 * everyone" and was offered 代理承認 for the whole route ahead of them.
 *
 * 確認必須 is not part of the route. It is circulation bolted onto the end — non-blocking, cannot
 * 差し戻し or 却下, and the stage finalizes without it. Someone whose only place is to be informed
 * afterwards must not approve the steps before them; that hands the weakest role in the chain the
 * power to sign off the entire chain.
 *
 * WHY slot_type AND NOT action_type
 * 精算管理 is stamped action_type='CONFIRM' too (buildChain stamps both ack phases), but it IS on
 * the settlement path — accounting sits in the route and does the payment work, so it keeps its
 * 代理承認. Keying on action_type revoked that as well, which was wrong. slot_type separates the
 * two: only the 確認必須1..3 slots are pure circulation.
 *
 * COALESCE, not a bare comparison: `NULL <> 'CONFIRM'` evaluates to NULL, which would silently
 * drop every legacy step from the pre-slot route system and revoke proxy far past the intent.
 *
 * Same predicate in all three places that ask the question — the pending-count badge, the 代理承認
 * list, and the write-side check — because a badge that counts what the list will not show, or a
 * list that offers what the server then refuses, is its own bug.
 *
 * Takes the alias (like stepActionable) rather than being a bare string: callers were writing
 * `AND ms.${...}`, which renders `ms.COALESCE(slot_type, '')` — not valid SQL. Owning the alias
 * makes that impossible to get wrong. Pass '' for an unaliased single-table query.
 */
export const proxyCoveringStep = (step: string): string =>
  `COALESCE(${step ? `${step}.` : ''}slot_type, '') <> 'CONFIRM'`;
