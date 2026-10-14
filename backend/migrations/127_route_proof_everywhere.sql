/* ===========================================================================
   127: 証拠添付を すべての交通経路フィールドで有効化

   126 switched `show_proof` on for 交通費精算 only. This turns it on for every
   route_entry in the system, in both phases.

   ── WHAT IT TOUCHES ──────────────────────────────────────────────────────
   Surveyed before writing this; there are six route_entry fields, all at the
   top level of their schema, and one was already on:

       BUSINESS_TRIP      ringi    routes      -> on
       BUSINESS_TRIP      settle   routes      -> on
       TMPL_8CCEC507      ringi    field_3     -> on
       TMPL_8CCEC507      settle   field_3     -> on
       TMPL_CF48E8A3      ringi    field_13    -> on
       TRANSPORT_EXPENSE  ringi    routes      already on (126)

   The function still descends one nesting level. No route_entry sits inside a
   repeat_group or field_group today, but REPEAT_CHILD_FIELD_TYPES permits it,
   so a form built tomorrow would otherwise be quietly skipped by a re-run.

   ── WHY THIS IS SAFE TO TURN ON BROADLY ──────────────────────────────────
   `show_proof` only adds an OPTIONAL 証拠 slot per leg, collapsed behind a small
   「証拠を追加」 button until used. Nothing becomes required, no existing value
   changes, and a leg with no evidence stores no key. The worst case is an
   approver seeing a button nobody pressed.

   ── VERSIONS ─────────────────────────────────────────────────────────────
   Checked before writing: BUSINESS_TRIP's active v13 holds 7 applications and
   TMPL_CF48E8A3's active v6 holds 1, so both get a NEW version rather than a
   rewrite — an application keeps the schema it was submitted under. Versions
   with no applications are patched in place.

   Re-runnable: show_proof is SET to a fixed value, so a second run changes
   nothing and publishes nothing.
   Paste-safe: block comments only, no backslash meta-commands.
   =========================================================================== */

BEGIN;

CREATE OR REPLACE FUNCTION _cc127(schema JSONB) RETURNS JSONB AS $fn$
BEGIN
  IF schema IS NULL OR jsonb_typeof(schema -> 'fields') <> 'array' THEN
    RETURN schema;
  END IF;

  RETURN COALESCE(
    jsonb_set(schema, '{fields}', (
      SELECT jsonb_agg(
               CASE
                 /* a route_entry at the top level */
                 WHEN f ->> 'type' = 'route_entry'
                 THEN f || '{"show_proof": true}'::jsonb
                 /* a container — descend into its children */
                 WHEN jsonb_typeof(f -> 'fields') = 'array'
                 THEN COALESCE(jsonb_set(f, '{fields}', (
                        SELECT jsonb_agg(
                                 CASE WHEN k ->> 'type' = 'route_entry'
                                      THEN k || '{"show_proof": true}'::jsonb
                                      ELSE k END ORDER BY kord)
                          FROM jsonb_array_elements(f -> 'fields')
                               WITH ORDINALITY AS kk(k, kord)
                      )), f)
                 ELSE f
               END ORDER BY ford)
        FROM jsonb_array_elements(schema -> 'fields') WITH ORDINALITY AS ff(f, ford)
    )),
    schema);
END;
$fn$ LANGUAGE plpgsql IMMUTABLE;


/* Canonical — both phases. */
UPDATE form_templates
   SET schema_definition = _cc127(schema_definition),
       settlement_schema = _cc127(settlement_schema),
       updated_at        = NOW()
 WHERE schema_definition::text LIKE '%route_entry%'
    OR settlement_schema::text LIKE '%route_entry%';

/* Versions no application is locked to can be patched in place. */
UPDATE form_template_versions ftv
   SET schema_definition = _cc127(ftv.schema_definition),
       settlement_schema = _cc127(ftv.settlement_schema)
 WHERE (ftv.schema_definition::text LIKE '%route_entry%'
     OR ftv.settlement_schema::text LIKE '%route_entry%')
   AND NOT EXISTS (SELECT 1 FROM applications a WHERE a.template_version_id = ftv.id);

/* Any template whose ACTIVE version is locked AND now differs from canonical gets
   a new version published. Looped rather than written per template, because this
   migration is deliberately not a named-template change. */
DO $$
DECLARE
  r RECORD; act_id UUID; act_sc JSONB; act_ss JSONB; next_no INT;
BEGIN
  FOR r IN
    SELECT id, code, schema_definition, settlement_schema
      FROM form_templates
     WHERE schema_definition::text LIKE '%route_entry%'
        OR settlement_schema::text LIKE '%route_entry%'
  LOOP
    SELECT id, schema_definition, settlement_schema INTO act_id, act_sc, act_ss
      FROM form_template_versions WHERE template_id = r.id AND is_active = TRUE LIMIT 1;
    CONTINUE WHEN act_id IS NULL;
    /* IS NOT DISTINCT FROM, not '=', because settlement_schema is NULL on
       single-phase forms and NULL = NULL would never match. */
    CONTINUE WHEN act_sc IS NOT DISTINCT FROM r.schema_definition
                  AND act_ss IS NOT DISTINCT FROM r.settlement_schema;
    CONTINUE WHEN NOT EXISTS (SELECT 1 FROM applications WHERE template_version_id = act_id);

    SELECT COALESCE(MAX(version_number), 0) + 1 INTO next_no
      FROM form_template_versions WHERE template_id = r.id;
    UPDATE form_template_versions SET is_active = FALSE WHERE template_id = r.id;
    INSERT INTO form_template_versions
      (template_id, version_number, schema_definition, settlement_schema, is_active, notes)
    VALUES (r.id, next_no, r.schema_definition, r.settlement_schema, TRUE,
            '経路ごとの証拠添付を全フォームで有効化 / 127');
    RAISE NOTICE '127: % v% を発行しました。', r.code, next_no;
  END LOOP;
END $$;

DROP FUNCTION _cc127(JSONB);


/* ── PROOF ─────────────────────────────────────────────────────────────────
   1. EVERY route_entry, both phases, nested or not, now carries show_proof
   2. each template's ACTIVE version agrees with canonical — patching only the
      canonical row is the 058 bug: already-submitted applications read the
      locked version, so the slot would never appear                            */
WITH src AS (
  SELECT code, 'ringi' AS ph, schema_definition AS sc FROM form_templates
  UNION ALL
  SELECT code, 'settle', settlement_schema FROM form_templates WHERE settlement_schema IS NOT NULL
), leaves AS (
  SELECT code, ph, f AS k FROM src, jsonb_array_elements(sc -> 'fields') AS a(f)
   WHERE jsonb_typeof(a.f -> 'fields') IS DISTINCT FROM 'array'
  UNION ALL
  SELECT code, ph, kid FROM src, jsonb_array_elements(sc -> 'fields') AS a(f),
         jsonb_array_elements(a.f -> 'fields') AS b(kid)
   WHERE jsonb_typeof(a.f -> 'fields') = 'array'
)
SELECT code, ph, k ->> 'name' AS field, COALESCE(k ->> 'show_proof', 'OFF — BUG') AS show_proof
  FROM leaves WHERE k ->> 'type' = 'route_entry' ORDER BY code, ph;

SELECT t.code, v.version_number AS active_version,
       (SELECT count(*) FROM applications a WHERE a.template_version_id = v.id) AS apps,
       (v.schema_definition IS NOT DISTINCT FROM t.schema_definition
        AND v.settlement_schema IS NOT DISTINCT FROM t.settlement_schema) AS matches_canonical
  FROM form_templates t
  JOIN form_template_versions v ON v.template_id = t.id AND v.is_active
 WHERE t.schema_definition::text LIKE '%route_entry%'
    OR t.settlement_schema::text LIKE '%route_entry%'
 ORDER BY t.code;

COMMIT;
