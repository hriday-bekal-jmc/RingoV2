-- 087: Drop redundant indexes.
--
-- WHY: EXPLAIN on the accounting list showed Planning 76.9ms vs Execution 0.8ms —
-- planning dominates 100:1, and every extra index on a joined table is another
-- candidate the planner must consider (plus write cost on every insert/update).
--
-- Only STRICT PREFIX redundancy is dropped: each index below is a leading-column
-- subset of a wider index that remains, so the planner can serve every query the
-- dropped one served. pg_stat_user_indexes confirmed idx_scan = 0 on all of them,
-- while the partial `_active_` twins (WHERE archived_at IS NULL — what every list
-- query actually filters on) carry the real traffic.
--
-- Deliberately KEPT (not redundant, despite looking similar):
--   idx_apps_created / idx_apps_created_id  — subset is the one actually chosen;
--       superset serves keyset pagination (created_at, id) at scale.
--   idx_steps_app / idx_steps_app_stage_status_order — status sits mid-key in the
--       wider index, so it can't cleanly serve (app, stage) ORDER BY step_order.
--       Both are hot (11.7k / 45.9k scans).
--   idx_settlements_created_id — 0 scans only because the table is tiny; it is the
--       accounting list's ORDER BY (created_at DESC, id DESC) and will be needed.
--
-- CONCURRENTLY is intentionally NOT used: DROP INDEX takes a brief ACCESS EXCLUSIVE
-- lock, but these are all small (8-16 kB) so it's sub-millisecond. Run outside peak
-- if you want to be strict.

-- applications: (status) ⊂ (status, created_at DESC, id DESC)
DROP INDEX IF EXISTS idx_apps_status;

-- applications: (applicant_id, status) ⊂ (applicant_id, status, created_at DESC)
DROP INDEX IF EXISTS idx_apps_applicant_status;

-- applications: (applicant_id, created_at DESC) ⊂ (applicant_id, created_at DESC, id DESC)
DROP INDEX IF EXISTS idx_apps_applicant_created;

-- settlements: (status) ⊂ (status, created_at DESC)
DROP INDEX IF EXISTS idx_settlements_status;

-- event_outbox: (created_at) WHERE published_at IS NULL
--            ⊂ (created_at, locked_until) WHERE published_at IS NULL
DROP INDEX IF EXISTS idx_outbox_unpublished;

-- Refresh planner stats on the affected tables so the next plans use current data.
ANALYZE applications;
ANALYZE settlements;
ANALYZE event_outbox;
