/**
 * 差し戻し先 — which step an approver may send an application back to, and what the
 * rewound round looks like.
 *
 * Pure. No database, no Express. The route reads the stage's rows FOR UPDATE, asks
 * these functions what is legal and what to insert, and writes the answer — which
 * means the rules can be pinned by returnTarget.test.ts without a fixture.
 *
 * ── WHY A REWIND IS A NEW ROUND ──────────────────────────────────────────────
 * The obvious implementation — flip 承認2's APPROVED row back to PENDING — destroys
 * the audit trail: that row would then claim they never approved. CLAUDE.md is
 * explicit that provenance is stored and "an audit trail must not change its story".
 *
 * So a rewind leaves the old round untouched and COPIES the route into a new one,
 * exactly as resubmit already does. `step_order` encodes the round in its hundreds
 * digit, and that mechanism is already load-bearing — real applications sit on round
 * 7 today. A rewind is another round, not a second concept.
 */

/** The subset of an approval_steps row these rules need. */
export interface StepRow {
  step_order:  number;
  stage:       string;
  status:      string;
  action_type: string | null;
  approver_id: string | null;
  slot_type:   string | null;
  label:       string | null;
  payment_entry?: boolean;
}

/** Round number — the hundreds digit. Mirrors frontend utils/timelineRounds.ts. */
export const roundOf = (stepOrder: number): number => Math.floor(stepOrder / 100);

/** Position within the round, so 承認3 is 3 whether it is step 3, 103 or 703. */
export const ordinalOf = (stepOrder: number): number => stepOrder % 100;

/**
 * The next round's base offset. Same formula resubmit uses
 * (applicationRoutes.ts), reproduced here so a rewind and a resubmit can never
 * disagree about where the next round starts.
 */
export const nextRoundOffset = (maxStepOrder: number): number =>
  Math.ceil((maxStepOrder + 1) / 100) * 100;

/**
 * Steps the acting approver may return to, as absolute step_orders.
 *
 * A target must be, all of:
 *   · the same stage        — a 精算 approver cannot reopen a closed 稟議 phase
 *   · the same round        — a previous round is history, not a destination
 *   · earlier than the actor — you cannot return forwards, nor to yourself
 *   · APPROVED              — only a step that actually ran can be re-run
 *   · not CONFIRM           — 確認必須 / 精算管理 are acknowledge-only; the API already
 *                             refuses to return FROM one, and returning TO one would
 *                             park the application on a step that cannot approve
 *   · assigned              — the requirement is 「通知は差し戻された人にいく」, which is
 *                             unsatisfiable when nobody holds the step
 *
 * Ascending, so the caller can render them in route order.
 */
export function selectableReturnTargets(
  stageRows: readonly StepRow[],
  actingOrder: number,
): number[] {
  const round = roundOf(actingOrder);
  return stageRows
    .filter((s) =>
      roundOf(s.step_order) === round &&
      s.step_order < actingOrder &&
      s.status === 'APPROVED' &&
      s.action_type !== 'CONFIRM' &&
      s.approver_id !== null)
    .map((s) => s.step_order)
    .sort((a, b) => a - b);
}

/** One row to INSERT for the rewound round. */
export interface PlannedStep {
  step_order:  number;
  status:      'SKIPPED' | 'PENDING' | 'WAITING';
  stage:       string;
  slot_type:   string | null;
  approver_id: string | null;
  label:       string | null;
  action_type: string | null;
  payment_entry: boolean;
}

/**
 * The rows the rewound round consists of.
 *
 * The whole round is copied, not just the tail, so the step counter keeps reading
 * its true position — "2 / 5", not "1 / 4". That counter comes from one SQL shape
 * used in four places (the approval inbox, the application list, the dashboard and
 * notification route_progress), all of which count rows WITHIN the round:
 *
 *     WHERE application_id = … AND stage = … AND step_order / 100 = s.step_order / 100
 *
 * so the already-approved steps have to be present for the denominator to be right.
 *
 * They are copied as SKIPPED — "this step needs no action this round" — never as
 * APPROVED. An APPROVED copy would carry acted_by and the same approval would then
 * appear twice in 承認履歴 and count twice in any audit. SKIPPED has no actor, so it
 * counts toward the denominator and nothing else. It is also, today, a status with
 * no writer anywhere in the codebase, so nothing else can misread it.
 *
 * Ordinals are preserved (`offset + order % 100`): 承認3 stays …03 across every
 * round, which is what lets the timeline line rounds up against each other.
 *
 * CONFIRM steps after the target are copied too. Re-running the tail means
 * re-acknowledging: those people acknowledged a route run that is now partly redone.
 * It is also required mechanically — approve's "next WAITING by step_order" walk
 * does not special-case action_type, so omitting them would drop the
 * 確認必須 / 精算管理 acknowledgement from the rewound span entirely.
 */
export function planRewoundRound(
  stageRows: readonly StepRow[],
  actingOrder: number,
  targetOrder: number,
  offset: number,
): PlannedStep[] {
  const round = roundOf(actingOrder);
  return stageRows
    .filter((s) => roundOf(s.step_order) === round && s.status !== 'CANCELLED')
    .sort((a, b) => a.step_order - b.step_order)
    .map((s) => ({
      step_order: offset + ordinalOf(s.step_order),
      /* Before the target: already settled, carried only so the counter reads true.
         At the target: the live step, the one that lands in an inbox.
         After it: queued, including the acknowledgements. */
      status: (s.step_order < targetOrder ? 'SKIPPED'
             : s.step_order === targetOrder ? 'PENDING'
             : 'WAITING') as PlannedStep['status'],
      stage:       s.stage,
      slot_type:   s.slot_type,
      approver_id: s.approver_id,
      label:       s.label,
      action_type: s.action_type,
      /* Carried so a rewound 精算 step still offers 振込予定日 / 金額調整. Both are
         optional, and settlements.transfer_date is never cleared, so re-offering
         them is safe. */
      payment_entry: s.payment_entry === true,
    }));
}
