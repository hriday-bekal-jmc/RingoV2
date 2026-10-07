/* ===========================================================================
   119: 休暇申請・在宅勤務申請 — 合計日数を所定労働日で数える

   Both forms count 合計日数 as (終了日 - 開始日) + 1 — every calendar day in the
   span. That was the only thing possible until migration 116 built the holiday
   calendar, and it is wrong for both:

     有休 7/31(金) 〜 8/3(月)  →  4日 charged, 2日 actually taken

   有給休暇 is granted and spent in 所定労働日. Charging the Saturday and the Sunday
   takes two days off someone's balance that they never spent, every time a leave
   request spans a weekend. 在宅勤務 is the same shape: you worked from home twice,
   not four times.

   ── WHAT CHANGES ─────────────────────────────────────────────────────────
   One prop, on one field in each form:

     date_diff_excludes: ["WEEKEND", "PUBLIC", "COMPANY"]

   An absent or empty list means 暦日, which is why no other template moves and no
   data needs rewriting — the three remaining date_diff fields keep counting exactly
   as they do today. The counting itself lives in services/workingDays.ts and is
   pinned by workingDays.test.ts / dayCount.test.ts.

   ── WHAT DELIBERATELY DOES NOT CHANGE ────────────────────────────────────
   1. 出張伺い / 出張日数 stays 暦日. A trip over a weekend is still three days away
      from home, and 日当 pays per day travelled. This is the case the exclusion set
      exists to keep separate rather than override.

   2. 休暇申請 / doron_days_check stays 暦日, and that is not an oversight. It is a
      hidden field whose only job is `validation.max: 1`, enforcing 「ドロン休暇は
      1日のみ」. On a 所定労働日 basis a 土〜日 span would count 0 — which PASSES a
      max-1 check, and the guard would quietly stop guarding. 暦日 rejects any span
      longer than one day, which is the whole point.

   3. 特別休暇 is counted on the same 所定労働日 basis as 有休 and 代休. 合計日数 is one
      field and `date_diff_excludes` is fixed per field, so one basis serves all
      three 休暇区分. Decided deliberately: if 慶弔休暇 should run through weekends
      (忌引 5日 straight), that needs a second 合計日数 field switched by
      conditional_on — a bigger change than this, and not this migration.

   ── A CONSEQUENCE WORTH KNOWING ──────────────────────────────────────────
   A leave request covering ONLY non-working days now computes 0日 rather than 2日.
   That is arithmetically right — no 有休 is spent on a Saturday — but it is a
   visible change in behaviour, not a silent one, and an applicant who does it will
   see 0 and ask. Neither form sets validation.min on 合計日数, so 0 submits.

   Re-runnable: the prop is SET to a fixed value by field name, not appended.
   Paste-safe: block comments only, no backslash meta-commands.
   =========================================================================== */

BEGIN;

/* Patches any leaf named `total_days` that actually counts between two dates.
   Matching on date_diff_from rather than on a group name is what lets one function
   serve both shapes: 休暇申請 keeps total_days inside `period_group`, 在宅勤務 has it
   at the top level. It also means doron_days_check is skipped by name without a
   special case, and a form with an unrelated `total_days` that is not a date
   difference is left alone. */
CREATE OR REPLACE FUNCTION _cc119(schema JSONB) RETURNS JSONB AS $fn$
DECLARE
  basis CONSTANT JSONB := '{"date_diff_excludes": ["WEEKEND", "PUBLIC", "COMPANY"],
                            "helper_text": "開始日〜終了日の所定労働日数です（土日・祝日・会社休日を除く / 自動計算）。"}'::jsonb;
BEGIN
  IF jsonb_typeof(schema -> 'fields') <> 'array' THEN
    RETURN schema;
  END IF;

  RETURN COALESCE(
    jsonb_set(schema, '{fields}', (
      SELECT jsonb_agg(
               CASE
                 /* A visual group — descend into its children. */
                 WHEN jsonb_typeof(fld->'fields') = 'array'
                 THEN COALESCE(jsonb_set(fld, '{fields}', (
                        SELECT jsonb_agg(
                                 CASE
                                   WHEN k->>'name' = 'total_days'
                                        AND k->>'date_diff_from' IS NOT NULL
                                   THEN k || basis
                                   ELSE k
                                 END ORDER BY kord)
                          FROM jsonb_array_elements(fld->'fields')
                               WITH ORDINALITY AS kk(k, kord)
                      )), fld)
                 /* A top-level leaf. */
                 WHEN fld->>'name' = 'total_days'
                      AND fld->>'date_diff_from' IS NOT NULL
                 THEN fld || basis
                 ELSE fld
               END ORDER BY ford)
        FROM jsonb_array_elements(schema->'fields') WITH ORDINALITY AS ff(fld, ford)
    )),
    schema);
END;
$fn$ LANGUAGE plpgsql IMMUTABLE;


/* Canonical first. */
UPDATE form_templates
   SET schema_definition = _cc119(schema_definition), updated_at = NOW()
 WHERE code IN ('LEAVE_REQUEST', 'REMOTE_WORK');

/* Then every version NOT yet locked to a submitted application. A version that
   some application points at describes what that application was submitted under;
   rewriting it would restate an approved 休暇 as a different number of days. */
UPDATE form_template_versions ftv
   SET schema_definition = _cc119(ftv.schema_definition)
  FROM form_templates ft
 WHERE ft.code IN ('LEAVE_REQUEST', 'REMOTE_WORK')
   AND ftv.template_id = ft.id
   AND NOT EXISTS (SELECT 1 FROM applications a WHERE a.template_version_id = ftv.id);

/* If the ACTIVE version is locked, publish a new one carrying the canonical schema,
   so new applications get the new basis and old ones keep theirs. Same shape as
   097 / 106 / 107 / 108 / 117. */
DO $$
DECLARE
  c TEXT; tpl UUID; canon JSONB; canon_settle JSONB;
  act_id UUID; act_schema JSONB; next_no INT;
BEGIN
  FOREACH c IN ARRAY ARRAY['LEAVE_REQUEST', 'REMOTE_WORK'] LOOP
    SELECT id, schema_definition, settlement_schema INTO tpl, canon, canon_settle
      FROM form_templates WHERE code = c;
    CONTINUE WHEN tpl IS NULL;

    SELECT id, schema_definition INTO act_id, act_schema
      FROM form_template_versions WHERE template_id = tpl AND is_active = TRUE LIMIT 1;
    CONTINUE WHEN act_id IS NULL OR act_schema = canon;
    CONTINUE WHEN NOT EXISTS (SELECT 1 FROM applications WHERE template_version_id = act_id);

    SELECT COALESCE(MAX(version_number), 0) + 1 INTO next_no
      FROM form_template_versions WHERE template_id = tpl;
    UPDATE form_template_versions SET is_active = FALSE WHERE template_id = tpl;
    INSERT INTO form_template_versions
      (template_id, version_number, schema_definition, settlement_schema, is_active, notes)
    VALUES (tpl, next_no, canon, canon_settle, TRUE, '合計日数を所定労働日で計算 / 119');
    RAISE NOTICE '119: % v% を発行しました。', c, next_no;
  END LOOP;
END $$;

DROP FUNCTION _cc119(JSONB);


/* ── PROOF ─────────────────────────────────────────────────────────────────
   1. 合計日数 carries the exclusion set in both forms, canonical AND active version
   2. ドロン休暇日数 does NOT (it must stay 暦日 for its max-1 guard)
   3. 出張日数 is untouched
   4. exactly one active version per template                                  */
WITH src AS (
  /* BOTH schemas: åºå¼µæ¥æ° lives in settlement_schema, not schema_definition,
     so a proof reading only the latter would report it untouched whatever happened
     to it. */
  SELECT t.code, 'canonical' AS where_, t.schema_definition AS s
    FROM form_templates t
   WHERE t.code IN ('LEAVE_REQUEST', 'REMOTE_WORK', 'BUSINESS_TRIP')
  UNION ALL
  SELECT t.code, 'canonical_settle', t.settlement_schema
    FROM form_templates t
   WHERE t.code IN ('LEAVE_REQUEST', 'REMOTE_WORK', 'BUSINESS_TRIP')
     AND jsonb_typeof(t.settlement_schema->'fields') = 'array'
  UNION ALL
  SELECT t.code, 'active_version', v.schema_definition
    FROM form_templates t
    JOIN form_template_versions v ON v.template_id = t.id AND v.is_active
   WHERE t.code IN ('LEAVE_REQUEST', 'REMOTE_WORK', 'BUSINESS_TRIP')
), leaves AS (
  /* IS DISTINCT FROM, not <>. A leaf has no 'fields' key at all, so jsonb_typeof()
     returns SQL NULL and `NULL <> 'array'` is NULL â which is not TRUE, so a plain
     <> drops every leaf of a flat schema. That is exactly what it did: å¨å®å¤å
     has no groups, and it vanished from this proof entirely. */
  SELECT src.code, src.where_, f AS k
    FROM src, jsonb_array_elements(src.s->'fields') AS a(f)
   WHERE jsonb_typeof(a.f->'fields') IS DISTINCT FROM 'array'
  UNION ALL
  SELECT src.code, src.where_, kid
    FROM src, jsonb_array_elements(src.s->'fields') AS a(f),
         jsonb_array_elements(a.f->'fields') AS b(kid)
   WHERE jsonb_typeof(a.f->'fields') = 'array'
)
SELECT code, where_,
       count(*) FILTER (WHERE k->>'name' = 'total_days'
                          AND k->'date_diff_excludes' IS NOT NULL)     AS total_days_working,
       count(*) FILTER (WHERE k->>'name' = 'doron_days_check'
                          AND k->'date_diff_excludes' IS NULL)         AS doron_still_calendar,
       count(*) FILTER (WHERE k->>'name' = 'trip_duration'
                          AND k->'date_diff_excludes' IS NULL)         AS trip_still_calendar
  FROM leaves
 GROUP BY code, where_
 ORDER BY code, where_;

SELECT t.code, count(*) AS active_versions
  FROM form_templates t
  JOIN form_template_versions v ON v.template_id = t.id AND v.is_active
 WHERE t.code IN ('LEAVE_REQUEST', 'REMOTE_WORK')
 GROUP BY t.code;

COMMIT;
