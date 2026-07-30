-- 058: Add copy_from to settlement schema fields where ringi/settlement names differ
--
-- EXPENSE_CLAIM : actual_items (settlement) ← expense_items (ringi)
-- RECREATION    : actual_participants       ← planned_participants
--                 recreation_date           ← event_date
--
-- Applications are VERSION-LOCKED: the settlement copy reads the locked version's
-- settlement_schema, so copy_from must exist on EVERY version (not just the active
-- one) or already-submitted apps won't copy. Patch the canonical template AND all
-- versions. Targeted jsonb_agg (only the named fields change). Idempotent — the
-- `|| copy_from` merge just re-sets the same value on re-run.

-- ── EXPENSE_CLAIM — canonical ─────────────────────────────────────────────────
UPDATE form_templates SET settlement_schema = jsonb_set(settlement_schema, '{fields}', (
  SELECT jsonb_agg(
    CASE WHEN f->>'name' = 'actual_items' THEN f || '{"copy_from": "expense_items"}'::jsonb ELSE f END
    ORDER BY ord
  )
  FROM jsonb_array_elements(settlement_schema->'fields') WITH ORDINALITY AS f(f, ord)
))
WHERE code = 'EXPENSE_CLAIM' AND jsonb_typeof(settlement_schema->'fields') = 'array';

-- ── EXPENSE_CLAIM — all versions ──────────────────────────────────────────────
UPDATE form_template_versions ftv SET settlement_schema = jsonb_set(ftv.settlement_schema, '{fields}', (
  SELECT jsonb_agg(
    CASE WHEN f->>'name' = 'actual_items' THEN f || '{"copy_from": "expense_items"}'::jsonb ELSE f END
    ORDER BY ord
  )
  FROM jsonb_array_elements(ftv.settlement_schema->'fields') WITH ORDINALITY AS f(f, ord)
))
FROM form_templates ft
WHERE ft.code = 'EXPENSE_CLAIM' AND ftv.template_id = ft.id
  AND ftv.settlement_schema IS NOT NULL AND jsonb_typeof(ftv.settlement_schema->'fields') = 'array';

-- ── RECREATION — canonical ────────────────────────────────────────────────────
UPDATE form_templates SET settlement_schema = jsonb_set(settlement_schema, '{fields}', (
  SELECT jsonb_agg(
    CASE
      WHEN f->>'name' = 'actual_participants' THEN f || '{"copy_from": "planned_participants"}'::jsonb
      WHEN f->>'name' = 'recreation_date'     THEN f || '{"copy_from": "event_date"}'::jsonb
      ELSE f
    END
    ORDER BY ord
  )
  FROM jsonb_array_elements(settlement_schema->'fields') WITH ORDINALITY AS f(f, ord)
))
WHERE code = 'RECREATION' AND jsonb_typeof(settlement_schema->'fields') = 'array';

-- ── RECREATION — all versions ─────────────────────────────────────────────────
UPDATE form_template_versions ftv SET settlement_schema = jsonb_set(ftv.settlement_schema, '{fields}', (
  SELECT jsonb_agg(
    CASE
      WHEN f->>'name' = 'actual_participants' THEN f || '{"copy_from": "planned_participants"}'::jsonb
      WHEN f->>'name' = 'recreation_date'     THEN f || '{"copy_from": "event_date"}'::jsonb
      ELSE f
    END
    ORDER BY ord
  )
  FROM jsonb_array_elements(ftv.settlement_schema->'fields') WITH ORDINALITY AS f(f, ord)
))
FROM form_templates ft
WHERE ft.code = 'RECREATION' AND ftv.template_id = ft.id
  AND ftv.settlement_schema IS NOT NULL AND jsonb_typeof(ftv.settlement_schema->'fields') = 'array';
