// Shared helper for resolving approval route steps into concrete user IDs.
//
// approval_route_steps stores either:
//   - approver_id  (specific user)  — pre-resolved
//   - approver_role (e.g. "MANAGER") — needs lookup at submit/resubmit time
//
// Old code did the lookup in a per-step loop:  N steps = N queries (N+1).
// This helper does it in ONE batched query for all roles in the route.
//
// Used by applicationRoutes (submit, resubmit, settle, settle-resubmit).

import type pg from 'pg';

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

interface RawStep {
  step_order:    number;
  approver_id:   string | null;
  approver_role: string | null;
  label:         string;
  action_type:   string;
}

/**
 * Resolve role-based steps in a route to concrete users in one DB round-trip.
 *
 * Throws (with status: 422) if:
 *   - The route has no steps
 *   - A step has neither approver_id nor approver_role
 *   - A step's role has no active user
 *
 * @param errorPrefix Optional prefix for error messages, e.g. "精算ルート"
 *                    Used to disambiguate RINGI vs SETTLEMENT errors.
 */
export async function resolveApprovalSteps(
  client:      pg.PoolClient,
  routeId:     string,
  errorPrefix: string = '',
): Promise<ResolvedStep[]> {
  const stepsRes = await client.query(
    `SELECT step_order, approver_id, approver_role, label, action_type
     FROM approval_route_steps
     WHERE route_id = $1
     ORDER BY step_order ASC`,
    [routeId],
  );

  const raws = stepsRes.rows as RawStep[];
  if (raws.length === 0) {
    throw Object.assign(
      new Error(`${errorPrefix ? errorPrefix + 'の' : ''}ルートにステップがありません`),
      { status: 422 },
    );
  }

  // Collect distinct roles needing lookup
  const roleSet = new Set<string>();
  for (const r of raws) {
    if (!r.approver_id && r.approver_role) roleSet.add(r.approver_role);
  }

  // Single batched lookup. Order by role + created_at so we deterministically
  // pick the *first* active user per role (same behaviour as the old code's
  // ORDER BY created_at ASC LIMIT 1 per role).
  const roleToUserId = new Map<string, string>();
  if (roleSet.size > 0) {
    const userRes = await client.query(
      `SELECT DISTINCT ON (role) role, id
       FROM users
       WHERE role = ANY($1::text[]) AND is_active = TRUE
       ORDER BY role, created_at ASC`,
      [[...roleSet]],
    );
    for (const row of userRes.rows as Array<{ role: string; id: string }>) {
      roleToUserId.set(row.role, row.id);
    }
  }

  // Map raw → resolved
  const resolved: ResolvedStep[] = [];
  for (const raw of raws) {
    if (raw.approver_id) {
      resolved.push({
        step_order:  raw.step_order,
        approver_id: raw.approver_id,
        label:       raw.label,
        action_type: raw.action_type,
      });
    } else if (raw.approver_role) {
      const uid = roleToUserId.get(raw.approver_role);
      if (!uid) {
        throw Object.assign(
          new Error(
            `${errorPrefix ? errorPrefix + 'の' : ''}ステップ "${raw.label}" の承認者（役割: ${raw.approver_role}）が見つかりません`,
          ),
          { status: 422 },
        );
      }
      resolved.push({
        step_order:  raw.step_order,
        approver_id: uid,
        label:       raw.label,
        action_type: raw.action_type,
      });
    } else {
      throw Object.assign(
        new Error(
          `${errorPrefix ? errorPrefix + 'の' : ''}ステップ "${raw.label}" に承認者が設定されていません`,
        ),
        { status: 422 },
      );
    }
  }

  return resolved;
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
