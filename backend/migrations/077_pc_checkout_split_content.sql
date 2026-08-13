/* 077: PC持ち出し (PC_CHECKOUT) — the form's canonical schema.
   ===========================================================================

   Originally split the free-form 内容 textarea into structured fields. Revised in
   place (the file is the schema, so there is nothing to add a migration for):

     ・件名 → 「PC持出申請」で固定
     ・時刻削除 — 開始時刻 / 返却時刻 both removed
     ・持出目的 → 選択式に。その他のときにフリー入力欄
     ・relabelled 持出予定日 / 持戻予定日 / 持出目的

   HOW 件名 IS "FIXED"
   `hidden: true` + `default_value`. DynamicForm seeds defaults from EVERY leaf
   field, hidden or not (DynamicForm.tsx → resolvedDefaults), so the value is
   still submitted, the list row still gets its row_role=subject, and the detail
   and approval pages still display 件名. The applicant simply has no input to
   type into — which is what 「固定」 means. There is no read-only text input in
   the form renderer (`computed` is number-only), and adding one would need a
   frontend deploy; this needs none.

   HOW 持出目的 WORKS
   `checkout_purpose` is the select. The pre-existing `reason` field is kept as
   the その他 free-text box, gated by conditional_on — reusing it keeps its
   meaning (free text) and keeps old data in that key readable. A field hidden by
   an unmet condition is unregistered from validation, so `required` on it cannot
   block submit while 社外業務のため / 休暇中の緊急対応のため is selected.

   RE-RUNNABLE, and meant to be re-run: `npm run migrate` SKIPS it (077 is already
   in schema_migrations), so paste this file into psql to apply the revision.

   Updates the canonical schema AND the active version. Applications submitted
   under the old schema keep their form_data untouched; they stop DISPLAYING
   開始時刻 / 返却時刻, because those fields no longer exist in the schema their
   locked version points at. Nothing is deleted — bump a new version instead if
   the old records must keep rendering their times.
   =========================================================================== */

UPDATE form_templates SET schema_definition = '{
  "fields": [
    {
      "name":          "subject",
      "label":         "件名",
      "label_en":      "Subject",
      "type":          "text",
      "required":      true,
      "default_value": "PC持出申請",
      "hidden":        true,
      "col_span":      "full",
      "show_in_row":   true,
      "row_role":      "subject"
    },
    {
      "name":     "checkout_start_date",
      "label":    "持出予定日",
      "label_en": "Take-out date",
      "type":     "date",
      "required": true,
      "col_span": "half"
    },
    {
      "name":       "checkout_return_date",
      "label":      "持戻予定日",
      "label_en":   "Return date",
      "type":       "date",
      "required":   true,
      "col_span":   "half",
      "validation": { "date_after_or_equal": "checkout_start_date" }
    },
    {
      "name":     "checkout_purpose",
      "label":    "持出目的",
      "label_en": "Purpose",
      "type":     "select",
      "required": true,
      "col_span": "full",
      "options": [
        { "value": "external_work", "label_ja": "社外業務のため",         "label_en": "Off-site work" },
        { "value": "on_call",       "label_ja": "休暇中の緊急対応のため", "label_en": "On-call during leave" },
        { "value": "other",         "label_ja": "その他",                 "label_en": "Other" }
      ]
    },
    {
      "name":           "reason",
      "label":          "その他の理由",
      "label_en":       "Other reason",
      "type":           "textarea",
      "required":       true,
      "col_span":       "full",
      "placeholder":    "持出目的をご記入ください",
      "conditional_on": { "field": "checkout_purpose", "equals": "other" }
    }
  ]
}' WHERE code = 'PC_CHECKOUT';

UPDATE form_template_versions ftv
SET schema_definition = ft.schema_definition
FROM form_templates ft
WHERE ft.code = 'PC_CHECKOUT' AND ftv.template_id = ft.id AND ftv.is_active = TRUE;
