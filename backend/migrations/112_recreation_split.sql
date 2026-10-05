/* ===========================================================================
   112: レクリエーション — 稟議/精算の分離・社内/社外人数・AI読み取りの導線

   Three rules from the post-testing review of RECREATION:

     1. 合計人数を、社内人数と社外人数と合計人数にする
     2. レクリエーション精算の領収書金額を入れるとき、AI自動をしてからでないと
        金額をいれれいないことが分かりにくい
     3. 承認待ち画面で精算時に申請時の金額、人数が表示されている

   ── RULE 3 IS A DATA-MODEL FAULT, NOT A DISPLAY BUG ──────────────────────
   The 稟議 and 精算 schemas were the SAME nine fields:

     actual_participants, actual_count, receipts, receipt_file, receipt_number,
     receipt_amount, receipt_total, final_subsidy, recreation_date

   Migration 041 defined them differently — 041:9-77 made 稟議 a PLAN (件名 /
   目的 / 開催日 / 開催場所 / 参加予定者 / 補助申請額) and 041:78+ made 精算 the
   ACTUALS. The canonical 稟議 schema was later overwritten with a copy of the
   settlement one. No migration in this repo does that, so it was almost
   certainly an edit saved through the form builder.

   So the approver could not see a 申請時 figure because there was no longer one:
   both phases stored the same field names, and on the two applications carrying
   settlement data both held the same value (1111 / 1111). extractRowPreview was
   working correctly — it was handed the same number twice.

   It broke something quieter too: 精算's copy_from still pointed at
   `planned_participants` and `event_date`, fields that no longer existed, so
   「申請内容をコピー」 silently copied nothing — the class of bug migration 058
   exists to prevent. Restoring the 稟議 fields revives it with no further change.

   ── WHAT MAKES THE ROW SHOW 申請時 → 精算時 ──────────────────────────────
   TWO paired numbers, which is exactly the cap rowPreview allows:

     参加人数   participant_count  ->  actual_count    (row_compare_with)
     補助申請額 subsidy_amount     ->  final_subsidy   (row_compare_with)

   `final_subsidy.row_compare_with` used to name `final_subsidy` — itself, in the
   other schema — which is why the pair was always identical. rowPreview skips a
   ringi field that a settlement field compares against and renders the pair
   amber when they differ (services/rowPreview.ts:209-217); it has simply never
   had two different numbers to show.

   ── RULE 1: 社内 / 社外 IS ALREADY IN THE DATA ───────────────────────────
   UserPickerInput stores a directory pick as { id, name, … } and a name typed
   into 「+ 外部追加」 as { name } with no id. 社内 = has an id, 社外 = does not.
   The two new props (count_internal_field / count_external_field) ship with this
   migration's backend change; `count_field` keeps meaning TOTAL so 同行者 and the
   other user_picker fields are untouched. 社外 is computed as the remainder, so
   the breakdown always adds up to the total.

   BOTH phases carry the breakdown. An earlier draft split it only in 精算, on the
   reasoning that 補助申請額 is 人数 × 2000 regardless of who attends — but an
   approver deciding on a 稟議 wants to see how many outsiders are being funded
   before approving, not only afterwards. 補助申請額 still multiplies the TOTAL, as
   the spec states (参加人数×2,000円); the split is shown, not charged differently.

   ── RULE 2: SIGNPOSTING, NOT A LOCK ──────────────────────────────────────
   金額 was never disabled. Applying the AI read OVERWRITES whatever is typed
   (AiFileReaderInput.tsx:197), so someone who types first watches their number be
   replaced and concludes the field cannot be used yet. Fixed with helper_text on
   both fields. Deliberately NOT locking 金額 until the AI has run: a receipt the
   OCR cannot read would then be unenterable, which is worse than the confusion.

   ── WHY A FULL REWRITE OF BOTH SCHEMAS ───────────────────────────────────
   110 and 111 patch individual fields because only a prop was wrong. Here the
   稟議 schema is wrong wholesale, so it is written out in full — as 041 did. A
   full assignment is also idempotent by definition, which is why this file needs
   no "already ran" gate (and 110 documents why such a gate is harmful anyway).

   ── HISTORY IS NOT REWRITTEN ─────────────────────────────────────────────
   v2 and v3 are both locked to applications (1 and 3). Canonical is updated, no
   locked version is touched, and v4 is published. The four existing applications
   keep rendering exactly as they do today; no stored form_data is rewritten.
   =========================================================================== */

BEGIN;

/* ── 1. 稟議 — the PLAN, restored to what 041 specified ───────────────────── */

UPDATE form_templates SET schema_definition = '{
  "fields": [
    {
      "name": "title", "label": "件名", "label_en": "Subject",
      "type": "text", "required": true,
      "placeholder": "例）2025年度 部署レクリエーション",
      "show_in_row": true, "row_role": "subject"
    },
    {
      "name": "purpose", "label": "目的", "label_en": "Purpose",
      "type": "textarea", "required": true
    },
    {
      "name": "event_date", "label": "開催予定日", "label_en": "Event Date",
      "type": "date", "required": true, "col_span": "third"
    },
    {
      "name": "venue", "label": "開催場所", "label_en": "Venue",
      "type": "text", "required": true, "col_span": "third"
    },
    {
      "name": "venue_address", "label": "開催場所住所", "label_en": "Venue Address",
      "type": "text", "required": false, "col_span": "third"
    },
    {
      "name": "planned_participants", "label": "参加予定者",
      "label_en": "Planned Participants",
      "type": "user_picker", "required": true,
      "count_field": "participant_count",
      "count_internal_field": "participant_count_internal",
      "count_external_field": "participant_count_external",
      "helper_text": "社員は検索して選択、社外の方は「+ 外部追加」で入力してください"
    },
    {
      "name": "participant_count_internal", "label": "社内予定人数",
      "label_en": "Planned Employees",
      "type": "number", "computed": true, "unit": "人", "col_span": "third"
    },
    {
      "name": "participant_count_external", "label": "社外予定人数",
      "label_en": "Planned External Guests",
      "type": "number", "computed": true, "unit": "人", "col_span": "third"
    },
    {
      "name": "participant_count", "label": "参加予定人数合計",
      "label_en": "Planned Participants Total",
      "type": "number", "computed": true, "unit": "人", "col_span": "third",
      "show_in_row": true, "row_role": "amount"
    },
    {
      "name": "subsidy_amount", "label": "補助申請額（上限）", "label_en": "Max Subsidy",
      "type": "number", "computed": true,
      "formula": "participant_count * 2000",
      "money": true, "col_span": "third",
      "show_in_row": true, "row_role": "amount", "amount_field": true,
      "helper_text": "参加予定人数 × 2,000円（自動計算）"
    }
  ]
}'::jsonb,
updated_at = NOW()
WHERE code = 'RECREATION';


/* ── 2. 精算 — the ACTUALS, now comparing back to the 稟議 ─────────────────── */

UPDATE form_templates SET settlement_schema = '{
  "fields": [
    {
      "name": "actual_participants", "label": "実際の参加者",
      "label_en": "Actual Participants",
      "type": "user_picker", "required": true,
      "copy_from": "planned_participants",
      "count_field": "actual_count",
      "count_internal_field": "actual_count_internal",
      "count_external_field": "actual_count_external",
      "helper_text": "社員は検索して選択、社外の方は「+ 外部追加」で入力してください"
    },
    {
      "name": "actual_count_internal", "label": "社内人数", "label_en": "Employees",
      "type": "number", "computed": true, "unit": "人", "col_span": "third"
    },
    {
      "name": "actual_count_external", "label": "社外人数", "label_en": "External Guests",
      "type": "number", "computed": true, "unit": "人", "col_span": "third"
    },
    {
      "name": "actual_count", "label": "合計人数", "label_en": "Total Participants",
      "type": "number", "computed": true, "unit": "人", "required": true,
      "col_span": "third",
      "show_in_row": true, "row_role": "amount",
      "row_compare_with": "participant_count"
    },
    {
      "name": "receipts", "label": "領収書", "label_en": "Receipts",
      "type": "repeat_group", "required": false, "min_rows": 0,
      "add_label": "領収書を追加", "add_label_en": "Add Receipt",
      "fields": [
        {
          "name": "receipt_file", "label": "領収書ファイル", "label_en": "Receipt File",
          "type": "ai_file_reader", "required": false,
          "file_category": "receipts",
          "target_amount_field": "receipt_amount",
          "helper_text": "先にAI読み取りを実行すると金額が自動入力されます"
        },
        {
          "name": "receipt_number", "label": "領収書番号", "label_en": "Receipt No.",
          "type": "text", "required": true, "auto_number": true,
          "placeholder": "例）001"
        },
        {
          "name": "receipt_amount", "label": "金額（円）", "label_en": "Amount",
          "type": "number", "money": true, "required": true,
          "validation": { "min": 0 },
          "helper_text": "AI読み取りを後から実行すると、入力済みの金額は上書きされます"
        }
      ]
    },
    {
      "name": "receipt_total", "label": "領収書合計", "label_en": "Receipt Total",
      "type": "number", "money": true, "computed": true, "required": false,
      "sum_field": "receipt_amount", "sum_target": "receipts"
    },
    {
      "name": "final_subsidy", "label": "補助金額", "label_en": "Final Subsidy Amount",
      "type": "number", "money": true, "computed": true, "required": true,
      "formula": "Math.min(actual_count * 2000, receipt_total)",
      "show_in_row": true, "row_role": "amount", "amount_field": true,
      "row_compare_with": "subsidy_amount",
      "helper_text": "合計人数 × 2,000円 と 領収書合計 の小さいほう（自動計算）"
    },
    {
      "name": "recreation_date", "label": "レクリエーション実施日",
      "label_en": "Recreation Date",
      "type": "date", "required": true, "copy_from": "event_date"
    }
  ]
}'::jsonb,
updated_at = NOW()
WHERE code = 'RECREATION';


/* ── 3. Versions ──────────────────────────────────────────────────────────── */

/* Any version NOT locked to an application tracks the canonical row. */
UPDATE form_template_versions ftv
   SET schema_definition = ft.schema_definition,
       settlement_schema = ft.settlement_schema
  FROM form_templates ft
 WHERE ft.code = 'RECREATION' AND ftv.template_id = ft.id
   AND NOT EXISTS (SELECT 1 FROM applications a WHERE a.template_version_id = ftv.id);

/* A locked active version is history — publish a new one instead. */
DO $$
DECLARE
  tpl UUID; canon JSONB; canon_settle JSONB;
  act_id UUID; act_schema JSONB; act_settle JSONB; next_no INT;
BEGIN
  SELECT id, schema_definition, settlement_schema
    INTO tpl, canon, canon_settle
    FROM form_templates WHERE code = 'RECREATION';
  IF tpl IS NULL THEN RETURN; END IF;

  SELECT id, schema_definition, settlement_schema
    INTO act_id, act_schema, act_settle
    FROM form_template_versions
   WHERE template_id = tpl AND is_active = TRUE LIMIT 1;
  IF act_id IS NULL THEN RETURN; END IF;
  IF act_schema = canon AND act_settle IS NOT DISTINCT FROM canon_settle THEN RETURN; END IF;

  /* Not locked — the UPDATE above already brought it in line. */
  IF NOT EXISTS (SELECT 1 FROM applications WHERE template_version_id = act_id) THEN
    RETURN;
  END IF;

  SELECT COALESCE(MAX(version_number), 0) + 1 INTO next_no
    FROM form_template_versions WHERE template_id = tpl;

  UPDATE form_template_versions SET is_active = FALSE WHERE template_id = tpl;
  INSERT INTO form_template_versions
    (template_id, version_number, schema_definition, settlement_schema, is_active, notes)
  VALUES (tpl, next_no, canon, canon_settle, TRUE,
          '稟議を計画フォームに復元 / 社内・社外人数 / 申請時→精算時の比較 / AI読み取りの注記 / 112');

  RAISE NOTICE '112: v% を発行しました（旧版は申請が参照しているため保持）。', next_no;
END $$;


/* ── 4. PROOF ──────────────────────────────────────────────────────────────
   For the canonical row and the ACTIVE version:
     稟議 and 精算 must no longer be the same field list
     the 稟議 must carry the PLAN fields and NO receipts
     both copy_from targets must now resolve to a real 稟議 field
     both compare targets must resolve to a real 稟議 field
     社内 / 社外 / 合計 must all exist in 精算 */
WITH src AS (
  SELECT 'canonical' AS where_, t.schema_definition AS r, t.settlement_schema AS s
    FROM form_templates t WHERE t.code = 'RECREATION'
  UNION ALL
  SELECT 'active_version', v.schema_definition, v.settlement_schema
    FROM form_templates t
    JOIN form_template_versions v ON v.template_id = t.id AND v.is_active
   WHERE t.code = 'RECREATION'
), names AS (
  SELECT src.where_, src.r, src.s,
         ARRAY(SELECT jsonb_array_elements(src.r->'fields')->>'name') AS rnames,
         ARRAY(SELECT jsonb_array_elements(src.s->'fields')->>'name') AS snames
    FROM src
)
SELECT where_,
       (rnames = snames)                                    AS schemas_identical,
       ('planned_participants' = ANY(rnames))               AS ringi_has_planned,
       ('event_date'           = ANY(rnames))               AS ringi_has_event_date,
       ('subsidy_amount'       = ANY(rnames))               AS ringi_has_budget,
       ('participant_count_internal' = ANY(rnames)
        AND 'participant_count_external' = ANY(rnames))     AS ringi_has_split,
       ('receipts'             = ANY(rnames))               AS ringi_has_receipts,
       ('actual_count_internal'= ANY(snames))               AS settle_has_internal,
       ('actual_count_external'= ANY(snames))               AS settle_has_external,
       (SELECT count(*) FROM jsonb_array_elements(s->'fields') f
         WHERE f->>'copy_from' IS NOT NULL
           AND NOT (f->>'copy_from' = ANY(rnames)))         AS dead_copy_from,
       (SELECT count(*) FROM jsonb_array_elements(s->'fields') f
         WHERE f->>'row_compare_with' IS NOT NULL
           AND NOT (f->>'row_compare_with' = ANY(rnames)))  AS dead_compare_with
  FROM names
 ORDER BY where_;

COMMIT;
