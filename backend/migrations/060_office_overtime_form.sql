-- Migration 060: 事務所閉鎖時・早出・作業延長 (Office Closure / Early Arrival / Overtime Work)
--
-- Pattern 1 (Ringi only — no settlement phase).
-- Staff apply for after-hours, early-start, or overtime work at the office.
-- Core data is a repeatable group of work sessions (date, time range, task, person, compensatory leave).
-- App number prefix: OVT
--
-- REVISED — 代休が有の時、代休取得予定日の入力欄を追加 / 入力内容はテーブル表示に:
--   * compensatory_leave_date, shown only when 代休 = 有 (conditional_on). A field hidden by an
--     unmet condition is unregistered from validation, so `required` cannot block a 無 row.
--   * view.table = "default" — the detail and approval screens offer the 通常／表形式 switch and
--     open in 表形式. The switch OWNS the layout: 通常 shows the familiar label-then-value blocks,
--     表形式 renders 作業予定 as a table of rows.
--     An earlier revision set display_mode:"table" on the group itself, which forced the table in
--     BOTH views — so switching to 通常 changed nothing for the only block that mattered and the
--     toggle looked broken. Per-field display_mode is for a form that wants a table with no
--     switch at all; here the switch is the point, so the prop is gone.
--     Needs the frontend deployed, unlike the rest of this file.
--
-- The original INSERT is `WHERE NOT EXISTS`, so on any database that already has the row it
-- does nothing — editing the JSON above alone would have changed NOTHING. The UPDATE at the
-- bottom is what makes this file re-runnable, which is how the revision is applied:
-- `npm run migrate` SKIPS 060 (already in schema_migrations), so paste this file into psql.

INSERT INTO form_templates (
  pattern_id, code, title, title_ja,
  schema_definition, settlement_schema,
  is_active, is_protected,
  icon, gradient, description_ja, description_en,
  app_number_prefix, app_number_digits
)
SELECT
  1,
  'OFFICE_OVERTIME',
  'Office Closure / Overtime Work',
  '事務所閉鎖時・早出・作業延長',
  '{
    "view": { "table": "default" },
    "fields": [
      {
        "name":        "subject",
        "label":       "件名",
        "label_en":    "Subject",
        "type":        "text",
        "required":    true,
        "placeholder": "例）6月度 早出・作業延長申請",
        "show_in_row": true
      },
      {
        "name":         "work_entries",
        "label":        "作業予定",
        "label_en":     "Work Schedule",
        "type":         "repeat_group",
        "required":     true,
        "min_rows":     1,
        "add_label":    "行を追加",
        "add_label_en": "Add row",
        "col_span":     "full",
        "fields": [
          {
            "name":     "work_date",
            "label":    "日付",
            "label_en": "Date",
            "type":     "date",
            "required": true,
            "col_span": "quarter"
          },
          {
            "name":     "start_time",
            "label":    "開始時間",
            "label_en": "Start Time",
            "type":     "time",
            "required": true,
            "col_span": "quarter"
          },
          {
            "name":     "end_time",
            "label":    "終了時間",
            "label_en": "End Time",
            "type":     "time",
            "required": true,
            "col_span": "quarter",
            "validation": { "min_time_field": "start_time" }
          },
          {
            "name":        "task",
            "label":       "業務",
            "label_en":    "Task",
            "type":        "textarea",
            "required":    true,
            "col_span":    "half"
          },
          {
            "name":        "person",
            "label":       "担当者",
            "label_en":    "Person in Charge",
            "type":        "text",
            "required":    true,
            "col_span":    "quarter"
          },
          {
            "name":     "compensatory_leave",
            "label":    "代休",
            "label_en": "Comp. Leave",
            "type":     "select",
            "required": true,
            "col_span": "quarter",
            "default_value": "none",
            "options": [
              { "value": "none", "label_ja": "無", "label_en": "No" },
              { "value": "yes",  "label_ja": "有", "label_en": "Yes" }
            ]
          },
          {
            "name":     "compensatory_leave_date",
            "label":    "代休取得予定日",
            "label_en": "Comp. leave date",
            "type":     "date",
            "required": true,
            "col_span": "quarter",
            "conditional_on": { "field": "compensatory_leave", "equals": "yes" }
          }
        ]
      },
      {
        "name":          "attachment",
        "label":         "添付ファイル",
        "label_en":      "Attachment",
        "type":          "file",
        "required":      false,
        "file_category": "other",
        "col_span":      "full"
      }
    ]
  }',
  NULL,
  TRUE,
  FALSE,
  '🏢',
  'from-violet-400 to-purple-500',
  '事務所閉鎖時・早出・作業延長の申請フォーム',
  'Application for after-hours, early-start, or overtime work at the office',
  'OVT',
  4
WHERE NOT EXISTS (
  SELECT 1 FROM form_templates WHERE code = 'OFFICE_OVERTIME'
);


/* ── Re-runnable revision ──────────────────────────────────────────────────────
   Refresh the canonical schema AND the active version from the same JSON, so a
   re-run applies the current contents of this file rather than silently doing
   nothing. Only schema_definition is touched — app_number_digits and the rest
   keep whatever later migrations set them to (094 normalised digits to 6).

   The active version is updated in place even though one application is locked
   to it: this revision only ADDS an optional, condition-gated field, so no
   existing answer becomes unreadable. Removing a field would need a new version
   instead. */
UPDATE form_templates
   SET schema_definition = '{
    "view": { "table": "default" },
    "fields": [
      {
        "name":        "subject",
        "label":       "件名",
        "label_en":    "Subject",
        "type":        "text",
        "required":    true,
        "placeholder": "例）6月度 早出・作業延長申請",
        "show_in_row": true
      },
      {
        "name":         "work_entries",
        "label":        "作業予定",
        "label_en":     "Work Schedule",
        "type":         "repeat_group",
        "required":     true,
        "min_rows":     1,
        "add_label":    "行を追加",
        "add_label_en": "Add row",
        "col_span":     "full",
        "fields": [
          {
            "name":     "work_date",
            "label":    "日付",
            "label_en": "Date",
            "type":     "date",
            "required": true,
            "col_span": "quarter"
          },
          {
            "name":     "start_time",
            "label":    "開始時間",
            "label_en": "Start Time",
            "type":     "time",
            "required": true,
            "col_span": "quarter"
          },
          {
            "name":     "end_time",
            "label":    "終了時間",
            "label_en": "End Time",
            "type":     "time",
            "required": true,
            "col_span": "quarter",
            "validation": { "min_time_field": "start_time" }
          },
          {
            "name":        "task",
            "label":       "業務",
            "label_en":    "Task",
            "type":        "textarea",
            "required":    true,
            "col_span":    "half"
          },
          {
            "name":        "person",
            "label":       "担当者",
            "label_en":    "Person in Charge",
            "type":        "text",
            "required":    true,
            "col_span":    "quarter"
          },
          {
            "name":     "compensatory_leave",
            "label":    "代休",
            "label_en": "Comp. Leave",
            "type":     "select",
            "required": true,
            "col_span": "quarter",
            "default_value": "none",
            "options": [
              { "value": "none", "label_ja": "無", "label_en": "No" },
              { "value": "yes",  "label_ja": "有", "label_en": "Yes" }
            ]
          },
          {
            "name":     "compensatory_leave_date",
            "label":    "代休取得予定日",
            "label_en": "Comp. leave date",
            "type":     "date",
            "required": true,
            "col_span": "quarter",
            "conditional_on": { "field": "compensatory_leave", "equals": "yes" }
          }
        ]
      },
      {
        "name":          "attachment",
        "label":         "添付ファイル",
        "label_en":      "Attachment",
        "type":          "file",
        "required":      false,
        "file_category": "other",
        "col_span":      "full"
      }
    ]
  }',
       updated_at = NOW()
 WHERE code = 'OFFICE_OVERTIME';

UPDATE form_template_versions ftv
   SET schema_definition = ft.schema_definition
  FROM form_templates ft
 WHERE ft.code = 'OFFICE_OVERTIME'
   AND ftv.template_id = ft.id
   AND ftv.is_active = TRUE;
