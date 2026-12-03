
/* ===========================================================================
   149: 住所変更届 (ADDRESS_CHANGE) — required-documents wording matches rakumo

   contract_file said 「契約書・登記簿」 and 「持ち家：不動産登記簿または/およびローン契約書」.
   不動産登記簿 was not in rakumo; rakumo reads:
     賃貸：本人名義の賃貸契約書 / 持ち家：本人名義の売買契約書、ローン契約書
   Prod (checked 2026-11-25): versions 1-8 had 「または」, version 9 + template had 「および」
   (edited in the builder). Both are replaced.

   Text only: requiredness, field names and stored application data are untouched.

   Retrofit rule (058): canonical row AND every version. The old strings are exact and
   unique to this field, so a replace on the JSON text is precise at any nesting depth
   (also inside a group). Idempotent: rows without the old wording are skipped.
   Paste-safe: block comments only, no backslash meta-commands, no COMMIT.
   =========================================================================== */

CREATE FUNCTION pg_temp.addr_docs(s jsonb) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT replace(replace(replace(replace(s::text,
    '"契約書・登記簿"',                                           '"契約書"'),
    '"Contract / Title Deed"',                                    '"Contract"'),
    '持ち家：不動産登記簿またはローン契約書',                     '持ち家：本人名義の売買契約書、ローン契約書'),
    '持ち家：不動産登記簿およびローン契約書',                     '持ち家：本人名義の売買契約書、ローン契約書')::jsonb
$f$;

UPDATE form_templates
   SET schema_definition = pg_temp.addr_docs(schema_definition), updated_at = NOW()
 WHERE code = 'ADDRESS_CHANGE'
   AND schema_definition::text LIKE '%登記簿%';

UPDATE form_template_versions v
   SET schema_definition = pg_temp.addr_docs(v.schema_definition)
  FROM form_templates t
 WHERE t.id = v.template_id AND t.code = 'ADDRESS_CHANGE'
   AND v.schema_definition::text LIKE '%登記簿%';

DROP FUNCTION pg_temp.addr_docs(jsonb);
