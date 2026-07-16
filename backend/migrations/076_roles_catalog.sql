-- Role catalog — makes roles admin-addable like departments already are.
--
-- `role_permissions` already drives capabilities (can_submit/approve/settle/
-- admin) + nav_pages dynamically per role (see usePermissions.ts) — that part
-- was already fully DB-driven. What was missing was a place to store a
-- role's DISPLAY LABEL and to let an admin create a brand-new role at all;
-- until now the 12 business roles only existed as a hardcoded TS object
-- (frontend/src/config/permissions.ts ROLE_MAP).
--
-- is_system = TRUE for the 12 seeded roles: protects them from deletion
-- (they're load-bearing — approval-chain escalation, allowance rates, etc.
-- reference them by code) but their LABEL can still be renamed like any
-- custom role.

CREATE TABLE IF NOT EXISTS roles (
  code       VARCHAR(32) PRIMARY KEY,
  label_ja   TEXT NOT NULL,
  label_en   TEXT NOT NULL,
  is_system  BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO roles (code, label_ja, label_en, is_system) VALUES
  ('SHITSUCHO',         '室長',               'Division Chief',        TRUE),
  ('GM',                'ゼネラルマネージャー', 'General Manager',       TRUE),
  ('SENIOR_MANAGER',    'シニアマネージャー',   'Senior Manager',        TRUE),
  ('MANAGER',           'マネージャー',         'Manager',               TRUE),
  ('SUB_MANAGER',       'サブマネージャー',     'Sub Manager',           TRUE),
  ('SUB_MANAGER_TSUKI', 'サブマネージャー付',   'Associate Sub Manager', TRUE),
  ('LEADER',            'リーダー',             'Leader',                TRUE),
  ('SUB_LEADER',        'サブリーダー',         'Sub Leader',            TRUE),
  ('CHIEF',             'チーフ',               'Chief',                 TRUE),
  ('MEMBER',            'メンバー',             'Member',                TRUE),
  ('SENMU',             '専務',                 'Managing Director',     TRUE),
  ('PRESIDENT',         '社長',                 'President',             TRUE),
  ('ADMIN',             'システム管理者',       'System Administrator',  TRUE)
ON CONFLICT (code) DO NOTHING;

-- FK so role_permissions can never reference a role that doesn't exist in the
-- catalog — the DB enforces validity instead of a hand-maintained JS role Set
-- (which is exactly the kind of hardcoded list this whole feature replaces).
-- Must run AFTER the seed above — role_permissions already holds these 13
-- codes, so the constraint would fail if `roles` weren't populated first.
ALTER TABLE role_permissions DROP CONSTRAINT IF EXISTS role_permissions_role_fkey;
ALTER TABLE role_permissions ADD CONSTRAINT role_permissions_role_fkey
  FOREIGN KEY (role) REFERENCES roles(code);

-- Same for users.role — otherwise a typo'd or since-deleted role code would
-- silently assign a user to a role that resolves to nothing everywhere else.
-- Confirmed safe: current distinct users.role values are a subset of the seed above.
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_fkey;
ALTER TABLE users ADD CONSTRAINT users_role_fkey
  FOREIGN KEY (role) REFERENCES roles(code);

-- Column default was still 'EMPLOYEE' from the original schema (migration 001),
-- stale since migration 046 renamed that role to MEMBER — no code path relies on
-- it (every INSERT INTO users sets role explicitly), but it would now violate
-- the FK above if anything ever did.
ALTER TABLE users ALTER COLUMN role SET DEFAULT 'MEMBER';
