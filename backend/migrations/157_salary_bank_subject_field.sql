/* ===========================================================================
   157: 件名の自動作成 + 在宅 小計 on the forms prod ACTUALLY uses

   151 and 155 targeted forms that exist locally but are INACTIVE on prod. The forms
   people use (read from prod 2026-12-03, local synced with scripts/import-prod-forms.ts):

   1. SALARY_BANK 給与振込口座届 — 件名 is `subject2`, shown only when change_type='change',
      a field prod does not have → never shown, never filled → lists say 件名なし.
      Now: condition + 初期値 removed, subject_template 給与振込口座届・{bank_name},
      subject_auto_only (input stays hidden — only the generated 件名), row_role subject.

   2. TMPL_B929ABBD 接待交際費・会議内容確認書 — one 件名 per 申請区分, pre-filled
      「接待交際費」/「会議内容確認書」 (so never empty, never generated). Now: 初期値 removed,
      templates per 区分, row_role subject. Inputs stay visible + optional.
        申請 subject_a_1 (接待・懇親)  接待交際 {customer_1}（{date}）
             subject_b_1 (会議・商談)  会議・商談 {customer_1}（{date}）
        精算 subject_a_2 / subject_b_2 the same with customer_2 / date2
      The server builds the 件名 only for the 区分 actually chosen (condition check).

   3. REMOTE_WORK_COPY 在宅勤務申請【詳細版】 — its 業務内容 table (group `new_field`:
      日付 `new_field` / 業務タスク `field_2` / 作業見込時間 `field_3`) gets 日付ごとの小計
      (subtotal_by) and a computed 合計 `total_hours` (sum_target) after the table.

   Retrofit rule (058): canonical row AND every version. Guarded on jsonb_typeof =
   'array'; each SET wrapped in COALESCE(..., original). Idempotent (only adds what is
   missing; total_hours is inserted once). Paste-safe: block comments only, no
   backslash meta-commands, no COMMIT.
   =========================================================================== */

CREATE OR REPLACE FUNCTION pg_temp.m157_field(code text, f jsonb) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT CASE
    WHEN code = 'SALARY_BANK' AND f->>'type' = 'text' AND f->>'name' = 'subject2'
      THEN (f - 'conditional_on' - 'default_value')
        || jsonb_build_object('subject_template', COALESCE(NULLIF(f->>'subject_template', ''), '給与振込口座届・{bank_name}'),
                              'subject_auto_only', true, 'required', false,
                              'row_role', COALESCE(NULLIF(f->>'row_role', ''), 'subject'))
    WHEN code = 'TMPL_B929ABBD' AND f->>'type' = 'text'
         AND f->>'name' IN ('subject_a_1', 'subject_b_1', 'subject_a_2', 'subject_b_2')
      THEN (f - 'default_value')
        || jsonb_build_object('subject_template', COALESCE(NULLIF(f->>'subject_template', ''),
             CASE f->>'name'
               WHEN 'subject_a_1' THEN '接待交際 {customer_1}（{date}）'
               WHEN 'subject_b_1' THEN '会議・商談 {customer_1}（{date}）'
               WHEN 'subject_a_2' THEN '接待交際 {customer_2}（{date2}）'
               ELSE                    '会議・商談 {customer_2}（{date2}）' END),
           'required', false,
           'row_role', COALESCE(NULLIF(f->>'row_role', ''), 'subject'))
    WHEN code = 'REMOTE_WORK_COPY' AND f->>'type' = 'repeat_group' AND f->>'name' = 'new_field'
         AND jsonb_typeof(f->'fields') = 'array'
      THEN jsonb_set(f || jsonb_build_object('subtotal_by', COALESCE(NULLIF(f->>'subtotal_by', ''), 'new_field')),
             '{fields}', COALESCE((
               SELECT jsonb_agg(CASE WHEN c->>'name' = 'field_3' AND c->>'type' = 'number'
                                     THEN c || jsonb_build_object('sum_target', 'total_hours') ELSE c END ORDER BY j)
                 FROM jsonb_array_elements(f->'fields') WITH ORDINALITY AS g(c, j)), f->'fields'))
    ELSE f
  END
$f$;

CREATE OR REPLACE FUNCTION pg_temp.m157_schema(code text, s jsonb) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT CASE WHEN s IS NULL OR jsonb_typeof(s->'fields') <> 'array' THEN s ELSE COALESCE(jsonb_set(s, '{fields}', (
    SELECT jsonb_agg(x ORDER BY i, k) FROM (
      SELECT i, 0 AS k, pg_temp.m157_field(code, f) AS x
        FROM jsonb_array_elements(s->'fields') WITH ORDINALITY AS e(f, i)
      UNION ALL
      /* 在宅【詳細版】: the 合計 right after the 業務内容 table, once */
      SELECT i, 1, '{"name":"total_hours","type":"number","label":"作業見込時間 合計","label_en":"Total planned hours","unit":"時間","decimal":true,"computed":true,"col_span":"third","helper_text":"業務内容の作業見込時間の合計です（自動計算）。日付ごとの小計は表の下に表示されます。"}'::jsonb
        FROM jsonb_array_elements(s->'fields') WITH ORDINALITY AS e(f, i)
       WHERE code = 'REMOTE_WORK_COPY' AND f->>'name' = 'new_field' AND f->>'type' = 'repeat_group'
         AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(s->'fields') t WHERE t->>'name' = 'total_hours')
    ) z)), s) END
$f$;

UPDATE form_templates t
   SET schema_definition = pg_temp.m157_schema(t.code, t.schema_definition),
       settlement_schema = pg_temp.m157_schema(t.code, t.settlement_schema),
       updated_at = NOW()
 WHERE t.code IN ('SALARY_BANK', 'TMPL_B929ABBD', 'REMOTE_WORK_COPY');

UPDATE form_template_versions v
   SET schema_definition = pg_temp.m157_schema(t.code, v.schema_definition),
       settlement_schema = pg_temp.m157_schema(t.code, v.settlement_schema)
  FROM form_templates t
 WHERE v.template_id = t.id
   AND t.code IN ('SALARY_BANK', 'TMPL_B929ABBD', 'REMOTE_WORK_COPY');
