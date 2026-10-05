/* ===========================================================================
   115: 通勤変更届 — 自宅住所・通勤手段・距離の自動取得

   Spec line: 徒歩、自転車、車等で通勤する場合の自動計算への対応
              （通勤距離は、Googleマップでのルート検索において最短距離を適応する。）

   Needs 113 (work_locations.office_address, the lookup's destination) and 114
   (commute_allowance, which reads the distance).

   ── THE ADDRESS LIVES ON THE APPLICATION, NOT ON THE USER ────────────────
   A home address is personal data, and this database holds none today — no
   encryption at rest, and the log sanitiser scrubs only URLs. So rather than add
   a standing `users.home_address` column, the address is a field on THIS form,
   exactly as 住所変更届 (migration 049) already collects one. It is used for one
   distance lookup and kept only in that application's own form_data.

   ── THE LOOKUP IS OPTIONAL, THE FIELD IS NOT ─────────────────────────────
   GOOGLE_MAPS_API_KEY may be unset — it is today. 通勤距離 therefore stays an
   ordinary, hand-typeable number field, and `distance_lookup` is a widget BESIDE
   it that fills it in when the key exists. With no key the widget says so and the
   applicant types the number, which is what they do now.

   That is why the widget never writes 通勤手当 directly: that field is `computed`
   and the formula engine would overwrite it. It writes the DISTANCE and lets the
   allowance follow — the same rule AiFileReaderInput documents.

   Re-runnable: the group's children are rebuilt from a listed order.
   Paste-safe: block comments only, no backslash meta-commands.
   =========================================================================== */

BEGIN;

CREATE OR REPLACE FUNCTION _cc115(schema JSONB) RETURNS JSONB AS $fn$
BEGIN
  IF jsonb_typeof(schema -> 'fields') <> 'array' THEN
    RETURN schema;
  END IF;

  RETURN COALESCE(
    jsonb_set(schema, '{fields}', (
      SELECT jsonb_agg(
               CASE
                 WHEN fld->>'name' = 'other_commute_group'
                      AND jsonb_typeof(fld->'fields') = 'array'
                 THEN COALESCE(jsonb_set(fld, '{fields}',
                        '[
                          {
                            "name": "home_address", "label": "自宅住所",
                            "label_en": "Home Address",
                            "type": "text", "required": false, "col_span": "full",
                            "placeholder": "例）高知県高知市○○町1-2-3",
                            "helper_text": "通勤距離の自動取得に使用します。保存されるのはこの申請内のみです。"
                          },
                          {
                            "name": "commute_mode", "label": "通勤手段",
                            "label_en": "Commute Mode",
                            "type": "select", "required": false,
                            "default_value": "DRIVE", "col_span": "third",
                            "options": [
                              { "value": "DRIVE",   "label_ja": "車",     "label_en": "Car" },
                              { "value": "BICYCLE", "label_ja": "自転車", "label_en": "Bicycle" },
                              { "value": "WALK",    "label_ja": "徒歩",   "label_en": "Walking" }
                            ]
                          },
                          {
                            "name": "distance_lookup", "label": "通勤距離の取得",
                            "label_en": "Fetch Distance",
                            "type": "distance_lookup", "required": false,
                            "col_span": "third",
                            "source_address_field": "home_address",
                            "source_mode_field": "commute_mode",
                            "target_distance_field": "home_distance"
                          }
                        ]'::jsonb
                        /* 通勤距離 and 通勤手当 keep their existing definitions —
                           only re-spanned, so the row reads
                           住所 / 手段 / 取得 / 距離 / 手当. */
                        || COALESCE((
                             SELECT jsonb_agg(k || '{"col_span": "third"}'::jsonb ORDER BY kord)
                               FROM jsonb_array_elements(fld->'fields') WITH ORDINALITY AS a(k, kord)
                              WHERE k->>'name' IN ('home_distance', 'commute_allowance')
                           ), '[]'::jsonb)
                        /* Anything a later migration adds keeps its place. */
                        || COALESCE((
                             SELECT jsonb_agg(k ORDER BY kord)
                               FROM jsonb_array_elements(fld->'fields') WITH ORDINALITY AS b(k, kord)
                              WHERE k->>'name' NOT IN ('home_address', 'commute_mode',
                                                       'distance_lookup', 'home_distance',
                                                       'commute_allowance')
                           ), '[]'::jsonb)
                      ), fld)
                 ELSE fld
               END
               ORDER BY ord)
        FROM jsonb_array_elements(schema->'fields') WITH ORDINALITY AS t(fld, ord)
    )),
    schema);
END;
$fn$ LANGUAGE plpgsql;


UPDATE form_templates
   SET schema_definition = _cc115(schema_definition), updated_at = NOW()
 WHERE code = 'COMMUTE_CHANGE';

UPDATE form_template_versions ftv
   SET schema_definition = _cc115(ftv.schema_definition)
  FROM form_templates ft
 WHERE ft.code = 'COMMUTE_CHANGE' AND ftv.template_id = ft.id
   AND NOT EXISTS (SELECT 1 FROM applications a WHERE a.template_version_id = ftv.id);

DO $$
DECLARE
  tpl UUID; canon JSONB; canon_settle JSONB; act_id UUID; act_schema JSONB; next_no INT;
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
  VALUES (tpl, next_no, canon, canon_settle, TRUE, '自宅住所・通勤手段・距離の自動取得 / 115');
  RAISE NOTICE '115: v% を発行しました。', next_no;
END $$;

DROP FUNCTION _cc115(JSONB);


/* ── PROOF ───────────────────────────────────────────────────────────────── */
WITH src AS (
  SELECT 'canonical' AS where_, t.schema_definition AS s
    FROM form_templates t WHERE t.code = 'COMMUTE_CHANGE'
  UNION ALL
  SELECT 'active_version', v.schema_definition
    FROM form_templates t
    JOIN form_template_versions v ON v.template_id = t.id AND v.is_active
   WHERE t.code = 'COMMUTE_CHANGE'
), kid AS (
  SELECT src.where_, k, kord
    FROM src, jsonb_array_elements(src.s->'fields') AS a(f),
         jsonb_array_elements(a.f->'fields') WITH ORDINALITY AS b(k, kord)
   WHERE a.f->>'name' = 'other_commute_group'
)
SELECT where_,
       count(*) FILTER (WHERE k->>'name' = 'home_address')     AS home_address,
       count(*) FILTER (WHERE k->>'name' = 'commute_mode')     AS commute_mode,
       count(*) FILTER (WHERE k->>'name' = 'distance_lookup')  AS lookup_widget,
       count(*) FILTER (WHERE k->>'name' = 'home_distance')    AS distance,
       count(*) FILTER (WHERE k->>'name' = 'commute_allowance') AS allowance,
       string_agg(k->>'name', ' | ' ORDER BY kord)             AS child_order
  FROM kid
 GROUP BY where_
 ORDER BY where_;

COMMIT;
