/* ===========================================================================
   136 — 通勤変更届: every combination of 電車通勤 and 車・自転車・徒歩

   The form only knew 電車 → 電車: both sides were required train-route tables, and
   the 距離別通勤手当 (114) was shown but never paid — a car commuter had to invent a
   train route to submit at all. The spec's six cases:

     電車通勤        → 電車通勤
     電車通勤        → 車・自転車・徒歩
     車・自転車・徒歩 → 車・自転車・徒歩
     車・自転車・徒歩 → 電車通勤
     電車通勤        → 車・自転車・徒歩   で日数により上限の境となるケース
     車・自転車・徒歩 → 電車通勤          で日数により上限の境となるケース

   The last two are not new modes: they are the same switches, chosen so that how
   the month's days split decides whether the TOTAL reaches 支給上限額.

   ── THE CALCULATION (confirmed with the requester) ────────────────────────────
   Each side's monthly amount is EITHER its 定期代 (floor of 3ヶ月 ÷ 3) OR its
   距離別通勤手当. Each half is prorated by working days and rounded up, and the TOTAL
   is capped:

     支給額 = min( ceil((old_monthly + _old_allowance) × 変更前の日数 ÷ 所定労働日数)
                 + ceil((new_monthly + _new_allowance) × 変更後の日数 ÷ 所定労働日数),
                   支給上限額 )

   The formula language has no `if`, so it never chooses: exactly one term per side
   is non-zero. `old_monthly` is the sum of a route table hidden unless that side is
   電車 (sums skip hidden fields, and an empty sum is now 0 — formValidation.ts).
   `_old_allowance` is resolved server-side and is 0 unless that side is
   車/自転車/徒歩 (commuteRates.sideAllowance). For 電車 → 電車 both allowances are 0
   and this is exactly the 114 formula.

   ── VERSIONS (the 114/117/120 pattern) ─────────────────────────────────────────
   This CHANGES WHAT IS PAID, so applications already submitted must keep the version
   they were filed under. Versions no application references are rewritten in place;
   if the active version IS referenced, a new version is issued and the old one kept.

   Surgical, not a schema replacement: the existing route tables, labels and widths
   are carried over as they are, so any edits made in the form builder survive.

   Re-runnable: a schema that already has `old_mode` is left untouched.
   Paste-safe: block comments only, no backslash meta-commands.
   =========================================================================== */

BEGIN;

CREATE OR REPLACE FUNCTION _cc136_side(grp JSONB, side TEXT) RETURNS JSONB AS $fn$
/* Rebuild one side's group (side = 'old' | 'new'): a mode select first, the existing
   train fields shown only for 電車, then the distance fields shown only for
   車/自転車/徒歩. */
DECLARE
  jp        TEXT := CASE side WHEN 'old' THEN '変更前' ELSE '変更後' END;
  en        TEXT := CASE side WHEN 'old' THEN 'Before' ELSE 'After' END;
  train     JSONB := jsonb_build_object('conditional_on',
                       jsonb_build_object('field', side || '_mode', 'equals', 'TRAIN'));
  distance  JSONB := jsonb_build_object('conditional_on',
                       jsonb_build_object('field', side || '_mode',
                                          'equals', '["DRIVE","BICYCLE","WALK"]'::jsonb));
  kept      JSONB;
BEGIN
  IF jsonb_typeof(grp->'fields') IS DISTINCT FROM 'array' THEN RETURN grp; END IF;

  /* Every field already in the group, each made 電車-only. */
  SELECT COALESCE(jsonb_agg(k || train ORDER BY kord), '[]'::jsonb)
    INTO kept
    FROM jsonb_array_elements(grp->'fields') WITH ORDINALITY AS a(k, kord);

  RETURN grp
    || jsonb_build_object('label', jp || 'の通勤', 'label_en', en || ' change')
    || jsonb_build_object('fields',
         jsonb_build_array(jsonb_build_object(
           'name', side || '_mode', 'type', 'select', 'required', true,
           'label', jp || 'の通勤手段', 'label_en', en || ': commute mode',
           'col_span', 'third', 'default_value', 'TRAIN',
           'options', '[
              {"value": "TRAIN",   "label_ja": "電車通勤", "label_en": "Train"},
              {"value": "DRIVE",   "label_ja": "車",       "label_en": "Car"},
              {"value": "BICYCLE", "label_ja": "自転車",   "label_en": "Bicycle"},
              {"value": "WALK",    "label_ja": "徒歩",     "label_en": "Walking"}
           ]'::jsonb))
         || kept
         || jsonb_build_array(
              jsonb_build_object(
                'name', side || '_home_address', 'type', 'text', 'required', false,
                'label', jp || 'の自宅住所', 'label_en', en || ': home address',
                'col_span', 'full', 'placeholder', '例）高知県高知市○○町1-2-3',
                'helper_text', '通勤距離の自動取得に使用します。保存されるのはこの申請内のみです。') || distance,
              jsonb_build_object(
                'name', side || '_distance_lookup', 'type', 'distance_lookup', 'required', false,
                'label', '通勤距離の取得', 'label_en', 'Fetch Distance', 'col_span', 'third',
                'source_address_field',  side || '_home_address',
                'source_mode_field',     side || '_mode',
                'target_distance_field', side || '_distance') || distance,
              jsonb_build_object(
                'name', side || '_distance', 'type', 'number', 'required', true,
                'decimal', true, 'unit', 'km', 'validation', '{"min": 0}'::jsonb,
                'label', '自宅から会社までの距離', 'label_en', 'Distance from Home to Office',
                'col_span', 'third') || distance,
              jsonb_build_object(
                'name', side || '_allowance', 'type', 'number', 'computed', true, 'money', true,
                'formula', '_' || side || '_allowance',
                'label', '通勤手当（距離別）', 'label_en', 'Distance Allowance', 'col_span', 'third',
                'helper_text', '勤務地と通勤距離から自動計算されます') || distance
            ));
END;
$fn$ LANGUAGE plpgsql;


CREATE OR REPLACE FUNCTION _cc136(schema JSONB) RETURNS JSONB AS $fn$
DECLARE out JSONB;
BEGIN
  IF jsonb_typeof(schema->'fields') IS DISTINCT FROM 'array' THEN RETURN schema; END IF;
  IF schema::text LIKE '%"old_mode"%' THEN RETURN schema; END IF;       /* already applied */

  SELECT COALESCE(jsonb_agg(
           CASE fld->>'name'
             /* 1. 支給額: each side's 定期代 OR 距離別通勤手当, prorated; total capped. */
             WHEN 'change_period_group' THEN
               CASE WHEN jsonb_typeof(fld->'fields') = 'array' THEN
                 fld || jsonb_build_object('fields', (
                   SELECT COALESCE(jsonb_agg(
                            CASE WHEN k->>'name' = 'payment_amount'
                            THEN k || jsonb_build_object(
                                   'formula',
                                   'Math.min(Math.ceil((old_monthly + _old_allowance) * days_before_change / Math.max(scheduled_work_days, 1)) + Math.ceil((new_monthly + _new_allowance) * days_after_change / Math.max(scheduled_work_days, 1)), _commute_cap)',
                                   'helper_text',
                                   '変更前・変更後それぞれの月額（電車通勤は定期代÷3、車・自転車・徒歩は距離別通勤手当）を所定労働日数で日割りした合計です。勤務地の支給上限額が適用されます（自動計算）。')
                            ELSE k END ORDER BY kord), '[]'::jsonb)
                     FROM jsonb_array_elements(fld->'fields') WITH ORDINALITY AS a(k, kord)))
               ELSE fld END
             /* 2. Each side gets its mode select and distance fields. */
             WHEN 'old_route_group' THEN _cc136_side(fld, 'old')
             WHEN 'new_route_group' THEN _cc136_side(fld, 'new')
             /* 3. The pass receipt only means something when the NEW commute is 電車. */
             WHEN 'public_transport_group' THEN
               fld || '{"conditional_on": {"field": "new_mode", "equals": "TRAIN"}}'::jsonb
             ELSE fld
           END ORDER BY ord), '[]'::jsonb)
    INTO out
    FROM jsonb_array_elements(schema->'fields') WITH ORDINALITY AS t(fld, ord)
   /* 4. The single-distance group and its context field are replaced by the per-side
         fields above. */
   WHERE fld->>'name' NOT IN ('other_commute_group', '_commute_allowance');

  /* 5. Declare the two new context values — without them the whitelist strips the
        server's numbers and the formula silently reads 0 (the 114 lesson). */
  out := out || '[
    {"name": "_old_allowance", "label": "変更前の距離別通勤手当（基準額）",
     "type": "number", "computed": true, "money": true, "hidden": true,
     "helper_text": "変更前の通勤手段・距離から決定される基準額です"},
    {"name": "_new_allowance", "label": "変更後の距離別通勤手当（基準額）",
     "type": "number", "computed": true, "money": true, "hidden": true,
     "helper_text": "変更後の通勤手段・距離から決定される基準額です"}
  ]'::jsonb;

  RETURN jsonb_set(schema, '{fields}', out);
END;
$fn$ LANGUAGE plpgsql;


UPDATE form_templates
   SET schema_definition = _cc136(schema_definition), updated_at = NOW()
 WHERE code = 'COMMUTE_CHANGE';

/* Versions nothing is locked to can simply be brought up to date. */
UPDATE form_template_versions ftv
   SET schema_definition = _cc136(ftv.schema_definition)
  FROM form_templates ft
 WHERE ft.code = 'COMMUTE_CHANGE' AND ftv.template_id = ft.id
   AND NOT EXISTS (SELECT 1 FROM applications a WHERE a.template_version_id = ftv.id);

/* If the active version IS referenced, issue a new one and keep the old for the
   applications filed under it. */
DO $$
DECLARE
  tpl UUID; canon JSONB; canon_settle JSONB;
  act_id UUID; act_schema JSONB; next_no INT;
BEGIN
  SELECT id, schema_definition, settlement_schema INTO tpl, canon, canon_settle
    FROM form_templates WHERE code = 'COMMUTE_CHANGE';
  IF tpl IS NULL THEN RETURN; END IF;

  SELECT id, schema_definition INTO act_id, act_schema
    FROM form_template_versions WHERE template_id = tpl AND is_active = TRUE LIMIT 1;
  IF act_id IS NULL OR act_schema = canon THEN RETURN; END IF;
  IF NOT EXISTS (SELECT 1 FROM applications WHERE template_version_id = act_id) THEN RETURN; END IF;

  SELECT COALESCE(MAX(version_number), 0) + 1 INTO next_no
    FROM form_template_versions WHERE template_id = tpl;

  UPDATE form_template_versions SET is_active = FALSE WHERE template_id = tpl;
  INSERT INTO form_template_versions
    (template_id, version_number, schema_definition, settlement_schema, is_active, notes)
  VALUES (tpl, next_no, canon, canon_settle, TRUE,
          '電車通勤／車・自転車・徒歩の全組み合わせ / 136');

  RAISE NOTICE '136: v% を発行しました（旧版は申請が参照しているため保持）。', next_no;
END $$;

DROP FUNCTION _cc136(JSONB);
DROP FUNCTION _cc136_side(JSONB, TEXT);

COMMIT;

/* ── PROOF ───────────────────────────────────────────────────────────────────
   Canonical and the ACTIVE version must both have: both mode selects, the new
   formula, both context fields declared, and no leftover single-distance group. */
SELECT 'canonical' AS where_,
       s::text LIKE '%"old_mode"%'                       AS has_old_mode,
       s::text LIKE '%"new_mode"%'                       AS has_new_mode,
       s::text LIKE '%(old_monthly + _old_allowance)%'   AS new_formula,
       jsonb_path_exists(s, '$.fields[*] ? (@.name == "_old_allowance")') AS ctx_old,
       jsonb_path_exists(s, '$.fields[*] ? (@.name == "_new_allowance")') AS ctx_new,
       NOT (s::text LIKE '%"other_commute_group"%')     AS old_group_gone
  FROM (SELECT schema_definition AS s FROM form_templates WHERE code = 'COMMUTE_CHANGE') x
UNION ALL
SELECT 'active v' || v.version_number,
       v.schema_definition::text LIKE '%"old_mode"%',
       v.schema_definition::text LIKE '%"new_mode"%',
       v.schema_definition::text LIKE '%(old_monthly + _old_allowance)%',
       jsonb_path_exists(v.schema_definition, '$.fields[*] ? (@.name == "_old_allowance")'),
       jsonb_path_exists(v.schema_definition, '$.fields[*] ? (@.name == "_new_allowance")'),
       NOT (v.schema_definition::text LIKE '%"other_commute_group"%')
  FROM form_template_versions v
  JOIN form_templates t ON t.id = v.template_id
 WHERE t.code = 'COMMUTE_CHANGE' AND v.is_active;
