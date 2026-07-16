-- Migration 064: PC持ち出し (PC / Laptop Removal Request)
--
-- Pattern 1 (Ringi only — no settlement phase).
-- Employee requests permission to take a company PC off-premises.
-- App number prefix: PCO

INSERT INTO form_templates (
  pattern_id, code, title, title_ja,
  schema_definition, settlement_schema,
  is_active, is_protected,
  icon, gradient, description_ja, description_en,
  app_number_prefix, app_number_digits
)
SELECT
  1,
  'PC_CHECKOUT',
  'PC Take-out Request',
  'PC持ち出し',
  '{
    "fields": [
      {
        "name":          "subject",
        "label":         "件名",
        "label_en":      "Subject",
        "type":          "text",
        "required":      true,
        "default_value": "PC持ち出し申請",
        "col_span":      "full",
        "show_in_row":   true,
        "row_role":      "subject"
      },
      {
        "name":     "checkout_start_date",
        "label":    "持ち出し開始日",
        "label_en": "Take-out date",
        "type":     "date",
        "required": true,
        "col_span": "half"
      },
      {
        "name":     "checkout_start_time",
        "label":    "開始時刻",
        "label_en": "Start time",
        "type":     "time",
        "required": true,
        "col_span": "half"
      },
      {
        "name":       "checkout_return_date",
        "label":      "返却予定日",
        "label_en":   "Return date",
        "type":       "date",
        "required":   true,
        "col_span":      "half",
        "validation": { "date_after_or_equal": "checkout_start_date" }
      },
      {
        "name":     "checkout_return_time",
        "label":    "返却時刻",
        "label_en": "Return time",
        "type":     "time",
        "required": true,
        "col_span": "half"
      },
      {
        "name":        "reason",
        "label":       "使用理由",
        "label_en":    "Reason for use",
        "type":        "textarea",
        "required":    true,
        "col_span":    "full",
        "placeholder": "社外持ち出しの目的・使用理由をご記入ください"
      }
    ]
  }',
  NULL,
  TRUE,
  FALSE,
  '💻',
  'from-slate-400 to-zinc-500',
  '社外へのPC持ち出し申請フォーム',
  'Request to take a company PC off-premises',
  'PCO',
  4
WHERE NOT EXISTS (
  SELECT 1 FROM form_templates WHERE code = 'PC_CHECKOUT'
);
