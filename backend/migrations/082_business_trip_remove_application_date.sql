-- 082: 出張伺い (BUSINESS_TRIP) — consolidated settlement/detail refinements.
--
-- Kept as ONE file, re-runnable in pgAdmin/psql. All transforms are TARGETED
-- jsonb ops (CASE by field name) applied to BOTH the canonical template AND every
-- stored version — because applications are version-locked and the detail /
-- settlement pages read the locked version's schema. A CASE that matches no field
-- is a no-op, so each version keeps its own structure; we only add display/logic
-- hints where the field exists. Idempotent / re-run safe.
--
-- Every SET is wrapped in COALESCE(<new>, <original>): if a version has an empty
-- or missing fields array, jsonb_agg would be NULL — COALESCE keeps the original
-- so the NOT NULL column is never violated.
--
-- Ringi:  1. remove 申請日;  2. detail_visibility tags (gates hidden, security
--            card always, transport_total hidden).
-- Settle: 3. hidden gate fields (has_accommodation/has_backpay) copied from ringi;
--         4. accommodations.amount copy_from fee_estimate + mirror conditionals;
--         5. その他費用明細 add 日付 + make 内容 optional;
--         6. 領収書 remove 内容 (receipt_description).

-- ── RINGI Step 1 — drop 申請日 ────────────────────────────────────────────────
UPDATE form_templates SET schema_definition = COALESCE(jsonb_set(schema_definition,'{fields}',
  (SELECT jsonb_agg(e) FROM jsonb_array_elements(schema_definition->'fields') e WHERE e->>'name' <> 'application_date')), schema_definition)
WHERE code = 'BUSINESS_TRIP';
UPDATE form_template_versions ftv SET schema_definition = COALESCE(jsonb_set(ftv.schema_definition,'{fields}',
  (SELECT jsonb_agg(e) FROM jsonb_array_elements(ftv.schema_definition->'fields') e WHERE e->>'name' <> 'application_date')), ftv.schema_definition)
FROM form_templates ft WHERE ftv.template_id = ft.id AND ft.code = 'BUSINESS_TRIP' AND jsonb_typeof(ftv.schema_definition->'fields') = 'array';

-- ── RINGI Step 2 — detail-page visibility tags ───────────────────────────────
UPDATE form_templates SET schema_definition = COALESCE(jsonb_set(schema_definition,'{fields}',
  (SELECT jsonb_agg(CASE
     WHEN e->>'name' IN ('has_accommodation','has_backpay','has_expressway') THEN e || '{"detail_visibility":"hidden"}'::jsonb
     WHEN e->>'name' = 'osaka_security_card' THEN e || '{"detail_visibility":"always"}'::jsonb
     WHEN e->>'name' = 'transport_total' THEN e || '{"hidden":true}'::jsonb
     ELSE e END) FROM jsonb_array_elements(schema_definition->'fields') e)), schema_definition)
WHERE code = 'BUSINESS_TRIP';
UPDATE form_template_versions ftv SET schema_definition = COALESCE(jsonb_set(ftv.schema_definition,'{fields}',
  (SELECT jsonb_agg(CASE
     WHEN e->>'name' IN ('has_accommodation','has_backpay','has_expressway') THEN e || '{"detail_visibility":"hidden"}'::jsonb
     WHEN e->>'name' = 'osaka_security_card' THEN e || '{"detail_visibility":"always"}'::jsonb
     WHEN e->>'name' = 'transport_total' THEN e || '{"hidden":true}'::jsonb
     ELSE e END) FROM jsonb_array_elements(ftv.schema_definition->'fields') e)), ftv.schema_definition)
FROM form_templates ft WHERE ftv.template_id = ft.id AND ft.code = 'BUSINESS_TRIP' AND jsonb_typeof(ftv.schema_definition->'fields') = 'array';

-- ── SETTLEMENT Step 3 — append hidden gate fields (guarded; re-run adds none) ──
UPDATE form_templates SET settlement_schema = COALESCE(jsonb_set(settlement_schema,'{fields}',
  (settlement_schema->'fields') || '[
    {"name":"has_accommodation","label":"宿泊の有無","type":"select","required":false,"hidden":true,"options":[{"value":"yes","label_ja":"あり"},{"value":"no","label_ja":"なし"}]},
    {"name":"has_backpay","label":"パッケージ料金利用","type":"select","required":false,"hidden":true,"options":[{"value":"yes","label_ja":"あり"},{"value":"no","label_ja":"なし"}]}
  ]'::jsonb), settlement_schema)
WHERE code = 'BUSINESS_TRIP' AND jsonb_typeof(settlement_schema->'fields') = 'array'
  AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(settlement_schema->'fields') e WHERE e->>'name' = 'has_accommodation');
UPDATE form_template_versions ftv SET settlement_schema = COALESCE(jsonb_set(ftv.settlement_schema,'{fields}',
  (ftv.settlement_schema->'fields') || '[
    {"name":"has_accommodation","label":"宿泊の有無","type":"select","required":false,"hidden":true,"options":[{"value":"yes","label_ja":"あり"},{"value":"no","label_ja":"なし"}]},
    {"name":"has_backpay","label":"パッケージ料金利用","type":"select","required":false,"hidden":true,"options":[{"value":"yes","label_ja":"あり"},{"value":"no","label_ja":"なし"}]}
  ]'::jsonb), ftv.settlement_schema)
FROM form_templates ft WHERE ftv.template_id = ft.id AND ft.code = 'BUSINESS_TRIP' AND jsonb_typeof(ftv.settlement_schema->'fields') = 'array'
  AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(ftv.settlement_schema->'fields') e WHERE e->>'name' = 'has_accommodation');

-- ── SETTLEMENT Step 4/5/6 — copy_from + conditionals + other_expenses + receipts ──
UPDATE form_templates SET settlement_schema = COALESCE(jsonb_set(settlement_schema,'{fields}',
  (SELECT jsonb_agg(CASE
     WHEN e->>'name' = 'accommodations'
       THEN jsonb_set(e,'{fields}',(SELECT jsonb_agg(CASE WHEN c->>'name'='amount' THEN c || '{"copy_from":"fee_estimate"}'::jsonb ELSE c END) FROM jsonb_array_elements(e->'fields') c))
            || '{"conditional_on":{"field":"has_accommodation","equals":"yes"}}'::jsonb
     WHEN e->>'name' = 'accommodation_total' THEN e || '{"conditional_on":{"field":"has_accommodation","equals":"yes"}}'::jsonb
     WHEN e->>'name' = 'backpay_amount'      THEN e || '{"conditional_on":{"field":"has_backpay","equals":"yes"},"copy_from":"backpay_estimate"}'::jsonb
     WHEN e->>'name' = 'other_expenses_list'
       THEN jsonb_set(e,'{fields}', '[{"name":"date","label":"日付","label_en":"Date","type":"date","required":false}]'::jsonb
              || (SELECT jsonb_agg(CASE WHEN c->>'name'='description' THEN c - 'required' ELSE c END) FROM jsonb_array_elements(e->'fields') c WHERE c->>'name' <> 'date'))
     WHEN e->>'name' = 'receipts'
       THEN jsonb_set(e,'{fields}',(SELECT jsonb_agg(c) FROM jsonb_array_elements(e->'fields') c WHERE c->>'name' <> 'receipt_description'))
     ELSE e END) FROM jsonb_array_elements(settlement_schema->'fields') e)), settlement_schema)
WHERE code = 'BUSINESS_TRIP' AND jsonb_typeof(settlement_schema->'fields') = 'array';
UPDATE form_template_versions ftv SET settlement_schema = COALESCE(jsonb_set(ftv.settlement_schema,'{fields}',
  (SELECT jsonb_agg(CASE
     WHEN e->>'name' = 'accommodations'
       THEN jsonb_set(e,'{fields}',(SELECT jsonb_agg(CASE WHEN c->>'name'='amount' THEN c || '{"copy_from":"fee_estimate"}'::jsonb ELSE c END) FROM jsonb_array_elements(e->'fields') c))
            || '{"conditional_on":{"field":"has_accommodation","equals":"yes"}}'::jsonb
     WHEN e->>'name' = 'accommodation_total' THEN e || '{"conditional_on":{"field":"has_accommodation","equals":"yes"}}'::jsonb
     WHEN e->>'name' = 'backpay_amount'      THEN e || '{"conditional_on":{"field":"has_backpay","equals":"yes"},"copy_from":"backpay_estimate"}'::jsonb
     WHEN e->>'name' = 'other_expenses_list'
       THEN jsonb_set(e,'{fields}', '[{"name":"date","label":"日付","label_en":"Date","type":"date","required":false}]'::jsonb
              || (SELECT jsonb_agg(CASE WHEN c->>'name'='description' THEN c - 'required' ELSE c END) FROM jsonb_array_elements(e->'fields') c WHERE c->>'name' <> 'date'))
     WHEN e->>'name' = 'receipts'
       THEN jsonb_set(e,'{fields}',(SELECT jsonb_agg(c) FROM jsonb_array_elements(e->'fields') c WHERE c->>'name' <> 'receipt_description'))
     ELSE e END) FROM jsonb_array_elements(ftv.settlement_schema->'fields') e)), ftv.settlement_schema)
FROM form_templates ft WHERE ftv.template_id = ft.id AND ft.code = 'BUSINESS_TRIP' AND jsonb_typeof(ftv.settlement_schema->'fields') = 'array';
