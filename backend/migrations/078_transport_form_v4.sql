-- 078: 交通費精算（出張日除く）(TRANSPORT_EXPENSE) — v4 field changes
--
--   - Rename entry fields:  出張先 → 訪問先,  訪問先（用務） → 用務
--   - Trim transport modes to daily-commute set: 電車 / バス / タクシー
--     (drop 自家用車 / 飛行機 / その他; shorten 電車・地下鉄 → 電車)
--   - route_entry: replace the "往復コピー" button with a per-route 片道/往復
--     toggle  →  show_copy_return: false, show_round_trip: true
--
-- Full-schema rewrite + active-version sync (mirrors migration 038). Existing
-- submitted applications keep their own locked version, so their display is
-- unaffected — only new submissions use the v4 schema.
--
-- NOTE (re-run safe): this migration is a plain UPDATE, safe to run more than
-- once.  Includes the optional per-day attachment (領収書等) file field — the
-- transport renderer renders type:file entry fields via FileUploadInput.

UPDATE form_templates
SET schema_definition = '{
  "fields": [
    {
      "name": "title",
      "label": "件名",
      "label_en": "Subject",
      "type": "text",
      "required": true,
      "placeholder": "例）2025年5月分"
    },
    {
      "name": "date",
      "label": "日付",
      "label_en": "Date",
      "type": "date",
      "required": true,
      "entry_field": true
    },
    {
      "name": "destination",
      "label": "訪問先",
      "label_en": "Visit destination",
      "type": "text",
      "required": true,
      "entry_field": true
    },
    {
      "name": "purpose",
      "label": "用務",
      "label_en": "Business / duty",
      "type": "text",
      "required": false,
      "entry_field": true
    },
    {
      "name": "routes",
      "label": "交通費",
      "label_en": "Routes",
      "type": "route_entry",
      "required": false,
      "entry_field": true,
      "show_mode": true,
      "show_copy_return": false,
      "show_round_trip": true,
      "options": [
        { "value": "train", "label_ja": "電車",     "label_en": "Train" },
        { "value": "bus",   "label_ja": "バス",     "label_en": "Bus" },
        { "value": "taxi",  "label_ja": "タクシー", "label_en": "Taxi" }
      ]
    },
    {
      "name": "allowance_days",
      "label": "日当支給日数",
      "label_en": "Allowance Days",
      "type": "allowance_days",
      "required": false,
      "entry_field": true,
      "options": [
        { "value": "0",   "label_ja": "0",   "label_en": "0" },
        { "value": "0.5", "label_ja": "0.5", "label_en": "0.5" },
        { "value": "1",   "label_ja": "1",   "label_en": "1" }
      ]
    },
    {
      "name": "other_expense",
      "label": "その他費用",
      "label_en": "Other Expenses",
      "type": "number",
      "required": false,
      "entry_field": true,
      "validation": { "min": 0 }
    },
    {
      "name": "receipt",
      "label": "領収書等（任意）",
      "label_en": "Receipt / attachment (optional)",
      "type": "file",
      "required": false,
      "entry_field": true,
      "file_category": "transportation"
    },
    {
      "name": "note",
      "label": "備考",
      "label_en": "Note",
      "type": "text",
      "required": false,
      "entry_field": true
    }
  ]
}'::jsonb
WHERE code = 'TRANSPORT_EXPENSE';

UPDATE form_template_versions fv
SET schema_definition = ft.schema_definition
FROM form_templates ft
WHERE fv.template_id = ft.id
  AND ft.code = 'TRANSPORT_EXPENSE'
  AND fv.is_active = TRUE;
