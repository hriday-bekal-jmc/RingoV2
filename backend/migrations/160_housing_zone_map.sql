/* ===========================================================================
   160 — 住宅手当 エリア地図: 近距離/遠距離 by the office's zone map, not a km circle

   The 近距離 area of each city (高知/大阪/東京) is a road/place cut-out drawn by 総務 in
   Google My Maps. The admin pastes the My Maps link (or uploads its KML) per 勤務地 in
   管理者パネル → 通勤 → 住宅手当; the server keeps a snapshot of the polygons and decides
   エリア itself from where 現住所 is (services/housingZone.ts):
     inside any polygon = 近距離, outside = 遠距離, no map yet = 未設定 (0円).

   1. housing_allowance_rules: + zone (polygons, jsonb), zone_source (link or file name),
      zone_fetched_at; − boundary_km (the km rule this replaces; nothing reads it).
      Per rule version like the amounts, so a new map never reprices submitted records.
   2. 入社時申請 (ONBOARDING) housing_area helper_text: says how エリア is now decided.
      Canonical row AND every version (058 rule), recursing into field_groups (the field
      lives inside housing_group), guarded on jsonb_typeof = 'array', COALESCE'd.

   Idempotent. Paste-safe: block comments only, no backslash commands, no COMMIT.
   =========================================================================== */

ALTER TABLE housing_allowance_rules ADD COLUMN IF NOT EXISTS zone            JSONB;
ALTER TABLE housing_allowance_rules ADD COLUMN IF NOT EXISTS zone_source     TEXT;
ALTER TABLE housing_allowance_rules ADD COLUMN IF NOT EXISTS zone_fetched_at TIMESTAMPTZ;
ALTER TABLE housing_allowance_rules DROP COLUMN IF EXISTS boundary_km;

CREATE OR REPLACE FUNCTION pg_temp.m160_fields(fs jsonb) RETURNS jsonb LANGUAGE plpgsql AS $f$
BEGIN
  RETURN (SELECT COALESCE(jsonb_agg(
    CASE
      WHEN c->>'name' = 'housing_area'
        THEN c || '{"helper_text":"現住所が勤務地のエリア地図の内側なら近距離、外側なら遠距離として自動判定されます（「距離を取得」で更新）"}'::jsonb
      WHEN c->>'type' = 'field_group' AND jsonb_typeof(c->'fields') = 'array'
        THEN jsonb_set(c, '{fields}', pg_temp.m160_fields(c->'fields'))
      ELSE c
    END ORDER BY i), fs)
  FROM jsonb_array_elements(fs) WITH ORDINALITY AS a(c, i));
END
$f$;

UPDATE form_templates
   SET schema_definition = COALESCE(jsonb_set(schema_definition, '{fields}', pg_temp.m160_fields(schema_definition->'fields')), schema_definition)
 WHERE code = 'ONBOARDING' AND jsonb_typeof(schema_definition->'fields') = 'array';

UPDATE form_template_versions v
   SET schema_definition = COALESCE(jsonb_set(v.schema_definition, '{fields}', pg_temp.m160_fields(v.schema_definition->'fields')), v.schema_definition)
  FROM form_templates t
 WHERE t.id = v.template_id AND t.code = 'ONBOARDING' AND jsonb_typeof(v.schema_definition->'fields') = 'array';
