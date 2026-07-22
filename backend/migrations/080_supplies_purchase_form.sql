-- 080: 備品／消耗品購入申請 (SUPPLIES_PURCHASE) form template — NEW
--
-- Ringi-only (pattern_id 1). Recommended approval route: 稟議のみ（総務要承認）
-- — assign it from the admin Routes page (left unwired here, like the other
-- ringi-only templates, so route management stays in one place).
--
-- Notes on the reference screenshot:
--   - 申請部署 (department) is NOT a form field — RINGO fills it automatically
--     from the applicant, so it's omitted.
--   - 添付資料①/② kept as two separate optional multi-file fields, matching the
--     screenshot. Both editable in the form builder.
--
-- Follows migration 049's insert pattern (idempotent: WHERE NOT EXISTS + version
-- insert + active-version sync so the form builder matches immediately).

INSERT INTO form_templates (
  pattern_id, code, title, title_ja,
  schema_definition, settlement_schema,
  is_active, is_protected,
  icon, icon_tone, gradient, description_ja, description_en,
  app_number_prefix, app_number_digits
)
SELECT
  1,
  'SUPPLIES_PURCHASE',
  'Equipment / Supplies Purchase Request',
  '備品／消耗品購入申請',
  '{
    "fields": [
      {
        "name":          "subject",
        "label":         "件名",
        "label_en":      "Subject",
        "type":          "text",
        "required":      true,
        "default_value": "備品／消耗品購入申請",
        "col_span":      "full",
        "show_in_row":   true,
        "row_role":      "subject"
      },
      {
        "name":        "items",
        "label":       "商品・購入先・支払方法",
        "label_en":    "Items / Vendor / Payment Method",
        "type":        "textarea",
        "required":    true,
        "col_span":    "full",
        "helper_text": "※商品名・購入先・数量・金額・支払い方法を記入"
      },
      {
        "name":        "total_amount",
        "label":       "合計金額",
        "label_en":    "Total Amount",
        "type":        "number",
        "required":    true,
        "col_span":    "half",
        "unit":        "円",
        "amount_field": true,
        "show_in_row": true,
        "row_role":    "amount",
        "validation":  { "min": 0 }
      },
      {
        "name":     "purpose",
        "label":    "目的",
        "label_en": "Purpose",
        "type":     "textarea",
        "required": false,
        "col_span": "full"
      },
      {
        "name":     "remarks",
        "label":    "備考",
        "label_en": "Remarks",
        "type":     "textarea",
        "required": false,
        "col_span": "full"
      },
      {
        "name":          "attachment1",
        "label":         "添付資料①",
        "label_en":      "Attachment 1",
        "type":          "file",
        "required":      false,
        "multiple":      true,
        "col_span":      "full",
        "file_category": "other"
      },
      {
        "name":          "attachment2",
        "label":         "添付資料②",
        "label_en":      "Attachment 2",
        "type":          "file",
        "required":      false,
        "multiple":      true,
        "col_span":      "full",
        "file_category": "other"
      }
    ]
  }'::jsonb,
  NULL,
  TRUE,
  FALSE,
  'cart',
  'warm',
  'from-emerald-400 to-teal-500',
  '備品・消耗品を購入する際に申請してください。',
  'Submit when purchasing equipment or consumable supplies.',
  'SUP',
  4
WHERE NOT EXISTS (
  SELECT 1 FROM form_templates WHERE code = 'SUPPLIES_PURCHASE'
);

-- Initial active version
INSERT INTO form_template_versions (template_id, version_number, schema_definition, settlement_schema, is_active, notes)
SELECT ft.id, 1, ft.schema_definition, ft.settlement_schema, TRUE, 'Initial version'
FROM form_templates ft
WHERE ft.code = 'SUPPLIES_PURCHASE'
  AND NOT EXISTS (
    SELECT 1 FROM form_template_versions WHERE template_id = ft.id
  );

-- Sync active version so the form builder matches
UPDATE form_template_versions ftv
SET schema_definition = ft.schema_definition,
    settlement_schema = ft.settlement_schema
FROM form_templates ft
WHERE ft.code = 'SUPPLIES_PURCHASE' AND ftv.template_id = ft.id AND ftv.is_active = TRUE;
