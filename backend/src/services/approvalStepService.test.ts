import { describe, expect, it } from 'vitest';
import { skipStepsThroughApplicant, type ResolvedStep } from './approvalStepService';

const step = (order: number, approverId: string): ResolvedStep => ({
  step_order:  order,
  approver_id: approverId,
  label:       `step-${order}`,
  action_type: 'APPROVE',
});

/**
 * skipStepsThroughApplicant is now a PASS-THROUGH, deliberately.
 *
 * It used to drop every step up to and including the applicant's own, on the theory that you
 * need not approve your own request. That silently deleted the approvers BEFORE the applicant
 * too, which is how a route came back nearly empty and looked like a missing-approver bug. A
 * user who appears in their own route now acts as a normal approver.
 *
 * These tests pin the pass-through so a future change cannot quietly reinstate the trimming.
 * The return shape is kept (steps / skipped_steps / skipped_through_step_order) because the
 * submit paths still record it in the audit metadata.
 */
describe('skipStepsThroughApplicant (pass-through)', () => {
  it('keeps the full route when the applicant is not an approver', () => {
    const steps = [step(1, 'manager'), step(2, 'section-head')];

    const result = skipStepsThroughApplicant(steps, 'employee');

    expect(result.steps).toEqual(steps);
    expect(result.skipped_steps).toBe(0);
    expect(result.skipped_through_step_order).toBeNull();
  });

  it('keeps the full route even when the applicant IS an approver', () => {
    const steps = [step(1, 'manager'), step(2, 'section-head'), step(3, 'gm')];

    const result = skipStepsThroughApplicant(steps, 'section-head');

    expect(result.steps).toEqual(steps);
    expect(result.skipped_steps).toBe(0);
    expect(result.skipped_through_step_order).toBeNull();
  });

  it('never drops approvers who come BEFORE the applicant', () => {
    const steps = [step(1, 'manager'), step(2, 'section-head'), step(3, 'section-head'), step(4, 'gm')];

    const result = skipStepsThroughApplicant(steps, 'section-head');

    expect(result.steps).toEqual(steps);
    expect(result.steps[0].approver_id).toBe('manager');
    expect(result.skipped_steps).toBe(0);
  });

  it('returns the same step objects for an empty route', () => {
    const result = skipStepsThroughApplicant([], 'anyone');

    expect(result.steps).toEqual([]);
    expect(result.skipped_steps).toBe(0);
    expect(result.skipped_through_step_order).toBeNull();
  });
});
