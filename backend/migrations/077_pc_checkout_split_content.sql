-- 077: PC持ち出し (PC_CHECKOUT) — split the free-form 内容 textarea into
-- structured 持ち出し期間 (start date/time + return date/time) + 使用理由.
--
-- Updates the live template's canonical schema AND its active version in place
-- (mirrors migration 067's update pattern). Existing submitted applications
-- keep their own locked template_version_id, so their detail/list display is
-- unaffected — only new submissions use the new structured fields.

UPDATE form_templates SET schema_definition = '{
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
}' WHERE code = 'PC_CHECKOUT';

UPDATE form_template_versions ftv
SET schema_definition = ft.schema_definition
FROM form_templates ft
WHERE ft.code = 'PC_CHECKOUT' AND ftv.template_id = ft.id AND ftv.is_active = TRUE;
