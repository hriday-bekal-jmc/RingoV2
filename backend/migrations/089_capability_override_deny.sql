-- 089: Per-user capability overrides become tri-state (inherit / grant / DENY).
--
-- WHY: overrides were additive only — they could GRANT a capability the role lacked
-- but never REMOVE one the role gave. Real orgs need the exception: "everyone with
-- this role approves, except this one person". Without deny, the only workaround was
-- inventing a near-duplicate role, which is how role lists rot.
--
-- Model (same precedence as AWS IAM / most RBAC systems): an explicit DENY beats a
-- role grant. Resolution order in services/capabilities.ts:
--
--   1. is_admin            → true. Deliberately absolute: is_admin is a global
--                            superset in this app, and a half-denied admin would be
--                            confusing. Remove the admin flag itself to restrict.
--   2. explicit DENY row   → false   (overrides the role)
--   3. explicit ALLOW row  → true
--   4. role_permissions    → the role default
--   5. otherwise           → false
--
-- No row at all = inherit from the role, which stays the common case.
-- Idempotent.

ALTER TABLE user_capability_overrides
  ADD COLUMN IF NOT EXISTS effect VARCHAR(5) NOT NULL DEFAULT 'ALLOW';

-- Existing rows were all grants by definition.
UPDATE user_capability_overrides SET effect = 'ALLOW' WHERE effect IS NULL;

ALTER TABLE user_capability_overrides
  DROP CONSTRAINT IF EXISTS user_capability_overrides_effect_check;

ALTER TABLE user_capability_overrides
  ADD CONSTRAINT user_capability_overrides_effect_check
  CHECK (effect IN ('ALLOW', 'DENY'));
