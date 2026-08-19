-- Migration 067: Create missing versions for forms 059-066 + improve layouts
--
-- REVISED (通勤変更届): 経路①②③ were nine flat fields per side, a hard cap of three routes and
-- eighteen field names to keep in step. Each side is now ONE repeat_group — add as many routes
-- as the commute actually has, and the 3ヶ月定期代 column sums into the total via sum_target
-- instead of a formula that had to name every row. The row table also renders it as a table in
-- 表形式 for free, which nine flat fields never could.
--
-- REVISED (通勤変更届): 交通費変更申請書 is entered as a FORMAT, not attached as a file
-- (「添付ではなくフォーマットで入力する。（計算もする）」). The 申請書 file field is gone; in its
-- place are 変更内容 (変更月度 / 所定労働日数 / 変更前・変更後の日数) and the two route blocks
-- 変更前・変更後, each holding 経路①②③ × (交通機関 / 区間 / 3ヶ月定期代).
--
-- The three totals are CALCULATED, never typed:
--   *_total_3m  = 経路①+②+③ の3ヶ月定期代
--   *_monthly   = Math.floor(*_total_3m / 3)   e.g. ¥35,980 -> ¥11,993 (matches the spec sheet)
--   days_after  = Math.max(所定労働日数 - 変更前の日数, 0)
-- Formula fields are recomputed server-side in applyComputedFormData, so the client value is
-- never trusted. ORDER IS LOAD-BEARING: that pass runs once in schema order, so *_total_3m must
-- precede *_monthly, which reads it.
--
-- 定期領収 stays a file — it is a receipt, not something to retype.
--
-- REVISED (休暇申請): 件名 fixed to 「休暇申請」 via hidden + default_value, and 項目 renamed to
-- 休暇区分 with BD特別休暇 added. Option ORDER now matches the spec sheet
-- (有休 / ドロン休暇 / BD特別休暇 / 代休 / 特別休暇); the four existing `value` codes are unchanged,
-- so answers already stored keep resolving to the same label.
--
-- Re-runnable: the LEAVE_REQUEST block is an UPDATE that also syncs the active version.
-- `npm run migrate` SKIPS 067 (already in schema_migrations) — paste this file into psql.
--
-- Every template needs a form_template_versions record for the builder to work.
-- Migrations 059-066 inserted form_templates but no versions — this patches all of them.
-- Complex forms (leave request, commute change, onboarding) get field_group layouts.

-- ─────────────────────────────────────────────────────────────────────────────
-- HELPER: create version from current schema_definition, idempotent
-- ─────────────────────────────────────────────────────────────────────────────

-- 059 伺書 — schema fine as-is
INSERT INTO form_template_versions (template_id, version_number, schema_definition, settlement_schema, is_active, notes)
SELECT ft.id, 1, ft.schema_definition, ft.settlement_schema, TRUE, 'Initial version'
FROM form_templates ft WHERE ft.code = 'UKAGAISHO'
  AND NOT EXISTS (SELECT 1 FROM form_template_versions WHERE template_id = ft.id);

-- 060 事務所閉鎖時・早出・作業延長 — schema fine as-is
INSERT INTO form_template_versions (template_id, version_number, schema_definition, settlement_schema, is_active, notes)
SELECT ft.id, 1, ft.schema_definition, ft.settlement_schema, TRUE, 'Initial version'
FROM form_templates ft WHERE ft.code = 'OFFICE_OVERTIME'
  AND NOT EXISTS (SELECT 1 FROM form_template_versions WHERE template_id = ft.id);

-- 062 遅刻・早退 — schema fine as-is
INSERT INTO form_template_versions (template_id, version_number, schema_definition, settlement_schema, is_active, notes)
SELECT ft.id, 1, ft.schema_definition, ft.settlement_schema, TRUE, 'Initial version'
FROM form_templates ft WHERE ft.code = 'TARDINESS'
  AND NOT EXISTS (SELECT 1 FROM form_template_versions WHERE template_id = ft.id);

-- 063 始末書 — schema fine as-is
INSERT INTO form_template_versions (template_id, version_number, schema_definition, settlement_schema, is_active, notes)
SELECT ft.id, 1, ft.schema_definition, ft.settlement_schema, TRUE, 'Initial version'
FROM form_templates ft WHERE ft.code = 'SHIMATSUSHO'
  AND NOT EXISTS (SELECT 1 FROM form_template_versions WHERE template_id = ft.id);

-- 064 PC持ち出し — schema fine as-is
INSERT INTO form_template_versions (template_id, version_number, schema_definition, settlement_schema, is_active, notes)
SELECT ft.id, 1, ft.schema_definition, ft.settlement_schema, TRUE, 'Initial version'
FROM form_templates ft WHERE ft.code = 'PC_CHECKOUT'
  AND NOT EXISTS (SELECT 1 FROM form_template_versions WHERE template_id = ft.id);

-- ─────────────────────────────────────────────────────────────────────────────
-- 061 有休・代休・特別休暇 — improved layout with field_groups
-- ─────────────────────────────────────────────────────────────────────────────
UPDATE form_templates SET schema_definition = '{
  "fields": [
    {
      "name": "subject", "label": "件名", "label_en": "Subject",
      "type": "text", "required": true,
      "default_value": "休暇申請", "show_in_row": true, "row_role": "subject"
    },
    {
      "name": "leave_type", "label": "休暇区分", "label_en": "Leave Type",
      "type": "select", "required": true, "col_span": "third",
      "options": [
        { "value": "paid",        "label_ja": "有休",       "label_en": "Paid Leave" },
        { "value": "doron",       "label_ja": "ドロン休暇", "label_en": "Doron Leave" },
        { "value": "bd_special",  "label_ja": "BD特別休暇", "label_en": "Birthday Special Leave" },
        { "value": "compensatory","label_ja": "代休",       "label_en": "Compensatory Leave" },
        { "value": "special",     "label_ja": "特別休暇",   "label_en": "Special Leave" }
      ]
    },
    {
      "name": "period_group", "label": "日時・時間", "type": "field_group",
      "fields": [
        {
          "name": "start_date", "label": "開始日", "label_en": "Start Date",
          "type": "date", "required": true, "col_span": "quarter"
        },
        {
          "name": "end_date", "label": "終了日", "label_en": "End Date",
          "type": "date", "required": true, "col_span": "quarter",
          "validation": { "date_after_or_equal": "start_date" }
        },
        {
          "name": "total_days", "label": "合計日数", "label_en": "Total Days",
          "type": "number", "computed": true,
          "date_diff_from": "start_date", "date_diff_to": "end_date",
          "col_span": "quarter", "unit": "日"
        },
        {
          "name": "start_time", "label": "開始時間", "label_en": "Start Time",
          "type": "time", "required": false, "col_span": "quarter"
        },
        {
          "name": "end_time", "label": "終了時間", "label_en": "End Time",
          "type": "time", "required": false, "col_span": "quarter"
        }
      ]
    },
    {
      "name": "reason", "label": "理由", "label_en": "Reason",
      "type": "textarea", "required": false, "col_span": "full",
      "helper_text": "※当日申請の有休は事由を記入\n※特別休暇の場合は、該当する内容を記入"
    },
    {
      "name": "attachment", "label": "添付", "label_en": "Attachment",
      "type": "file", "required": false, "file_category": "other", "col_span": "full",
      "helper_text": "※当日申請の有休は、連絡時間の分かるものの添付が必要"
    }
  ]
}' WHERE code = 'LEAVE_REQUEST';

INSERT INTO form_template_versions (template_id, version_number, schema_definition, settlement_schema, is_active, notes)
SELECT ft.id, 1, ft.schema_definition, ft.settlement_schema, TRUE, 'Initial version'
FROM form_templates ft WHERE ft.code = 'LEAVE_REQUEST'
  AND NOT EXISTS (SELECT 1 FROM form_template_versions WHERE template_id = ft.id);

UPDATE form_template_versions ftv
SET schema_definition = ft.schema_definition
FROM form_templates ft
WHERE ft.code = 'LEAVE_REQUEST' AND ftv.template_id = ft.id AND ftv.is_active = TRUE;

-- ─────────────────────────────────────────────────────────────────────────────
-- 065 通勤変更届 — improved layout with field_groups
-- ─────────────────────────────────────────────────────────────────────────────
UPDATE form_templates SET schema_definition = '{
  "fields": [
    {
      "name": "subject", "label": "件名", "label_en": "Subject",
      "type": "text", "required": true,
      "placeholder": "例）通勤経路変更届 2026年7月", "show_in_row": true
    },
    {
      "name": "change_date", "label": "変更（予定）日", "label_en": "Change Date",
      "type": "date", "required": true, "col_span": "quarter"
    },
    {
      "name": "change_period_group", "label": "変更内容", "type": "field_group",
      "fields": [
        {
          "name": "change_month", "label": "変更月度", "label_en": "Change month",
          "type": "text", "required": true, "col_span": "quarter",
          "placeholder": "例）2026年8月度"
        },
        {
          "name": "scheduled_work_days", "label": "変更月度の所定労働日数", "label_en": "Scheduled work days",
          "type": "number", "required": true, "col_span": "quarter",
          "unit": "日", "validation": { "min": 0, "max": 31 }
        },
        {
          "name": "days_before_change", "label": "変更前の日数", "label_en": "Days before change",
          "type": "number", "required": true, "col_span": "quarter",
          "unit": "日", "validation": { "min": 0, "max": 31 }
        },
        {
          "name": "days_after_change", "label": "変更後の日数", "label_en": "Days after change",
          "type": "number", "required": false, "col_span": "quarter", "unit": "日",
          "formula": "Math.max(scheduled_work_days - days_before_change, 0)"
        }
      ]
    },
    {
      "name": "old_route_group", "label": "変更前の経路と定期代", "type": "field_group",
      "fields": [
        {
          "name": "old_routes", "label": "経路", "label_en": "Routes",
          "type": "repeat_group", "required": true,
          "min_rows": 1, "max_rows": 10,
          "add_label": "経路を追加", "add_label_en": "Add route",
          "col_span": "full",
          "fields": [
            {
              "name": "transport", "label": "交通機関", "label_en": "Transport",
              "type": "text", "required": true, "col_span": "third"
            },
            {
              "name": "section", "label": "区間", "label_en": "Section",
              "type": "text", "required": true, "col_span": "third",
              "placeholder": "例）大阪 → 三宮"
            },
            {
              "name": "pass", "label": "3ヶ月定期代", "label_en": "3-month pass",
              "type": "number", "required": false, "col_span": "third",
              "money": true, "sum_target": "old_total_3m", "validation": { "min": 0 }
            }
          ]
        },
        {
          "name": "old_total_3m", "label": "旧：3ヶ月分の交通費合計", "label_en": "3-month total",
          "type": "number", "required": false, "computed": true, "money": true,
          "col_span": "half", "helper_text": "経路の3ヶ月定期代から自動計算されます"
        },
        {
          "name": "old_monthly", "label": "1ヶ月の交通費", "label_en": "Monthly commute cost",
          "type": "number", "required": false, "computed": true, "money": true,
          "col_span": "half", "formula": "Math.floor(old_total_3m / 3)"
        }
      ]
    },
    {
      "name": "new_route_group", "label": "変更後の経路と定期代", "type": "field_group",
      "fields": [
        {
          "name": "new_routes", "label": "経路", "label_en": "Routes",
          "type": "repeat_group", "required": true,
          "min_rows": 1, "max_rows": 10,
          "add_label": "経路を追加", "add_label_en": "Add route",
          "col_span": "full",
          "fields": [
            {
              "name": "transport", "label": "交通機関", "label_en": "Transport",
              "type": "text", "required": true, "col_span": "third"
            },
            {
              "name": "section", "label": "区間", "label_en": "Section",
              "type": "text", "required": true, "col_span": "third",
              "placeholder": "例）大阪 → 三宮"
            },
            {
              "name": "pass", "label": "3ヶ月定期代", "label_en": "3-month pass",
              "type": "number", "required": false, "col_span": "third",
              "money": true, "sum_target": "new_total_3m", "validation": { "min": 0 }
            }
          ]
        },
        {
          "name": "new_total_3m", "label": "新：3ヶ月分の交通費合計", "label_en": "3-month total",
          "type": "number", "required": false, "computed": true, "money": true,
          "col_span": "half", "helper_text": "経路の3ヶ月定期代から自動計算されます"
        },
        {
          "name": "new_monthly", "label": "1ヶ月の交通費", "label_en": "Monthly commute cost",
          "type": "number", "required": false, "computed": true, "money": true,
          "col_span": "half", "formula": "Math.floor(new_total_3m / 3)"
        }
      ]
    },
    {
      "name": "public_transport_group", "label": "公共交通機関の場合", "type": "field_group",
      "fields": [
        {
          "name": "commuter_pass_receipt", "label": "定期領収", "label_en": "Commuter Pass Receipt",
          "type": "file", "required": false, "file_category": "other", "col_span": "full"
        }
      ]
    },
    {
      "name": "other_commute_group", "label": "徒歩・自転車・車通勤の場合", "type": "field_group",
      "fields": [
        {
          "name": "home_distance", "label": "自宅から会社までの距離", "label_en": "Distance from Home to Office",
          "type": "number", "required": false, "col_span": "quarter",
          "unit": "km", "validation": { "min": 0 }
        }
      ]
    },
    {
      "name": "notes", "label": "その他備考", "label_en": "Notes",
      "type": "textarea", "required": false, "col_span": "full",
      "helper_text": "※虚偽の申告または変更事項の未申告が判明した場合は、当該の返還を求めるほか、会社が行う調査および対処置に従うものとし、就業規則に基づく制裁（懲戒解雇を含む）の対象となる場合があります。"
    }
  ]
}' WHERE code = 'COMMUTE_CHANGE';

INSERT INTO form_template_versions (template_id, version_number, schema_definition, settlement_schema, is_active, notes)
SELECT ft.id, 1, ft.schema_definition, ft.settlement_schema, TRUE, 'Initial version'
FROM form_templates ft WHERE ft.code = 'COMMUTE_CHANGE'
  AND NOT EXISTS (SELECT 1 FROM form_template_versions WHERE template_id = ft.id);

UPDATE form_template_versions ftv
SET schema_definition = ft.schema_definition
FROM form_templates ft
WHERE ft.code = 'COMMUTE_CHANGE' AND ftv.template_id = ft.id AND ftv.is_active = TRUE;

-- ─────────────────────────────────────────────────────────────────────────────
-- 066 入社時申請 — improved layout with field_groups per section
-- ─────────────────────────────────────────────────────────────────────────────
UPDATE form_templates SET schema_definition = '{
  "fields": [
    {
      "name": "subject", "label": "件名", "label_en": "Subject",
      "type": "text", "required": false,
      "default_value": "入社手続きに係る申請", "show_in_row": true
    },
    {
      "name": "insurance_group", "label": "雇用保険番号", "type": "field_group",
      "fields": [
        {
          "name": "employment_insurance_number",
          "label": "雇用保険番号", "label_en": "Employment Insurance Number",
          "type": "text", "required": false, "col_span": "half"
        }
      ]
    },
    {
      "name": "bank_group", "label": "口座情報", "type": "field_group",
      "fields": [
        {
          "name": "account_holder", "label": "口座名義人", "label_en": "Account Holder Name",
          "type": "text", "required": false, "col_span": "half"
        },
        {
          "name": "account_holder_kana", "label": "フリガナ", "label_en": "Account Holder (Kana)",
          "type": "text", "required": false, "col_span": "half",
          "placeholder": "カタカナで記入"
        },
        {
          "name": "bank_name", "label": "銀行名", "label_en": "Bank Name",
          "type": "text", "required": false, "col_span": "third"
        },
        {
          "name": "branch_name", "label": "支店名", "label_en": "Branch Name",
          "type": "text", "required": false, "col_span": "third"
        },
        {
          "name": "account_number", "label": "口座番号", "label_en": "Account Number",
          "type": "text", "required": false, "col_span": "third"
        },
        {
          "name": "electronic_payment_consent",
          "label": "電子支付への同意", "label_en": "Consent to Electronic Payment",
          "type": "checkbox", "required": true, "col_span": "full",
          "helper_text": "電子支付の総合申請フォーム: https://forms.gle/GqxQFHUflp8UPNdZ8"
        }
      ]
    },
    {
      "name": "commute_group", "label": "通勤手当", "type": "field_group",
      "fields": [
        {
          "name": "commute_method", "label": "通勤方法", "label_en": "Commute Method",
          "type": "select", "required": false, "col_span": "third",
          "options": [
            { "value": "public",  "label_ja": "公共交通機関", "label_en": "Public Transport" },
            { "value": "walking", "label_ja": "徒歩",         "label_en": "Walking" },
            { "value": "bicycle", "label_ja": "自転車",       "label_en": "Bicycle" },
            { "value": "car",     "label_ja": "車",           "label_en": "Car" }
          ]
        },
        {
          "name": "route1_transport", "label": "経路①　交通機関", "label_en": "Route 1 — Transport",
          "type": "text", "required": false, "col_span": "third",
          "placeholder": "例）JR京都線"
        },
        {
          "name": "route1_section", "label": "経路①　区間", "label_en": "Route 1 — Section",
          "type": "text", "required": false, "col_span": "third",
          "placeholder": "例）京都駅 → 茨木駅"
        },
        {
          "name": "route1_quarterly_pass", "label": "経路①　3ヶ月定期代", "label_en": "Route 1 — 3-Month Pass",
          "type": "number", "required": false, "col_span": "quarter",
          "unit": "円", "validation": { "min": 0 }
        },
        {
          "name": "route2_transport", "label": "経路②　交通機関", "label_en": "Route 2 — Transport",
          "type": "text", "required": false, "col_span": "third",
          "placeholder": "例）大阪メトロ中央線"
        },
        {
          "name": "route2_section", "label": "経路②　区間", "label_en": "Route 2 — Section",
          "type": "text", "required": false, "col_span": "third",
          "placeholder": "例）茨木駅 → 梅田駅"
        },
        {
          "name": "route2_quarterly_pass", "label": "経路②　3ヶ月定期代", "label_en": "Route 2 — 3-Month Pass",
          "type": "number", "required": false, "col_span": "quarter",
          "unit": "円", "validation": { "min": 0 }
        },
        {
          "name": "route3_transport", "label": "経路③　交通機関", "label_en": "Route 3 — Transport",
          "type": "text", "required": false, "col_span": "third"
        },
        {
          "name": "route3_section", "label": "経路③　区間", "label_en": "Route 3 — Section",
          "type": "text", "required": false, "col_span": "third"
        },
        {
          "name": "route3_quarterly_pass", "label": "経路③　3ヶ月定期代", "label_en": "Route 3 — 3-Month Pass",
          "type": "number", "required": false, "col_span": "quarter",
          "unit": "円", "validation": { "min": 0 }
        },
        {
          "name": "commuter_pass_receipt", "label": "定期領収", "label_en": "Commuter Pass Receipt",
          "type": "file", "required": false, "file_category": "other", "col_span": "full",
          "helper_text": "定期購入がまだの場合は、購入後「総務部」までご提出ください"
        },
        {
          "name": "quarterly_total", "label": "3か月定期代合計金額", "label_en": "Total 3-Month Pass Cost",
          "type": "number", "computed": true,
          "formula": "route1_quarterly_pass + route2_quarterly_pass + route3_quarterly_pass",
          "col_span": "half", "unit": "円",
          "helper_text": "こちらの値は自動計算されます"
        }
      ]
    },
    {
      "name": "housing_group", "label": "住宅申請", "type": "field_group",
      "fields": [
        {
          "name": "current_address", "label": "現住所", "label_en": "Current Address",
          "type": "textarea", "required": true, "col_span": "half",
          "placeholder": "（〒）"
        },
        {
          "name": "registered_address", "label": "住民票住所", "label_en": "Registered Address",
          "type": "textarea", "required": false, "col_span": "half",
          "placeholder": "（〒）",
          "helper_text": "現住所と同じ場合は、同上"
        },
        {
          "name": "housing_allowance", "label": "住宅手当の有無", "label_en": "Housing Allowance",
          "type": "select", "required": false, "col_span": "quarter",
          "options": [
            { "value": "none", "label_ja": "無", "label_en": "No" },
            { "value": "yes",  "label_ja": "有", "label_en": "Yes" }
          ],
          "default_value": "none",
          "helper_text": "※虚偽の申告または変更事項の未申告が判明した場合は、当該の返還を求めるほか、会社が行う調査および対処置に従うものとし、就業規則に基づく制裁（懲戒解雇を含む）の対象となる場合があります。\n※通勤手当、住宅手当ともに変更があった場合も速やかに申請を行ってください。"
        }
      ]
    },
    {
      "name": "dependents_group", "label": "扶養家族について", "type": "field_group",
      "fields": [
        {
          "name": "dependents", "label": "扶養家族", "label_en": "Dependents",
          "type": "select", "required": false, "col_span": "quarter",
          "options": [
            { "value": "none", "label_ja": "無", "label_en": "None" },
            { "value": "yes",  "label_ja": "有", "label_en": "Yes" }
          ],
          "default_value": "none"
        }
      ]
    }
  ]
}' WHERE code = 'ONBOARDING';

INSERT INTO form_template_versions (template_id, version_number, schema_definition, settlement_schema, is_active, notes)
SELECT ft.id, 1, ft.schema_definition, ft.settlement_schema, TRUE, 'Initial version'
FROM form_templates ft WHERE ft.code = 'ONBOARDING'
  AND NOT EXISTS (SELECT 1 FROM form_template_versions WHERE template_id = ft.id);

UPDATE form_template_versions ftv
SET schema_definition = ft.schema_definition
FROM form_templates ft
WHERE ft.code = 'ONBOARDING' AND ftv.template_id = ft.id AND ftv.is_active = TRUE;
