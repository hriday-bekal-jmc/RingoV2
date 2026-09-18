/**
 * Which route node is "now", and which are behind us.
 *
 * Lives outside RouteTimeline so it can be checked without rendering React — see
 * `routeNodeState.test.ts`. It is the one piece of that component with real logic: it
 * drives what an approver reads as "yours now", so getting it wrong sends someone to the
 * wrong step.
 */

export interface NodeStateStep {
  step_order: number;
  status?: string | null;
}

export interface NodeState {
  isCurrent: boolean;
  isDone:    boolean;
}

/**
 * `step_order` comparison is wrong across resubmit rounds: the hundreds digit encodes the
 * round, so step 5 of the first round (order 5) sorts EARLIER than step 1 of the
 * resubmission (order 101) while actually being history. Read the stored status when the
 * caller has one; route PREVIEWS carry none, so they keep the order comparison.
 *
 * `currentStep` is a tiebreaker, not a fallback: several steps really are PENDING at once,
 * because an acknowledgment (精算管理 / 確認必須) stays open beside a blocking approval.
 * Without it, every open ack would be drawn as "now".
 */
export function routeNodeState(step: NodeStateStep, currentStep?: number): NodeState {
  if (step.status) {
    return {
      isCurrent: step.status === 'PENDING'
        && (currentStep === undefined || step.step_order === currentStep),
      isDone: step.status === 'APPROVED',
    };
  }
  return {
    isCurrent: currentStep !== undefined && step.step_order === currentStep,
    isDone:    currentStep !== undefined && step.step_order <  currentStep,
  };
}
