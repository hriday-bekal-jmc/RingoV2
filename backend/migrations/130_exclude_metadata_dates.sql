/* ===========================================================================
   130: 重複チェック — 利用日ではない日付を除外する

   The duplicate check is a NOTICE, never a block, so breadth is cheap: every
   date field on every form now takes part by default (129 marked the ranges;
   this migration no longer needs anything marked to participate).

   One category must not take part, and leaving it in is what would discredit
   the whole feature:

     application_date  申請日        stamped with the filing date
     settlement_date   精算申請日    stamped with the settlement filing date

   Nine BUSINESS_TRIP rows carry an application_date. FOUR of them share
   2026-05-28 purely because they were filed that morning — their actual trips
   are months apart. Left in, those four warn about each other forever, and a
   warning that is always wrong trains people to click through the one that is
   right.

   Also excluded, as noise rather than error: the 新規項目 placeholder dates an
   admin left behind while building a form (test_date, date_of_additon,
   field_5). They carry no meaning, so a match on them means nothing.

   NOT excluded, deliberately: 変更（予定）日 on 住所変更届 / 通勤変更届. It is a
   real effective date, two of them colliding is worth a glance, and it costs
   nothing to leave in.

   ── EVERY VERSION, LOCKED OR NOT ─────────────────────────────────────────
   Same reasoning as 129: `claim_date` adds no field, shows the applicant
   nothing and validates nothing — it only tells the READER how to interpret a
   value that is already there. An application locked to an old version must be
   read with the same rule as a new one, or 申請日 keeps firing on exactly the
   historical rows the check is meant to handle.

   Re-runnable: SET to a fixed value by field name.
   Paste-safe: block comments only, no backslash meta-commands.
   =========================================================================== */

BEGIN;

CREATE OR REPLACE FUNCTION _cc130(schema JSONB) RETURNS JSONB AS $fn$
DECLARE
  excluded TEXT[] := ARRAY[
    'application_date',   /* 申請日 */
    'settlement_date',    /* 精算申請日 */
    'test_date', 'date_of_additon', 'field_5'   /* 新規項目 placeholders */
  ];
BEGIN
  IF schema IS NULL OR jsonb_typeof(schema -> 'fields') <> 'array' THEN
    RETURN schema;
  END IF;

  RETURN COALESCE(
    jsonb_set(schema, '{fields}', (
      SELECT jsonb_agg(
               CASE
                 WHEN f ->> 'type' = 'date' AND (f ->> 'name') = ANY(excluded)
                 THEN f || '{"claim_date": "none"}'::jsonb
                 WHEN jsonb_typeof(f -> 'fields') = 'array'
                 THEN COALESCE(jsonb_set(f, '{fields}', (
                        SELECT jsonb_agg(
                                 CASE
                                   WHEN k ->> 'type' = 'date' AND (k ->> 'name') = ANY(excluded)
                                   THEN k || '{"claim_date": "none"}'::jsonb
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


UPDATE form_templates
   SET schema_definition = _cc130(schema_definition),
       settlement_schema = _cc130(settlement_schema),
       updated_at        = NOW();

UPDATE form_template_versions
   SET schema_definition = _cc130(schema_definition),
       settlement_schema = _cc130(settlement_schema);

DROP FUNCTION _cc130(JSONB);


/* ── 期間を持つフォームに start / end を付ける ────────────────────────────
   Defaulting every date to a single day leaves a real gap for forms whose two
   dates ARE one period: 在宅勤務 from 05-01 to 05-31 would match only on the
   1st and the 31st, and a trip in the middle of that month would go unnoticed.

   Each pair below is named per template, never by field name alone, because
   `start_date` / `end_date` are used by three different forms and a global
   rename-by-name is how an unrelated form gets dragged in. */
CREATE OR REPLACE FUNCTION _cc130b(schema JSONB, marks JSONB) RETURNS JSONB AS $fn$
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

DO $$
DECLARE r RECORD; marks JSONB;
BEGIN
  FOR r IN SELECT id, code FROM form_templates
            WHERE code IN ('REMOTE_WORK', 'LEAVE_REQUEST', 'PC_CHECKOUT')
  LOOP
    marks := CASE r.code
      WHEN 'REMOTE_WORK'   THEN '{"start_date":"start","end_date":"end"}'::jsonb
      WHEN 'LEAVE_REQUEST' THEN '{"start_date":"start","end_date":"end"}'::jsonb
      WHEN 'PC_CHECKOUT'   THEN '{"checkout_start_date":"start","checkout_return_date":"end"}'::jsonb
    END;
    UPDATE form_templates
       SET schema_definition = _cc130b(schema_definition, marks),
           settlement_schema = _cc130b(settlement_schema, marks),
           updated_at        = NOW()
     WHERE id = r.id;
    UPDATE form_template_versions
       SET schema_definition = _cc130b(schema_definition, marks),
           settlement_schema = _cc130b(settlement_schema, marks)
     WHERE template_id = r.id;
  END LOOP;
END $$;

DROP FUNCTION _cc130b(JSONB, JSONB);


/* ── PROOF ─────────────────────────────────────────────────────────────────
   1. every 申請日 / 精算申請日 is excluded, canonical AND every version
   2. the real claim dates are NOT excluded — 出発日/帰着日 keep their range
      roles and 交通費's 日付 stays in                                          */
WITH leaves AS (
  SELECT t.code, 'canonical' AS src, f FROM form_templates t,
         jsonb_array_elements(t.schema_definition -> 'fields') AS a(f)
  UNION ALL
  SELECT t.code, 'canonical', f FROM form_templates t,
         jsonb_array_elements(COALESCE(t.settlement_schema, '{"fields":[]}'::jsonb) -> 'fields') AS a(f)
  UNION ALL
  SELECT t.code, 'version', f FROM form_template_versions v
         JOIN form_templates t ON t.id = v.template_id,
         jsonb_array_elements(v.schema_definition -> 'fields') AS a(f)
)
SELECT f ->> 'name' AS field,
       count(*)                                                  AS occurrences,
       count(*) FILTER (WHERE f ->> 'claim_date' = 'none')        AS excluded
  FROM leaves
 WHERE f ->> 'type' = 'date'
   AND (f ->> 'name') IN ('application_date','settlement_date','test_date','date_of_additon','field_5')
 GROUP BY 1 ORDER BY 1;

SELECT t.code, f ->> 'name' AS field, COALESCE(f ->> 'claim_date', 'single (default)') AS role
  FROM form_templates t, jsonb_array_elements(t.schema_definition -> 'fields') AS a(f)
 WHERE f ->> 'type' = 'date'
   AND t.code IN ('BUSINESS_TRIP','TRANSPORT_EXPENSE','REMOTE_WORK','ADDRESS_CHANGE')
 ORDER BY t.code, field;

COMMIT;
