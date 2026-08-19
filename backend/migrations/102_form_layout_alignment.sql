/* ===========================================================================
   102: フォームのレイアウト整列 — col_span fixes so rows fill the width

   WHY
   Fields lay out in a 12-column grid that reflows greedily. A row of 3+3+4 leaves
   two columns spare, the next 3-wide field cannot fit, and it drops to a line of
   its own — 休暇申請 ended up with 終了時間 stranded on its own row under four
   fields. Nothing is broken, it just reads as a staircase.

   These are col_span changes only: no field is added, removed, renamed or
   revalued. Every listed row now sums to exactly 12.

   WHAT WAS AUDITED
   All 24 active templates, both phases, every field_group as its own grid. Rows
   holding a SINGLE half-width field were left alone — a 件名 at half width above a
   full-width textarea is normal, not ragged. Only rows that visibly break the grid
   are touched:

     COLOR_PRINT     ページ数 + 部数            8/12 -> 6+6
     COMMUTE_CHANGE  件名 + 変更（予定）日        9/12 -> 6+6
     ENTERTAINMENT   予定日 + 概算金額 + 人数     9/12 -> 4+4+4
     IWAI_GRANT      誕生日 + 実施日             6/12 -> 6+6
     LEAVE_REQUEST   件名 + 休暇区分            10/12 -> 6+6
     LEAVE_REQUEST   開始日/終了日/合計日数        -> 4+4+4, 開始時間/終了時間 -> 6+6
     MEETING_RECORD  実施日 + 場所              9/12 -> 6+6 (both phases)
     MEETING_RECORD  明細 + 金額 (3科目)         9/12 -> 6+6 each
     ONBOARDING      経路 定期代                11/12 -> 定期代 to a third
     TARDINESS       日付 + 時刻                6/12 -> 6+6

   A gap that must be KEPT (a field deliberately alone on half a row) is expressed
   with the new `spacer` layout field in the form builder rather than by leaving the
   grid short — 空白 in the palette. That makes the emptiness deliberate instead of
   emergent, and it survives someone reordering the fields around it.

   Applied to the canonical row AND every version: this is presentation, so an old
   application rendering tidily is a fix, not a rewrite of what it said. Nothing in
   form_data is read or changed.

   Re-runnable — it sets values rather than toggling them. Paste-safe: block
   comments only, no backslash meta-commands.
   =========================================================================== */

/* One place that knows how to reach a field, whether it sits at the top level or
   inside a field_group. Written as a function because the same walk is needed for
   form_templates and for every row of form_template_versions, and a copy-pasted
   jsonb_agg is where the two would drift. Dropped at the end of the file. */
CREATE OR REPLACE FUNCTION ringo_set_col_spans(schema jsonb, fixes jsonb)
RETURNS jsonb AS $$
DECLARE
  new_fields jsonb;
BEGIN
  IF schema IS NULL OR jsonb_typeof(schema->'fields') <> 'array' THEN
    RETURN schema;
  END IF;

  SELECT jsonb_agg(
           CASE
             WHEN f->>'type' = 'field_group' AND jsonb_typeof(f->'fields') = 'array' THEN
               jsonb_set(f, '{fields}', COALESCE((
                 SELECT jsonb_agg(
                          CASE WHEN fixes ? (c->>'name')
                               THEN jsonb_set(c, '{col_span}', fixes -> (c->>'name'))
                               ELSE c END
                          ORDER BY cord)
                   FROM jsonb_array_elements(f->'fields') WITH ORDINALITY AS e2(c, cord)
               ), f->'fields'))
             WHEN fixes ? (f->>'name') THEN
               jsonb_set(f, '{col_span}', fixes -> (f->>'name'))
             ELSE f
           END
           ORDER BY ord)
    INTO new_fields
    FROM jsonb_array_elements(schema->'fields') WITH ORDINALITY AS e(f, ord);

  /* An empty fields array makes jsonb_agg return NULL, which would violate NOT NULL. */
  RETURN COALESCE(jsonb_set(schema, '{fields}', COALESCE(new_fields, schema->'fields')), schema);
END;
$$ LANGUAGE plpgsql IMMUTABLE;


/* code -> { field_name: col_span }. Adding a future fix is one line here. */
CREATE TEMP TABLE _layout_fixes (code TEXT PRIMARY KEY, fixes JSONB);
INSERT INTO _layout_fixes VALUES
  /* ページ数 + 部数 -> two halves. */
  ('COLOR_PRINT',    '{"page_count":"half","copies":"half"}'),

  /* 件名(auto=6) + 変更（予定）日(3) = 9. */
  ('COMMUTE_CHANGE', '{"change_date":"half"}'),

  /* 予定日 + 概算金額 + 参加予定人数 = 9 -> three thirds. */
  ('ENTERTAINMENT',  '{"planned_date":"third","estimated_amount":"third","attendee_count":"third"}'),

  /* 誕生日 + お祝い実施日 = 6 -> two halves. */
  ('IWAI_GRANT',     '{"applicant_birthday":"half","celebration_date":"half"}'),

  /* 件名(6) + 休暇区分(4) = 10 -> 6+6. Inside 日時・時間 the five quarters filled row one and
     stranded 終了時間 alone: 開始日/終了日/合計日数 become thirds, the two times become halves. */
  ('LEAVE_REQUEST',  '{"leave_type":"half",
                       "start_date":"third","end_date":"third","total_days":"third",
                       "start_time":"half","end_time":"half"}'),

  /* 実施日(3)+場所(6)=9 in both phases, and every 明細(6)+金額(3) pair = 9. */
  ('MEETING_RECORD', '{"planned_date":"half","actual_date":"half","location":"half",
                       "estimated_amount":"half",
                       "meeting_fee_detail":"half","meeting_fee_amount":"half",
                       "entertainment_fee_detail":"half","entertainment_fee_amount":"half",
                       "other_fee_detail":"half","other_fee_amount":"half",
                       "total_amount":"half","recipient_name":"half"}'),

  /* Each 経路 is 交通機関(4)+区間(4)+定期代(3) = 11. The 定期代 becomes a third. */
  ('ONBOARDING',     '{"route1_quarterly_pass":"third","route2_quarterly_pass":"third",
                       "route3_quarterly_pass":"third","housing_allowance":"half",
                       "current_address":"half","registered_address":"half"}'),

  /* 件名(auto=6)+遅刻(3)+早退(3) already fills row one, which left 日付(3)+時刻(3) at 6/12 on
     row two. Widening the pair fills it. */
  ('TARDINESS',      '{"incident_date":"half","actual_time":"half"}');


UPDATE form_templates ft
   SET schema_definition = ringo_set_col_spans(ft.schema_definition, x.fixes),
       settlement_schema = ringo_set_col_spans(ft.settlement_schema, x.fixes),
       updated_at = NOW()
  FROM _layout_fixes x
 WHERE ft.code = x.code;

UPDATE form_template_versions v
   SET schema_definition = ringo_set_col_spans(v.schema_definition, x.fixes),
       settlement_schema = ringo_set_col_spans(v.settlement_schema, x.fixes)
  FROM form_templates ft, _layout_fixes x
 WHERE ft.code = x.code AND v.template_id = ft.id;


DROP TABLE _layout_fixes;
DROP FUNCTION ringo_set_col_spans(jsonb, jsonb);
