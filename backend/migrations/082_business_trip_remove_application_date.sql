-- 082: 出張伺い (BUSINESS_TRIP) — remove the redundant 申請日 (application_date)
-- field from the ringi form.
--
-- The application detail header now shows the submission date (申請日) itself, so
-- the separate application_date input in the body was duplicate data. Dropping it
-- from the canonical schema + active version; version-locked older applications
-- keep their own schema and are unaffected.
--
-- Targeted jsonb filter (removes only the one field). Idempotent / re-run safe.

UPDATE form_templates SET schema_definition = jsonb_set(
  schema_definition, '{fields}',
  (SELECT jsonb_agg(e) FROM jsonb_array_elements(schema_definition->'fields') e WHERE e->>'name' <> 'application_date')
) WHERE code = 'BUSINESS_TRIP';

UPDATE form_template_versions ftv
SET schema_definition = ft.schema_definition
FROM form_templates ft
WHERE ft.code = 'BUSINESS_TRIP' AND ftv.template_id = ft.id AND ftv.is_active = TRUE;
