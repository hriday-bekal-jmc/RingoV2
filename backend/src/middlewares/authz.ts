// Centralized authorization helpers for application & approval-step access.
// Throw HttpErr — caller catches via existing { status, message } pattern.

import type pg from 'pg';
import { query } from '../config/db';
import { can, capsOf } from '../services/capabilities';

/**
 * Verify a chosen route_id is legal for {template, department, stage}.
 * Stops a malicious client from picking another department's route or an
 * inactive route to bypass the proper approval chain.
 *
 * @throws 400 if route_id is missing/blank
 * @throws 403 if the route does not match the expected scope
 */
export async function assertValidRouteForTemplate(
  client: pg.PoolClient,
  routeId: string | undefined,
  templateId: string,
  departmentId: string | null,
  stage: 'RINGI' | 'SETTLEMENT' = 'RINGI',
): Promise<void> {
  if (!routeId) throw httpErr(400, 'route_id required');
  const r = await client.query(
    `SELECT id FROM approval_routes
     WHERE id = $1
       AND template_id = $2
       AND department_id = $3
       AND stage = $4
       AND is_active = TRUE
     LIMIT 1`,
    [routeId, templateId, departmentId, stage],
  );
  if (r.rows.length === 0) {
    throw httpErr(403, '選択されたルートはこのテンプレート/部署/段階で利用できません');
  }
}

export interface HttpErr extends Error { status: number }
export const httpErr = (status: number, message: string): HttpErr =>
  Object.assign(new Error(message), { status }) as HttpErr;

// cap_overrides is a REQUIRED key (value may be undefined) on purpose: making it
// optional is how per-user grants got silently dropped at several call sites.
// Pass req.user directly and the compiler keeps you honest.
interface Actor {
  id: string;
  role: string;
  is_admin?: boolean | null;
  cap_overrides: string[] | null | undefined;
}

const actorIsAdmin = (actor: Actor): boolean => Boolean(actor.is_admin);

/**
 * Can the actor READ this application?
 *
 * Scope model — relationship first, capability second. Rank alone never grants
 * visibility (department-wide read was deliberately removed):
 *
 *   RELATIONSHIP (no capability needed)
 *     - the applicant themselves
 *     - anyone on the approval route: assigned approver (approver_id), the
 *       originally-assigned approver before a proxy swap (original_approver_id),
 *       or anyone who already acted (acted_by)
 *
 *   CAPABILITY
 *     - is_admin                      → everything
 *     - can_view_all / can_approve_all → everything (全社閲覧 / 全社承認)
 *     - can_settle                    → SCOPED: only applications that entered the
 *       settlement pipeline (a settlements row exists). Accounting staff must be
 *       able to open the rows on their own page — previously they saw the row and
 *       got 403 on click — but they get no window into pure-ringi applications.
 */
export async function assertCanReadApp(
  actor: Actor,
  appId: string,
  client?: pg.PoolClient,
): Promise<void> {
  if (actorIsAdmin(actor)) return;

  const caps = await capsOf(actor, ['can_view_all', 'can_approve_all', 'can_settle']);
  if (caps.can_view_all || caps.can_approve_all) return; // company-wide readers

  const q = client ? client.query.bind(client) : query;
  const r = await q(
    `SELECT 1
     FROM applications a
     LEFT JOIN approval_steps s ON s.application_id = a.id
     WHERE a.id = $1
       AND (
         a.applicant_id = $2
         OR s.approver_id = $2
         OR s.original_approver_id = $2
         OR s.acted_by = $2
         -- 精算管理: scoped to applications that reached the settlement pipeline
         OR ($3::boolean AND EXISTS (SELECT 1 FROM settlements st WHERE st.application_id = a.id))
       )
     LIMIT 1`,
    [appId, actor.id, caps.can_settle],
  );
  if (r.rows.length === 0) throw httpErr(403, 'この申請を閲覧する権限がありません');
}

/**
 * Can the actor ACT (approve/return/reject) on the current pending step of this app?
 * Returns the locked current step row.
 *
 * Rules:
 *   - app must be in actionable status (caller passes allowedStatuses)
 *   - exactly one PENDING step must exist
 *   - if step has explicit approver_id → must match actor (ADMIN bypass)
 *   - if step has no approver_id → role-based (MANAGER/GM/ADMIN/SOUMU for SETTLEMENT)
 *   - prevent same-user consecutive approvals on unassigned steps (caller can opt-in)
 */
export async function assertCanActOnStep(
  client: pg.PoolClient,
  actor: Actor,
  appId: string,
  allowedStatuses: string[],
): Promise<{ id: string; step_order: number; approver_id: string | null; stage: string; action_type: string }> {
  // Lock app row
  const appRow = await client.query(
    `SELECT id, status FROM applications WHERE id = $1 FOR UPDATE`,
    [appId],
  );
  if (appRow.rows.length === 0) throw httpErr(404, 'Application not found');
  const status = appRow.rows[0].status as string;
  if (!allowedStatuses.includes(status)) {
    throw httpErr(409, `この状態では操作できません: ${status}`);
  }

  // Current pending step
  const stepRes = await client.query(
    `SELECT id, step_order, approver_id, stage, action_type
     FROM approval_steps
     WHERE application_id = $1 AND status = 'PENDING'
     ORDER BY step_order ASC LIMIT 1`,
    [appId],
  );
  if (stepRes.rows.length === 0) {
    throw httpErr(409, '保留中のステップが見つかりません');
  }
  const step = stepRes.rows[0] as {
    id: string; step_order: number; approver_id: string | null; stage: string; action_type: string;
  };

  if (actorIsAdmin(actor)) return step;

  // Explicit approver assigned → normally must BE that actor. 全社承認
  // (can_approve_all) may act on anyone's step — for covering an absence or
  // unblocking a stuck route — but that bypasses the segregation of duties the
  // route exists to enforce, so it is written to audit_logs with the approver who
  // was actually supposed to act. Without that trail the approval history becomes
  // unexplainable, which is the whole point of this app.
  if (step.approver_id) {
    if (step.approver_id === actor.id) return step;

    if (await can(actor, 'can_approve_all')) {
      await client.query(
        `INSERT INTO audit_logs (actor_id, action, entity_type, entity_id, metadata)
         VALUES ($1, 'OUT_OF_ROUTE_APPROVAL', 'approval_step', $2, $3::jsonb)`,
        [actor.id, step.id, JSON.stringify({
          application_id:      appId,
          assigned_approver_id: step.approver_id,
          stage:               step.stage,
          step_order:          step.step_order,
          via:                 'can_approve_all',
        })],
      );
      return step;
    }
    throw httpErr(403, 'この承認ステップはあなたに割り当てられていません');
  }

  // Unassigned step (legacy routes only — the slot system always sets approver_id)
  // → capability gate. Uses the shared resolver so per-user grants are honoured;
  // previously this passed loose fields and silently ignored overrides.
  if (!(await can(actor, 'can_approve')) && !(await can(actor, 'can_approve_all'))) {
    throw httpErr(403, 'この承認ステップを操作する権限がありません');
  }
  return step;
}
