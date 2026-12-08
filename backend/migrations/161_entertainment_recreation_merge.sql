/* ===========================================================================
   161: レクリエーション補助 merged into 接待交際費・会議内容確認書 (TMPL_B929ABBD)

   Was a separate form (ENT_RECREATION, an earlier copy of 158). Now ONE form: a
   「レクリエーション補助」 なし/あり select after 詳細; あり shows the section.
   Option values are "0" / "1" on purpose: formulas read a select as a number, so
   `rec_flag * x` switches the 補助 off when なし even if old 補助 numbers are still in
   the data (hidden fields keep their values).

     稟議  社内参加人数 / 社外参加人数 → 参加予定人数合計 (自動)
           予定総額 = the existing 予定金額 field_7 (unchanged, still the 稟議 amount)
           社外参加者分の予定額 (入力), 社員人数×2,000円の補助上限額 (自動)
           会社精算予定額 (自動) = 予定総額 − 自己負担見込
     精算  人数 copied from 稟議, editable → 参加予定人数合計 (自動)
           field_7 金額 → 領収書総額 (required)
           社外参加者分合計 (入力); 社内参加者分 = 領収書総額 − 社外参加者分合計
           レクリエーション補助   = min(社員人数×2,000円, 社内参加者分)
           社外参加者分（会社精算額）= min(領収書総額, 社外参加者分合計)
           自己負担額             = max(0, 社内参加者分 − 補助上限)
           精算額合計 = 領収書総額 − あり×自己負担額  ← amount_field (= 補助 + 会社精算額 when あり,
                        = 領収書総額 when なし). Lives in the hidden group but is computed and
                        read from data either way.
   ponytail: no cross-field check that 社外参加者分合計 ≤ 領収書総額; min/max keep it sane.

   Also fixes 精算区分 (its options never matched 申請区分 — see below).
   Canonical row AND every version (058 rule). Re-runnable: skips a schema that already
   has rec_flag. Removes ENT_RECREATION (delete if unused, else deactivate).
   Paste-safe: block comments only, no backslash meta-commands, no COMMIT.
   =========================================================================== */

CREATE OR REPLACE FUNCTION pg_temp.m161_ringi_extra() RETURNS jsonb LANGUAGE sql AS $f$
  SELECT '[
   {"name":"rec_flag","type":"select","label":"レクリエーション補助","label_en":"Recreation subsidy","required":true,"default_value":"0",
    "options":[{"value":"0","label_ja":"なし","label_en":"No"},{"value":"1","label_ja":"あり","label_en":"Yes"}]},
   {"name":"rec_group","type":"field_group","label":"レクリエーション補助","label_en":"Recreation subsidy","required":false,
    "conditional_on":{"field":"rec_flag","equals":"1"},"fields":[
    {"name":"rec_internal","type":"number","unit":"人","label":"社内参加人数","label_en":"Employees","required":true,"col_span":"third","validation":{"min":0}},
    {"name":"rec_external","type":"number","unit":"人","label":"社外参加人数","label_en":"Outside guests","required":true,"col_span":"third","validation":{"min":0}},
    {"name":"rec_total","type":"number","unit":"人","label":"参加予定人数合計","label_en":"Total participants","computed":true,"formula":"rec_internal + rec_external","col_span":"third"},
    {"name":"rec_external_plan","type":"number","money":true,"label":"社外参加者分の予定額","label_en":"Planned cost for guests","required":true,"col_span":"third","validation":{"min":0}},
    {"name":"rec_cap","type":"number","money":true,"label":"社員人数×2,000円の補助上限額","label_en":"Subsidy cap (employees × 2,000 yen)","computed":true,"formula":"rec_internal * 2000","col_span":"third"},
    {"name":"rec_company_plan","type":"number","money":true,"label":"会社精算予定額","label_en":"Planned company payment","computed":true,
     "formula":"field_7 - Math.max(0, Math.max(0, field_7 - rec_external_plan) - rec_cap)","col_span":"third","helper_text":"予定金額のうち、補助上限を超える社員分（自己負担）を除いた額"}
   ]}]'::jsonb
$f$;

CREATE OR REPLACE FUNCTION pg_temp.m161_settle_extra() RETURNS jsonb LANGUAGE sql AS $f$
  SELECT '[
   {"name":"rec_flag","type":"select","label":"レクリエーション補助","label_en":"Recreation subsidy","required":true,"default_value":"0","copy_from":"rec_flag",
    "options":[{"value":"0","label_ja":"なし","label_en":"No"},{"value":"1","label_ja":"あり","label_en":"Yes"}]},
   {"name":"rec_group","type":"field_group","label":"レクリエーション補助","label_en":"Recreation subsidy","required":false,
    "conditional_on":{"field":"rec_flag","equals":"1"},"fields":[
    {"name":"rec_internal","type":"number","unit":"人","label":"社内参加人数","label_en":"Employees","required":true,"copy_from":"rec_internal","col_span":"third","validation":{"min":0}},
    {"name":"rec_external","type":"number","unit":"人","label":"社外参加人数","label_en":"Outside guests","required":true,"copy_from":"rec_external","col_span":"third","validation":{"min":0}},
    {"name":"rec_total","type":"number","unit":"人","label":"参加予定人数合計","label_en":"Total participants","computed":true,"formula":"rec_internal + rec_external","col_span":"third"},
    {"name":"rec_external_amount","type":"number","money":true,"label":"社外参加者分合計","label_en":"Guests share of the receipt","required":true,"col_span":"half","helper_text":"領収書総額のうち社外参加者分の金額を入力してください。","validation":{"min":0}},
    {"name":"rec_subsidy","type":"number","money":true,"label":"レクリエーション補助（社員人数×2,000円の補助上限額まで）","label_en":"Recreation subsidy (up to employees × 2,000 yen)","computed":true,
     "formula":"Math.min(rec_internal * 2000, Math.max(0, field_7 - rec_external_amount))","col_span":"half"},
    {"name":"rec_company","type":"number","money":true,"label":"社外参加者分（会社精算額）","label_en":"Guests share (company expense)","computed":true,
     "formula":"Math.min(field_7, rec_external_amount)","col_span":"third"},
    {"name":"rec_self","type":"number","money":true,"label":"自己負担額","label_en":"Paid by employees","computed":true,
     "formula":"Math.max(0, field_7 - rec_external_amount - rec_internal * 2000)","col_span":"third","helper_text":"社内参加者分のうち補助上限を超えた額"},
    {"name":"rec_payout","type":"number","money":true,"label":"精算額合計（補助＋会社精算額）","label_en":"Total paid (subsidy + company expense)","computed":true,
     "formula":"field_7 - rec_flag * rec_self","col_span":"third","amount_field":true,"row_role":"amount","show_in_row":true,"row_compare_with":"field_7"}
   ]}]'::jsonb
$f$;

/* 精算 field_7: 金額 → 領収書総額 (required); the amount moves to rec_payout. */
CREATE OR REPLACE FUNCTION pg_temp.m161_leaf(f jsonb, phase text) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT CASE
    WHEN phase = 'settle' AND f->>'name' = 'field_7' AND f->>'type' = 'number'
      THEN (f - 'amount_field' - 'row_role' - 'row_compare_with' - 'show_in_row')
        || '{"label":"領収書総額","label_en":"Receipt total","required":true,"money":true}'::jsonb
    ELSE f
  END
$f$;

/* Map every field (one level into field_groups) and insert `extra` right after the 詳細
   group `group` (end of form if there is none). No-op when rec_flag already exists. */
CREATE OR REPLACE FUNCTION pg_temp.m161_schema(s jsonb, phase text, extra jsonb) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT CASE
    WHEN s IS NULL OR jsonb_typeof(s->'fields') <> 'array' THEN s
    WHEN EXISTS (SELECT 1 FROM jsonb_array_elements(s->'fields') f WHERE f->>'name' = 'rec_flag') THEN s
    ELSE COALESCE(jsonb_set(s, '{fields}', (
    SELECT jsonb_agg(x ORDER BY i, k) FROM (
      SELECT i, 0 AS k, CASE
          WHEN f->>'type' = 'field_group' AND jsonb_typeof(f->'fields') = 'array'
            THEN jsonb_set(f, '{fields}', COALESCE((
                   SELECT jsonb_agg(pg_temp.m161_leaf(c, phase) ORDER BY j)
                     FROM jsonb_array_elements(f->'fields') WITH ORDINALITY AS g(c, j)), f->'fields'))
          ELSE pg_temp.m161_leaf(f, phase) END AS x
        FROM jsonb_array_elements(s->'fields') WITH ORDINALITY AS e(f, i)
      UNION ALL
      SELECT COALESCE((SELECT e.i FROM jsonb_array_elements(s->'fields') WITH ORDINALITY AS e(f, i)
                        WHERE e.f->>'name' = 'group' LIMIT 1), jsonb_array_length(s->'fields')), n, x
        FROM jsonb_array_elements(extra) WITH ORDINALITY AS ex(x, n)
    ) z)), s) END
$f$;

UPDATE form_templates t
   SET schema_definition = pg_temp.m161_schema(t.schema_definition, 'ringi', pg_temp.m161_ringi_extra()),
       settlement_schema = pg_temp.m161_schema(t.settlement_schema, 'settle', pg_temp.m161_settle_extra()),
       updated_at = NOW()
 WHERE t.code = 'TMPL_B929ABBD';

UPDATE form_template_versions v
   SET schema_definition = pg_temp.m161_schema(v.schema_definition, 'ringi', pg_temp.m161_ringi_extra()),
       settlement_schema = pg_temp.m161_schema(v.settlement_schema, 'settle', pg_temp.m161_settle_extra())
  FROM form_templates t
 WHERE v.template_id = t.id AND t.code = 'TMPL_B929ABBD';

/* ── 精算区分 fix ──
   精算区分 `new_field` copies 申請区分 `kubun` (copy_from), but the two selects were built
   separately: same labels, DIFFERENT option values. The copied value is then not an option
   of the 精算 select (blank select, the 区分's 件名 never shows, the 差分 always says 変更).
   Fix: 精算 uses the 申請 options; conditions on new_field are remapped by label; stored
   精算 data holding an old value is remapped too (applications.settlement_data,
   settlements.settlement_data, a settlement-phase pending_edit). Data first — it reads the
   OLD options from the canonical row. Idempotent: once the options match, every mapping is
   value → same value. */
DROP TABLE IF EXISTS pg_temp.m161_map;
CREATE TEMP TABLE m161_map AS
SELECT so->>'value' AS old_v, ro->>'value' AS new_v
  FROM form_templates t,
       jsonb_array_elements(t.settlement_schema->'fields') sf, jsonb_array_elements(sf->'options') so,
       jsonb_array_elements(t.schema_definition->'fields') rk, jsonb_array_elements(rk->'options') ro
 WHERE t.code = 'TMPL_B929ABBD'
   AND sf->>'name' = 'new_field' AND rk->>'name' = 'kubun'
   AND jsonb_typeof(sf->'options') = 'array' AND jsonb_typeof(rk->'options') = 'array'
   AND btrim(so->>'label_ja') = btrim(ro->>'label_ja')
   AND so->>'value' <> ro->>'value';

UPDATE applications a
   SET settlement_data = jsonb_set(a.settlement_data, '{new_field}', to_jsonb(m.new_v))
  FROM m161_map m, form_templates t
 WHERE a.template_id = t.id AND t.code = 'TMPL_B929ABBD'
   AND jsonb_typeof(a.settlement_data) = 'object' AND a.settlement_data->>'new_field' = m.old_v;

UPDATE settlements s
   SET settlement_data = jsonb_set(s.settlement_data, '{new_field}', to_jsonb(m.new_v))
  FROM m161_map m, applications a, form_templates t
 WHERE s.application_id = a.id AND a.template_id = t.id AND t.code = 'TMPL_B929ABBD'
   AND jsonb_typeof(s.settlement_data) = 'object' AND s.settlement_data->>'new_field' = m.old_v;

UPDATE applications a
   SET pending_edit = jsonb_set(a.pending_edit, '{data,new_field}', to_jsonb(m.new_v))
  FROM m161_map m, form_templates t
 WHERE a.template_id = t.id AND t.code = 'TMPL_B929ABBD'
   AND a.pending_edit->>'phase' = 'settlement' AND a.pending_edit->'data'->>'new_field' = m.old_v;

CREATE OR REPLACE FUNCTION pg_temp.m161_remap(r jsonb, s jsonb) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT CASE WHEN r IS NULL OR s IS NULL OR jsonb_typeof(s->'fields') <> 'array' THEN s ELSE COALESCE(jsonb_set(s, '{fields}', (
    SELECT jsonb_agg(CASE
      WHEN f->>'name' = 'new_field' AND f->>'type' = 'select'
        THEN jsonb_set(f, '{options}', COALESCE(
               (SELECT k->'options' FROM jsonb_array_elements(r->'fields') k WHERE k->>'name' = 'kubun' AND jsonb_typeof(k->'options') = 'array' LIMIT 1),
               f->'options'))
      WHEN f->'conditional_on'->>'field' = 'new_field'
        THEN jsonb_set(f, '{conditional_on,equals}', to_jsonb(COALESCE((
               SELECT ro->>'value'
                 FROM jsonb_array_elements(s->'fields') sf, jsonb_array_elements(sf->'options') so,
                      jsonb_array_elements(r->'fields') rk, jsonb_array_elements(rk->'options') ro
                WHERE sf->>'name' = 'new_field' AND rk->>'name' = 'kubun'
                  AND jsonb_typeof(sf->'options') = 'array' AND jsonb_typeof(rk->'options') = 'array'
                  AND so->>'value' = f->'conditional_on'->>'equals'
                  AND btrim(so->>'label_ja') = btrim(ro->>'label_ja')
                LIMIT 1), f->'conditional_on'->>'equals')))
      ELSE f END ORDER BY i)
      FROM jsonb_array_elements(s->'fields') WITH ORDINALITY AS e(f, i))), s) END
$f$;

UPDATE form_templates t
   SET settlement_schema = pg_temp.m161_remap(t.schema_definition, t.settlement_schema), updated_at = NOW()
 WHERE t.code = 'TMPL_B929ABBD';

UPDATE form_template_versions v
   SET settlement_schema = pg_temp.m161_remap(v.schema_definition, v.settlement_schema)
  FROM form_templates t
 WHERE v.template_id = t.id AND t.code = 'TMPL_B929ABBD';

/* The separate form goes away. Unused → delete (versions / permissions / conditions /
   patterns cascade); used by any application → only deactivate. */
DELETE FROM form_templates t
 WHERE t.code = 'ENT_RECREATION'
   AND NOT EXISTS (SELECT 1 FROM applications a WHERE a.template_id = t.id);
UPDATE form_templates SET is_active = FALSE, updated_at = NOW() WHERE code = 'ENT_RECREATION';
