-- 085: Backfill + enforce the single headline value (amount_field) across ALL versions.
--
-- The approval page shows one "headline value" per phase = the field flagged
-- amount_field (admin-chosen in the form builder; also drives the accounting page).
-- Applications are VERSION-LOCKED, so a locked schema that predates the flag has
-- no amount_field → the approval chip fell back to the wrong number (e.g. the
-- participant count, "5円", instead of the settlement total).
--
-- This copies each template's CANONICAL headline choice onto every version, and
-- strips amount_field from all other fields so exactly one remains per schema
-- (matches the builder's single-select). Generic: uses whatever field the active
-- template marks, so it adapts per form and skips non-money forms (no canonical
-- amount_field → no change). Idempotent.

-- ── RINGI phase (schema_definition) ───────────────────────────────────────────
WITH canon AS (
  SELECT DISTINCT ON (ft.id) ft.id AS tid, f->>'name' AS hname
  FROM form_templates ft,
       jsonb_array_elements(ft.schema_definition->'fields') WITH ORDINALITY AS f(f, ord)
  WHERE jsonb_typeof(ft.schema_definition->'fields') = 'array' AND (f->>'amount_field')::bool
  ORDER BY ft.id, ord
)
UPDATE form_template_versions ftv
SET schema_definition = COALESCE(jsonb_set(ftv.schema_definition, '{fields}', (
  SELECT jsonb_agg(
    CASE WHEN e->>'name' = canon.hname THEN e || '{"amount_field": true}'::jsonb
         ELSE e - 'amount_field' END
    ORDER BY ord)
  FROM jsonb_array_elements(ftv.schema_definition->'fields') WITH ORDINALITY AS e(e, ord)
)), ftv.schema_definition)
FROM canon
WHERE ftv.template_id = canon.tid
  AND jsonb_typeof(ftv.schema_definition->'fields') = 'array';

-- ── SETTLEMENT phase (settlement_schema) ──────────────────────────────────────
WITH canon AS (
  SELECT DISTINCT ON (ft.id) ft.id AS tid, f->>'name' AS hname
  FROM form_templates ft,
       jsonb_array_elements(ft.settlement_schema->'fields') WITH ORDINALITY AS f(f, ord)
  WHERE jsonb_typeof(ft.settlement_schema->'fields') = 'array' AND (f->>'amount_field')::bool
  ORDER BY ft.id, ord
)
UPDATE form_template_versions ftv
SET settlement_schema = COALESCE(jsonb_set(ftv.settlement_schema, '{fields}', (
  SELECT jsonb_agg(
    CASE WHEN e->>'name' = canon.hname THEN e || '{"amount_field": true}'::jsonb
         ELSE e - 'amount_field' END
    ORDER BY ord)
  FROM jsonb_array_elements(ftv.settlement_schema->'fields') WITH ORDINALITY AS e(e, ord)
)), ftv.settlement_schema)
FROM canon
WHERE ftv.template_id = canon.tid
  AND ftv.settlement_schema IS NOT NULL
  AND jsonb_typeof(ftv.settlement_schema->'fields') = 'array';
