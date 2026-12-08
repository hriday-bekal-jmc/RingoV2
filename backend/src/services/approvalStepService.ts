// Resolved approval step shape + the applicant-trim helper used by the route preview.


export interface ResolvedStep {
  step_order:      number;
  approver_id:     string;
  label:           string;
  action_type:     string;
  /** PERSISTED and load-bearing (migration 123). True on the one SETTLEMENT step an
   *  admin designated to enter 振込予定日 / 金額調整. Stamped at chain-build time,
   *  like action_type, so moving the flag cannot change what an already-pending step
   *  demands out from under the approver looking at it. */
  payment_entry?:  boolean;
  // Preview-only enrichment (not stored in approval_steps)
  approver_name?:   string;
  approver_avatar?: string | null;
  /**
   * PREVIEW ONLY. Set when an approval condition cuts this step off, so the route
   * can be shown complete with the unreachable part greyed out instead of silently
   * omitted. An applicant seeing 6 approvers where 4 will run cannot tell whether
   * their route is configured correctly; seeing 2 of them crossed out, with the
   * reason, is the difference between a route they can check and one they cannot.
   *
   * Never persisted: buildChain still DROPS these for a real submit, so no
   * approval_steps row is ever created for a cut step.
   */
  inactive?:        boolean;
  /** Why it is cut, already phrased for display (ja / en). */
  inactive_reason?: { ja: string; en: string };
  /**
   * The originating slot's type — RINGI | SETTLEMENT | SETTLE_MGR | CONFIRM. Groups the route by
   * phase in the UI, and is persisted to approval_steps.slot_type, where it decides 代理承認
   * authority (a 確認必須 step confers none). buildChain sets it from slot.slot_type, so a slot
   * an admin adds later is covered with no code change.
   */
  stage?:           string;
}

export interface ApplicantRouteTrimResult {
  steps:                      ResolvedStep[];
  skipped_steps:              number;
  skipped_through_step_order: number | null;
}

/**
 * Self-in-route trimming was removed. It came from the old route system where a
 * submitter could sit inside their own route, so approval "started after" them —
 * but that also dropped every approver BEFORE them, emptying otherwise-valid
 * routes. The new slot system avoids self-in-route by design (leave the slot
 * blank / use a higher approver), so we keep the chain EXACTLY as resolved. If a
 * user does appear in their own route, they act as a normal approver on that step.
 *
 * Kept as a pass-through so callers (preview / submit / resubmit) need no changes.
 */
export function skipStepsThroughApplicant(
  steps: ResolvedStep[],
  _applicantId: string,
): ApplicantRouteTrimResult {
  return { steps, skipped_steps: 0, skipped_through_step_order: null };
}
