/* ===========================================================================
   158: 接待交際費・会議内容確認書 (TMPL_B929ABBD) gets an amount

   The form (built on prod by admins) has no amount: its 予定金額 / 金額 (`field_7`) sits
   inside the 詳細 field_group and nothing is marked amount_field. Now field_7 gets
   money + amount_field + row_role amount (精算 compares with the 稟議 field_7).
   Retrofit rule (058): canonical row AND every version.
   (pickAmount also learned to look inside field_groups in the same release.)

   This migration used to also create a separate ENT_RECREATION form; that was merged into
   TMPL_B929ABBD as a あり/なし section by 161 (which also removes ENT_RECREATION if an
   earlier copy of 158 created it).

   Idempotent (re-sets the same keys). Paste-safe: block comments only, no backslash
   meta-commands, no COMMIT.
   =========================================================================== */

CREATE OR REPLACE FUNCTION pg_temp.m158_leaf(f jsonb, phase text) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT CASE
    WHEN f->>'name' = 'field_7' AND f->>'type' = 'number'
      THEN f || '{"money":true,"amount_field":true,"row_role":"amount","show_in_row":true}'::jsonb
             || CASE WHEN phase = 'settle' THEN '{"row_compare_with":"field_7"}'::jsonb ELSE '{}'::jsonb END
    ELSE f
  END
$f$;

CREATE OR REPLACE FUNCTION pg_temp.m158_schema(s jsonb, phase text) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT CASE WHEN s IS NULL OR jsonb_typeof(s->'fields') <> 'array' THEN s ELSE COALESCE(jsonb_set(s, '{fields}', (
    SELECT jsonb_agg(CASE
      WHEN f->>'type' = 'field_group' AND jsonb_typeof(f->'fields') = 'array'
        THEN jsonb_set(f, '{fields}', COALESCE((
               SELECT jsonb_agg(pg_temp.m158_leaf(c, phase) ORDER BY j)
                 FROM jsonb_array_elements(f->'fields') WITH ORDINALITY AS g(c, j)), f->'fields'))
      ELSE pg_temp.m158_leaf(f, phase) END ORDER BY i)
      FROM jsonb_array_elements(s->'fields') WITH ORDINALITY AS e(f, i))), s) END
$f$;

UPDATE form_templates t
   SET schema_definition = pg_temp.m158_schema(t.schema_definition, 'ringi'),
       settlement_schema = pg_temp.m158_schema(t.settlement_schema, 'settle'),
       updated_at = NOW()
 WHERE t.code = 'TMPL_B929ABBD';

UPDATE form_template_versions v
   SET schema_definition = pg_temp.m158_schema(v.schema_definition, 'ringi'),
       settlement_schema = pg_temp.m158_schema(v.settlement_schema, 'settle')
  FROM form_templates t
 WHERE v.template_id = t.id AND t.code = 'TMPL_B929ABBD';
