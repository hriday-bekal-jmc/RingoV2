-- 079: ADDRESS_CHANGE — fix contract_file field content + file-type restriction
--
-- Audit of every live template's schema against what the form builder actually
-- exposes/enforces turned up two real bugs on this one field:
--
--   1. description_ja / description_en were never read by the renderer (only
--      helper_text is shown under a field) — the housing-allowance file
--      requirement text has never actually reached users. Moved into
--      helper_text (JP-only, matches this app's convention elsewhere).
--   2. accept (".pdf,.jpg,.jpeg,.png") was stored but never wired into the
--      actual file picker's `accept` attribute — code fix lands alongside this
--      migration, so from here on the restriction is real (previously any file
--      type could be uploaded despite the declared restriction).
--
-- Uses a targeted jsonb patch (not a full schema rewrite) to avoid retyping the
-- rest of ADDRESS_CHANGE's fields. Re-run safe.

UPDATE form_templates
SET schema_definition = jsonb_set(
  schema_definition,
  '{fields}',
  (
    SELECT jsonb_agg(
      CASE WHEN elem->>'name' = 'contract_file'
        THEN (elem - 'description_ja' - 'description_en')
             || jsonb_build_object('helper_text', '住宅手当申請中の場合は必須。賃貸：本人名義の賃貸契約書 / 持ち家：不動産登記簿またはローン契約書')
        ELSE elem
      END
    )
    FROM jsonb_array_elements(schema_definition->'fields') elem
  )
)
WHERE code = 'ADDRESS_CHANGE';

UPDATE form_template_versions ftv
SET schema_definition = ft.schema_definition
FROM form_templates ft
WHERE ft.code = 'ADDRESS_CHANGE' AND ftv.template_id = ft.id AND ftv.is_active = TRUE;
