-- Migration 083: RECREATION — currency (¥) amounts + auto-numbered receipt rows.
--
-- Uses the reusable number-field props added to the form builder:
--   money       → number shown with ¥ prefix + live comma input, ¥ on detail page
--   auto_number → repeat-group text prefilled with a sequential row number (001…)
--
-- Targeted jsonb map (NOT a full replace) so earlier additions are preserved.
-- Applied to BOTH schema_definition and settlement_schema (RECREATION currently
-- carries the same field set in both) on the canonical template AND every version,
-- so existing applications reflect it too.
--
-- Field changes (by name, wherever they appear):
--   receipts.receipt_number      → auto_number
--   receipts.receipt_amount      → money + label "金額（円）"  (drop "円" unit)
--   receipt_total, final_subsidy → money                        (drop "円" unit)
--
-- Idempotent: re-running just re-sets the same props.

-- Shared field-array transform (reused for both schemas / canonical + versions).
CREATE OR REPLACE FUNCTION _ringo_083_money(sch jsonb) RETURNS jsonb AS $$
  SELECT jsonb_agg(
    CASE
      WHEN f->>'name' = 'receipts' THEN jsonb_set(f, '{fields}', (
        SELECT jsonb_agg(
          CASE
            WHEN c->>'name' = 'receipt_number' THEN c || '{"auto_number": true}'::jsonb
            WHEN c->>'name' = 'receipt_amount' THEN (c - 'unit') || '{"money": true, "label": "金額（円）"}'::jsonb
            ELSE c
          END
          ORDER BY cord
        )
        FROM jsonb_array_elements(f->'fields') WITH ORDINALITY AS ch(c, cord)
      ))
      WHEN f->>'name' IN ('receipt_total', 'final_subsidy') THEN (f - 'unit') || '{"money": true}'::jsonb
      ELSE f
    END
    ORDER BY ord
  )
  FROM jsonb_array_elements(sch->'fields') WITH ORDINALITY AS r(f, ord)
$$ LANGUAGE sql IMMUTABLE;

-- ── Canonical template ────────────────────────────────────────────────────────
UPDATE form_templates ft SET
  schema_definition = CASE WHEN jsonb_typeof(schema_definition->'fields') = 'array'
                           THEN jsonb_set(schema_definition, '{fields}', _ringo_083_money(schema_definition))
                           ELSE schema_definition END,
  settlement_schema = CASE WHEN settlement_schema IS NOT NULL AND jsonb_typeof(settlement_schema->'fields') = 'array'
                           THEN jsonb_set(settlement_schema, '{fields}', _ringo_083_money(settlement_schema))
                           ELSE settlement_schema END
WHERE ft.code = 'RECREATION';

-- ── All versions (so in-flight apps reflect it) ───────────────────────────────
UPDATE form_template_versions ftv SET
  schema_definition = CASE WHEN jsonb_typeof(ftv.schema_definition->'fields') = 'array'
                           THEN jsonb_set(ftv.schema_definition, '{fields}', _ringo_083_money(ftv.schema_definition))
                           ELSE ftv.schema_definition END,
  settlement_schema = CASE WHEN ftv.settlement_schema IS NOT NULL AND jsonb_typeof(ftv.settlement_schema->'fields') = 'array'
                           THEN jsonb_set(ftv.settlement_schema, '{fields}', _ringo_083_money(ftv.settlement_schema))
                           ELSE ftv.settlement_schema END
FROM form_templates ft
WHERE ftv.template_id = ft.id
  AND ft.code = 'RECREATION';

DROP FUNCTION _ringo_083_money(jsonb);
