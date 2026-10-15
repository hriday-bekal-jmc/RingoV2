/* ===========================================================================
   131: 重複チェック — 誕生日を除外する

   130 made every date participate by default, and the resulting list exposed
   one that should not: 祝い金補助申請 の「本人（申請者）誕生日」.

   A birthday is an attribute of the PERSON, not a day of work. It never moves,
   so any application whose dates happen to fall on it — a trip, a 交通費 entry,
   anything — would warn against the 祝い金 forever, for a reason that is not a
   reason. Same failure mode as 申請日, different field.

   「お祝い実施日」 stays IN: that is a real event on a real day.

   Every version, locked or not — see 129's header for why a read-time
   interpretation prop differs from adding a field.

   Re-runnable: SET to a fixed value by field name.
   Paste-safe: block comments only, no backslash meta-commands.
   =========================================================================== */

BEGIN;

CREATE OR REPLACE FUNCTION _cc131(schema JSONB) RETURNS JSONB AS $fn$
BEGIN
  IF schema IS NULL OR jsonb_typeof(schema -> 'fields') <> 'array' THEN
    RETURN schema;
  END IF;
  RETURN COALESCE(
    jsonb_set(schema, '{fields}', (
      SELECT jsonb_agg(
               CASE
                 WHEN f ->> 'type' = 'date' AND f ->> 'name' = 'applicant_birthday'
                 THEN f || '{"claim_date": "none"}'::jsonb
                 WHEN jsonb_typeof(f -> 'fields') = 'array'
                 THEN COALESCE(jsonb_set(f, '{fields}', (
                        SELECT jsonb_agg(
                                 CASE WHEN k ->> 'type' = 'date' AND k ->> 'name' = 'applicant_birthday'
                                      THEN k || '{"claim_date": "none"}'::jsonb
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

UPDATE form_templates
   SET schema_definition = _cc131(schema_definition),
       settlement_schema = _cc131(settlement_schema),
       updated_at        = NOW();

UPDATE form_template_versions
   SET schema_definition = _cc131(schema_definition),
       settlement_schema = _cc131(settlement_schema);

DROP FUNCTION _cc131(JSONB);

/* ── PROOF: 誕生日は除外、お祝い実施日は対象のまま ───────────────────────── */
WITH leaves AS (
  SELECT t.code, kid AS f FROM form_templates t,
         jsonb_array_elements(t.schema_definition -> 'fields') AS a(g),
         jsonb_array_elements(a.g -> 'fields') AS b(kid)
   WHERE jsonb_typeof(a.g -> 'fields') = 'array'
  UNION ALL
  SELECT t.code, f FROM form_templates t,
         jsonb_array_elements(t.schema_definition -> 'fields') AS a(f)
   WHERE jsonb_typeof(a.f -> 'fields') IS DISTINCT FROM 'array'
)
SELECT code, f ->> 'name' AS field, f ->> 'label' AS label,
       COALESCE(f ->> 'claim_date', 'single (default)') AS role
  FROM leaves WHERE f ->> 'type' = 'date' AND code = 'IWAI_GRANT' ORDER BY field;

COMMIT;
