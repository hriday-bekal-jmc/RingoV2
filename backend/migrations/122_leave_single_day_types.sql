/* ===========================================================================
   122: 休暇申請 — BD特別休暇・代休も2日以上はエラー

   「※BD休暇と代休も2日間以上だとエラー」

   Migration 110 built this guard for ドロン休暇 only: a hidden computed field that
   counts 開始日〜終了日 and carries validation.max = 1, so a span longer than one
   day is refused with a sentence instead of silently accepted. BD特別休暇 and 代休
   are the same kind of leave — one day, by definition — and had no guard at all.

   ── WHAT CHANGES ─────────────────────────────────────────────────────────
   The existing guard's condition widens from one leave type to three:

     conditional_on.equals:  "doron"
                          -> ["doron", "bd_special", "compensatory"]

   `equals` already accepts an array on BOTH sides — services/formValidation.ts
   conditionMatches() and components/forms/fieldVisibility.ts conditionMet() each
   map an array to an includes() test — so this needs no code, only the schema.
   One guard, three types, rather than two more copies of the same field.

   The message and label are rewritten to name all three. A conditional field is
   skipped entirely when its condition is unmet, so 有休 and 特別休暇 are untouched
   and may still span as many days as the applicant needs.

   ── WHY THE FIELD NAME STAYS `doron_days_check` ──────────────────────────
   It is now a misnomer. It is also a KEY IN STORED form_data on every 休暇申請
   submitted since 110, and on版本-locked schemas describing those rows. Renaming it
   would orphan that data and buy nothing: the field is hidden, so no one ever reads
   the name. The label and message are what people see, and those are correct.

   ── WHY THIS GUARD COUNTS 暦日, NOT 所定労働日 ───────────────────────────
   Deliberate, and migration 119 says so: on a 所定労働日 basis a 土〜日 span counts
   0, which PASSES a max-1 check and disarms the guard. 暦日 refuses any span longer
   than one calendar day, which is exactly the rule being asked for. 合計日数 beside
   it still counts 所定労働日 — the two fields answer different questions.

   Re-runnable: both keys are SET to fixed values by field name.
   Paste-safe: block comments only, no backslash meta-commands.
   =========================================================================== */

BEGIN;

CREATE OR REPLACE FUNCTION _cc122(schema JSONB) RETURNS JSONB AS $fn$
DECLARE
  patch CONSTANT JSONB := '{
    "label": "1日制限チェック",
    "conditional_on": {"field": "leave_type",
                       "equals": ["doron", "bd_special", "compensatory"]},
    "validation": {"max": 1,
                   "message": "ドロン休暇・BD特別休暇・代休は1日のみ申請できます。2日以上の場合は1日ずつ分けて申請してください。"}
  }'::jsonb;
BEGIN
  IF jsonb_typeof(schema -> 'fields') <> 'array' THEN
    RETURN schema;
  END IF;

  RETURN COALESCE(
    jsonb_set(schema, '{fields}', (
      SELECT jsonb_agg(
               CASE
                 /* The guard sits inside period_group; descend one level. */
                 WHEN jsonb_typeof(fld->'fields') = 'array'
                 THEN COALESCE(jsonb_set(fld, '{fields}', (
                        SELECT jsonb_agg(
                                 CASE WHEN k->>'name' = 'doron_days_check'
                                      THEN k || patch
                                      ELSE k END ORDER BY kord)
                          FROM jsonb_array_elements(fld->'fields')
                               WITH ORDINALITY AS kk(k, kord)
                      )), fld)
                 WHEN fld->>'name' = 'doron_days_check'
                 THEN fld || patch
                 ELSE fld
               END ORDER BY ford)
        FROM jsonb_array_elements(schema->'fields') WITH ORDINALITY AS ff(fld, ford)
    )),
    schema);
END;
$fn$ LANGUAGE plpgsql IMMUTABLE;


UPDATE form_templates
   SET schema_definition = _cc122(schema_definition), updated_at = NOW()
 WHERE code = 'LEAVE_REQUEST';

UPDATE form_template_versions ftv
   SET schema_definition = _cc122(ftv.schema_definition)
  FROM form_templates ft
 WHERE ft.code = 'LEAVE_REQUEST' AND ftv.template_id = ft.id
   AND NOT EXISTS (SELECT 1 FROM applications a WHERE a.template_version_id = ftv.id);

/* A locked active version gets a NEW one rather than a rewrite: a 代休 already
   approved across two days stays valid under the schema it was submitted against.
   Same shape as 097 / 106 / 117 / 119 / 120 / 121. */
DO $$
DECLARE
  tpl UUID; canon JSONB; canon_settle JSONB; act_id UUID; act_schema JSONB; next_no INT;
BEGIN
  SELECT id, schema_definition, settlement_schema INTO tpl, canon, canon_settle
    FROM form_templates WHERE code = 'LEAVE_REQUEST';
  IF tpl IS NULL THEN RETURN; END IF;

  SELECT id, schema_definition INTO act_id, act_schema
    FROM form_template_versions WHERE template_id = tpl AND is_active = TRUE LIMIT 1;
  IF act_id IS NULL OR act_schema = canon THEN RETURN; END IF;
  IF NOT EXISTS (SELECT 1 FROM applications WHERE template_version_id = act_id) THEN RETURN; END IF;

  SELECT COALESCE(MAX(version_number), 0) + 1 INTO next_no
    FROM form_template_versions WHERE template_id = tpl;
  UPDATE form_template_versions SET is_active = FALSE WHERE template_id = tpl;
  INSERT INTO form_template_versions
    (template_id, version_number, schema_definition, settlement_schema, is_active, notes)
  VALUES (tpl, next_no, canon, canon_settle, TRUE, 'BD特別休暇・代休も1日のみ / 122');
  RAISE NOTICE '122: v% を発行しました。', next_no;
END $$;

DROP FUNCTION _cc122(JSONB);


/* ── PROOF ─────────────────────────────────────────────────────────────────
   1. the guard now names all three leave types, canonical AND active version
   2. it still carries max = 1
   3. it did NOT gain date_diff_excludes — it must keep counting 暦日, or a
      土〜日 span counts 0 and passes the max-1 check
   4. 合計日数 still counts 所定労働日 (migration 119 is not undone)             */
WITH src AS (
  SELECT 'canonical' AS where_, t.schema_definition AS s
    FROM form_templates t WHERE t.code = 'LEAVE_REQUEST'
  UNION ALL
  SELECT 'active_version', v.schema_definition
    FROM form_templates t
    JOIN form_template_versions v ON v.template_id = t.id AND v.is_active
   WHERE t.code = 'LEAVE_REQUEST'
), leaves AS (
  SELECT where_, f AS k FROM src, jsonb_array_elements(src.s->'fields') AS a(f)
   WHERE jsonb_typeof(a.f->'fields') IS DISTINCT FROM 'array'
  UNION ALL
  SELECT where_, kid FROM src,
         jsonb_array_elements(src.s->'fields') AS a(f),
         jsonb_array_elements(a.f->'fields') AS b(kid)
   WHERE jsonb_typeof(a.f->'fields') = 'array'
)
SELECT where_,
       count(*) FILTER (WHERE k->>'name' = 'doron_days_check'
                          AND k->'conditional_on'->'equals' @> '"doron"')        AS covers_doron,
       count(*) FILTER (WHERE k->>'name' = 'doron_days_check'
                          AND k->'conditional_on'->'equals' @> '"bd_special"')   AS covers_bd,
       count(*) FILTER (WHERE k->>'name' = 'doron_days_check'
                          AND k->'conditional_on'->'equals' @> '"compensatory"') AS covers_daikyu,
       count(*) FILTER (WHERE k->>'name' = 'doron_days_check'
                          AND k->'validation'->>'max' = '1')                     AS max_is_1,
       count(*) FILTER (WHERE k->>'name' = 'doron_days_check'
                          AND k->'date_diff_excludes' IS NULL)                   AS guard_still_calendar,
       count(*) FILTER (WHERE k->>'name' = 'total_days'
                          AND k->'date_diff_excludes' IS NOT NULL)               AS total_still_working
  FROM leaves
 GROUP BY where_
 ORDER BY where_;

COMMIT;
