/* ===========================================================================
   133: すべてのフォームに利用日を割り当てる

   132 reduced the pool to 出張伺い + 交通費精算. The requirement is broader:
   every form should warn about a duplicate on the same date — same form or
   across forms — while the model stays OPT-IN, so that what participates is
   stated rather than inferred.

   So this assigns the genuine 利用日 on every form, one at a time, and leaves
   OFF the handful that are not claims. Each is a decision, not a sweep:

   ── 割り当て（対象）───────────────────────────────────────────────────────
     住所変更届        変更（予定）日          単日
     通勤変更届        変更（予定）日          単日
     出張伺い          出発日〜帰着日          期間   （稟議・精算、旧名も）
     接待交際費        予定日 / 日付           単日   （稟議 / 精算明細）
     立替精算申請      立替予定日 / 購入日     単日   （稟議 / 精算明細）
     祝い金補助申請    お祝い実施日            単日
     有休・代休        開始日〜終了日          期間
                       出勤日（代休対象）      単日
     会議内容確認書    実施予定日 / 実施日     単日
     走行計算          日付（明細各行）        単日   （両フェーズ）
     事務所閉鎖等      日付 / 代休取得予定日   単日   （明細各行）
     PC持ち出し        持出予定日〜持戻予定日  期間
     レクリエーション  開催予定日 / 実施日     単日
     在宅勤務申請      開始日〜終了日          期間
     遅刻・早退        日付                    単日
     交通費精算        日付（明細各行）        単日   （132 で割当済み）

   ── 割り当てない（対象外のまま）─────────────────────────────────────────
     本人（申請者）誕生日   an attribute of the person; it never moves, so every
                            application landing on it would warn forever
     精算申請日             stamped with the filing date, like 申請日
     新規項目 ×2           leftover builder placeholders with no meaning
     出張伺いの明細日付     チェックイン/アウト, 日当の日付, その他経費の日付 —
                            all inside 出発日〜帰着日 already. Assigning them
                            would add redundant intervals and make the notice
                            list the same clash several times.

   Field names are matched PER TEMPLATE, never globally: start_date / end_date
   belong to 在宅勤務, 有休 and legacy 出張伺い at the same time, and a
   match-by-name-everywhere is exactly how an unrelated form gets dragged in.

   Every version, locked or not — same reasoning as 129-132: the prop adds no
   field and shows the applicant nothing, it only tells the reader how to read a
   value already there.

   Re-runnable: SET to a fixed value by field name.
   Paste-safe: block comments only, no backslash meta-commands.
   =========================================================================== */

BEGIN;

CREATE OR REPLACE FUNCTION _cc133(schema JSONB, marks JSONB) RETURNS JSONB AS $fn$
BEGIN
  IF schema IS NULL OR jsonb_typeof(schema -> 'fields') <> 'array' THEN
    RETURN schema;
  END IF;
  RETURN COALESCE(
    jsonb_set(schema, '{fields}', (
      SELECT jsonb_agg(
               CASE
                 WHEN f ->> 'type' = 'date' AND marks ? (f ->> 'name')
                 THEN f || jsonb_build_object('claim_date', marks ->> (f ->> 'name'))
                 WHEN jsonb_typeof(f -> 'fields') = 'array'
                 THEN COALESCE(jsonb_set(f, '{fields}', (
                        SELECT jsonb_agg(
                                 CASE WHEN k ->> 'type' = 'date' AND marks ? (k ->> 'name')
                                      THEN k || jsonb_build_object('claim_date', marks ->> (k ->> 'name'))
                                      ELSE k END ORDER BY kord)
                          FROM jsonb_array_elements(f -> 'fields') WITH ORDINALITY AS kk(k, kord)
                      )), f)
                 ELSE f
               END ORDER BY ford)
        FROM jsonb_array_elements(schema -> 'fields') WITH ORDINALITY AS ff(f, ford)
    )),
    schema);
END;
$fn$ LANGUAGE plpgsql IMMUTABLE;


DO $$
DECLARE r RECORD; marks JSONB;
BEGIN
  FOR r IN SELECT id, code FROM form_templates LOOP
    marks := CASE r.code
      WHEN 'ADDRESS_CHANGE'    THEN '{"change_date":"single"}'::jsonb
      WHEN 'COMMUTE_CHANGE'    THEN '{"change_date":"single"}'::jsonb
      /* legacy start_date/end_date kept: v1/v5/v9 use them and hold 15 applications */
      WHEN 'BUSINESS_TRIP'     THEN '{"departure_date":"start","return_date":"end",
                                      "start_date":"start","end_date":"end"}'::jsonb
      WHEN 'ENTERTAINMENT'     THEN '{"planned_date":"single","expense_date":"single"}'::jsonb
      WHEN 'EXPENSE_CLAIM'     THEN '{"expense_date":"single","purchase_date":"single"}'::jsonb
      WHEN 'IWAI_GRANT'        THEN '{"celebration_date":"single"}'::jsonb
      WHEN 'LEAVE_REQUEST'     THEN '{"start_date":"start","end_date":"end",
                                      "compensatory_work_date":"single"}'::jsonb
      WHEN 'MEETING_RECORD'    THEN '{"planned_date":"single","actual_date":"single"}'::jsonb
      WHEN 'MILEAGE'           THEN '{"drive_date":"single"}'::jsonb
      WHEN 'OFFICE_OVERTIME'   THEN '{"work_date":"single","compensatory_leave_date":"single"}'::jsonb
      WHEN 'PC_CHECKOUT'       THEN '{"checkout_start_date":"start","checkout_return_date":"end"}'::jsonb
      WHEN 'RECREATION'        THEN '{"event_date":"single","recreation_date":"single"}'::jsonb
      WHEN 'REMOTE_WORK'       THEN '{"start_date":"start","end_date":"end"}'::jsonb
      WHEN 'TARDINESS'         THEN '{"incident_date":"single"}'::jsonb
      WHEN 'TRANSPORT_EXPENSE' THEN '{"date":"single"}'::jsonb
      ELSE NULL
    END;
    CONTINUE WHEN marks IS NULL;

    UPDATE form_templates
       SET schema_definition = _cc133(schema_definition, marks),
           settlement_schema = _cc133(settlement_schema, marks),
           updated_at        = NOW()
     WHERE id = r.id;
    UPDATE form_template_versions
       SET schema_definition = _cc133(schema_definition, marks),
           settlement_schema = _cc133(settlement_schema, marks)
     WHERE template_id = r.id;
  END LOOP;
END $$;

DROP FUNCTION _cc133(JSONB, JSONB);


/* ── PROOF ─────────────────────────────────────────────────────────────────
   1. every active form carrying a real usage date now has one assigned
   2. 誕生日 / 精算申請日 / 新規項目 are still unassigned — the three that would
      warn on every repeat filing for a reason that is not a reason             */
WITH src AS (
  SELECT t.code, 'RINGI' AS ph, COALESCE(v.schema_definition, t.schema_definition) s
    FROM form_templates t LEFT JOIN form_template_versions v ON v.template_id=t.id AND v.is_active
   WHERE t.is_active
  UNION ALL
  SELECT t.code, 'SETTLE', COALESCE(v.settlement_schema, t.settlement_schema)
    FROM form_templates t LEFT JOIN form_template_versions v ON v.template_id=t.id AND v.is_active
   WHERE t.is_active
), leaves AS (
  SELECT code, ph, f FROM src, jsonb_array_elements(src.s -> 'fields') AS a(f)
   WHERE jsonb_typeof(src.s -> 'fields') = 'array'
     AND jsonb_typeof(a.f -> 'fields') IS DISTINCT FROM 'array'
  UNION ALL
  SELECT code, ph, kid FROM src, jsonb_array_elements(src.s -> 'fields') AS a(f),
         jsonb_array_elements(a.f -> 'fields') AS b(kid)
   WHERE jsonb_typeof(src.s -> 'fields') = 'array'
     AND jsonb_typeof(a.f -> 'fields') = 'array'
)
SELECT code, ph, f ->> 'name' AS field, f ->> 'label' AS label,
       COALESCE(f ->> 'claim_date', '-- off --') AS role
  FROM leaves WHERE f ->> 'type' = 'date'
 ORDER BY (f ->> 'claim_date' IS NULL), code, ph, field;

SELECT count(DISTINCT code) AS forms_in_the_pool
  FROM (
    SELECT t.code, f FROM form_templates t, jsonb_array_elements(t.schema_definition -> 'fields') AS a(f)
    UNION ALL
    SELECT t.code, kid FROM form_templates t, jsonb_array_elements(t.schema_definition -> 'fields') AS a(f),
           jsonb_array_elements(a.f -> 'fields') AS b(kid) WHERE jsonb_typeof(a.f -> 'fields') = 'array'
    UNION ALL
    SELECT t.code, f FROM form_templates t,
           jsonb_array_elements(COALESCE(t.settlement_schema,'{"fields":[]}'::jsonb) -> 'fields') AS a(f)
  ) q
 WHERE f ->> 'claim_date' IS NOT NULL;

COMMIT;
