/* ===========================================================================
   114: 通勤変更届 — 支給上限額の適用 と 距離別通勤手当

   Needs migration 113 (work_locations + commute_allowance_bands) and the backend
   change that resolves them into the compute context.

   ── 支給上限額 ───────────────────────────────────────────────────────────
   支給額 was the prorated old+new 定期代 with no ceiling at all. The cap is the
   one part of this the formula language CAN express:

     payment_amount = Math.min(<existing proration>, _commute_cap)

   ── 距離別通勤手当 ───────────────────────────────────────────────────────
   The six bands cannot be a formula — formulaEval has no comparisons and no
   conditionals — so the band is resolved against the database in
   services/commuteRates.ts and arrives as `_commute_allowance`. The schema field
   just reads it.

   ── WHY THE TWO _ FIELDS ARE DECLARED ────────────────────────────────────
   applyComputedFormData whitelists data keys against the schema. A context value
   whose name is not a declared field is dropped before any formula can read it,
   and because evalFormula substitutes an unknown variable with 0 SILENTLY, the
   result would be a plausible-looking 0 rather than an error. That is the trap
   dailyRate.test.ts documents for _daily_rate; these two inherit it.

   Declared `computed: true` (not `hidden`), matching how _daily_rate is declared
   in 002/010 — DynamicForm renders computed fields read-only and they stay
   visible, which is what an approver checking a capped amount wants.

   Re-runnable: full-field rewrites keyed by name, so running twice is a no-op.
   Paste-safe: block comments only, no backslash meta-commands.
   =========================================================================== */

BEGIN;

CREATE OR REPLACE FUNCTION _cc114(schema JSONB) RETURNS JSONB AS $fn$
BEGIN
  IF jsonb_typeof(schema -> 'fields') <> 'array' THEN
    RETURN schema;
  END IF;

  /* 1. Cap 支給額, and append the two context fields at top level if absent. */
  schema := COALESCE(
    jsonb_set(schema, '{fields}', (
      SELECT jsonb_agg(
               CASE
                 WHEN fld->>'name' = 'change_period_group'
                      AND jsonb_typeof(fld->'fields') = 'array'
                 THEN COALESCE(jsonb_set(fld, '{fields}', (
                        SELECT jsonb_agg(
                                 CASE WHEN k->>'name' = 'payment_amount'
                                 THEN k || jsonb_build_object(
                                        'formula',
                                        'Math.min(Math.ceil(old_monthly * days_before_change / Math.max(scheduled_work_days, 1)) + Math.ceil(new_monthly * days_after_change / Math.max(scheduled_work_days, 1)), _commute_cap)',
                                        'helper_text',
                                        '旧定期代・新定期代を所定労働日数で日割りした合計です。勤務地の支給上限額が適用されます（自動計算）。')
                                 ELSE k END
                                 ORDER BY kord)
                          FROM jsonb_array_elements(fld->'fields') WITH ORDINALITY AS k(k, kord)
                      )), fld)
                 ELSE fld
               END
               ORDER BY ord)
        FROM jsonb_array_elements(schema->'fields') WITH ORDINALITY AS t(fld, ord)
    )),
    schema);

  /* 2. 通勤手当 beside the distance it is derived from, in the
        徒歩・自転車・車通勤 group. */
  schema := COALESCE(
    jsonb_set(schema, '{fields}', (
      SELECT jsonb_agg(
               CASE
                 WHEN fld->>'name' = 'other_commute_group'
                      AND jsonb_typeof(fld->'fields') = 'array'
                 THEN COALESCE(jsonb_set(fld, '{fields}',
                        COALESCE((
                          SELECT jsonb_agg(k || '{"col_span": "third"}'::jsonb ORDER BY kord)
                            FROM jsonb_array_elements(fld->'fields') WITH ORDINALITY AS a(k, kord)
                           WHERE k->>'name' NOT IN ('commute_allowance')
                        ), '[]'::jsonb)
                        || '[{
                             "name": "commute_allowance", "label": "通勤手当（距離別）",
                             "label_en": "Distance Allowance",
                             "type": "number", "computed": true, "money": true,
                             "col_span": "third",
                             "formula": "_commute_allowance",
                             "helper_text": "勤務地と通勤距離から自動計算されます"
                           }]'::jsonb
                      ), fld)
                 ELSE fld
               END
               ORDER BY ord)
        FROM jsonb_array_elements(schema->'fields') WITH ORDINALITY AS t(fld, ord)
    )),
    schema);

  /* 3. The context fields themselves. Without these the whitelist strips the
        server's values and both formulas quietly evaluate to 0. */
  schema := COALESCE(
    jsonb_set(schema, '{fields}', (
      SELECT COALESCE(jsonb_agg(c ORDER BY cord), '[]'::jsonb)
        FROM (
          SELECT fld AS c, ord::numeric AS cord
            FROM jsonb_array_elements(schema->'fields') WITH ORDINALITY AS t(fld, ord)
           WHERE fld->>'name' NOT IN ('_commute_cap', '_commute_allowance')
          UNION ALL
          SELECT '{"name": "_commute_cap", "label": "支給上限額（勤務地）",
                   "type": "number", "computed": true, "money": true,
                   "helper_text": "勤務地に設定された上限額です"}'::jsonb, 9998::numeric
          UNION ALL
          SELECT '{"name": "_commute_allowance", "label": "距離別通勤手当（基準額）",
                   "type": "number", "computed": true, "money": true,
                   "helper_text": "通勤距離から決定される基準額です"}'::jsonb, 9999::numeric
        ) AS ordered
    )),
    schema);

  RETURN schema;
END;
$fn$ LANGUAGE plpgsql;


UPDATE form_templates
   SET schema_definition = _cc114(schema_definition), updated_at = NOW()
 WHERE code = 'COMMUTE_CHANGE';

UPDATE form_template_versions ftv
   SET schema_definition = _cc114(ftv.schema_definition)
  FROM form_templates ft
 WHERE ft.code = 'COMMUTE_CHANGE' AND ftv.template_id = ft.id
   AND NOT EXISTS (SELECT 1 FROM applications a WHERE a.template_version_id = ftv.id);

DO $$
DECLARE
  tpl UUID; canon JSONB; canon_settle JSONB;
  act_id UUID; act_schema JSONB; next_no INT;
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
  VALUES (tpl, next_no, canon, canon_settle, TRUE,
          '支給上限額の適用 / 距離別通勤手当 / 114');

  RAISE NOTICE '114: v% を発行しました（旧版は申請が参照しているため保持）。', next_no;
END $$;

DROP FUNCTION _cc114(JSONB);


/* ── PROOF ─────────────────────────────────────────────────────────────────
   支給額 capped, 通勤手当 present, and BOTH context fields declared — the last
   one is what stops the formulas silently evaluating to 0. */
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
       count(*) FILTER (WHERE k->>'name' = '_commute_cap')            AS ctx_cap,
       count(*) FILTER (WHERE k->>'name' = '_commute_allowance')      AS ctx_allowance,
       count(*) FILTER (WHERE k->>'name' = 'commute_allowance')       AS allowance_field,
       count(*) FILTER (WHERE k->>'name' = 'payment_amount'
                          AND k->>'formula' LIKE '%_commute_cap%')    AS payment_capped
  FROM leaves
 GROUP BY where_
 ORDER BY where_;

COMMIT;
