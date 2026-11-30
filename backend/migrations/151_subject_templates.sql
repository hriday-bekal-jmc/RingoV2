/* ===========================================================================
   151: 件名の自動作成 — forms whose paper format has no 件名

   Request: 「RINGO_給与振込口座 フォーマット上は件名なし。接待交際・会議内容も同様。
   あらかじめ件名を入力しているものがそのようになる」. The 件名 input stays where it was,
   but becomes optional: when the applicant leaves it empty, the server builds a 件名 from
   the entered data (subject_template on the `subject` field, services/subjectTemplate.ts)
   and stores it in form_data._subject_auto — the field itself is never written. Read
   views (detail, lists, search, PDF) show it in place of the empty 件名.
   Admins can change or clear each template in the form builder (件名の自動作成).

   7 forms (option b — the 3 named + every form that pre-filled its 件名):
     給与振込口座変更届  給与振込口座届（{change_type}）・{bank_name}
     接待交際費          接待交際 {client_name}（{planned_date}）       精算: 接待交際 {client_name}
     会議内容確認書      会議 {location}（{planned_date}）              精算: 会議 {location}（{actual_date}）
     カラー印刷          カラー印刷 {purpose}（{page_count}頁×{copies}部）
     有休・代休・特別休暇 {leave_type} {start_date}〜{end_date}
     PC持ち出し          PC持出 {checkout_start_date}〜{checkout_return_date}（{checkout_purpose}）
     備品／消耗品購入申請 備品／消耗品購入（{total_amount}円）

   Retrofit rule (058): canonical row AND every version, so a returned or draft
   application on an older version also gets the auto 件名 when it is resubmitted.
   Already-submitted applications keep the 件名 they stored. Only a TEXT field named
   `subject` is touched, at top level or inside a 項目グループ. Each SET is wrapped in
   COALESCE(..., original) and guarded on jsonb_typeof = 'array'.
   Idempotent (re-running sets the same value).
   Paste-safe: block comments only, no backslash meta-commands, no COMMIT.
   =========================================================================== */

CREATE OR REPLACE FUNCTION pg_temp.subject_tpl_fields(fs jsonb, tpl text) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT COALESCE(jsonb_agg(
    CASE
      WHEN f->>'name' = 'subject' AND f->>'type' = 'text'
        THEN f || jsonb_build_object('subject_template', tpl)
      WHEN f->>'type' = 'field_group' AND jsonb_typeof(f->'fields') = 'array'
        THEN jsonb_set(f, '{fields}', COALESCE((
          SELECT jsonb_agg(CASE WHEN c->>'name' = 'subject' AND c->>'type' = 'text'
                                THEN c || jsonb_build_object('subject_template', tpl) ELSE c END ORDER BY j)
            FROM jsonb_array_elements(f->'fields') WITH ORDINALITY AS g(c, j)), f->'fields'))
      ELSE f
    END ORDER BY i), fs)
  FROM jsonb_array_elements(fs) WITH ORDINALITY AS e(f, i)
$f$;

CREATE OR REPLACE FUNCTION pg_temp.subject_tpl(s jsonb, tpl text) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT CASE WHEN tpl IS NOT NULL AND jsonb_typeof(s->'fields') = 'array'
              THEN COALESCE(jsonb_set(s, '{fields}', pg_temp.subject_tpl_fields(s->'fields', tpl)), s)
              ELSE s END
$f$;

CREATE TEMP TABLE subject_tpls (code text PRIMARY KEY, ringi text, settle text);
INSERT INTO subject_tpls VALUES
  ('SALARY_BANK',       '給与振込口座届（{change_type}）・{bank_name}',                                NULL),
  ('ENTERTAINMENT',     '接待交際 {client_name}（{planned_date}）',                                     '接待交際 {client_name}'),
  ('MEETING_RECORD',    '会議 {location}（{planned_date}）',                                            '会議 {location}（{actual_date}）'),
  ('COLOR_PRINT',       'カラー印刷 {purpose}（{page_count}頁×{copies}部）',                            NULL),
  ('LEAVE_REQUEST',     '{leave_type} {start_date}〜{end_date}',                                        NULL),
  ('PC_CHECKOUT',       'PC持出 {checkout_start_date}〜{checkout_return_date}（{checkout_purpose}）',   NULL),
  ('SUPPLIES_PURCHASE', '備品／消耗品購入（{total_amount}円）',                                         NULL);

UPDATE form_templates t
   SET schema_definition = pg_temp.subject_tpl(t.schema_definition, m.ringi),
       settlement_schema = CASE WHEN t.settlement_schema IS NULL THEN NULL
                                ELSE pg_temp.subject_tpl(t.settlement_schema, m.settle) END,
       updated_at = NOW()
  FROM subject_tpls m
 WHERE t.code = m.code;

UPDATE form_template_versions v
   SET schema_definition = pg_temp.subject_tpl(v.schema_definition, m.ringi),
       settlement_schema = CASE WHEN v.settlement_schema IS NULL THEN NULL
                                ELSE pg_temp.subject_tpl(v.settlement_schema, m.settle) END
  FROM form_templates t
  JOIN subject_tpls m ON m.code = t.code
 WHERE v.template_id = t.id;

DROP TABLE subject_tpls;
