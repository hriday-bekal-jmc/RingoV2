/* ===========================================================================
   156: 祝い金補助申請 — 受領欄 on the printed PDF

   Request (RINGO_祝金): 印刷したPDFに受領日と押印欄を設け、祝金の手渡し時に受領記録を
   残せるようにする. Sets schema_definition.print.receipt = true on IWAI_GRANT; the PDF
   (frontend print/ApplicationPrint.tsx) then prints a blank 受領日 / 受領者氏名 / 押印 box
   once the application is approved. Form builder: 「PDFに受領欄を印刷」.

   Print-only, no data change. Canonical row AND every version (058), so already-approved
   祝金 print the box too. Idempotent (jsonb_set of the same value).
   Paste-safe: block comments only, no backslash, no COMMIT.
   =========================================================================== */

UPDATE form_templates
   SET schema_definition = COALESCE(jsonb_set(schema_definition, '{print}',
         COALESCE(schema_definition->'print', '{}'::jsonb) || '{"receipt":true}'::jsonb), schema_definition),
       updated_at = NOW()
 WHERE code = 'IWAI_GRANT' AND jsonb_typeof(schema_definition) = 'object';

UPDATE form_template_versions v
   SET schema_definition = COALESCE(jsonb_set(v.schema_definition, '{print}',
         COALESCE(v.schema_definition->'print', '{}'::jsonb) || '{"receipt":true}'::jsonb), v.schema_definition)
  FROM form_templates t
 WHERE v.template_id = t.id AND t.code = 'IWAI_GRANT' AND jsonb_typeof(v.schema_definition) = 'object';
