/* ===========================================================================
   153: 住宅手当 — per-勤務地 settings + automatic エリア / amount on 入社時申請

   Request (RINGO_入社手続きに係る申請): 住宅手当ありの場合、エリア（近距離・遠距離）と
   支給額を表示する — decided the way 通勤手当 is: by the 勤務地's rules and the distance
   from the home to the office. Distance basis = 直線距離 (user decision 2026-11-30): the
   same home must not change エリア with the 通勤方法 chosen.

   1. housing_allowance_rules — one row per rule VERSION × 勤務地 (the dated versions of
      migration 141, so a later change never reprices a submitted application):
        boundary_km  近距離・遠距離の境界 (≤ boundary = 近距離)
        near_yen     近距離の支給額
        far_yen      遠距離の支給額
      All nullable and NOT seeded: the admin fills them in (管理者パネル → 通勤). Until
      then the form shows no エリア and 0円.

   2. ONBOARDING housing_group, shown when 住宅手当 = 有:
        距離を取得 (直線距離 from 現住所) → 現住所から会社までの直線距離
        → エリア (now computed by the server, read-only; no longer required)
        → 住宅手当額 (formula _housing_allowance, server-calculated)
      plus the hidden context field _housing_allowance. 契約書 unchanged (required).

   Retrofit rule (058): canonical row AND every version. Fields are dropped and
   re-added, so re-running is idempotent. Guarded on jsonb_typeof = 'array', each SET
   wrapped in COALESCE(..., original).
   Paste-safe: block comments only, no backslash anywhere, no COMMIT.
   =========================================================================== */

CREATE TABLE IF NOT EXISTS housing_allowance_rules (
  version_id  UUID          NOT NULL REFERENCES commute_rule_versions(id) ON DELETE CASCADE,
  location_id UUID          NOT NULL REFERENCES work_locations(id)        ON DELETE CASCADE,
  boundary_km NUMERIC(6,2)  CHECK (boundary_km IS NULL OR boundary_km >= 0),
  near_yen    INT           CHECK (near_yen    IS NULL OR near_yen    >= 0),
  far_yen     INT           CHECK (far_yen     IS NULL OR far_yen     >= 0),
  PRIMARY KEY (version_id, location_id)
);

CREATE OR REPLACE FUNCTION pg_temp.ob_housing(fs jsonb) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT COALESCE(jsonb_agg(x ORDER BY i, k), fs) FROM (
    SELECT i, 0 AS k,
      CASE WHEN c->>'name' = 'housing_area'
           THEN (c - 'required') || '{"required":false,"computed":true,"helper_text":"現住所から会社までの直線距離で自動判定されます"}'::jsonb
           ELSE c END AS x
      FROM jsonb_array_elements(fs) WITH ORDINALITY AS a(c, i)
     WHERE c->>'name' NOT IN ('housing_distance_lookup', 'housing_distance', 'housing_allowance_amount')
    UNION ALL
    /* before エリア: the lookup and the distance it fills */
    SELECT i, -2, '{"name":"housing_distance_lookup","type":"distance_lookup","label":"距離を取得","label_en":"Fetch Distance","required":false,"col_span":"third","distance_basis":"STRAIGHT","helper_text":"現住所から勤務地までの直線距離を取得します","source_address_field":"current_address","target_distance_field":"housing_distance","conditional_on":{"field":"housing_allowance","equals":"yes"}}'::jsonb
      FROM jsonb_array_elements(fs) WITH ORDINALITY AS a(c, i) WHERE c->>'name' = 'housing_area'
    UNION ALL
    SELECT i, -1, '{"name":"housing_distance","type":"number","unit":"km","decimal":true,"label":"現住所から会社までの直線距離","label_en":"Straight-line distance to office","required":false,"col_span":"third","validation":{"min":0},"conditional_on":{"field":"housing_allowance","equals":"yes"}}'::jsonb
      FROM jsonb_array_elements(fs) WITH ORDINALITY AS a(c, i) WHERE c->>'name' = 'housing_area'
    UNION ALL
    /* after エリア: the amount */
    SELECT i, 1, '{"name":"housing_allowance_amount","type":"number","money":true,"formula":"_housing_allowance","computed":true,"label":"住宅手当額","label_en":"Housing allowance","col_span":"third","helper_text":"勤務地とエリアから自動計算されます（未設定の場合は0円）","conditional_on":{"field":"housing_allowance","equals":"yes"}}'::jsonb
      FROM jsonb_array_elements(fs) WITH ORDINALITY AS a(c, i) WHERE c->>'name' = 'housing_area'
  ) e
$f$;

CREATE OR REPLACE FUNCTION pg_temp.ob_housing_patch(s jsonb) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT CASE WHEN jsonb_typeof(s->'fields') <> 'array' THEN s ELSE COALESCE(jsonb_set(s, '{fields}', (
    SELECT jsonb_agg(x ORDER BY i) FROM (
      SELECT i, CASE WHEN g->>'name' = 'housing_group' AND jsonb_typeof(g->'fields') = 'array'
                     THEN jsonb_set(g, '{fields}', pg_temp.ob_housing(g->'fields')) ELSE g END AS x
        FROM jsonb_array_elements(s->'fields') WITH ORDINALITY AS a(g, i)
       WHERE g->>'name' <> '_housing_allowance'
      UNION ALL
      /* the context field the client fills from /commute/context (hidden, like _new_allowance) */
      SELECT 100000, '{"name":"_housing_allowance","type":"number","label":"住宅手当（基準額）","money":true,"hidden":true,"computed":true}'::jsonb
    ) e)), s) END
$f$;

UPDATE form_templates
   SET schema_definition = pg_temp.ob_housing_patch(schema_definition), updated_at = NOW()
 WHERE code = 'ONBOARDING';

UPDATE form_template_versions v
   SET schema_definition = pg_temp.ob_housing_patch(v.schema_definition)
  FROM form_templates t
 WHERE v.template_id = t.id AND t.code = 'ONBOARDING';
