-- 081: Standardize list-row amount tagging across all templates.
--
-- The list row (History + Approvals) shows the settlement amount on top and the
-- ringi amount below (muted), amber when they differ. That "pair" only forms
-- when a settlement amount field declares row_compare_with = <ringi field>.
--
-- This migration makes every settlement-bearing form follow the SAME convention:
--   • ringi headline total   → row_role:"amount"
--   • settlement headline     → row_role:"amount" + row_compare_with:"<ringi field>"
-- so the amount column behaves identically everywhere. Ringi-only forms already
-- surface their single total via show_in_row and need no change.
--
-- CONVENTION FOR FUTURE FORMS (keep this going):
--   - Mark the ONE subject field row_role:"subject".
--   - Mark the ONE headline total row_role:"amount" (+ amount_field:true for the
--     accounting page).
--   - On a settlement form, also set row_compare_with to the matching ringi
--     amount field's name. The backend auto-suppresses the duplicate ringi entry
--     (rowPreview.ts) and the row renders settlement-over-ringi automatically.
--
-- Targeted jsonb patches (merge keys onto the matching field) — never rewrites a
-- whole schema, so unrelated field props are untouched. Idempotent / re-run safe.

-- Small helper pattern used below:
--   jsonb_set(col,'{fields}', (SELECT jsonb_agg(CASE WHEN e->>'name'=X
--     THEN e || '<patch>'::jsonb ELSE e END) FROM jsonb_array_elements(col->'fields') e))

-- ── BUSINESS_TRIP — already compares; just make roles explicit ────────────────
UPDATE form_templates SET schema_definition = jsonb_set(schema_definition,'{fields}',(
  SELECT jsonb_agg(CASE WHEN e->>'name'='expected_amount' THEN e || '{"row_role":"amount"}'::jsonb ELSE e END)
  FROM jsonb_array_elements(schema_definition->'fields') e))
WHERE code='BUSINESS_TRIP';
UPDATE form_templates SET settlement_schema = jsonb_set(settlement_schema,'{fields}',(
  SELECT jsonb_agg(CASE WHEN e->>'name'='settlement_total' THEN e || '{"row_role":"amount"}'::jsonb ELSE e END)
  FROM jsonb_array_elements(settlement_schema->'fields') e))
WHERE code='BUSINESS_TRIP';

-- ── EXPENSE_CLAIM — wire the compare (was two plain numbers before) ───────────
UPDATE form_templates SET schema_definition = jsonb_set(schema_definition,'{fields}',(
  SELECT jsonb_agg(CASE WHEN e->>'name'='expected_amount' THEN e || '{"row_role":"amount"}'::jsonb ELSE e END)
  FROM jsonb_array_elements(schema_definition->'fields') e))
WHERE code='EXPENSE_CLAIM';
UPDATE form_templates SET settlement_schema = jsonb_set(settlement_schema,'{fields}',(
  SELECT jsonb_agg(CASE WHEN e->>'name'='actual_amount'
    THEN e || '{"row_role":"amount","row_compare_with":"expected_amount"}'::jsonb ELSE e END)
  FROM jsonb_array_elements(settlement_schema->'fields') e))
WHERE code='EXPENSE_CLAIM';

-- ── RECREATION — subsidy compare (same field name both schemas) ───────────────
UPDATE form_templates SET schema_definition = jsonb_set(schema_definition,'{fields}',(
  SELECT jsonb_agg(CASE WHEN e->>'name'='final_subsidy'
    THEN e || '{"row_role":"amount","amount_field":true}'::jsonb ELSE e END)
  FROM jsonb_array_elements(schema_definition->'fields') e))
WHERE code='RECREATION';
UPDATE form_templates SET settlement_schema = jsonb_set(settlement_schema,'{fields}',(
  SELECT jsonb_agg(CASE WHEN e->>'name'='final_subsidy'
    THEN e || '{"row_role":"amount","amount_field":true,"row_compare_with":"final_subsidy"}'::jsonb ELSE e END)
  FROM jsonb_array_elements(settlement_schema->'fields') e))
WHERE code='RECREATION';

-- ── ENTERTAINMENT — single settlement amount (no ringi counterpart) ───────────
UPDATE form_templates SET settlement_schema = jsonb_set(settlement_schema,'{fields}',(
  SELECT jsonb_agg(CASE WHEN e->>'name'='total_amount' THEN e || '{"row_role":"amount"}'::jsonb ELSE e END)
  FROM jsonb_array_elements(settlement_schema->'fields') e))
WHERE code='ENTERTAINMENT';

-- ── Sync active versions so the form builder + version-locked reads match ─────
UPDATE form_template_versions ftv
SET schema_definition = ft.schema_definition,
    settlement_schema  = ft.settlement_schema
FROM form_templates ft
WHERE ftv.template_id = ft.id AND ftv.is_active = TRUE
  AND ft.code IN ('BUSINESS_TRIP','EXPENSE_CLAIM','RECREATION','ENTERTAINMENT');
