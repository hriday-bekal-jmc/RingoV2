/* ===========================================================================
   158: 接待交際費・会議内容確認書（レクリエーション補助あり） — new form ENT_RECREATION

   A. TMPL_B929ABBD 接待交際費・会議内容確認書 (built on prod by admins) has no amount:
      its 予定金額 / 金額 (`field_7`) sits inside the 詳細 field_group and nothing is marked
      amount_field. Now field_7 gets money + amount_field + row_role amount (精算 compares
      with the 稟議 field_7). Retrofit rule (058): canonical row AND every version.
      (pickAmount also learned to look inside field_groups in the same release.)

   B. ENT_RECREATION — a copy of TMPL_B929ABBD as it is on the server at run time (prod's
      row, whatever admins changed since), plus a 「レクリエーション補助」 group after 詳細:
        稟議  社内参加人数 / 社外参加人数 (typed) → 参加予定人数合計
              社外参加者分の予定額 (typed), 補助上限額 = 社内 × 2,000円
        精算  人数 copied from 稟議 and editable; field_7 becomes 領収書総額;
              社内参加者分合計 (typed)
              レクリエーション補助 = min(社内 × 2,000, 社内参加者分合計)
              会社精算額           = 領収書総額 − 社内参加者分合計   (社外参加者分)
              自己負担額           = 社内参加者分合計 − 補助上限  (employees pay it)
              精算額合計           = 補助 + 会社精算額  ← amount_field (accounting, chip)
      ponytail: no cross-field check that 社内参加者分 ≤ 領収書総額; Math.max(0, …) keeps
      会社精算額 from going negative. Add a validation rule type if it ever matters.
      Same pattern / permissions / approval conditions as the source. Prefix DER.

   Idempotent (A re-sets the same keys; B only inserts when ENT_RECREATION is missing).
   Paste-safe: block comments only, no backslash meta-commands, no COMMIT.
   =========================================================================== */

CREATE OR REPLACE FUNCTION pg_temp.m158_leaf(f jsonb, mode text, phase text) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT CASE
    WHEN f->>'name' = 'field_7' AND f->>'type' = 'number' AND mode = 'new' AND phase = 'settle'
      THEN (f - 'amount_field' - 'row_role' - 'row_compare_with')
        || '{"label":"領収書総額","label_en":"Receipt total","required":true,"money":true}'::jsonb
    WHEN f->>'name' = 'field_7' AND f->>'type' = 'number'
      THEN f || '{"money":true,"amount_field":true,"row_role":"amount","show_in_row":true}'::jsonb
             || CASE WHEN phase = 'settle' THEN '{"row_compare_with":"field_7"}'::jsonb ELSE '{}'::jsonb END
    WHEN mode = 'new' AND f->>'type' = 'text' AND COALESCE(f->>'subject_template', '') <> ''
      THEN jsonb_set(f, '{subject_template}', to_jsonb(
             replace(replace(f->>'subject_template', '接待交際 ', '接待交際（レク補助） '), '会議・商談 ', '会議・商談（レク補助） ')))
    ELSE f
  END
$f$;

CREATE OR REPLACE FUNCTION pg_temp.m158_field(f jsonb, mode text, phase text) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT CASE
    WHEN f->>'type' = 'field_group' AND jsonb_typeof(f->'fields') = 'array'
      THEN jsonb_set(f, '{fields}', COALESCE((
             SELECT jsonb_agg(pg_temp.m158_leaf(c, mode, phase) ORDER BY j)
               FROM jsonb_array_elements(f->'fields') WITH ORDINALITY AS g(c, j)), f->'fields'))
    ELSE pg_temp.m158_leaf(f, mode, phase)
  END
$f$;

/* Map every field; when `extra` is given, insert it right after the 詳細 group `group`
   (or at the end if the form has no such group). */
CREATE OR REPLACE FUNCTION pg_temp.m158_schema(s jsonb, mode text, phase text, extra jsonb) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT CASE WHEN s IS NULL OR jsonb_typeof(s->'fields') <> 'array' THEN s ELSE COALESCE(jsonb_set(s, '{fields}', (
    SELECT jsonb_agg(x ORDER BY i, k) FROM (
      SELECT i, 0 AS k, pg_temp.m158_field(f, mode, phase) AS x
        FROM jsonb_array_elements(s->'fields') WITH ORDINALITY AS e(f, i)
      UNION ALL
      SELECT COALESCE((SELECT e.i FROM jsonb_array_elements(s->'fields') WITH ORDINALITY AS e(f, i)
                        WHERE e.f->>'name' = 'group' LIMIT 1), jsonb_array_length(s->'fields')), 1, extra
       WHERE extra IS NOT NULL
    ) z)), s) END
$f$;

/* ── A. amount on the existing form ── */
UPDATE form_templates t
   SET schema_definition = pg_temp.m158_schema(t.schema_definition, 'amount', 'ringi', NULL),
       settlement_schema = pg_temp.m158_schema(t.settlement_schema, 'amount', 'settle', NULL),
       updated_at = NOW()
 WHERE t.code = 'TMPL_B929ABBD';

UPDATE form_template_versions v
   SET schema_definition = pg_temp.m158_schema(v.schema_definition, 'amount', 'ringi', NULL),
       settlement_schema = pg_temp.m158_schema(v.settlement_schema, 'amount', 'settle', NULL)
  FROM form_templates t
 WHERE v.template_id = t.id AND t.code = 'TMPL_B929ABBD';

/* 精算区分 `new_field` copies 申請区分 `kubun` (copy_from), but on the source form the two
   selects were built separately: same labels, DIFFERENT option values. The copied value is
   then not an option of the 精算 select (blank select, the 区分's 件名 never matches, the 差分
   always says 変更). The new form has no data yet, so fix it at the source: 精算 uses the 申請
   options, and conditions on new_field are remapped by label. Idempotent. */
CREATE OR REPLACE FUNCTION pg_temp.m158_remap(r jsonb, s jsonb) RETURNS jsonb LANGUAGE sql AS $f$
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

/* ── B. the new form ── */
CREATE OR REPLACE FUNCTION pg_temp.m158_ringi_group() RETURNS jsonb LANGUAGE sql AS $f$
  SELECT '{"name":"rec_group","type":"field_group","label":"レクリエーション補助","label_en":"Recreation subsidy","required":false,"fields":[
    {"name":"rec_internal","type":"number","unit":"人","label":"社内参加人数","label_en":"Employees","required":true,"col_span":"third","validation":{"min":0}},
    {"name":"rec_external","type":"number","unit":"人","label":"社外参加人数","label_en":"Outside guests","required":true,"col_span":"third","validation":{"min":0}},
    {"name":"rec_total","type":"number","unit":"人","label":"参加予定人数合計","label_en":"Total participants","computed":true,"formula":"rec_internal + rec_external","col_span":"third"},
    {"name":"rec_external_plan","type":"number","money":true,"label":"社外参加者分の予定額","label_en":"Planned cost for guests","required":true,"col_span":"half","validation":{"min":0}},
    {"name":"rec_cap","type":"number","money":true,"label":"補助上限額（社員人数×2,000円）","label_en":"Subsidy cap (employees × 2,000 yen)","computed":true,"formula":"rec_internal * 2000","col_span":"half"}
  ]}'::jsonb
$f$;

CREATE OR REPLACE FUNCTION pg_temp.m158_settle_group() RETURNS jsonb LANGUAGE sql AS $f$
  SELECT '{"name":"rec_group","type":"field_group","label":"レクリエーション補助","label_en":"Recreation subsidy","required":false,"fields":[
    {"name":"rec_internal","type":"number","unit":"人","label":"社内参加人数","label_en":"Employees","required":true,"copy_from":"rec_internal","col_span":"third","validation":{"min":0}},
    {"name":"rec_external","type":"number","unit":"人","label":"社外参加人数","label_en":"Outside guests","required":true,"copy_from":"rec_external","col_span":"third","validation":{"min":0}},
    {"name":"rec_total","type":"number","unit":"人","label":"参加人数合計","label_en":"Total participants","computed":true,"formula":"rec_internal + rec_external","col_span":"third"},
    {"name":"rec_internal_amount","type":"number","money":true,"label":"社内参加者分合計","label_en":"Employees share of the receipt","required":true,"col_span":"half","helper_text":"領収書総額のうち社員分の金額を入力してください。","validation":{"min":0}},
    {"name":"rec_cap","type":"number","money":true,"label":"補助上限額（社員人数×2,000円）","label_en":"Subsidy cap (employees × 2,000 yen)","computed":true,"formula":"rec_internal * 2000","col_span":"half"},
    {"name":"rec_subsidy","type":"number","money":true,"label":"レクリエーション補助","label_en":"Recreation subsidy","computed":true,"formula":"Math.min(rec_cap, rec_internal_amount)","col_span":"third","helper_text":"社員人数×2,000円まで（社内参加者分が上限）"},
    {"name":"rec_company","type":"number","money":true,"label":"会社精算額（社外参加者分）","label_en":"Company expense (guests share)","computed":true,"formula":"Math.max(0, field_7 - rec_internal_amount)","col_span":"third","helper_text":"領収書総額 − 社内参加者分合計"},
    {"name":"rec_self","type":"number","money":true,"label":"自己負担額","label_en":"Paid by employees","computed":true,"formula":"Math.max(0, rec_internal_amount - rec_cap)","col_span":"third","helper_text":"社内参加者分のうち補助上限を超えた額"},
    {"name":"rec_payout","type":"number","money":true,"label":"精算額合計（補助＋会社精算額）","label_en":"Total paid (subsidy + company expense)","computed":true,"formula":"rec_subsidy + rec_company","amount_field":true,"row_role":"amount","show_in_row":true,"row_compare_with":"field_7"}
  ]}'::jsonb
$f$;

INSERT INTO form_templates (pattern_id, code, title, title_ja, schema_definition, settlement_schema, is_active,
                            icon, gradient, description_ja, description_en, app_number_prefix, app_number_digits,
                            component_type, is_protected, icon_tone)
SELECT s.pattern_id, 'ENT_RECREATION', 'Entertainment / meeting (with recreation subsidy)',
       '接待交際費・会議内容確認書（レクリエーション補助あり）',
       pg_temp.m158_schema(s.schema_definition, 'new', 'ringi', pg_temp.m158_ringi_group()),
       pg_temp.m158_remap(s.schema_definition,
         pg_temp.m158_schema(s.settlement_schema, 'new', 'settle', pg_temp.m158_settle_group())),
       s.is_active, s.icon, s.gradient,
       '接待交際費・会議にレクリエーション補助（社員1人2,000円）を併用する場合に使用', NULL,
       'DER', s.app_number_digits, s.component_type, s.is_protected, s.icon_tone
  FROM form_templates s
 WHERE s.code = 'TMPL_B929ABBD'
   AND NOT EXISTS (SELECT 1 FROM form_templates WHERE code = 'ENT_RECREATION')
   AND NOT EXISTS (SELECT 1 FROM form_templates WHERE app_number_prefix = 'DER');

INSERT INTO form_template_versions (template_id, version_number, schema_definition, settlement_schema, is_active, notes)
SELECT t.id, 1, t.schema_definition, t.settlement_schema, TRUE, '158: copy of TMPL_B929ABBD + レクリエーション補助'
  FROM form_templates t
 WHERE t.code = 'ENT_RECREATION'
   AND NOT EXISTS (SELECT 1 FROM form_template_versions v WHERE v.template_id = t.id);

/* Same people, same route as the source form. */
INSERT INTO template_permissions (template_id, department_id, requirement_level, specific_user_id)
SELECT n.id, p.department_id, p.requirement_level, p.specific_user_id
  FROM template_permissions p
  JOIN form_templates s ON s.id = p.template_id AND s.code = 'TMPL_B929ABBD'
  JOIN form_templates n ON n.code = 'ENT_RECREATION'
 WHERE NOT EXISTS (SELECT 1 FROM template_permissions x WHERE x.template_id = n.id);

INSERT INTO approval_conditions (template_id, pattern_id, user_id, condition_type, condition_value,
                                 stop_at_slot_id, skip_phase, amount_field_name, dept_scope)
SELECT n.id, c.pattern_id, c.user_id, c.condition_type, c.condition_value,
       c.stop_at_slot_id, c.skip_phase, c.amount_field_name, c.dept_scope
  FROM approval_conditions c
  JOIN form_templates s ON s.id = c.template_id AND s.code = 'TMPL_B929ABBD'
  JOIN form_templates n ON n.code = 'ENT_RECREATION'
 WHERE NOT EXISTS (SELECT 1 FROM approval_conditions x WHERE x.template_id = n.id);

INSERT INTO form_template_patterns (template_id, pattern_id, is_default, priority)
SELECT n.id, p.pattern_id, p.is_default, p.priority
  FROM form_template_patterns p
  JOIN form_templates s ON s.id = p.template_id AND s.code = 'TMPL_B929ABBD'
  JOIN form_templates n ON n.code = 'ENT_RECREATION'
 WHERE NOT EXISTS (SELECT 1 FROM form_template_patterns x WHERE x.template_id = n.id);
