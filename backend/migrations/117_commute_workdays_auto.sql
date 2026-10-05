/* ===========================================================================
   117: 通勤変更届 — 所定労働日数・変更前の日数の自動入力

   Completes the spec line 「変更月度の所定労働日数 変更前の日数 変更後の日数を
   自動入力する」. 変更月度 and 変更後の日数 were already automatic; these are the
   two that migrations 106 and 107 deliberately left hand-entered, because:

     "Nothing in this database knows which days are holidays... Counting weekdays
      only would be wrong in any month containing a holiday, and these numbers are
      divisors for a payment."   — 106

   Migration 116 added `company_holidays`, so that is no longer true.

   ── WHAT CHANGES ─────────────────────────────────────────────────────────
   所定労働日数 and 変更前の日数 become `computed`, reading two new context values
   that services/workingDays.ts resolves against the calendar. 変更後の日数 keeps
   its existing formula and now derives from two automatic numbers instead of two
   typed ones.

   Both context fields are DECLARED, for the reason 114 spells out: an undeclared
   context key is stripped by the whitelist, and evalFormula substitutes a missing
   variable with 0 silently — so the failure would be a plausible 0 rather than an
   error.

   ── THE NUMBERS ARE NO LONGER TYPED, SO THE CALENDAR MUST BE RIGHT ───────
   Before this, a wrong 会社休日 list cost nothing — nobody read it. Now it is a
   divisor in 支給額. 116's seeded 祝日 were entered by hand and its proof block
   prints them for checking; the 通勤・勤務地 admin page is where they get fixed.

   Re-runnable: fields are rewritten by name.
   Paste-safe: block comments only, no backslash meta-commands.
   =========================================================================== */

BEGIN;

CREATE OR REPLACE FUNCTION _cc117(schema JSONB) RETURNS JSONB AS $fn$
BEGIN
  IF jsonb_typeof(schema -> 'fields') <> 'array' THEN
    RETURN schema;
  END IF;

  /* 1. The two day counts become computed. */
  schema := COALESCE(
    jsonb_set(schema, '{fields}', (
      SELECT jsonb_agg(
               CASE
                 WHEN fld->>'name' = 'change_period_group'
                      AND jsonb_typeof(fld->'fields') = 'array'
                 THEN COALESCE(jsonb_set(fld, '{fields}', (
                        SELECT jsonb_agg(
                                 CASE
                                   WHEN k->>'name' = 'scheduled_work_days'
                                   THEN k || '{"computed": true,
                                               "formula": "_scheduled_work_days",
                                               "helper_text": "変更月度（前月21日〜当月20日）の平日から会社休日を除いた日数です（自動計算）。"}'::jsonb
                                   WHEN k->>'name' = 'change_month'
                                   THEN k
                                   WHEN k->>'name' = 'days_before_change'
                                   THEN k || '{"computed": true,
                                               "formula": "_days_before_change",
                                               "helper_text": "変更日の前日までの所定労働日数です（自動計算）。"}'::jsonb
                                   ELSE k
                                 END
                                 ORDER BY kord)
                          FROM jsonb_array_elements(fld->'fields') WITH ORDINALITY AS k(k, kord)
                      )), fld)
                 ELSE fld
               END
               ORDER BY ord)
        FROM jsonb_array_elements(schema->'fields') WITH ORDINALITY AS t(fld, ord)
    )),
    schema);

  /* 2. 変更日 names the two siblings the form fills live, the same shape
        pay_period_field already uses for 変更月度. Without it both fields would sit
        at 0 until submit, because they are computed from a calendar the browser
        does not have. */
  schema := COALESCE(
    jsonb_set(schema, '{fields}', (
      SELECT jsonb_agg(
               CASE WHEN fld->>'name' = 'change_date'
                    THEN fld || '{"workdays_targets": {"scheduled": "scheduled_work_days",
                                                        "before": "days_before_change"}}'::jsonb
                    ELSE fld END
               ORDER BY ord)
        FROM jsonb_array_elements(schema->'fields') WITH ORDINALITY AS t(fld, ord)
    )),
    schema);

  /* 3. Declare the two context fields, or the whitelist drops them. */
  RETURN COALESCE(
    jsonb_set(schema, '{fields}', (
      SELECT COALESCE(jsonb_agg(c ORDER BY cord), '[]'::jsonb)
        FROM (
          SELECT fld AS c, ord::numeric AS cord
            FROM jsonb_array_elements(schema->'fields') WITH ORDINALITY AS t(fld, ord)
           WHERE fld->>'name' NOT IN ('_scheduled_work_days', '_days_before_change')
          UNION ALL
          SELECT '{"name": "_scheduled_work_days", "label": "所定労働日数（基準）",
                   "type": "number", "computed": true, "hidden": true}'::jsonb, 9996::numeric
          UNION ALL
          SELECT '{"name": "_days_before_change", "label": "変更前の日数（基準）",
                   "type": "number", "computed": true, "hidden": true}'::jsonb, 9997::numeric
        ) AS ordered
    )),
    schema);
END;
$fn$ LANGUAGE plpgsql;


UPDATE form_templates
   SET schema_definition = _cc117(schema_definition), updated_at = NOW()
 WHERE code = 'COMMUTE_CHANGE';

UPDATE form_template_versions ftv
   SET schema_definition = _cc117(ftv.schema_definition)
  FROM form_templates ft
 WHERE ft.code = 'COMMUTE_CHANGE' AND ftv.template_id = ft.id
   AND NOT EXISTS (SELECT 1 FROM applications a WHERE a.template_version_id = ftv.id);

DO $$
DECLARE
  tpl UUID; canon JSONB; canon_settle JSONB; act_id UUID; act_schema JSONB; next_no INT;
BEGIN
  SELECT id, schema_definition, settlement_schema INTO tpl, canon, canon_settle
    FROM form_templates WHERE code = 'COMMUTE_CHANGE';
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
  VALUES (tpl, next_no, canon, canon_settle, TRUE, '所定労働日数・変更前の日数の自動入力 / 117');
  RAISE NOTICE '117: v% を発行しました。', next_no;
END $$;

DROP FUNCTION _cc117(JSONB);


/* ── PROOF ───────────────────────────────────────────────────────────────── */
WITH src AS (
  SELECT 'canonical' AS where_, t.schema_definition AS s
    FROM form_templates t WHERE t.code = 'COMMUTE_CHANGE'
  UNION ALL
  SELECT 'active_version', v.schema_definition
    FROM form_templates t
    JOIN form_template_versions v ON v.template_id = t.id AND v.is_active
   WHERE t.code = 'COMMUTE_CHANGE'
), leaves AS (
  SELECT src.where_, f AS k FROM src, jsonb_array_elements(src.s->'fields') AS a(f)
  UNION ALL
  SELECT src.where_, kid
    FROM src, jsonb_array_elements(src.s->'fields') AS a(f),
         jsonb_array_elements(a.f->'fields') AS b(kid)
   WHERE jsonb_typeof(a.f->'fields') = 'array'
)
SELECT where_,
       count(*) FILTER (WHERE k->>'name' = '_scheduled_work_days')      AS ctx_scheduled,
       count(*) FILTER (WHERE k->>'name' = '_days_before_change')       AS ctx_before,
       count(*) FILTER (WHERE k->>'name' = 'scheduled_work_days'
                          AND k->>'computed' = 'true')                  AS scheduled_auto,
       count(*) FILTER (WHERE k->>'name' = 'days_before_change'
                          AND k->>'computed' = 'true')                  AS before_auto,
       count(*) FILTER (WHERE k->>'name' = 'days_after_change'
                          AND k->>'formula' IS NOT NULL)                AS after_still_formula
  FROM leaves
 GROUP BY where_
 ORDER BY where_;

COMMIT;
