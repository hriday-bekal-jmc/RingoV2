/* ===========================================================================
   147: 外出届 (OUTING) form template — NEW, custom renderer 'outing'

   Same-day business outings (宿泊なし), 稟議 → 精算 (pattern_id 3). The form's real
   data (days → 外出 → visits → legs) is NOT described by these schema fields: it is
   owned by the custom-form module (backend services/customForms/outing.ts,
   frontend components/forms/outing). The fields below exist only for what every
   form shares:
     title        -> 件名, the list row subject
     grand_total  -> the headline amount (server-computed) — list row, route AMOUNT
                     rules, 精算管理. Settlement compares itself to the 稟議 amount.

   Route: 「稟議→精算（購入以外）」, the same as 出張伺い. Fails loudly if missing:
   a form with no pattern resolves to zero steps and would auto-approve itself.

   Also: users.commuter_pass (定期区間 { from, to }) — legs pre-fill the pass
   section from it (profile edit comes later; nullable, nothing reads it yet).

   Idempotent and re-runnable. Paste-safe: block comments only, no backslash
   meta-commands.
   =========================================================================== */

CREATE TEMP TABLE _outing_schema AS SELECT
'{
  "fields": [
    { "name": "title", "label": "件名", "label_en": "Subject", "type": "text",
      "required": true, "placeholder": "例）11月 A市役所 打合せ", "row_role": "subject" },
    { "name": "grand_total", "label": "申請額合計", "label_en": "Total", "type": "number",
      "computed": true, "money": true, "amount_field": true, "row_role": "amount" }
  ]
}'::jsonb AS s,
'{
  "fields": [
    { "name": "title", "label": "件名", "label_en": "Subject", "type": "text",
      "required": true, "row_role": "subject", "copy_from": "title" },
    { "name": "grand_total", "label": "精算額合計", "label_en": "Settlement total", "type": "number",
      "computed": true, "money": true, "amount_field": true, "row_role": "amount",
      "row_compare_with": "grand_total" }
  ]
}'::jsonb AS ss;


INSERT INTO form_templates (
  pattern_id, code, title, title_ja,
  schema_definition, settlement_schema,
  is_active, is_protected, component_type,
  icon, icon_tone, gradient, description_ja, description_en,
  app_number_prefix, app_number_digits
)
SELECT
  3, 'OUTING', 'Outing Request', '外出届',
  m.s, m.ss,
  TRUE, TRUE, 'outing',
  'walk', 'mustard', 'from-amber-400 to-orange-500',
  '同日中の外出（宿泊なし）の訪問先・経路を申請し、交通費と日当を精算します。',
  'Request a same-day outing (no overnight stay), then settle its transport and daily allowance.',
  'OUT', 6
FROM _outing_schema m
WHERE NOT EXISTS (SELECT 1 FROM form_templates WHERE code = 'OUTING');


/* Re-running refreshes the canonical row so the builder matches this file. */
UPDATE form_templates ft
   SET schema_definition = m.s, settlement_schema = m.ss, component_type = 'outing', updated_at = NOW()
  FROM _outing_schema m
 WHERE ft.code = 'OUTING';


/* Initial active version */
INSERT INTO form_template_versions (template_id, version_number, schema_definition, settlement_schema, is_active, notes)
SELECT ft.id, 1, ft.schema_definition, ft.settlement_schema, TRUE, 'Initial version'
  FROM form_templates ft
 WHERE ft.code = 'OUTING'
   AND NOT EXISTS (SELECT 1 FROM form_template_versions WHERE template_id = ft.id);

/* Versions no application is locked to follow the file (seed, not a retrofit). */
UPDATE form_template_versions ftv
   SET schema_definition = m.s, settlement_schema = m.ss
  FROM form_templates ft, _outing_schema m
 WHERE ft.code = 'OUTING' AND ftv.template_id = ft.id
   AND NOT EXISTS (SELECT 1 FROM applications a WHERE a.template_version_id = ftv.id);


/* ── Approval route: 「稟議→精算（購入以外）」 ─────────────────────────────── */
DO $$
DECLARE
  pat UUID;
  tpl UUID;
BEGIN
  SELECT id INTO tpl FROM form_templates    WHERE code = 'OUTING';
  SELECT id INTO pat FROM approval_patterns WHERE name = '稟議→精算（購入以外）';

  IF pat IS NULL THEN
    RAISE EXCEPTION
      '147 aborted: 承認パターン「稟議→精算（購入以外）」が存在しません。既存: %',
      (SELECT string_agg(name, ' / ' ORDER BY name) FROM approval_patterns);
  END IF;

  DELETE FROM form_template_patterns WHERE template_id = tpl AND pattern_id <> pat;

  INSERT INTO form_template_patterns (template_id, pattern_id)
  SELECT tpl, pat
   WHERE NOT EXISTS (SELECT 1 FROM form_template_patterns WHERE template_id = tpl AND pattern_id = pat);
END $$;


/* ── 定期区間 on the user ──────────────────────────────────────────────────── */
ALTER TABLE users ADD COLUMN IF NOT EXISTS commuter_pass JSONB;

DROP TABLE _outing_schema;
