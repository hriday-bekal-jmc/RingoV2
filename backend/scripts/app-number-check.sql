/* ===========================================================================
   app-number-check.sql — READ ONLY. Finds 申請番号 (application number)
   collisions and the conditions that cause them.

   WHY
   applications.application_number is globally UNIQUE, but the counter lives in
   application_number_sequences keyed per (template_id, year, prefix). Two forms
   sharing a prefix keep separate counters, both mint PREFIX-YEAR-000001, and
   the second one fails with

     duplicate key value violates unique constraint
     "applications_application_number_key"

   which surfaces to the user as 「申請の保存に失敗しました」. Because the failing
   transaction rolls back the counter increment too, every retry mints the same
   number — that form can never be submitted again.

   Section 1 is the one that matters: any row there is a form that is either
   already broken or one submit away from it.

   RUN (plain app user, no elevated permissions needed):
     psql -h localhost -U ringo_user -d ringo_db -f app-number-check.sql

   Paste-safe: block comments only, no backslash meta-commands.
   =========================================================================== */


/* ---------------------------------------------------------------------------
   1. FORMS THAT SHARE A PREFIX  ← the collision. Should be empty.
      `issued` = numbers already minted by that form. The one with 0 issued is
      the one that will fail on its next submit.
   --------------------------------------------------------------------------- */
SELECT ft.app_number_prefix                       AS prefix,
       ft.code,
       ft.title_ja,
       ft.is_active,
       (SELECT count(*) FROM applications a
         WHERE a.template_id = ft.id AND a.application_number IS NOT NULL) AS issued
  FROM form_templates ft
 WHERE ft.app_number_prefix IN (
         SELECT app_number_prefix FROM form_templates
          WHERE COALESCE(app_number_prefix, '') <> ''
          GROUP BY app_number_prefix HAVING count(*) > 1)
 ORDER BY ft.app_number_prefix, issued DESC;


/* ---------------------------------------------------------------------------
   2. FORMS WITH NO PREFIX — cannot mint a number at all once the 'RNG' default
      is gone. Submitting one returns a clear 400 rather than a 500, but it is
      still broken until a prefix is set. Should be empty after migration 091.
   --------------------------------------------------------------------------- */
SELECT code, title_ja, is_active,
       COALESCE(app_number_prefix, '(NULL)') AS prefix
  FROM form_templates
 WHERE COALESCE(app_number_prefix, '') = ''
 ORDER BY code;


/* ---------------------------------------------------------------------------
   3. COUNTERS THAT ARE BEHIND REALITY — a counter lower than the highest
      number already issued for that prefix+year will re-mint an existing
      number. This is the state a rolled-back submit leaves behind.
      Should be empty.
   --------------------------------------------------------------------------- */
WITH issued AS (
  SELECT split_part(application_number, '-', 1)          AS prefix,
         split_part(application_number, '-', 2)::int      AS year,
         MAX(split_part(application_number, '-', 3)::int) AS max_seq
    FROM applications
   WHERE application_number ~ '^[A-Z0-9]+-[0-9]{4}-[0-9]+$'
   GROUP BY 1, 2
)
SELECT ft.code, s.prefix, s.year, s.last_seq, i.max_seq,
       i.max_seq - s.last_seq AS behind_by
  FROM application_number_sequences s
  JOIN issued i ON i.prefix = s.prefix AND i.year = s.year
  LEFT JOIN form_templates ft ON ft.id = s.template_id
 WHERE s.last_seq < i.max_seq
 ORDER BY behind_by DESC;


/* ---------------------------------------------------------------------------
   4. SEPARATE COUNTERS FOR THE SAME (prefix, year) — every extra row beyond
      the first is an independent counter minting into the same number space.
   --------------------------------------------------------------------------- */
SELECT s.prefix, s.year, count(*) AS counters,
       string_agg(COALESCE(ft.code, '(deleted template)'), ', ' ORDER BY ft.code) AS templates,
       string_agg(s.last_seq::text, ', ' ORDER BY ft.code) AS last_seqs
  FROM application_number_sequences s
  LEFT JOIN form_templates ft ON ft.id = s.template_id
 GROUP BY s.prefix, s.year
HAVING count(*) > 1
 ORDER BY 3 DESC;


/* ---------------------------------------------------------------------------
   5. ACTUAL DUPLICATE NUMBERS — the unique index makes this impossible, so a
      non-empty result means the index is missing on this database.
   --------------------------------------------------------------------------- */
SELECT application_number, count(*) AS n
  FROM applications
 WHERE application_number IS NOT NULL
 GROUP BY application_number HAVING count(*) > 1
 ORDER BY n DESC;


/* ---------------------------------------------------------------------------
   6. MALFORMED NUMBERS — anything not PREFIX-YEAR-SEQ. These are invisible to
      the counter arithmetic above, so a collision against one would not be
      predicted by section 3.
   --------------------------------------------------------------------------- */
SELECT a.application_number, ft.code, a.status, a.created_at::date AS created
  FROM applications a
  LEFT JOIN form_templates ft ON ft.id = a.template_id
 WHERE a.application_number IS NOT NULL
   AND a.application_number !~ '^[A-Z0-9]+-[0-9]{4}-[0-9]+$'
 ORDER BY a.created_at DESC;


/* ---------------------------------------------------------------------------
   7. INVENTORY — every prefix, who owns it, and where its numbering stands.
   --------------------------------------------------------------------------- */
SELECT ft.app_number_prefix AS prefix, ft.code, ft.app_number_digits AS digits,
       (SELECT count(*) FROM applications a WHERE a.template_id = ft.id) AS apps,
       (SELECT max(s.last_seq) FROM application_number_sequences s
         WHERE s.template_id = ft.id AND s.prefix = ft.app_number_prefix) AS counter
  FROM form_templates ft
 ORDER BY ft.app_number_prefix NULLS FIRST, ft.code;
