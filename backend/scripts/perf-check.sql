/* perf-check.sql - read-only performance diagnostics. NO superuser needed.

   PASTE-SAFE: contains no backslash meta-commands and no "--" comments, so it
   works whether you run it with -f or paste it straight into psql (SQL ends at
   ";" not at newlines, so a paste that loses line breaks still works).

   Preferred:  psql -h localhost -U ringo_user -d ringo_db -f perf-check.sql > perf.txt 2>&1
   Or paste:   psql -h localhost -U ringo_user -d ringo_db   then paste this whole file.
*/

/* 1. ROW COUNTS - context. Tiny tables + slow pages = fixed overhead
      (planning / round trips / payload), NOT data volume. */
SELECT '=== 1. ROW COUNTS ===' AS section;
SELECT 'applications' AS tbl, count(*) FROM applications
UNION ALL SELECT 'settlements',    count(*) FROM settlements
UNION ALL SELECT 'approval_steps', count(*) FROM approval_steps
UNION ALL SELECT 'event_outbox',   count(*) FROM event_outbox
UNION ALL SELECT 'uploaded_files', count(*) FROM uploaded_files;

/* 2. THE KEY MEASUREMENT - the accounting list (the page that lags).
      If "Planning Time" is near or above "Execution Time", the cost is PLANNING
      (too many indexes / plans never reused), not the data. */
SELECT '=== 2. ACCOUNTING LIST - planning vs execution ===' AS section;
EXPLAIN (ANALYZE, BUFFERS)
SELECT s.id, s.expected_amount, s.actual_amount, s.transfer_date, s.version,
       a.id AS application_id, a.application_number, a.status,
       a.form_data, a.settlement_data,
       ft.schema_definition, ft.settlement_schema, ft.title_ja,
       u.full_name, d.name AS department_name,
       pending_step.id AS pending_step_id, pending_approver.full_name AS pending_approver_name
FROM settlements s
JOIN applications a    ON a.id  = s.application_id
JOIN form_templates ft ON ft.id = a.template_id
JOIN users u           ON u.id  = a.applicant_id
LEFT JOIN departments d ON d.id = u.department_id
LEFT JOIN LATERAL (
  SELECT id, approver_id, label FROM approval_steps
  WHERE application_id = a.id AND stage = 'SETTLEMENT' AND status = 'PENDING'
  ORDER BY step_order ASC LIMIT 1
) pending_step ON TRUE
LEFT JOIN users pending_approver ON pending_approver.id = pending_step.approver_id
LEFT JOIN users adj_user         ON adj_user.id        = s.adjusted_by
WHERE a.status IN ('SETTLEMENT_APPROVED','COMPLETED') AND a.archived_at IS NULL
ORDER BY s.created_at DESC, s.id DESC
LIMIT 26;

/* 3. The COUNT(*) that page 0 also pays - same joins again, second planning pass. */
SELECT '=== 3. ACCOUNTING COUNT - the second pass ===' AS section;
EXPLAIN (ANALYZE)
SELECT COUNT(*)::int
FROM settlements s JOIN applications a ON a.id = s.application_id
WHERE a.status IN ('SETTLEMENT_APPROVED','COMPLETED') AND a.archived_at IS NULL;

/* 4. WASTED PAYLOAD - these 4 JSONB columns are pulled per row only to recompute
      amounts, then discarded before the response. kb_per_page = waste per load. */
SELECT '=== 4. WASTED JSONB PAYLOAD PER ROW ===' AS section;
SELECT round(avg(len))::int AS avg_bytes, max(len) AS max_bytes,
       round(avg(len)*25/1024.0)::int AS kb_per_page
FROM (
  SELECT octet_length(a.form_data::text)
       + octet_length(COALESCE(a.settlement_data::text,''))
       + octet_length(ft.schema_definition::text)
       + octet_length(COALESCE(ft.settlement_schema::text,'')) AS len
  FROM settlements s
  JOIN applications a    ON a.id  = s.application_id
  JOIN form_templates ft ON ft.id = a.template_id
  WHERE a.status IN ('SETTLEMENT_APPROVED','COMPLETED') AND a.archived_at IS NULL
) x;

/* 5. APPLICATION DETAIL - 3 serial round trips in one handler. Add their
      planning+execution, then compare to the browser network tab for that
      request: the gap is Node + network, not the DB. */
SELECT '=== 5a. DETAIL - authz check ===' AS section;
EXPLAIN (ANALYZE)
SELECT 1 FROM applications a
LEFT JOIN approval_steps s ON s.application_id = a.id
WHERE a.id = (SELECT id FROM applications ORDER BY created_at DESC LIMIT 1)
  AND (a.applicant_id = a.applicant_id OR s.approver_id = a.applicant_id)
LIMIT 1;

SELECT '=== 5b. DETAIL - steps fetch ===' AS section;
EXPLAIN (ANALYZE)
SELECT s.step_order, s.stage, s.status, s.label, s.acted_at, u.full_name
FROM approval_steps s LEFT JOIN users u ON u.id = s.approver_id
WHERE s.application_id = (SELECT id FROM applications ORDER BY created_at DESC LIMIT 1)
ORDER BY s.stage, s.step_order;

/* 6. INDEX USAGE - idx_scan = 0 after real traffic means dead weight (write cost
      + planner noise). Compare the partial _active_ indexes to their full twins. */
SELECT '=== 6. INDEX USAGE ===' AS section;
SELECT relname AS tbl, indexrelname AS idx, idx_scan,
       pg_size_pretty(pg_relation_size(indexrelid)) AS size
FROM pg_stat_user_indexes
WHERE relname IN ('applications','approval_steps','settlements','event_outbox','uploaded_files')
ORDER BY idx_scan ASC, relname;

/* 7. CACHE + CONNECTIONS - cache_hit_pct under 99 means shared_buffers is too
      small. If connections approach max_connections, the app pool (max 20 per
      instance) queues then fails at its 5s timeout, which the UI used to show
      as "no data". */
SELECT '=== 7. CACHE + CONNECTIONS ===' AS section;
SELECT round(sum(blks_hit)*100.0/NULLIF(sum(blks_hit+blks_read),0), 2) AS cache_hit_pct,
       sum(xact_commit) AS commits, sum(xact_rollback) AS rollbacks
FROM pg_stat_database WHERE datname = current_database();

SELECT state, count(*) FROM pg_stat_activity
WHERE datname = current_database() GROUP BY state ORDER BY count DESC;

SELECT name, setting FROM pg_settings
WHERE name IN ('max_connections','shared_buffers','work_mem','effective_cache_size');

/* 8. TABLE SIZES + dead rows (autovacuum health). */
SELECT '=== 8. TABLE SIZES ===' AS section;
SELECT relname AS tbl,
       pg_size_pretty(pg_total_relation_size(relid)) AS total,
       pg_size_pretty(pg_relation_size(relid))       AS heap,
       pg_size_pretty(pg_indexes_size(relid))        AS indexes,
       n_live_tup AS live_rows, n_dead_tup AS dead_rows
FROM pg_stat_user_tables
ORDER BY pg_total_relation_size(relid) DESC
LIMIT 12;

/* 9. Optional pg_stat_statements top queries. Omitted here on purpose: it needs
      the extension installed, and a missing-relation error would abort a paste.
      Sections 2/3/5 already give planning vs execution. To check separately:
        SELECT * FROM pg_extension WHERE extname = 'pg_stat_statements';
*/
SELECT '=== DONE ===' AS section;
