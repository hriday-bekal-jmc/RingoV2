-- 078: 出張伺い・精算 (BUSINESS_TRIP) form updates
--
--   ① pc_takeout default → あり (yes)
--   ② rename transport option 在来線・地下鉄 → 在来線 (ringi + settlement)
--   ④ add 大阪本部セキュリティカード貸出 (required 要/不要) after 出張目的
--   ⑤ remove 走行距離 (mileage)
--   ⑥ 走行区間 → full-width, placeholder 例）○○IC⇔○○IC
--
-- Rewrites the RINGI schema in full (for ①④⑤⑥); the settlement schema only
-- needs the ② label rename, done with a text replace() so no full rewrite is
-- risked. Updates the canonical row + active version in place (migration 067
-- pattern); existing applications keep their own locked version → unaffected.
--
-- NOTE: replace the truncated security-card URL below with the full Apps Script
-- link (visible only partially in the source screenshot) — editable later in the
-- form builder's helper-text field.

UPDATE form_templates SET schema_definition = '{
  "fields": [
    {"name":"application_date","label":"申請日","label_en":"Application Date","type":"date","required":true,"default_value":"__today__"},
    {"name":"subject","label":"件名","label_en":"Subject","type":"text","required":true,"placeholder":"例）大阪出張 2025年6月","show_in_row":true,"row_role":"subject"},
    {"name":"destination","label":"出張先","label_en":"Destination","type":"text","required":true,"show_in_row":true,"row_role":"note"},
    {"name":"purpose","label":"出張目的","label_en":"Purpose","type":"textarea","required":true},
    {"name":"osaka_security_card","label":"大阪本部セキュリティカード貸出","label_en":"Osaka HQ Security Card","col_span":"full","type":"select","required":true,"options":[{"value":"required","label_ja":"要","label_en":"Required"},{"value":"not_required","label_ja":"不要","label_en":"Not required"}],"helper_text":"カード貸出が必要な場合は下記URLより貸し出し申請を行ってください：https://script.google.com/a/macros/jmc-ltd.co.jp/s/AKfycbyYrjqn82Ib0xkMqhL7llDo0P05JDkJf2-vdAXxaRUsH2AaY2fp5ZH-DJUSxX1hymHb/exec"},
    {"name":"departure_date","label":"出発日","label_en":"Departure Date","type":"date","required":true},
    {"name":"return_date","label":"帰着日","label_en":"Return Date","type":"date","required":true,"validation":{"date_after_or_equal":"departure_date"}},
    {"name":"companions","label":"同行者","label_en":"Accompanying Persons","type":"user_picker","required":false},
    {"name":"pc_takeout","label":"PCの持ち出し","label_en":"Taking Company PC","type":"select","required":true,"default_value":"yes","options":[{"value":"yes","label_ja":"あり"},{"value":"no","label_ja":"なし"}]},
    {"name":"has_accommodation","label":"宿泊の有無","label_en":"Accommodation Required","type":"select","required":true,"options":[{"value":"yes","label_ja":"あり"},{"value":"no","label_ja":"なし"}]},
    {"name":"has_backpay","label":"パッケージ料金利用","label_en":"Using Packaged Fare","type":"select","required":false,"options":[{"value":"yes","label_ja":"あり"},{"value":"no","label_ja":"なし"}],"conditional_on":{"field":"has_accommodation","equals":"yes"}},
    {"name":"backpay_estimate","label":"パッケージ料金概算（円）","label_en":"Estimated Packaged Fare","type":"number","required":false,"unit":"円","validation":{"min":0},"conditional_on":{"field":"has_backpay","equals":"yes"}},
    {"name":"accommodations","label":"宿泊情報","label_en":"Accommodation Details","type":"repeat_group","required":false,"min_rows":0,"add_label":"宿泊先を追加","add_label_en":"Add Accommodation","conditional_on":{"field":"has_accommodation","equals":"yes"},"fields":[
      {"name":"accommodation_name","label":"宿泊施設名","label_en":"Hotel / Facility","type":"text","required":false},
      {"name":"check_in_date","label":"チェックイン","label_en":"Check-in","type":"date","required":false},
      {"name":"check_out_date","label":"チェックアウト","label_en":"Check-out","type":"date","required":false,"validation":{"date_after_or_equal":"check_in_date"}},
      {"name":"nights","label":"泊数","label_en":"Nights","type":"number","unit":"泊","validation":{"min":0,"validate_nights_from":{"check_in":"check_in_date","check_out":"check_out_date"}}},
      {"name":"fee_estimate","label":"概算費用（円）","label_en":"Estimated Fee","type":"number","unit":"円","validation":{"min":0},"sum_target":"accommodation_fee_estimate"}
    ]},
    {"name":"accommodation_fee_estimate","label":"宿泊費概算合計（円）","label_en":"Total Estimated Accommodation","type":"number","computed":true,"unit":"円","conditional_on":{"field":"has_accommodation","equals":"yes"}},
    {"name":"transport_mode","label":"交通手段","label_en":"Transportation Means","type":"checkbox","required":true,"options":[{"value":"shinkansen","label_ja":"新幹線"},{"value":"airplane","label_ja":"飛行機"},{"value":"train","label_ja":"在来線"},{"value":"bus","label_ja":"バス"},{"value":"taxi","label_ja":"タクシー"},{"value":"car","label_ja":"営業車"},{"value":"rental","label_ja":"レンタルカー"}]},
    {"name":"departure_location","label":"出発地","label_en":"Departure Place","type":"text","required":true},
    {"name":"arrival_location","label":"目的地","label_en":"Destination Place","type":"text","required":true},
    {"name":"has_expressway","label":"高速・ETCカードの有無","label_en":"Possession of Highway/ETC Card","type":"select","required":false,"options":[{"value":"yes","label_ja":"あり"},{"value":"no","label_ja":"なし"}],"conditional_on":{"field":"transport_mode","equals":["car","rental"]}},
    {"name":"driving_section","label":"走行区間","label_en":"Driving Section","type":"text","required":false,"col_span":"full","placeholder":"例）○○IC⇔○○IC","conditional_on":{"field":"has_expressway","equals":"yes"}},
    {"name":"routes","label":"交通費明細","label_en":"Route Table","type":"route_entry","required":false,"show_mode":true,"show_date":true,"show_copy_return":true,"options":[{"value":"shinkansen","label_ja":"新幹線"},{"value":"airplane","label_ja":"飛行機"},{"value":"train","label_ja":"在来線"},{"value":"bus","label_ja":"バス"},{"value":"taxi","label_ja":"タクシー"},{"value":"other","label_ja":"その他"}],"conditional_on":{"field":"transport_mode","equals":["shinkansen","airplane","train","bus","taxi"]}},
    {"name":"transport_total","label":"交通費合計（円）","label_en":"Total Transportation","type":"number","computed":true,"sum_target":"routes","sum_field":"fare","unit":"円"},
    {"name":"expected_amount","label":"申請合計（円）","label_en":"Total Application Amount","type":"number","computed":true,"formula":"transport_total+accommodation_fee_estimate+backpay_estimate","unit":"円","show_in_row":true,"amount_field":true}
  ]
}'::jsonb
WHERE code = 'BUSINESS_TRIP';

-- ② settlement schema: rename 在来線・地下鉄 → 在来線 (only change needed there)
UPDATE form_templates
SET settlement_schema = replace(settlement_schema::text, '在来線・地下鉄', '在来線')::jsonb
WHERE code = 'BUSINESS_TRIP';

-- Sync the active version to the updated canonical schemas.
UPDATE form_template_versions ftv
SET schema_definition = ft.schema_definition,
    settlement_schema = ft.settlement_schema
FROM form_templates ft
WHERE ft.code = 'BUSINESS_TRIP' AND ftv.template_id = ft.id AND ftv.is_active = TRUE;
