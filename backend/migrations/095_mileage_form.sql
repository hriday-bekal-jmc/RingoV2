/* ===========================================================================
   095: 走行計算 (MILEAGE) form template — NEW

   精算のみ / 交通費. Workflow pattern_id = 2 (direct settlement: the applicant
   fills it once and it goes straight into the 精算 route, then 精算管理).
   Approval pattern 「精算のみ」 is wired below — same shape as TRANSPORT_EXPENSE.

   FROM THE SPEC SHEET, these are NOT form fields — RINGO already owns them and
   duplicating them into the schema would create two sources of truth:
     申請番号   -> applications.application_number (minted on submit, prefix MIL)
     申請者ID   -> the applicant's email
     申請者名   -> the applicant
     申請日     -> applications.submitted_at, stamped on submit and already shown
                   on the application; a typed 申請日 is a field that can only
                   ever disagree with the record
     ステータス -> applications.status
     遷移履歴   -> approval_steps (rendered as the route timeline)
     振込予定日 -> settlements.transfer_date, entered by 精算管理 on the
                  accounting page — deliberately not applicant-editable

   AMOUNT: the spec sheet has no 金額, but 精算管理 needs something to pay. So
   走行明細 is an OPTIONAL repeat group whose 金額 column auto-sums into
   走行費合計 (sum_target). Leave the group empty and 走行費合計 stays BLANK —
   not 0 — so the approval chip, list row and detail page show no amount at all
   rather than a misleading "0円". (That blank-instead-of-zero behaviour lives in
   DynamicForm's SumWatcher and now applies to every form.)

   NOTE ON pattern_id = 2 SHAPE: the form builder edits a settlement-only form
   through its SETTLEMENT panel, which it loads from settlement_schema, while
   submit validates schema_definition. Both columns therefore carry the SAME
   fields — that is exactly what FormBuilderV2 saves for pattern 2, so the form
   stays editable in the builder with no special-casing.

   Idempotent (WHERE NOT EXISTS + version insert + active-version sync), and it
   patches canonical AND the active version so the builder matches immediately.
   Paste-safe: block comments only, no backslash meta-commands.
   =========================================================================== */

/* The schema is written once here and reused for both columns below. */
CREATE TEMP TABLE _mileage_schema AS SELECT '{
  "fields": [
    {
      "name":        "subject",
      "label":       "件名",
      "label_en":    "Subject",
      "type":        "text",
      "required":    true,
      "placeholder": "例）2026年8月度分",
      "col_span":    "full",
      "show_in_row": true,
      "row_role":    "subject"
    },
    {
      "name":          "mileage_sheet",
      "label":         "走行明細書添付",
      "label_en":      "Mileage Statement",
      "type":          "file",
      "required":      false,
      "multiple":      false,
      "col_span":      "full",
      "file_category": "other",
      "helper_text":   "※1データのみ添付してください"
    },
    {
      "name":          "receipts",
      "label":         "領収書添付",
      "label_en":      "Receipts",
      "type":          "file",
      "required":      false,
      "multiple":      true,
      "col_span":      "full",
      "file_category": "receipts",
      "helper_text":   "※複数ある場合はまとめて添付できます"
    },
    {
      "name":        "mileage_entries",
      "label":       "走行明細",
      "label_en":    "Mileage Entries",
      "type":        "repeat_group",
      "required":    false,
      "min_rows":    0,
      "max_rows":    60,
      "col_span":    "full",
      "helper_text": "※入力すると走行費合計が自動計算されます（未入力でも申請できます）",
      "fields": [
        {
          "name":        "row_no",
          "label":       "No.",
          "label_en":    "No.",
          "type":        "text",
          "required":    false,
          "auto_number": true
        },
        {
          "name":     "drive_date",
          "label":    "日付",
          "label_en": "Date",
          "type":     "date",
          "required": false
        },
        {
          "name":        "section",
          "label":       "区間",
          "label_en":    "Section",
          "type":        "text",
          "required":    false,
          "placeholder": "例）本社→A社"
        },
        {
          "name":       "distance_km",
          "label":      "走行距離",
          "label_en":   "Distance",
          "type":       "number",
          "required":   false,
          "unit":       "km",
          "validation": { "min": 0 }
        },
        {
          "name":        "amount",
          "label":       "金額",
          "label_en":    "Amount",
          "type":        "number",
          "required":    false,
          "money":       true,
          "sum_target":  "mileage_total",
          "validation":  { "min": 0 }
        }
      ]
    },
    {
      "name":               "mileage_total",
      "label":              "走行費合計",
      "label_en":           "Total Mileage Expense",
      "type":               "number",
      "required":           false,
      "computed":           true,
      "money":              true,
      "amount_field":       true,
      "show_in_row":        true,
      "row_role":           "amount",
      "detail_visibility":  "auto",
      "col_span":           "half",
      "helper_text":        "走行明細の金額から自動計算されます"
    },
    {
      "name":     "remarks",
      "label":    "備考",
      "label_en": "Remarks",
      "type":     "textarea",
      "required": false,
      "col_span": "full"
    }
  ]
}'::jsonb AS s;


INSERT INTO form_templates (
  pattern_id, code, title, title_ja,
  schema_definition, settlement_schema,
  is_active, is_protected,
  icon, icon_tone, gradient, description_ja, description_en,
  app_number_prefix, app_number_digits
)
SELECT
  2,
  'MILEAGE',
  'Mileage Calculation',
  '走行計算',
  m.s,
  m.s,          /* same fields: the builder edits pattern-2 forms via settlement_schema */
  TRUE,
  FALSE,
  'car',
  'mustard',
  'from-cyan-400 to-blue-500',
  '月度の走行分を精算する場合に申請してください。走行明細書を添付してください。',
  'Submit to claim monthly mileage. Attach the mileage statement.',
  'MIL',
  6
FROM _mileage_schema m
WHERE NOT EXISTS (SELECT 1 FROM form_templates WHERE code = 'MILEAGE');


/* Initial active version */
INSERT INTO form_template_versions (template_id, version_number, schema_definition, settlement_schema, is_active, notes)
SELECT ft.id, 1, ft.schema_definition, ft.settlement_schema, TRUE, 'Initial version'
  FROM form_templates ft
 WHERE ft.code = 'MILEAGE'
   AND NOT EXISTS (SELECT 1 FROM form_template_versions WHERE template_id = ft.id);


/* Re-running refreshes the canonical row so the form builder always matches this
   file. */
UPDATE form_templates ft
   SET schema_definition = m.s, settlement_schema = m.s, updated_at = NOW()
  FROM _mileage_schema m
 WHERE ft.code = 'MILEAGE';

/* Versions are refreshed ONLY where no application is locked to them.
   This is a SEED migration, not a retrofit, and the distinction matters:
     - a version with no applications is just a stale draft of a form nobody has
       used, so keeping it in step with this file avoids builder/page drift;
     - a version WITH applications is the schema those applications were
       submitted under. Overwriting it wholesale is exactly what migration 081
       did wrong — it destroys the snapshot an application depends on to render
       its own fields.
   If this form's fields ever need to change AFTER it has live applications, do
   it in the form builder (which mints a new version and leaves history intact),
   or write a targeted per-field jsonb patch like migration 058. */
UPDATE form_template_versions ftv
   SET schema_definition = m.s, settlement_schema = m.s
  FROM form_templates ft, _mileage_schema m
 WHERE ft.code = 'MILEAGE' AND ftv.template_id = ft.id
   AND NOT EXISTS (SELECT 1 FROM applications a WHERE a.template_version_id = ftv.id);


/* Approval route: 「精算のみ」, same as the other 精算のみ form. */
INSERT INTO form_template_patterns (template_id, pattern_id)
SELECT ft.id, ap.id
  FROM form_templates ft, approval_patterns ap
 WHERE ft.code = 'MILEAGE' AND ap.name = '精算のみ'
   AND NOT EXISTS (
     SELECT 1 FROM form_template_patterns x
      WHERE x.template_id = ft.id AND x.pattern_id = ap.id);

DROP TABLE _mileage_schema;
