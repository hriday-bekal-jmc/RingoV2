/* ===========================================================================
   096: 在宅勤務申請 (REMOTE_WORK) form template — NEW

   Category (from the spec sheet): 稟議のみ, 総務への申請 — that is the grouping,
   NOT a pattern name. The approval pattern wired at the bottom is
   「稟議のみ（総務）」, the same one 住所変更届 uses.

   Workflow pattern_id = 1: no settlement phase, no money, so it never enters the
   精算 route and never reaches 精算管理 — 稟議承認済 goes straight to 完了.
   Same family as 住所変更届 (migration 049).

   FROM THE SPEC SHEET, these are NOT form fields — RINGO already owns them and
   duplicating them would create two sources of truth:
     申請部署 -> the applicant's department
     申請者   -> the applicant
     申請日   -> applications.submitted_at, stamped on submit and already shown on
                 the application; asking the applicant to type today's date is a
                 field that can only ever disagree with the record
     番号     -> applications.application_number (prefix WFH)
     状況     -> applications.status

   DELIBERATELY OMITTED (struck through in red on the sheet):
     再申請日 -> redundant: RINGO records the resubmit round in step_order's
                 hundreds digit and renders each round as its own badge series.
     催促度   -> RINGO has no priority concept; nothing would read the value.

   申請区分 (在宅勤務【GM決裁】) is also NOT a field: the approval route already
   shows who decides, and the route timeline on the application says it better
   than a self-declared text value could.

   ADDED beyond the sheet: 開始日 / 終了日. The sheet carries the day only inside
   the 件名 text (「12月10日」), which cannot be queried, filtered or validated —
   so "who was remote on the 10th" would be unanswerable. 終了日 is validated
   against 開始日 via date_after_or_equal (enforced server-side in
   services/formValidation.ts, not just in the browser).

   Idempotent (WHERE NOT EXISTS + version insert), and it refreshes canonical AND
   every version so the form builder matches immediately (the version-locking
   invariant — see migration 058).
   Paste-safe: block comments only, no backslash meta-commands.
   =========================================================================== */

CREATE TEMP TABLE _remote_work_schema AS SELECT '{
  "fields": [
    {
      "name":        "subject",
      "label":       "件名",
      "label_en":    "Subject",
      "type":        "text",
      "required":    true,
      "placeholder": "例）在宅勤務申請（12月10日）",
      "col_span":    "full",
      "show_in_row": true,
      "row_role":    "subject"
    },
    {
      "name":     "start_date",
      "label":    "開始日",
      "label_en": "Start Date",
      "type":     "date",
      "required": true,
      "col_span": "third"
    },
    {
      "name":       "end_date",
      "label":      "終了日",
      "label_en":   "End Date",
      "type":       "date",
      "required":   true,
      "col_span":   "third",
      "validation": { "date_after_or_equal": "start_date" },
      "helper_text": "※1日のみの場合は開始日と同じ日付を入力してください"
    },
    {
      "name":           "total_days",
      "label":          "合計日数",
      "label_en":       "Total Days",
      "type":           "number",
      "computed":       true,
      "date_diff_from": "start_date",
      "date_diff_to":   "end_date",
      "col_span":       "third",
      "unit":           "日"
    },
    {
      "name":        "reason",
      "label":       "理由",
      "label_en":    "Reason",
      "type":        "textarea",
      "required":    true,
      "col_span":    "full",
      "placeholder": "例）コロナ感染の自宅待機期間に該当するため。"
    },
    {
      "name":        "work_content",
      "label":       "業務内容",
      "label_en":    "Work Content",
      "type":        "textarea",
      "required":    true,
      "col_span":    "full",
      "helper_text": "※在宅勤務中に行う業務を具体的に記入してください"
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
  1,
  'REMOTE_WORK',
  'Work From Home Request',
  '在宅勤務申請',
  m.s,
  NULL,          /* 稟議のみ: no settlement schema at all */
  TRUE,
  FALSE,
  'home',
  'warm',
  'from-amber-400 to-orange-500',
  '在宅勤務を行う場合に申請してください。理由と業務内容を記入してください。',
  'Submit to request working from home. State the reason and the work planned.',
  'WFH',
  6
FROM _remote_work_schema m
WHERE NOT EXISTS (SELECT 1 FROM form_templates WHERE code = 'REMOTE_WORK');


/* Initial active version */
INSERT INTO form_template_versions (template_id, version_number, schema_definition, settlement_schema, is_active, notes)
SELECT ft.id, 1, ft.schema_definition, ft.settlement_schema, TRUE, 'Initial version'
  FROM form_templates ft
 WHERE ft.code = 'REMOTE_WORK'
   AND NOT EXISTS (SELECT 1 FROM form_template_versions WHERE template_id = ft.id);


/* Re-running refreshes the canonical row so the form builder always matches this
   file. */
UPDATE form_templates ft
   SET schema_definition = m.s, updated_at = NOW()
  FROM _remote_work_schema m
 WHERE ft.code = 'REMOTE_WORK';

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
   SET schema_definition = m.s
  FROM form_templates ft, _remote_work_schema m
 WHERE ft.code = 'REMOTE_WORK' AND ftv.template_id = ft.id
   AND NOT EXISTS (SELECT 1 FROM applications a WHERE a.template_version_id = ftv.id);


/* ── Approval route: 「稟議のみ（総務）」 (same as 住所変更届) ────────────────
   Fails LOUDLY if that pattern is missing. A 稟議のみ form with no approval
   pattern resolves to ZERO steps, and zero steps means
   finalizeStageWithoutApprovalSteps marks it COMPLETED on submit — the
   application would silently auto-approve itself. Never leave this unwired.  */
DO $$
DECLARE
  pat UUID;
  tpl UUID;
BEGIN
  SELECT id INTO tpl FROM form_templates    WHERE code = 'REMOTE_WORK';
  SELECT id INTO pat FROM approval_patterns WHERE name = '稟議のみ（総務）';

  IF pat IS NULL THEN
    RAISE EXCEPTION
      '096 aborted: 承認パターン「稟議のみ（総務）」が存在しません。管理者パネル → パターン設定 で確認してください。既存: %',
      (SELECT string_agg(name, ' / ' ORDER BY name) FROM approval_patterns);
  END IF;

  /* Point at exactly one pattern — drop any earlier link so re-running cannot
     leave the form attached to two routes. */
  DELETE FROM form_template_patterns WHERE template_id = tpl AND pattern_id <> pat;

  INSERT INTO form_template_patterns (template_id, pattern_id)
  SELECT tpl, pat
   WHERE NOT EXISTS (
     SELECT 1 FROM form_template_patterns
      WHERE template_id = tpl AND pattern_id = pat);

  IF NOT EXISTS (SELECT 1 FROM approval_pattern_slots WHERE pattern_id = pat) THEN
    RAISE WARNING
      '096: 「稟議のみ（総務）」にスロットが未割当です。このままでは承認ステップが生成されず、申請が自動承認されます。パターン設定で承認スロットを割り当ててください。';
  END IF;
END $$;

DROP TABLE _remote_work_schema;
