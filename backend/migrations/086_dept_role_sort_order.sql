-- 086: Manual ordering for departments.
-- Roles already have a populated sort_order; the roles list query just wasn't
-- using it (fixed in code). Departments had none — add + backfill from the
-- existing created_at order so nothing jumps on first load.

ALTER TABLE departments ADD COLUMN IF NOT EXISTS sort_order INT;

UPDATE departments d SET sort_order = o.rn
FROM (SELECT id, row_number() OVER (ORDER BY created_at) AS rn FROM departments) o
WHERE o.id = d.id AND d.sort_order IS NULL;
