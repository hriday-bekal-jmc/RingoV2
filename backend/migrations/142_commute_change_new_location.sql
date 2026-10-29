/* ===========================================================================
   142: 通勤変更届 — 変更後の勤務地（拠点変更）— テストが必要なケース ② Case 2

   「申請日 11/1・変更日 11/9。例) 高知拠点(車) → 大阪転勤(電車)。申請済データが
    書き変らないか」

   Adds `new_work_location` — a select of 勤務地 (options_source: work_locations), first
   in the 変更後 group, optional. When chosen, the 変更後 side is calculated with THAT
   location (computeContext): its 距離別通勤手当, its office for 距離を取得 and the 経路地図,
   and the 支給上限額 is the 変更後 location's — rules as of 変更日 (migration 141).
   Left empty = the applicant's current 勤務地, i.e. exactly the behaviour before 142, so
   the applicant can file on 11/1 before an admin has moved them.

   new_distance_lookup gains source_location_field so 距離を取得 measures to the new
   office.

   Versions: same rule as 136/139 — canonical + unreferenced versions patched in place;
   a referenced active version is forked. Idempotent (skips a schema that already has
   new_work_location). Paste-safe: block comments only, no backslash meta-commands.
   =========================================================================== */

BEGIN;

CREATE OR REPLACE FUNCTION _m142_fields(arr JSONB) RETURNS JSONB AS $fn$
DECLARE
  out JSONB := '[]'::jsonb;
  f   JSONB;
BEGIN
  IF jsonb_typeof(arr) IS DISTINCT FROM 'array' THEN RETURN arr; END IF;
  FOR f IN SELECT e FROM jsonb_array_elements(arr) WITH ORDINALITY AS t(e, i) ORDER BY i LOOP
    IF f->>'type' = 'field_group' THEN
      out := out || jsonb_build_array(f || jsonb_build_object('fields', _m142_fields(f->'fields')));
    ELSIF f->>'name' = 'new_mode' THEN
      out := out || jsonb_build_array(jsonb_build_object(
        'name', 'new_work_location', 'type', 'select', 'required', false,
        'options_source', 'work_locations', 'options', '[]'::jsonb,
        'label', '変更後の勤務地', 'label_en', 'Work location after the change', 'col_span', 'third',
        'placeholder', '変わらない（現在の勤務地）',
        'helper_text', '拠点（勤務地）が変わる場合のみ選択してください。変更後の通勤手当・支給上限額・距離はこの勤務地で計算されます。'), f);
    ELSIF f->>'name' = 'new_distance_lookup' THEN
      out := out || jsonb_build_array(f || jsonb_build_object('source_location_field', 'new_work_location'));
    ELSE
      out := out || jsonb_build_array(f);
    END IF;
  END LOOP;
  RETURN out;
END;
$fn$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION _m142(schema JSONB) RETURNS JSONB AS $fn$
BEGIN
  IF jsonb_typeof(schema -> 'fields') IS DISTINCT FROM 'array' THEN RETURN schema; END IF;
  IF schema::text NOT LIKE '%"new_mode"%' THEN RETURN schema; END IF;            /* pre-136 */
  IF schema::text LIKE '%"new_work_location"%' THEN RETURN schema; END IF;       /* applied */
  RETURN jsonb_set(schema, '{fields}', _m142_fields(schema -> 'fields'));
END;
$fn$ LANGUAGE plpgsql;

UPDATE form_templates
   SET schema_definition = _m142(schema_definition), updated_at = NOW()
 WHERE code = 'COMMUTE_CHANGE';

UPDATE form_template_versions ftv
   SET schema_definition = _m142(ftv.schema_definition)
  FROM form_templates ft
 WHERE ft.code = 'COMMUTE_CHANGE' AND ftv.template_id = ft.id
   AND NOT EXISTS (SELECT 1 FROM applications a WHERE a.template_version_id = ftv.id);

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
  VALUES (tpl, next_no, canon, canon_settle, TRUE, '変更後の勤務地（拠点変更） / 142');

  RAISE NOTICE '142: v% を発行しました（旧版は申請が参照しているため保持）。', next_no;
END $$;

DROP FUNCTION _m142(JSONB);
DROP FUNCTION _m142_fields(JSONB);

COMMIT;
