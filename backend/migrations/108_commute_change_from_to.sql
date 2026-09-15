/* ===========================================================================
   108: 通勤変更届 — 区間を「出発 → 到着」の2項目に分割

   The 区間 column was one free-text box with the placeholder 例）大阪 → 三宮, so
   the origin and destination were only ever a convention inside a string. Split
   into two fields, matching how every other route in this app is entered
   (route_entry's from_station / to_station, 交通費精算's 明細).

   WHY IT MATTERS BEYOND TIDINESS
     * 「大阪→三宮」「大阪 ～ 三宮」「大阪-三宮」 are the same commute typed three
       ways, and nothing could group or compare them.
     * The 変更前 / 変更後 tables sit side by side on the printed form; with the
       stations in separate columns a reader can see WHICH leg changed, which is
       the entire point of the 届.

   LAYOUT: four columns of the 12-wide grid — 交通機関 / 出発 / 到着 / 3ヶ月定期代.
   'third' would leave the fourth field to wrap onto its own line, so all four
   become 'quarter'.

   HISTORY IS NOT REWRITTEN. Applications already submitted stay on the version
   they were submitted under and keep their single `section` string; the read
   views render whatever children their own version declares. Only versions with
   no applications are edited in place — anything locked gets a NEW version
   published, the pattern migrations 097 / 106 / 107 use.

   Idempotent and re-runnable. Paste-safe: block comments only, no backslash
   meta-commands.
   =========================================================================== */

BEGIN;

CREATE OR REPLACE FUNCTION _cc_split_section(schema JSONB) RETURNS JSONB AS $fn$
DECLARE
  from_f JSONB := '{
    "name": "from_station", "label": "出発", "label_en": "From",
    "type": "text", "required": true, "col_span": "quarter",
    "placeholder": "例）大阪"
  }'::jsonb;
  to_f JSONB := '{
    "name": "to_station", "label": "到着", "label_en": "To",
    "type": "text", "required": true, "col_span": "quarter",
    "placeholder": "例）三宮"
  }'::jsonb;
BEGIN
  IF jsonb_typeof(schema -> 'fields') <> 'array' THEN
    RETURN schema;
  END IF;

  /* Already split — re-run safe. */
  IF schema::text LIKE '%"from_station"%' THEN
    RETURN schema;
  END IF;

  RETURN COALESCE(
    jsonb_set(schema, '{fields}', (
      SELECT jsonb_agg(
        CASE
          WHEN jsonb_typeof(gr->'fields') = 'array'
          THEN COALESCE(jsonb_set(gr, '{fields}', (
                 /* group level: rebuild each repeat_group's children */
                 SELECT jsonb_agg(
                   CASE
                     WHEN g->>'type' = 'repeat_group' AND jsonb_typeof(g->'fields') = 'array'
                     THEN COALESCE(jsonb_set(g, '{fields}', (
                            SELECT jsonb_agg(x ORDER BY xord)
                              FROM (
                                SELECT CASE
                                         /* section -> from_station, and the widths of
                                            the siblings shrink to fit four columns */
                                         WHEN c->>'name' = 'section' THEN from_f
                                         ELSE c || '{"col_span": "quarter"}'::jsonb
                                       END AS x,
                                       cord * 2 AS xord
                                  FROM jsonb_array_elements(g->'fields') WITH ORDINALITY AS ct(c, cord)
                                UNION ALL
                                /* to_station is inserted immediately after section */
                                SELECT to_f, cord * 2 + 1
                                  FROM jsonb_array_elements(g->'fields') WITH ORDINALITY AS ct2(c, cord)
                                 WHERE c->>'name' = 'section'
                              ) AS merged(x, xord)
                          )), g)
                     ELSE g
                   END
                   ORDER BY gord)
                   FROM jsonb_array_elements(gr->'fields') WITH ORDINALITY AS gt(g, gord)
               )), gr)
          ELSE gr
        END
        ORDER BY ord)
        FROM jsonb_array_elements(schema->'fields') WITH ORDINALITY AS t(gr, ord)
    )),
    schema);
END;
$fn$ LANGUAGE plpgsql;


UPDATE form_templates
   SET schema_definition = _cc_split_section(schema_definition), updated_at = NOW()
 WHERE code = 'COMMUTE_CHANGE';

UPDATE form_template_versions ftv
   SET schema_definition = _cc_split_section(ftv.schema_definition)
  FROM form_templates ft
 WHERE ft.code = 'COMMUTE_CHANGE' AND ftv.template_id = ft.id
   AND NOT EXISTS (SELECT 1 FROM applications a WHERE a.template_version_id = ftv.id);


DO $$
DECLARE
  tpl UUID; canon JSONB; canon_settle JSONB;
  act_id UUID; act_schema JSONB; next_no INT;
BEGIN
  SELECT id, schema_definition, settlement_schema
    INTO tpl, canon, canon_settle
    FROM form_templates WHERE code = 'COMMUTE_CHANGE';
  IF tpl IS NULL THEN RETURN; END IF;

  SELECT id, schema_definition INTO act_id, act_schema
    FROM form_template_versions
   WHERE template_id = tpl AND is_active = TRUE LIMIT 1;
  IF act_id IS NULL OR act_schema = canon THEN RETURN; END IF;

  IF NOT EXISTS (SELECT 1 FROM applications WHERE template_version_id = act_id) THEN
    RETURN;
  END IF;

  SELECT COALESCE(MAX(version_number), 0) + 1 INTO next_no
    FROM form_template_versions WHERE template_id = tpl;

  UPDATE form_template_versions SET is_active = FALSE WHERE template_id = tpl;
  INSERT INTO form_template_versions
    (template_id, version_number, schema_definition, settlement_schema, is_active, notes)
  VALUES (tpl, next_no, canon, canon_settle, TRUE, '区間を出発／到着に分割 / 108');

  RAISE NOTICE '108: v% を発行しました（旧版は申請が参照しているため保持）。', next_no;
END $$;

DROP FUNCTION _cc_split_section(JSONB);


/* ── PROOF ─────────────────────────────────────────────────────────────────
   Both repeat groups carry from_station and to_station, `section` is gone, the
   3ヶ月定期代 keeps its sum_target (the whole calculation hangs off it), and the
   children are in reading order: 交通機関 / 出発 / 到着 / 3ヶ月定期代. */
SELECT g->>'name' AS repeat_group,
       string_agg(c->>'name', ' / ' ORDER BY cord) AS children,
       count(*) FILTER (WHERE c->>'name' = 'section')      AS leftover_section,
       count(*) FILTER (WHERE c->>'sum_target' IS NOT NULL) AS sum_targets
  FROM form_templates t,
       jsonb_array_elements(t.schema_definition->'fields') gr,
       jsonb_array_elements(gr->'fields') g,
       jsonb_array_elements(g->'fields') WITH ORDINALITY AS ct(c, cord)
 WHERE t.code = 'COMMUTE_CHANGE' AND g->>'type' = 'repeat_group'
 GROUP BY g->>'name'
 ORDER BY g->>'name';

COMMIT;
