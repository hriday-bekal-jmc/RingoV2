/* ===========================================================================
   097: カラー印刷 (COLOR_PRINT) form template — NEW

   Category (from the spec sheet): 稟議のみ, カラー印刷. The approval pattern wired
   at the bottom is 「稟議のみ（総務要承認）」 (6 承認 slots), the same route
   始末書 and 備品／消耗品購入申請 use.

   Workflow pattern_id = 1: approval only. No settlement phase, no money, so it
   never enters the 精算 route and never reaches 精算管理 — 稟議承認済 goes
   straight to 完了.

   FROM THE SPEC SHEET, these are NOT form fields — RINGO already owns them and
   duplicating them would create two sources of truth:
     申請部署 -> the applicant's department
     申請日   -> applications.submitted_at, stamped on submit
     番号     -> applications.application_number (prefix CP)
     状況     -> applications.status

   DELIBERATELY OMITTED (struck through on the sheet):
     優先度 (指定なし) -> RINGO has no priority concept; nothing would read it.

   LAYOUT: one field per row, as requested. ページ数 is "third" rather than "full"
   only so the input renders as a small box like the reference screenshot — the
   next field is full-width, so ページ数 still occupies its own row on its own.

   件名 carries a real default_value (「カラー印刷」 is black text in the reference,
   i.e. a pre-filled value), whereas 用途's 「営業用チラシ」 is grey — a placeholder.
   The distinction matters: a default is submitted if untouched, a placeholder is
   never submitted at all.

   NOT IMPLEMENTED YET — the routing conditional from the sheet:
     「１万円未満なら5以降不要？　美容は5以降不要」
   「美容は5以降不要」 needs no new field (the applicant's department is already
   known), but 「１万円未満」 needs a COST to compare against and this form has no
   金額 — ページ数 alone cannot produce one without a per-page rate. Decide that
   before building the condition, because adding an amount field afterwards means
   a new form version. approval_conditions(template_id, pattern_id) already
   exists to hold the rule.

   Idempotent and re-runnable. Paste-safe: block comments only, no backslash
   meta-commands.
   =========================================================================== */

CREATE TEMP TABLE _color_print_schema AS SELECT '{
  "fields": [
    {
      "name":          "subject",
      "label":         "件名",
      "label_en":      "Subject",
      "type":          "text",
      "required":      true,
      "default_value": "カラー印刷",
      "col_span":      "full",
      "show_in_row":   true,
      "row_role":      "subject"
    },
    {
      "name":       "page_count",
      "label":      "ページ数",
      "label_en":   "Page Count",
      "type":       "number",
      "required":   true,
      "unit":       "ページ",
      "col_span":   "third",
      "validation": { "min": 1 }
    },
    {
      "name":       "copies",
      "label":      "部数",
      "label_en":   "Copies",
      "type":       "number",
      "required":   true,
      "unit":       "部",
      "col_span":   "third",
      "validation": { "min": 1 }
    },
    {
      "name":        "purpose",
      "label":       "用途",
      "label_en":    "Purpose",
      "type":        "text",
      "required":    true,
      "placeholder": "例）営業用チラシ",
      "col_span":    "full"
    },
    {
      "name":          "materials",
      "label":         "資料",
      "label_en":      "Materials",
      "type":          "file",
      "required":      false,
      "multiple":      true,
      "col_span":      "full",
      "file_category": "other",
      "helper_text":   "※営業用チラシや初めての印刷物は添付してください。定型的な印刷物は添付不要です。"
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
  'COLOR_PRINT',
  'Colour Printing Request',
  'カラー印刷',
  m.s,
  NULL,          /* 稟議のみ: no settlement schema at all */
  TRUE,
  FALSE,
  'copy',
  'warm',
  'from-sky-400 to-indigo-500',
  'カラー印刷を依頼する場合に申請してください。ページ数と用途を記入してください。',
  'Submit to request colour printing. State the page count and the purpose.',
  'CP',
  6
FROM _color_print_schema m
WHERE NOT EXISTS (SELECT 1 FROM form_templates WHERE code = 'COLOR_PRINT');


/* Initial active version */
INSERT INTO form_template_versions (template_id, version_number, schema_definition, settlement_schema, is_active, notes)
SELECT ft.id, 1, ft.schema_definition, ft.settlement_schema, TRUE, 'Initial version'
  FROM form_templates ft
 WHERE ft.code = 'COLOR_PRINT'
   AND NOT EXISTS (SELECT 1 FROM form_template_versions WHERE template_id = ft.id);


/* Re-running refreshes the canonical row so the form builder always matches this
   file. */
UPDATE form_templates ft
   SET schema_definition = m.s, updated_at = NOW()
  FROM _color_print_schema m
 WHERE ft.code = 'COLOR_PRINT';

/* Versions are refreshed ONLY where no application is locked to them. Seed
   migration, not a retrofit: a version with applications is the schema those
   applications were submitted under, and overwriting it wholesale is what
   migration 081 did wrong. Later field changes go through the form builder (new
   version, history intact) or a targeted jsonb patch like migration 058. */
UPDATE form_template_versions ftv
   SET schema_definition = m.s
  FROM form_templates ft, _color_print_schema m
 WHERE ft.code = 'COLOR_PRINT' AND ftv.template_id = ft.id
   AND NOT EXISTS (SELECT 1 FROM applications a WHERE a.template_version_id = ftv.id);


/* ── When the active version is LOCKED to applications, publish a new one ──────
   The refresh above deliberately skips any version an application points at: that
   version IS the schema those applications were submitted under. But skipping it
   leaves the form in a worse state than either outcome — the canonical row gains
   部数 while the version every NEW submission is built from does not, so the field
   simply never appears on the form.

   So: if the active version is out of step with the canonical row AND something is
   locked to it, deactivate it and publish the canonical schema as the next version.
   History keeps its own copy, new submissions get the current form.

   Idempotent: once the active version matches the canonical row this does nothing,
   so re-running the file cannot pile up versions.                              */
DO $$
DECLARE
  tpl        UUID;
  canon      JSONB;
  canon_settle JSONB;
  act_id     UUID;
  act_schema JSONB;
  next_no    INT;
BEGIN
  SELECT id, schema_definition, settlement_schema
    INTO tpl, canon, canon_settle
    FROM form_templates WHERE code = 'COLOR_PRINT';
  IF tpl IS NULL THEN RETURN; END IF;

  SELECT id, schema_definition INTO act_id, act_schema
    FROM form_template_versions
   WHERE template_id = tpl AND is_active = TRUE
   LIMIT 1;
  IF act_id IS NULL THEN RETURN; END IF;

  /* Already current — nothing to publish. */
  IF act_schema = canon THEN RETURN; END IF;

  /* Free to edit in place, and the UPDATE above already did. */
  IF NOT EXISTS (SELECT 1 FROM applications WHERE template_version_id = act_id) THEN
    RETURN;
  END IF;

  SELECT COALESCE(MAX(version_number), 0) + 1 INTO next_no
    FROM form_template_versions WHERE template_id = tpl;

  UPDATE form_template_versions SET is_active = FALSE WHERE template_id = tpl;

  INSERT INTO form_template_versions
    (template_id, version_number, schema_definition, settlement_schema, is_active, notes)
  VALUES
    (tpl, next_no, canon, canon_settle, TRUE,
     '部数を追加 / 件名を編集可に（097 再実行。旧版は申請が参照しているため保持）');

  RAISE NOTICE
    '097: v% を新しい有効バージョンとして発行しました（旧版 v% は申請が参照しているため保持）。',
    next_no, (SELECT version_number FROM form_template_versions WHERE id = act_id);
END $$;


/* ── Approval route: 「稟議のみ（総務要承認）」 ───────────────────────────────
   Fails LOUDLY if the pattern is missing. A 稟議のみ form with no approval
   pattern resolves to ZERO steps, and zero steps means
   finalizeStageWithoutApprovalSteps marks it COMPLETED on submit — the
   application would silently auto-approve itself. Never leave this unwired.  */
DO $$
DECLARE
  pat UUID;
  tpl UUID;
BEGIN
  SELECT id INTO tpl FROM form_templates    WHERE code = 'COLOR_PRINT';
  SELECT id INTO pat FROM approval_patterns WHERE name = '稟議のみ（総務要承認）';

  IF pat IS NULL THEN
    RAISE EXCEPTION
      '097 aborted: 承認パターン「稟議のみ（総務要承認）」が存在しません。管理者パネル → パターン設定 で確認してください。既存: %',
      (SELECT string_agg(name, ' / ' ORDER BY name) FROM approval_patterns);
  END IF;

  /* Exactly one route — drop any earlier link so re-running cannot attach two. */
  DELETE FROM form_template_patterns WHERE template_id = tpl AND pattern_id <> pat;

  INSERT INTO form_template_patterns (template_id, pattern_id)
  SELECT tpl, pat
   WHERE NOT EXISTS (
     SELECT 1 FROM form_template_patterns
      WHERE template_id = tpl AND pattern_id = pat);

  IF NOT EXISTS (SELECT 1 FROM approval_pattern_slots WHERE pattern_id = pat) THEN
    RAISE WARNING
      '097: 「稟議のみ（総務要承認）」にスロットが未割当です。このままでは承認ステップが生成されず、申請が自動承認されます。パターン設定で承認スロットを割り当ててください。';
  END IF;
END $$;

DROP TABLE _color_print_schema;
