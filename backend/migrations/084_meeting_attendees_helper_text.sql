-- Migration 084: MEETING_RECORD — fix 出席者 helper text.
--
-- The attendees helper referenced a non-existent control ("名前を直接追加").
-- The actual control is the "外部追加" button; external guests can now also be
-- renamed by clicking the chip (UserPickerInput change). Update the wording to
-- match. Plain string replace on the schema JSON (idempotent, covers both the
-- ringi and settlement attendees fields). Applied to canonical + all versions.

-- ── Canonical template ────────────────────────────────────────────────────────
UPDATE form_templates SET
  schema_definition = replace(
    schema_definition::text,
    '社外ゲストは下部の「名前を直接追加」から入力できます',
    '社外ゲストは「外部追加」ボタンから追加できます'
  )::jsonb,
  settlement_schema = CASE WHEN settlement_schema IS NULL THEN NULL ELSE replace(
    settlement_schema::text,
    '社外ゲストは下部の「名前を直接追加」から入力できます',
    '社外ゲストは「外部追加」ボタンから追加できます'
  )::jsonb END
WHERE code = 'MEETING_RECORD';

-- ── All versions (existing applications) ──────────────────────────────────────
UPDATE form_template_versions ftv SET
  schema_definition = replace(
    ftv.schema_definition::text,
    '社外ゲストは下部の「名前を直接追加」から入力できます',
    '社外ゲストは「外部追加」ボタンから追加できます'
  )::jsonb,
  settlement_schema = CASE WHEN ftv.settlement_schema IS NULL THEN NULL ELSE replace(
    ftv.settlement_schema::text,
    '社外ゲストは下部の「名前を直接追加」から入力できます',
    '社外ゲストは「外部追加」ボタンから追加できます'
  )::jsonb END
FROM form_templates ft
WHERE ftv.template_id = ft.id
  AND ft.code = 'MEETING_RECORD';
