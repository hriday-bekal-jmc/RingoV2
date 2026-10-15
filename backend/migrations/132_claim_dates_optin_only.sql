/* ===========================================================================
   132: 重複チェックの対象を 出張伺い＋交通費精算 だけに戻す

   130 and 131 made every date participate by default and then chased the
   consequences — excluding 精算申請日, excluding 誕生日, pairing 在宅勤務 and
   有休 and PC持ち出し. That was built on a misreading of the requirement. The
   rule is opt-in: a date takes part only when an admin assigns it, and a form
   joins the check only once one of its dates is assigned.

   This migration strips `claim_date` from EVERY field on EVERY template and
   version, except the two forms that define the intended pool:

       出張伺い    出発日 = start, 帰着日 = end     （稟議・精算 両方）
                   旧名 開始日/終了日 も同じ役割で残す
       交通費精算  日付   = single                 （明細の各行）

   So it removes in one statement:
     · the 'none' marks on 精算申請日 / 誕生日 / 新規項目 — now redundant, since
       an unassigned date is already out, and two ways of saying "対象外" is one
       more thing for an admin to wonder about
     · the start/end pairs added to 在宅勤務・有休・PC持ち出し, which were never
       asked for

   Keeping the legacy 開始日/終了日 on 出張伺い matters: versions 1, 5 and 9 use
   those names and 15 applications are still locked to them. Dropping the marks
   there would make exactly the historical data the check exists for invisible.
   The names are only ever matched on BUSINESS_TRIP, never globally — 在宅勤務
   and 有休 use the same two names and must NOT be dragged back in.

   ── EVERY VERSION, LOCKED OR NOT ─────────────────────────────────────────
   Same reasoning as 129-131: `claim_date` adds no field, shows the applicant
   nothing and validates nothing. It tells the READER how to interpret a value
   that is already there, so a locked version has to be read by the same rule as
   a new one.

   Re-runnable: the state is asserted, not toggled.
   Paste-safe: block comments only, no backslash meta-commands.
   =========================================================================== */

BEGIN;

/* Remove claim_date everywhere, to one level of nesting. */
CREATE OR REPLACE FUNCTION _cc132_clear(schema JSONB) RETURNS JSONB AS $fn$
BEGIN
  IF schema IS NULL OR jsonb_typeof(schema -> 'fields') <> 'array' THEN
    RETURN schema;
  END IF;
  RETURN COALESCE(
    jsonb_set(schema, '{fields}', (
      SELECT jsonb_agg(
               CASE
                 WHEN jsonb_typeof(f -> 'fields') = 'array'
                 THEN COALESCE(jsonb_set(f - 'claim_date', '{fields}', (
                        SELECT jsonb_agg((k - 'claim_date') ORDER BY kord)
                          FROM jsonb_array_elements(f -> 'fields') WITH ORDINALITY AS kk(k, kord)
                      )), f - 'claim_date')
                 ELSE f - 'claim_date'
               END ORDER BY ford)
        FROM jsonb_array_elements(schema -> 'fields') WITH ORDINALITY AS ff(f, ford)
    )),
    schema);
END;
$fn$ LANGUAGE plpgsql IMMUTABLE;

/* Re-apply, by name, only for the template being processed. */
CREATE OR REPLACE FUNCTION _cc132_set(schema JSONB, marks JSONB) RETURNS JSONB AS $fn$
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
                                 CASE WHEN k ->> 'type' = 'date' AND marks ? (k ->> 'name')
                                      THEN k || jsonb_build_object('claim_date', marks ->> (k ->> 'name'))
                                      ELSE k END ORDER BY kord)
                          FROM jsonb_array_elements(f -> 'fields') WITH ORDINALITY AS kk(k, kord)
                      )), f)
                 ELSE f
               END ORDER BY ford)
        FROM jsonb_array_elements(schema -> 'fields') WITH ORDINALITY AS ff(f, ford)
    )),
    schema);
END;
$fn$ LANGUAGE plpgsql IMMUTABLE;


/* 1. wipe */
UPDATE form_templates
   SET schema_definition = _cc132_clear(schema_definition),
       settlement_schema = _cc132_clear(settlement_schema),
       updated_at        = NOW();

UPDATE form_template_versions
   SET schema_definition = _cc132_clear(schema_definition),
       settlement_schema = _cc132_clear(settlement_schema);

/* 2. re-apply the intended pool only */
DO $$
DECLARE r RECORD; marks JSONB;
BEGIN
  FOR r IN SELECT id, code FROM form_templates
            WHERE code IN ('BUSINESS_TRIP', 'TRANSPORT_EXPENSE')
  LOOP
    marks := CASE r.code
      WHEN 'BUSINESS_TRIP'     THEN '{"departure_date":"start","return_date":"end",
                                      "start_date":"start","end_date":"end"}'::jsonb
      WHEN 'TRANSPORT_EXPENSE' THEN '{"date":"single"}'::jsonb
    END;
    UPDATE form_templates
       SET schema_definition = _cc132_set(schema_definition, marks),
           settlement_schema = _cc132_set(settlement_schema, marks)
     WHERE id = r.id;
    UPDATE form_template_versions
       SET schema_definition = _cc132_set(schema_definition, marks),
           settlement_schema = _cc132_set(settlement_schema, marks)
     WHERE template_id = r.id;
  END LOOP;
END $$;

DROP FUNCTION _cc132_clear(JSONB);
DROP FUNCTION _cc132_set(JSONB, JSONB);


/* ── PROOF ─────────────────────────────────────────────────────────────────
   1. exactly two forms carry an assigned 利用日, and nothing else does
   2. every version holding applications carries the marks, including the old
      ones using the legacy field names                                        */
WITH src AS (
  SELECT t.code, 'RINGI' AS phase, COALESCE(v.schema_definition, t.schema_definition) AS s
    FROM form_templates t
    LEFT JOIN form_template_versions v ON v.template_id = t.id AND v.is_active
   WHERE t.is_active
  UNION ALL
  SELECT t.code, 'SETTLE', COALESCE(v.settlement_schema, t.settlement_schema)
    FROM form_templates t
    LEFT JOIN form_template_versions v ON v.template_id = t.id AND v.is_active
   WHERE t.is_active
), leaves AS (
  SELECT code, phase, f FROM src, jsonb_array_elements(src.s -> 'fields') AS a(f)
   WHERE jsonb_typeof(src.s -> 'fields') = 'array'
     AND jsonb_typeof(a.f -> 'fields') IS DISTINCT FROM 'array'
  UNION ALL
  SELECT code, phase, kid FROM src, jsonb_array_elements(src.s -> 'fields') AS a(f),
         jsonb_array_elements(a.f -> 'fields') AS b(kid)
   WHERE jsonb_typeof(src.s -> 'fields') = 'array'
     AND jsonb_typeof(a.f -> 'fields') = 'array'
)
SELECT code, phase, f ->> 'name' AS field, f ->> 'claim_date' AS role
  FROM leaves WHERE f ->> 'claim_date' IS NOT NULL
 ORDER BY code, phase, field;

SELECT t.code, v.version_number,
       (SELECT count(*) FROM applications a WHERE a.template_version_id = v.id) AS apps,
       (SELECT count(*) FROM jsonb_array_elements(v.schema_definition -> 'fields') AS a(f)
         WHERE f ->> 'claim_date' IS NOT NULL) AS marked
  FROM form_template_versions v JOIN form_templates t ON t.id = v.template_id
 WHERE t.code IN ('BUSINESS_TRIP','TRANSPORT_EXPENSE')
 ORDER BY t.code, v.version_number;

COMMIT;
