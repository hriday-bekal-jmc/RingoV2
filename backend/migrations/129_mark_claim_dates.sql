/* ===========================================================================
   129: 利用日に印をつける — 出張伺い と 交通費精算

   The duplicate check only looks at dates an admin marked as 利用日. Nothing is
   marked yet, so the feature currently detects nothing. This marks the two forms
   named in the spec:

       出張伺い    出発日 = start, 帰着日 = end   （稟議・精算 両方）
                   旧名 開始日/終了日 も同時に（v1/v5/v9 の15件のため）
       交通費精算  日付   = single              （明細の各行）

   Everything else stays unmarked and takes no part, which is the point: 申請日,
   精算申請日 and 変更予定日 can never produce a false duplicate because nobody
   marks them. Admins can mark further forms in the builder without a migration.

   ── THIS ONE PATCHES LOCKED VERSIONS TOO, AND THAT IS DELIBERATE ─────────
   125 and 127 ADDED A FIELD, so locked versions were left alone: an application
   submitted last month never had that field and must not grow one.

   `claim_date` is the opposite kind of change. It adds no field, shows the
   applicant nothing, validates nothing, and cannot alter what was submitted. It
   only tells the READER which existing value means 利用日. Skipping locked
   versions would leave all 31 existing 出張伺い applications on a schema with no
   mark, so the resolver would find no dates in them — and the feature would
   silently fail to see exactly the historical data it exists to catch, which is
   the 058 bug wearing different clothes.

   So: every version, locked or not, and no new version is published. The active
   versions (BT v14, TR v6) hold zero applications anyway.

   Re-runnable: the key is SET to a fixed value by field name.
   Paste-safe: block comments only, no backslash meta-commands.
   =========================================================================== */

BEGIN;

/* Marks by (field name -> role). Descends one level so a date inside a
   field_group or repeat_group is reachable; none is today, but the builder
   allows it and a silently-skipped mark is invisible. */
CREATE OR REPLACE FUNCTION _cc129(schema JSONB, marks JSONB) RETURNS JSONB AS $fn$
BEGIN
  IF schema IS NULL OR jsonb_typeof(schema -> 'fields') <> 'array' THEN
    RETURN schema;
  END IF;

  RETURN COALESCE(
    jsonb_set(schema, '{fields}', (
      SELECT jsonb_agg(
               CASE
                 WHEN f ->> 'type' = 'date' AND marks ? (f ->> 'name')
                 THEN f || jsonb_build_object('claim_date', marks ->> (f ->> 'name'))
                 WHEN jsonb_typeof(f -> 'fields') = 'array'
                 THEN COALESCE(jsonb_set(f, '{fields}', (
                        SELECT jsonb_agg(
                                 CASE
                                   WHEN k ->> 'type' = 'date' AND marks ? (k ->> 'name')
                                   THEN k || jsonb_build_object('claim_date', marks ->> (k ->> 'name'))
                                   ELSE k
                                 END ORDER BY kord)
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


DO $$
DECLARE
  r RECORD;
  marks JSONB;
BEGIN
  FOR r IN SELECT id, code FROM form_templates
            WHERE code IN ('BUSINESS_TRIP', 'TRANSPORT_EXPENSE')
  LOOP
    marks := CASE r.code
      /* start_date / end_date are the names 出発日・帰着日 had before they were
         renamed. They exist ONLY at the top level of versions 1, 5 and 9 — never in
         the current schema and never nested — so including them is targeted, and it
         is what makes the 15 applications still locked to those versions visible to
         the check instead of silently invisible. */
      WHEN 'BUSINESS_TRIP'     THEN '{"departure_date":"start","return_date":"end",
                                      "start_date":"start","end_date":"end"}'::jsonb
      WHEN 'TRANSPORT_EXPENSE' THEN '{"date":"single"}'::jsonb
    END;

    UPDATE form_templates
       SET schema_definition = _cc129(schema_definition, marks),
           settlement_schema = _cc129(settlement_schema, marks),
           updated_at        = NOW()
     WHERE id = r.id;

    /* Every version — see the header for why locked ones are included. */
    UPDATE form_template_versions
       SET schema_definition = _cc129(schema_definition, marks),
           settlement_schema = _cc129(settlement_schema, marks)
     WHERE template_id = r.id;
  END LOOP;
END $$;

DROP FUNCTION _cc129(JSONB, JSONB);


/* ── PROOF ─────────────────────────────────────────────────────────────────
   1. the marks landed on canonical AND on every version, including locked ones
      holding real applications — otherwise historical data is invisible
   2. 申請日 / 精算申請日 are still UNMARKED, which is what stops four
      same-day-filed 出張伺い from warning against each other                   */
WITH src AS (
  SELECT t.code, 'canonical' AS src, NULL::INT AS ver, 0 AS apps,
         t.schema_definition AS s, t.settlement_schema AS ss
    FROM form_templates t WHERE t.code IN ('BUSINESS_TRIP','TRANSPORT_EXPENSE')
  UNION ALL
  SELECT t.code, 'version', v.version_number,
         (SELECT count(*)::int FROM applications a WHERE a.template_version_id = v.id),
         v.schema_definition, v.settlement_schema
    FROM form_template_versions v JOIN form_templates t ON t.id = v.template_id
   WHERE t.code IN ('BUSINESS_TRIP','TRANSPORT_EXPENSE')
)
SELECT code, src, ver, apps,
       (SELECT count(*) FROM jsonb_array_elements(s  -> 'fields') AS a(f)
         WHERE f ->> 'claim_date' IS NOT NULL) AS ringi_marked,
       (SELECT count(*) FROM jsonb_array_elements(ss -> 'fields') AS b(f)
         WHERE f ->> 'claim_date' IS NOT NULL) AS settle_marked
  FROM src
 ORDER BY code, src DESC, ver;

SELECT t.code, f ->> 'name' AS field, COALESCE(f ->> 'claim_date', 'UNMARKED') AS claim_date
  FROM form_templates t, jsonb_array_elements(t.schema_definition -> 'fields') AS a(f)
 WHERE f ->> 'type' = 'date'
   AND t.code IN ('BUSINESS_TRIP','TRANSPORT_EXPENSE','ADDRESS_CHANGE')
 ORDER BY t.code, field;

COMMIT;
