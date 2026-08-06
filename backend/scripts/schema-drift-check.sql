/* ===========================================================================
   schema-drift-check.sql — read-only. Finds form schemas whose VERSIONS
   disagree with the canonical template.

   WHY THIS EXISTS
   Applications are version-locked: applications.template_version_id pins each
   app to the schema it was submitted under. The form builder edits the
   CANONICAL row (form_templates); the new-application page and every
   detail/settlement/approval read use COALESCE(locked version, active
   version). So when a retrofit migration patches only the canonical row, or
   only `WHERE is_active = TRUE`, the two drift apart and the symptoms are:

     - the builder shows one label, the new-application page shows another
     - copy_from / amount_field / row_role "is set" in the builder but does
       nothing for already-submitted applications
     - two applications on the same form render differently

   This has now caused it three times (bug 058, migration 081). No code runs
   during a migration, so nothing detects it — hence this script.

   HOW TO RUN (no elevated permissions needed, plain app user is enough):
     psql -h localhost -U ringo_user -d ringo_db -f schema-drift-check.sql
   or paste the whole file into psql.

   PASTE-SAFE ON PURPOSE: no backslash meta-commands and block comments only,
   so a paste that loses its newlines still parses.
   =========================================================================== */


/* ---------------------------------------------------------------------------
   1. DRIFT — every (template, phase, field, prop) where a version disagrees
      with the canonical row. Empty result = no drift. This is the one to read.

      `locked_apps` is how many applications are pinned to that version, i.e.
      how many records are actually affected.
   --------------------------------------------------------------------------- */
WITH canon AS (
  SELECT ft.id AS template_id, ft.code, 'ringi' AS phase, f->>'name' AS fname, f AS props
    FROM form_templates ft,
         jsonb_array_elements(ft.schema_definition->'fields') AS f
   WHERE jsonb_typeof(ft.schema_definition->'fields') = 'array'
  UNION ALL
  SELECT ft.id, ft.code, 'settlement', f->>'name', f
    FROM form_templates ft,
         jsonb_array_elements(ft.settlement_schema->'fields') AS f
   WHERE jsonb_typeof(ft.settlement_schema->'fields') = 'array'
),
ver AS (
  SELECT v.template_id, v.id AS version_id, v.version_number, v.is_active,
         'ringi' AS phase, f->>'name' AS fname, f AS props
    FROM form_template_versions v,
         jsonb_array_elements(v.schema_definition->'fields') AS f
   WHERE jsonb_typeof(v.schema_definition->'fields') = 'array'
  UNION ALL
  SELECT v.template_id, v.id, v.version_number, v.is_active,
         'settlement', f->>'name', f
    FROM form_template_versions v,
         jsonb_array_elements(v.settlement_schema->'fields') AS f
   WHERE jsonb_typeof(v.settlement_schema->'fields') = 'array'
),
/* Only the props that CHANGE BEHAVIOUR. Cosmetic keys are not worth flagging. */
props(k) AS (
  VALUES ('label'), ('label_en'), ('type'), ('required'), ('copy_from'),
         ('copy_keep'), ('amount_field'), ('row_role'), ('row_compare_with'),
         ('money'), ('auto_number'), ('count_field'), ('formula'),
         ('sum_target'), ('computed'), ('detail_visibility')
),
app_counts AS (
  SELECT template_version_id AS version_id, count(*) AS n
    FROM applications
   WHERE template_version_id IS NOT NULL
   GROUP BY 1
)
SELECT c.code,
       c.phase,
       v.version_number                        AS version,
       CASE WHEN v.is_active THEN 'ACTIVE' ELSE '' END AS active,
       COALESCE(ac.n, 0)                       AS locked_apps,
       c.fname                                 AS field,
       p.k                                     AS prop,
       COALESCE(c.props->>p.k, '(unset)')      AS canonical,
       COALESCE(v.props->>p.k, '(unset)')      AS in_version
  FROM canon c
  JOIN ver   v ON v.template_id = c.template_id
              AND v.phase = c.phase
              AND v.fname = c.fname
  CROSS JOIN props p
  LEFT JOIN app_counts ac ON ac.version_id = v.version_id
 WHERE COALESCE(c.props->>p.k, '') <> COALESCE(v.props->>p.k, '')
 ORDER BY c.code, c.phase, v.version_number DESC, c.fname, p.k;


/* ---------------------------------------------------------------------------
   2. FIELDS THAT EXIST ON ONE SIDE ONLY — a renamed or removed field. These do
      not show up above (the join needs the same name on both sides) and are
      the direct cause of "the builder shows a different field than the form".
   --------------------------------------------------------------------------- */
WITH canon AS (
  SELECT ft.id AS template_id, ft.code, 'ringi' AS phase, f->>'name' AS fname
    FROM form_templates ft, jsonb_array_elements(ft.schema_definition->'fields') AS f
   WHERE jsonb_typeof(ft.schema_definition->'fields') = 'array'
  UNION ALL
  SELECT ft.id, ft.code, 'settlement', f->>'name'
    FROM form_templates ft, jsonb_array_elements(ft.settlement_schema->'fields') AS f
   WHERE jsonb_typeof(ft.settlement_schema->'fields') = 'array'
),
ver AS (
  SELECT v.template_id, v.version_number, v.is_active, 'ringi' AS phase, f->>'name' AS fname
    FROM form_template_versions v, jsonb_array_elements(v.schema_definition->'fields') AS f
   WHERE jsonb_typeof(v.schema_definition->'fields') = 'array'
  UNION ALL
  SELECT v.template_id, v.version_number, v.is_active, 'settlement', f->>'name'
    FROM form_template_versions v, jsonb_array_elements(v.settlement_schema->'fields') AS f
   WHERE jsonb_typeof(v.settlement_schema->'fields') = 'array'
)
SELECT code, phase, version_number AS version,
       CASE WHEN is_active THEN 'ACTIVE' ELSE '' END AS active,
       fname AS field, side
  FROM (
    SELECT c.code, c.phase, v.version_number, v.is_active, c.fname, 'canonical only' AS side
      FROM canon c
      JOIN form_template_versions v ON v.template_id = c.template_id
     WHERE NOT EXISTS (
             SELECT 1 FROM ver x
              WHERE x.template_id = c.template_id AND x.version_number = v.version_number
                AND x.phase = c.phase AND x.fname = c.fname)
    UNION ALL
    SELECT c2.code, v.phase, v.version_number, v.is_active, v.fname, 'version only'
      FROM ver v
      JOIN form_templates c2 ON c2.id = v.template_id
     WHERE NOT EXISTS (
             SELECT 1 FROM canon x
              WHERE x.template_id = v.template_id AND x.phase = v.phase AND x.fname = v.fname)
  ) s
 ORDER BY code, phase, version DESC, field;


/* ---------------------------------------------------------------------------
   3. SETTLEMENT FIELDS WITH NO RESOLVABLE COPY SOURCE — the exact defect that
      broke 立替. The settlement copy is by copy_from, falling back to the SAME
      NAME. A settlement field with neither has nothing to copy from, silently.

      Reported against the canonical schema (what the builder shows). File
      fields, notes and receipt uploads legitimately appear here — read it as
      "confirm each of these is meant to start empty".
   --------------------------------------------------------------------------- */
SELECT ft.code,
       sf->>'name'  AS settlement_field,
       sf->>'label' AS label,
       sf->>'type'  AS type,
       COALESCE(sf->>'copy_from', '(unset -> falls back to same name)') AS copy_from
  FROM form_templates ft,
       jsonb_array_elements(ft.settlement_schema->'fields') AS sf
 WHERE jsonb_typeof(ft.settlement_schema->'fields') = 'array'
   AND COALESCE(sf->>'copy_from', '') <> '__none__'
   AND NOT EXISTS (
         SELECT 1
           FROM jsonb_array_elements(ft.schema_definition->'fields') AS rf
          WHERE rf->>'name' = COALESCE(sf->>'copy_from', sf->>'name'))
 ORDER BY ft.code, settlement_field;


/* ---------------------------------------------------------------------------
   4. VERSION INVENTORY — which versions exist and how many applications are
      locked to each. A version with locked_apps > 0 can never be deleted, and
      is exactly the one a retrofit migration must not skip.
   --------------------------------------------------------------------------- */
SELECT ft.code,
       v.version_number AS version,
       CASE WHEN v.is_active THEN 'ACTIVE' ELSE '' END AS active,
       v.created_at::date AS created,
       count(a.id)       AS locked_apps
  FROM form_template_versions v
  JOIN form_templates ft ON ft.id = v.template_id
  LEFT JOIN applications a ON a.template_version_id = v.id
 GROUP BY ft.code, v.version_number, v.is_active, v.created_at
 ORDER BY ft.code, v.version_number DESC;
