-- 086: Manual ordering for departments AND roles.
-- Adds sort_order so admins can arrange them; every list orders by it, so the
-- chosen order shows everywhere. Backfilled from the existing implicit order.
--
-- NOTE: roles.sort_order must be added here even though some dev DBs already have
-- it — a fresh/prod DB (only committed migrations) does NOT, and the roles list
-- query now ORDER BY sort_order, so a missing column 500s the endpoint. IF NOT
-- EXISTS makes this safe to re-run.

-- ── departments ──────────────────────────────────────────────────────────────
ALTER TABLE departments ADD COLUMN IF NOT EXISTS sort_order INT;

UPDATE departments d SET sort_order = o.rn
FROM (SELECT id, row_number() OVER (ORDER BY created_at) AS rn FROM departments) o
WHERE o.id = d.id AND d.sort_order IS NULL;

-- ── roles (PK is `code`, not `id`; system roles kept first) ───────────────────
ALTER TABLE roles ADD COLUMN IF NOT EXISTS sort_order INT;

UPDATE roles r SET sort_order = o.rn
FROM (SELECT code, row_number() OVER (ORDER BY is_system DESC, created_at) AS rn FROM roles) o
WHERE o.code = r.code AND r.sort_order IS NULL;
