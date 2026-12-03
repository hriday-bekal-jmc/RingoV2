/* ===========================================================================
   154: 入社時申請 通勤手当 — one route per row

   The 3-column grid flowed 通勤方法 + 経路① 交通機関 + 経路① 区間 on one row and pushed
   経路① 3ヶ月定期代 to the next, so every route was split across two rows. Each
   経路N 交通機関 now starts a new row (row_start, frontend fieldLayout.ts):
     通勤方法
     経路① 交通機関 | 経路① 区間 | 経路① 3ヶ月定期代
     経路② ... / 経路③ ...
   Layout only, no data change. Canonical row AND every version (058). Idempotent.
   Paste-safe: block comments only, no backslash, no COMMIT.
   =========================================================================== */

CREATE OR REPLACE FUNCTION pg_temp.ob_rows(s jsonb) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT CASE WHEN jsonb_typeof(s->'fields') <> 'array' THEN s ELSE COALESCE(jsonb_set(s, '{fields}', (
    SELECT jsonb_agg(
      CASE WHEN g->>'name' = 'commute_group' AND jsonb_typeof(g->'fields') = 'array'
           THEN COALESCE(jsonb_set(g, '{fields}', (
             SELECT jsonb_agg(CASE WHEN c->>'name' IN ('route1_transport', 'route2_transport', 'route3_transport')
                                   THEN c || '{"row_start":true}'::jsonb ELSE c END ORDER BY j)
               FROM jsonb_array_elements(g->'fields') WITH ORDINALITY AS b(c, j))), g)
           ELSE g END ORDER BY i)
      FROM jsonb_array_elements(s->'fields') WITH ORDINALITY AS a(g, i))), s) END
$f$;

UPDATE form_templates
   SET schema_definition = pg_temp.ob_rows(schema_definition), updated_at = NOW()
 WHERE code = 'ONBOARDING';

UPDATE form_template_versions v
   SET schema_definition = pg_temp.ob_rows(v.schema_definition)
  FROM form_templates t
 WHERE v.template_id = t.id AND t.code = 'ONBOARDING';
