-- 088: Two new capabilities — 全社閲覧 (can_view_all) and 全社承認 (can_approve_all).
--
-- WHY: until now the ONLY way to grant company-wide visibility or company-wide
-- approval was full `is_admin`, which also handed over accounting + the admin
-- panel. These two capabilities let those jobs be granted with least privilege:
--
--   can_view_all    → read every application, NO actions (auditor / exec oversight)
--   can_approve_all → read + approve any application, e.g. covering an absence or
--                     unblocking a stuck route. Audited: acting outside your own
--                     route step writes an audit_logs row.
--
-- Deliberately NOT touching can_approve. Redefining it would silently promote the
-- 9 roles that already have can_approve = TRUE into company-wide approvers — a
-- privilege escalation delivered by migration. can_approve keeps its meaning
-- ("eligible to be assigned as an approver"); both new flags default FALSE.
--
-- Idempotent.

-- ── role_permissions: two new flags, default off ─────────────────────────────
ALTER TABLE role_permissions ADD COLUMN IF NOT EXISTS can_view_all    BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE role_permissions ADD COLUMN IF NOT EXISTS can_approve_all BOOLEAN NOT NULL DEFAULT FALSE;

-- ADMIN role mirrors is_admin's effective access (the resolver treats is_admin as
-- a superset anyway; this keeps the admin matrix visually truthful).
UPDATE role_permissions
   SET can_view_all = TRUE, can_approve_all = TRUE
 WHERE role = 'ADMIN';

-- ── user_capability_overrides: widen the allowed capability list ──────────────
-- The existing CHECK only permits can_approve/can_settle/can_admin, so inserting
-- the new capabilities as a per-user override would fail.
ALTER TABLE user_capability_overrides
  DROP CONSTRAINT IF EXISTS user_capability_overrides_capability_check;

ALTER TABLE user_capability_overrides
  ADD CONSTRAINT user_capability_overrides_capability_check
  CHECK (capability IN (
    'can_approve',      -- legacy: eligible to be assigned as approver
    'can_settle',       -- 精算管理アクセス
    'can_admin',        -- 管理者パネルアクセス
    'can_view_all',     -- 全社閲覧 (read-only)
    'can_approve_all'   -- 全社承認 (read + act on any application)
  ));
