/* ===========================================================================
   139: 通勤変更届 — 車: 有料道路 利用する／しない + 経路地図リンク

   From the spec sheet: 「車を選択した場合、有料道路を利用するかしないかを選択できる。
   そのうえで、地図にアクセスできるリンクを表示する」.

   Per side (変更前 old_ / 変更後 new_), inside the groups migration 136 built:
     · {side}_toll       select 有料道路: USE 利用する / AVOID 利用しない, required,
                         shown only when {side}_mode = DRIVE. Inserted after the home
                         address. 利用しない makes 距離を取得 ask Google for a toll-free
                         route (mapsService avoidTolls).
     · {side}_distance_lookup gains source_toll_field, so the lookup sends the choice.
     · {side}_route_map  type map_link 「経路地図」, shown for 車/自転車/徒歩. The value is
                         built on the SERVER (computeContext.routeMaps) — never typed by
                         the applicant — and renders as a link on the detail page.

   Versions: same rule as 136 — canonical + every version no application is locked to
   are patched in place; if the active version IS referenced, a new active version is
   issued and the old one kept for the applications filed under it.

   Idempotent (skips a schema that already has old_toll). Paste-safe: block comments
   only, no backslash meta-commands.
   =========================================================================== */

BEGIN;

CREATE OR REPLACE FUNCTION _m139_fields(arr JSONB) RETURNS JSONB AS $fn$
DECLARE
  out  JSONB := '[]'::jsonb;
  f    JSONB;
  nm   TEXT;
  side TEXT;
BEGIN
  IF jsonb_typeof(arr) IS DISTINCT FROM 'array' THEN RETURN arr; END IF;
  FOR f IN SELECT e FROM jsonb_array_elements(arr) WITH ORDINALITY AS t(e, i) ORDER BY i LOOP
    nm   := f->>'name';
    side := CASE left(nm, 4) WHEN 'old_' THEN 'old' WHEN 'new_' THEN 'new' END;

    IF f->>'type' = 'field_group' THEN
      out := out || jsonb_build_array(f || jsonb_build_object('fields', _m139_fields(f->'fields')));

    ELSIF side IS NOT NULL AND nm = side || '_distance_lookup' THEN
      out := out || jsonb_build_array(f || jsonb_build_object('source_toll_field', side || '_toll'));

    ELSIF side IS NOT NULL AND nm = side || '_home_address' THEN
      out := out || jsonb_build_array(f, jsonb_build_object(
        'name', side || '_toll', 'type', 'select', 'required', true,
        'label', '有料道路', 'label_en', 'Toll roads', 'col_span', 'third',
        'options', '[
           {"value": "USE",   "label_ja": "利用する",   "label_en": "Use"},
           {"value": "AVOID", "label_ja": "利用しない", "label_en": "Avoid"}
        ]'::jsonb,
        'helper_text', '「利用しない」を選ぶと、有料道路を通らない経路で距離を取得します',
        'conditional_on', jsonb_build_object('field', side || '_mode', 'equals', 'DRIVE')));

    ELSIF side IS NOT NULL AND nm = side || '_allowance' THEN
      out := out || jsonb_build_array(f, jsonb_build_object(
        'name', side || '_route_map', 'type', 'map_link', 'required', false,
        'label', '経路地図', 'label_en', 'Route map', 'col_span', 'full',
        'conditional_on', jsonb_build_object('field', side || '_mode',
                                             'equals', '["DRIVE","BICYCLE","WALK"]'::jsonb)));

    ELSE
      out := out || jsonb_build_array(f);
    END IF;
  END LOOP;
  RETURN out;
END;
$fn$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION _m139(schema JSONB) RETURNS JSONB AS $fn$
BEGIN
  IF jsonb_typeof(schema -> 'fields') IS DISTINCT FROM 'array' THEN RETURN schema; END IF;
  IF schema::text NOT LIKE '%"old_mode"%' THEN RETURN schema; END IF;   /* pre-136 version */
  IF schema::text LIKE '%"old_toll"%' THEN RETURN schema; END IF;       /* already applied */
  RETURN jsonb_set(schema, '{fields}', _m139_fields(schema -> 'fields'));
END;
$fn$ LANGUAGE plpgsql;


UPDATE form_templates
   SET schema_definition = _m139(schema_definition), updated_at = NOW()
 WHERE code = 'COMMUTE_CHANGE';

/* Versions nothing is locked to can simply be brought up to date. */
UPDATE form_template_versions ftv
   SET schema_definition = _m139(ftv.schema_definition)
  FROM form_templates ft
 WHERE ft.code = 'COMMUTE_CHANGE' AND ftv.template_id = ft.id
   AND NOT EXISTS (SELECT 1 FROM applications a WHERE a.template_version_id = ftv.id);

/* If the active version IS referenced, issue a new one and keep the old. */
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
          '車: 有料道路の利用有無 + 経路地図リンク / 139');

  RAISE NOTICE '139: v% を発行しました（旧版は申請が参照しているため保持）。', next_no;
END $$;

DROP FUNCTION _m139(JSONB);
DROP FUNCTION _m139_fields(JSONB);

COMMIT;
