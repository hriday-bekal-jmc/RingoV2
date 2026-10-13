/**
 * Round grouping for the 承認タイムライン.
 *
 * `approval_steps.step_order` carries the resubmit round in its hundreds digit
 * (round 0 = the first submission, round 1 = 101+, and so on — see the offset applied
 * in backend/src/routes/applicationRoutes.ts on resubmit). The timeline groups steps
 * by that digit and labels each group 初回申請 / 再提出 #n.
 *
 * Its own module, not a helper inside ApplicationDetail.tsx, for the same reason
 * fieldVisibility.ts was split out of DetailFieldGrid: importing the page pulls in
 * React and apiClient, and apiClient reads `import.meta.env`, which a plain `tsx`
 * script cannot evaluate. Pure logic in its own file stays testable.
 */

/** Round a step belongs to, from its step_order. */
export const roundOf = (stepOrder: number): number => Math.floor(stepOrder / 100);

/** Position within the round — 承認3 is 3 whether it is step 3, 103 or 703. */
export const ordinalOf = (stepOrder: number): number => stepOrder % 100;

/**
 * Where a round came from: the step_order a previous approver returned to, or null
 * when the round started with a resubmission by the applicant.
 *
 * A round is opened by one of two things, and the divider has to name the right one:
 *   - the applicant resubmitting   -> 再提出N
 *   - an approver rewinding        -> 差し戻し（承認2へ）
 *
 * Both produce a new hundreds block, so the round number alone cannot tell them
 * apart. The previous round's RETURNED step can: `returned_to_order` is NULL for a
 * return to the applicant (which is also true of every row written before migration
 * 124) and holds the target step_order for a rewind.
 *
 * Rounds are contiguous — both offsets are `ceil((max+1)/100)*100` — so round N-1 is
 * the one to look at.
 */
export function rewindTargetOrder(
  steps: ReadonlyArray<{ step_order: number; status: string; returned_to_order?: number | null }>,
  round: number,
): number | null {
  if (round <= 0) return null;
  const prev = steps.find(
    (s) => roundOf(s.step_order) === round - 1 &&
           s.status === 'RETURNED' &&
           s.returned_to_order !== null && s.returned_to_order !== undefined,
  );
  return prev ? prev.returned_to_order! : null;
}

/**
 * Which drawn steps should carry a round header.
 *
 * Two rules, and the second is the one worth keeping:
 *   1. a step that STARTS a round gets the header;
 *   2. the first step actually drawn gets one too, even mid-round.
 *
 * Rule 2 exists because the timeline collapses to a window around the current step.
 * The bookkeeping used to run AFTER the visibility check, so a boundary inside the
 * hidden span advanced nothing and emitted no header at all — the first visible step
 * of a resubmission appeared unlabelled, which is exactly the reported
 * 「再申請できているか不安になる」. Tracking the round for every step and gating only
 * the emission fixes it.
 *
 * A single-round application gets no headers: there is nothing to separate.
 *
 * @param visible the indices being drawn, or null when nothing is collapsed.
 */
export function visibleRoundHeaders(
  stepOrders: number[],
  visible: Set<number> | null,
): Array<{ index: number; round: number }> {
  const rounds = stepOrders.map(roundOf);
  if (new Set(rounds).size <= 1) return [];

  const out: Array<{ index: number; round: number }> = [];
  let prevRound = -1;
  let headerShown = false;
  rounds.forEach((round, i) => {
    const boundary = round !== prevRound;
    prevRound = round;                            // advances even for hidden steps
    if (visible && !visible.has(i)) return;
    if (boundary || !headerShown) out.push({ index: i, round });
    headerShown = true;
  });
  return out;
}
