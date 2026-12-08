/* ===========================================================================
   159 — remove the department-default route and the pre-slot route model

   1. dept_approval_slots (部署デフォルト経路, migration 072). Its admin screen
      (SlotsTab) was removed 2026-07-01, but the chain builder kept falling back to
      it, so any rows saved before then still put people into routes with no screen
      to see or change them. The code no longer reads it.

      Rows are NOT just dropped: each one is copied into the personal route of every
      member of that department whose own slot is empty. Effective routes are
      therefore identical before and after, and the people become visible/editable
      in 管理者パネル → ユーザー → 承認ルート. A user's own entry always wins (only a
      missing row or a NULL approver is filled).

   2. approval_routes / approval_route_steps + applications.route_id — the route
      model from before slots × patterns (071). Nothing reads them: the admin tab
      was unwired, submit/resubmit schemas never accepted route_id.

   Idempotent: the copy runs only while dept_approval_slots exists; every DROP is
   IF EXISTS. Paste-safe: block comments only, no backslash commands, no COMMIT.
   =========================================================================== */

DO $$
BEGIN
  IF to_regclass('public.dept_approval_slots') IS NOT NULL THEN
    INSERT INTO user_approval_slots (user_id, slot_id, approver_id, updated_by)
    SELECT u.id, das.slot_id, das.approver_id, das.updated_by
    FROM dept_approval_slots das
    JOIN users u ON u.department_id = das.department_id
    WHERE das.approver_id IS NOT NULL
    ON CONFLICT (user_id, slot_id) DO UPDATE
      SET approver_id = EXCLUDED.approver_id,
          updated_by  = EXCLUDED.updated_by,
          updated_at  = CURRENT_TIMESTAMP
      WHERE user_approval_slots.approver_id IS NULL;
  END IF;
END $$;

DROP TABLE IF EXISTS dept_approval_slots;

ALTER TABLE applications DROP COLUMN IF EXISTS route_id;
DROP TABLE IF EXISTS approval_route_steps;
DROP TABLE IF EXISTS approval_routes;
