/* ===========================================================================
   155: 在宅勤務申請 — 業務内容 as a table: 日付 / タスク / 想定業務時間, 日付ごとの小計

   Request (RINGO_在宅勤務申請): 業務内容を日付・タスク・想定業務時間ごとに入力し、
   スケジュールと業務量を把握できるようにする。一日の時間の合計を算出したい。

   The free-text 業務内容 (work_content) is REPLACED by a repeat_group work_schedule:
     日付 (between 開始日 and 終了日, the existing date_after_or_equal / date_before_or_equal
     checks) | タスク | 想定業務時間 (時間, 0-24, decimal)
   shown as a table, with subtotal_by = work_date (日付ごとの小計, frontend
   utils/repeatSubtotals.ts) and the grand total in total_hours (sum_target, recomputed
   server-side like every computed sum).

   DELIBERATELY A NEW VERSION, not a retrofit of every version (the 058 rule is for
   behaviour fixes that must reach submitted applications). Submitted 在宅勤務申請 hold their
   業務内容 as free text that cannot be turned into rows, so they stay on the version they
   were locked to and keep showing it. New applications get the new active version, the same
   as publishing from the form builder (deactivate all, insert max+1, sync form_templates).

   Idempotent: does nothing once the active schema already has work_schedule.
   Paste-safe: block comments only, no backslash, no COMMIT.
   =========================================================================== */

CREATE OR REPLACE FUNCTION pg_temp.rw_schedule(s jsonb) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT CASE WHEN jsonb_typeof(s->'fields') <> 'array' THEN s ELSE COALESCE(jsonb_set(s, '{fields}', (
    SELECT jsonb_agg(x ORDER BY i, k) FROM (
      SELECT i, 0 AS k, c AS x
        FROM jsonb_array_elements(s->'fields') WITH ORDINALITY AS a(c, i)
       WHERE c->>'name' NOT IN ('work_content', 'work_schedule', 'total_hours')
      UNION ALL
      SELECT i, 1, '{"name":"work_schedule","type":"repeat_group","label":"業務内容","label_en":"Work plan","required":true,"min_rows":1,"col_span":"full","display_mode":"table","subtotal_by":"work_date","add_label":"業務を追加","add_label_en":"Add task","helper_text":"日付・タスク・想定業務時間を1行ずつ入力してください。同じ日に複数のタスクがある場合は「複製」で行を追加できます。","fields":[{"name":"work_date","type":"date","label":"日付","label_en":"Date","required":true,"col_span":"quarter","validation":{"date_after_or_equal":"start_date","date_before_or_equal":"end_date"}},{"name":"task","type":"text","label":"タスク","label_en":"Task","required":true,"col_span":"half","placeholder":"例）提案資料の作成"},{"name":"hours","type":"number","label":"想定業務時間","label_en":"Planned hours","required":true,"unit":"時間","decimal":true,"col_span":"quarter","validation":{"min":0,"max":24},"sum_target":"total_hours"}]}'::jsonb
        FROM jsonb_array_elements(s->'fields') WITH ORDINALITY AS a(c, i) WHERE c->>'name' = 'work_content'
      UNION ALL
      SELECT i, 2, '{"name":"total_hours","type":"number","label":"想定業務時間 合計","label_en":"Total planned hours","unit":"時間","decimal":true,"computed":true,"col_span":"third","helper_text":"業務内容の想定業務時間の合計です（自動計算）。日付ごとの小計は表の下に表示されます。"}'::jsonb
        FROM jsonb_array_elements(s->'fields') WITH ORDINALITY AS a(c, i) WHERE c->>'name' = 'work_content'
    ) e)), s) END
$f$;

/* The schema the new version is built from: the active version, else the canonical row. */
/* Plain temp table, dropped at the end: ON COMMIT DROP would vanish at once in a pasted,
   autocommit session. */
DROP TABLE IF EXISTS pg_temp.rw_new;
CREATE TEMP TABLE rw_new AS
SELECT t.id AS template_id,
       pg_temp.rw_schedule(COALESCE(av.schema_definition, t.schema_definition)) AS schema_definition,
       COALESCE(av.settlement_schema, t.settlement_schema) AS settlement_schema,
       (SELECT COALESCE(MAX(version_number), 0) + 1 FROM form_template_versions WHERE template_id = t.id) AS next_v
  FROM form_templates t
  LEFT JOIN LATERAL (SELECT schema_definition, settlement_schema FROM form_template_versions
                      WHERE template_id = t.id AND is_active = TRUE LIMIT 1) av ON TRUE
 WHERE t.code = 'REMOTE_WORK'
   AND NOT (COALESCE(av.schema_definition, t.schema_definition) -> 'fields') @> '[{"name":"work_schedule"}]'::jsonb
   AND (COALESCE(av.schema_definition, t.schema_definition) -> 'fields') @> '[{"name":"work_content"}]'::jsonb;

UPDATE form_template_versions v SET is_active = FALSE
  FROM rw_new n WHERE v.template_id = n.template_id;

INSERT INTO form_template_versions (template_id, version_number, schema_definition, settlement_schema, is_active, notes)
SELECT template_id, next_v, schema_definition, settlement_schema, TRUE,
       'migration 155: 業務内容 → 日付・タスク・想定業務時間の表（日付ごとの小計）'
  FROM rw_new;

UPDATE form_templates t
   SET schema_definition = n.schema_definition, updated_at = NOW()
  FROM rw_new n WHERE t.id = n.template_id;

DROP TABLE rw_new;
