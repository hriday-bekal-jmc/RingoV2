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
