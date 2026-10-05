/* ===========================================================================
   110: 休暇申請 — 半日有休 / ドロン1日制限 / 代休の出勤日 / 終了日の自動補完

   Five rules from the post-testing review of LEAVE_REQUEST:

     1. 有休の0.5日申請ができるようにする（AM休暇、PM休暇、全日休暇）
     2. ドロン休暇は1日でしか申請できない。2日間以上だとエラー
     3. 代休選択時は、いつ出勤分の代休かを必須入力とする
     4. デフォルトは開始日＝終了日が入る。2日以上の場合は申請者が修正する
     5. 開始時間・終了時間 は不要（取得単位が置き換える）

   Rule 4 is the `default_from` prop on 終了日 (DynamicForm.tsx); the rest is
   schema plus the half-day arithmetic in formValidation.ts.

   The live schema is the one 067 published, NOT 061 — 067 replaced the whole
   fields array and renamed 項目 → 休暇区分. That rename is why the half-day field
   below is 取得単位 and not 休暇区分: the name was already taken.

   ── 取得単位: ONE CONTROL THAT NAMES THE DAY ──────────────────────────────
   A half day may sit inside a multi-day range, so the record has to say WHICH
   end is the half, not merely that one of them is: 「午前休 / 2.5日」 on a
   three-day request does not tell an approver which day was short.

   An earlier draft solved that with two 区分 selects, one per end. It read
   badly — two dropdowns on every request including the single-day case where
   開始日 = 終了日 and the second one means nothing. So the choice is ONE select
   that names the day instead of the half:

     full   全日                 (the default — nothing to decide)
     start  午後から（半休）      -0.5
     end    午前まで（半休）      -0.5
     both   午後から・午前まで    -1.0

   The labels describe the LEAVE PERIOD, not a day. 「開始日を半休」 reads as
   nonsense on a one-day request; 「午後から」 is true at any length.

     7/01〜7/01  start  ->  0.5   (one day: 開始日 = 終了日, so this is 午後休)
     7/01〜7/01  end    ->  0.5   (…and this is 午前休)
     7/01〜7/03  full   ->  3
     7/01〜7/03  start  ->  2.5   (from noon on the 1st)
     7/01〜7/03  end    ->  2.5   (until noon on the 3rd)
     7/01〜7/03  both   ->  2.0

   AM-vs-PM on a single day survives: 「午後から」 on a single date IS 午後休 and
   「午前まで」 IS 午前休. Nothing the two-field draft could express is lost.

   A ONE-day span is the special case: the day named is the same day either way,
   so ANY half mode means 0.5 — `both` must not subtract twice and leave 0,
   which would read as "no leave taken". That rule lives in formValidation.ts,
   mirrored in StandardInput.tsx for the live display.

   ── WHY THE SUBTRACTION IS OPT-IN ────────────────────────────────────────
   date_diff_from / date_diff_to is GENERIC and shared by four templates
   (出張日数 in 002 / 010, 在宅 in 096, and this form). The 0.5 subtraction is
   driven by a NEW prop, half_mode_field, read only when a field sets it — so
   business-trip day counts are untouched. Ships with the
   backend change in services/formValidation.ts; the migration alone does
   nothing.

   ── WHY 有休-ONLY COSTS NOTHING ──────────────────────────────────────────
   取得単位 carries conditional_on leave_type = paid. A condition-hidden field is
   unregistered with keepValue:false on the client and skipped by the server, so
   its value never reaches applyComputedFormData for ドロン / 代休 / 特別休暇 /
   BD特別休暇. The half can only fire for 有休, with no second rule to maintain.

   ── WHY ドロン NEEDS NO NEW VALIDATION ENGINE ─────────────────────────────
   conditional_on gates whole FIELDS, not individual rules, so end_date cannot
   carry a doron-only rule. A hidden + conditional + computed number can:
   doron_days_check computes the same date span and carries validation.max = 1.
   `hidden:true` renders nothing but stays registered and validated, and the
   server recomputes the span itself, so the client is not trusted.
   validation.message is new in 110's backend change — the generated min/max
   wording is English, and this message is read by applicants.

   ── HISTORY IS NOT REWRITTEN ─────────────────────────────────────────────
   Applications stay on the version they were submitted under. Only versions
   with no applications are edited in place; a locked active version is
   superseded by a new one (the 097 / 106 / 107 / 108 pattern). This matters
   more here than usual: a new field on an old version merely renders empty, but
   a CHANGED 合計日数 would silently re-number already-approved leave — bug 058
   inverted. Removing 開始時間/終了時間 is safe for the same reason: old
   applications keep both the fields and their stored values.

   ── RE-RUNNING OVER AN EARLIER DRAFT OF 110 ──────────────────────────────
   Two earlier drafts of this file were run on dev databases before release:
   one shipped a single `day_portion` select, the next shipped `start_portion`
   + `end_portion`. The transform removes all three names and strips the props
   they set on 合計日数, so a database that ran either draft converges on the
   same schema as a fresh one. To re-apply after a draft:
     DELETE FROM schema_migrations WHERE id = '110_leave_request_half_day.sql';
   then npm run migrate.
   =========================================================================== */

BEGIN;

/* ── 1. The three new fields ───────────────────────────────────────────────── */
/* LAYOUT: each date sits directly beside its own 区分, four quarter spans on one
   row — 開始日 | 開始日区分 | 終了日 | 終了日区分 — so the pairing is visible at a
   glance and nothing is buried. 合計日数 then gets its own line as the result. */

CREATE TEMP TABLE _lv_new AS
SELECT
  /* 取得単位 — which END of the range is a half day. ONE control, defaulting to
     全日, so an applicant taking a normal full day sees nothing to decide; the
     half-day choice is there only when they want it.

     THE LABELS DESCRIBE THE LEAVE PERIOD, NOT A DAY. An earlier draft said
     「開始日を半休」/「終了日を半休」, which reads as nonsense on a one-day request —
     「First day half」 when there is only one day. 「午後から」/「午前まで」 is a
     statement about when the leave starts and ends, and it is true at any length:

       one day   午後から  = that afternoon off   (= 午後休)
       one day   午前まで  = that morning off     (= 午前休)
       3 days    午後から  = starts at noon on the 1st, so the 1st is the half
       3 days    午前まで  = ends at noon on the 3rd, so the 3rd is the half

     So it stays unambiguous for the approver — who also sees 開始日, 終了日 and
     合計日数 beside it — without needing wording that only fits a date range. */
  '{
     "name": "half_mode", "label": "取得単位", "label_en": "Day Portion",
     "type": "select", "required": true, "default_value": "full",
     "col_span": "half",
     "conditional_on": { "field": "leave_type", "equals": "paid" },
     "options": [
       { "value": "full",  "label_ja": "全日",                 "label_en": "Full day(s)" },
       { "value": "start", "label_ja": "午後から（半休）",     "label_en": "From the afternoon (half)" },
       { "value": "end",   "label_ja": "午前まで（半休）",     "label_en": "Until midday (half)" },
       { "value": "both",  "label_ja": "午後から・午前まで",   "label_en": "From afternoon, until midday" }
     ]
   }'::jsonb AS half_mode,

  /* 出勤日 — which worked day this 代休 repays. 代休 only, and required. */
  '{
     "name": "compensatory_work_date", "label": "出勤日（代休対象）",
     "label_en": "Worked Date", "type": "date", "required": true,
     "col_span": "third",
     "conditional_on": { "field": "leave_type", "equals": "compensatory" },
     "helper_text": "いつ出勤した分の代休かを選択してください"
   }'::jsonb AS workdate,

  /* ドロン休暇 = 1日のみ. Never rendered; exists so the span carries a rule. */
  '{
     "name": "doron_days_check", "label": "ドロン休暇日数",
     "type": "number", "computed": true, "hidden": true,
     "date_diff_from": "start_date", "date_diff_to": "end_date",
     "conditional_on": { "field": "leave_type", "equals": "doron" },
     "validation": {
       "max": 1,
       "message": "ドロン休暇は1日のみ申請できます。2日以上に分けて申請してください。"
     }
   }'::jsonb AS doron;


/* ── 2. The transform ─────────────────────────────────────────────────────── */
/* One pass over the schema, doing all of it, so canonical and versions
   cannot drift apart. jsonb_agg over an empty array yields NULL and would
   violate the NOT NULL on schema_definition, so every jsonb_set is wrapped in
   COALESCE(..., original) — the guard migrations 082 / 085 established. */
CREATE OR REPLACE FUNCTION _lv110(schema JSONB) RETURNS JSONB AS $fn$
DECLARE
  f_half     JSONB;
  f_workdate JSONB;
  f_doron    JSONB;
BEGIN
  SELECT half_mode, workdate, doron
    INTO f_half, f_workdate, f_doron
    FROM _lv_new;

  IF jsonb_typeof(schema -> 'fields') <> 'array' THEN
    RETURN schema;
  END IF;

  /* NO early-return "already ran" gate here, deliberately.

     The usual idiom (106/108) bails out when the new field name is already
     present. That makes the migration re-runnable but also FROZEN: a change to
     a label or an option list never reaches a database that ran an earlier
     draft, which is exactly what happened while this file was being written —
     the labels were corrected and the dry-run kept printing the old ones.

     Instead the transform is idempotent BY CONSTRUCTION: both passes below
     filter out the fields they are about to add and then re-add them from
     _lv_new, and 合計日数 has its props stripped before they are re-applied.
     Running it twice gives the same result as running it once, and running it
     after an edit picks the edit up. */

  /* 2a. Rebuild period_group's children in reading order:

           開始日 | 終了日 | 合計日数     (3 x third — one full row)
           取得単位                       (its own line, 有休 only)

         THREE `third` spans is the width 102 chose for this row, and it is the
         width the date pickers actually need: a 開始日/終了日 control carries an
         icon, the text, a clear button and a chevron, and at `quarter` the date
         itself was clipped to 「2026/1(」.

         取得単位 sits on its own line rather than beside the dates for two
         reasons: it has helper text, which pushed it out of line with the date
         controls next to it; and it is the only optional decision here, so an
         applicant taking a normal full day never has to look past the row above.

         Built by listing the children explicitly rather than by re-sorting,
         because `fld` is a FROM-clause column here and a derived table
         referencing it would be an invalid two-level correlation. The trailing
         "everything else" branch preserves any field a later migration adds —
         and is what DROPS 開始時間 / 終了時間, plus `day_portion` /
         `start_portion` / `end_portion` if an earlier draft created them. */
  schema := COALESCE(
    jsonb_set(schema, '{fields}', (
      SELECT jsonb_agg(
               CASE
                 WHEN fld->>'name' = 'period_group'
                      AND jsonb_typeof(fld->'fields') = 'array'
                 THEN COALESCE(jsonb_set(fld, '{fields}',
                        COALESCE((
                          SELECT jsonb_agg(kid || '{"col_span": "third"}'::jsonb)
                            FROM jsonb_array_elements(fld->'fields') AS k1(kid)
                           WHERE kid->>'name' = 'start_date'
                        ), '[]'::jsonb)
                        /* 終了日 gains default_from: most leave is a single day,
                           so 開始日 seeds it and the applicant only touches it
                           for a longer range. The effect lives in DynamicForm.tsx
                           and writes only when 終了日 is empty or now earlier
                           than 開始日. */
                        || COALESCE((
                          SELECT jsonb_agg(kid
                                   || '{"col_span": "third"}'::jsonb
                                   || '{"default_from": "start_date"}'::jsonb)
                            FROM jsonb_array_elements(fld->'fields') AS k2(kid)
                           WHERE kid->>'name' = 'end_date'
                        ), '[]'::jsonb)
                        /* 合計日数, reading 取得単位. Props from earlier drafts
                           are stripped so a dev database converges. */
                        || COALESCE((
                          SELECT jsonb_agg((kid - 'half_day_field'
                                                - 'portion_from_field'
                                                - 'portion_to_field')
                                   || '{"half_mode_field": "half_mode"}'::jsonb
                                   || '{"col_span": "third"}'::jsonb)
                            FROM jsonb_array_elements(fld->'fields') AS k3(kid)
                           WHERE kid->>'name' = 'total_days'
                        ), '[]'::jsonb)
                        || jsonb_build_array(f_half)
                        /* anything else, in its original order */
                        || COALESCE((
                          SELECT jsonb_agg(kid ORDER BY kord)
                            FROM jsonb_array_elements(fld->'fields')
                                 WITH ORDINALITY AS k4(kid, kord)
                           WHERE kid->>'name' NOT IN (
                             'start_date', 'end_date', 'total_days',
                             'start_time', 'end_time', 'half_mode',
                             'day_portion', 'start_portion', 'end_portion')
                        ), '[]'::jsonb)
                      ), fld)
                 ELSE fld
               END
               ORDER BY ord)
        FROM jsonb_array_elements(schema->'fields') WITH ORDINALITY AS t(fld, ord)
    )),
    schema);

  /* 2b. Top level: 出勤日 right after 休暇区分 (it is not part of the leave
         period — it is the day that earned it), and the ドロン gate at the end
         where an invisible field belongs. A derived table is fine here because
         `schema` is a plpgsql variable, not a FROM-clause column. Positions are
         scaled x10 so the inserted row can sit between two of them. */
  schema := COALESCE(
    jsonb_set(schema, '{fields}', (
      SELECT COALESCE(jsonb_agg(c ORDER BY cord), '[]'::jsonb)
        FROM (
          SELECT fld AS c, (ord * 10)::numeric AS cord
            FROM jsonb_array_elements(schema->'fields') WITH ORDINALITY AS t(fld, ord)
           /* Dropped so the appends below cannot duplicate them on a database
              that ran the earlier draft of this file. */
           WHERE fld->>'name' NOT IN ('compensatory_work_date', 'doron_days_check')
          UNION ALL
          SELECT f_workdate, (COALESCE((
            SELECT MIN(ord)
              FROM jsonb_array_elements(schema->'fields') WITH ORDINALITY AS t2(fld2, ord)
             WHERE fld2->>'name' = 'leave_type'
          ), 0) * 10 + 5)::numeric
          UNION ALL
          SELECT f_doron, 9999::numeric
        ) AS ordered
    )),
    schema);

  RETURN schema;
END;
$fn$ LANGUAGE plpgsql;


/* Canonical row. */
UPDATE form_templates
   SET schema_definition = _lv110(schema_definition), updated_at = NOW()
 WHERE code = 'LEAVE_REQUEST';

/* Every version NOT locked to an application. */
UPDATE form_template_versions ftv
   SET schema_definition = _lv110(ftv.schema_definition)
  FROM form_templates ft
 WHERE ft.code = 'LEAVE_REQUEST' AND ftv.template_id = ft.id
   AND NOT EXISTS (SELECT 1 FROM applications a WHERE a.template_version_id = ftv.id);


/* ── 3. If the ACTIVE version is locked, publish a new one ────────────────── */
DO $$
DECLARE
  tpl UUID; canon JSONB; canon_settle JSONB;
  act_id UUID; act_schema JSONB; next_no INT;
BEGIN
  SELECT id, schema_definition, settlement_schema
    INTO tpl, canon, canon_settle
    FROM form_templates WHERE code = 'LEAVE_REQUEST';
  IF tpl IS NULL THEN RETURN; END IF;

  SELECT id, schema_definition INTO act_id, act_schema
    FROM form_template_versions
   WHERE template_id = tpl AND is_active = TRUE LIMIT 1;
  IF act_id IS NULL OR act_schema = canon THEN RETURN; END IF;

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
          '半日有休（取得単位）/ ドロン1日制限 / 代休の出勤日 / 終了日の自動補完 / 開始時間・終了時間を削除 / 110');

  RAISE NOTICE '110: v% を発行しました（旧版は申請が参照しているため保持）。', next_no;
END $$;

DROP FUNCTION _lv110(JSONB);
DROP TABLE _lv_new;


/* ── 4. PROOF ──────────────────────────────────────────────────────────────
   In BOTH the canonical row and the ACTIVE version:
     half_mode / compensatory_work_date / doron_days_check   = 1 each
     合計日数 wired to 取得単位                                = 1
     終了日 carrying default_from                             = 1
     start_time / end_time / earlier drafts fields            = 0
   Counts span top level AND group children, since the fields live at both
   depths. */
WITH leaves AS (
  SELECT 'canonical' AS where_, fld AS f
    FROM form_templates t, jsonb_array_elements(t.schema_definition->'fields') AS a(fld)
   WHERE t.code = 'LEAVE_REQUEST'
  UNION ALL
  SELECT 'canonical', kid
    FROM form_templates t, jsonb_array_elements(t.schema_definition->'fields') AS a(fld),
         jsonb_array_elements(a.fld->'fields') AS b(kid)
   WHERE t.code = 'LEAVE_REQUEST' AND jsonb_typeof(a.fld->'fields') = 'array'
  UNION ALL
  SELECT 'active_version', fld
    FROM form_templates t
    JOIN form_template_versions v ON v.template_id = t.id AND v.is_active,
         jsonb_array_elements(v.schema_definition->'fields') AS a(fld)
   WHERE t.code = 'LEAVE_REQUEST'
  UNION ALL
  SELECT 'active_version', kid
    FROM form_templates t
    JOIN form_template_versions v ON v.template_id = t.id AND v.is_active,
         jsonb_array_elements(v.schema_definition->'fields') AS a(fld),
         jsonb_array_elements(a.fld->'fields') AS b(kid)
   WHERE t.code = 'LEAVE_REQUEST' AND jsonb_typeof(a.fld->'fields') = 'array'
)
SELECT where_,
       count(*) FILTER (WHERE f->>'name' = 'half_mode')              AS half_mode,
       count(*) FILTER (WHERE f->>'name' = 'compensatory_work_date') AS work_date,
       count(*) FILTER (WHERE f->>'name' = 'doron_days_check')       AS doron_gate,
       count(*) FILTER (WHERE f->>'half_mode_field' = 'half_mode')   AS days_wired,
       count(*) FILTER (WHERE f->>'default_from' = 'start_date')     AS end_seeded,
       count(*) FILTER (WHERE f->>'name' IN ('start_time','end_time','day_portion',
                                             'start_portion','end_portion'))
                                                                     AS leftovers
  FROM leaves
 GROUP BY where_
 ORDER BY where_;

COMMIT;
