/* ===========================================================================
   145: 日当 label — 「一日あたりの日当」, not 「日当単価（管理者設定・役職別）」

   Spec: 「日当に役職が表示されている。役職・日当基準 → 一日あたりの日当、
   MEMBER（日当：¥2000/日） → 2,000円。出張でも『日当単価（管理者設定・役職別）』となっている。」

   The 日当 has been PER PERSON since migration 103 (users.daily_allowance_rate), so
   「役職別」 is not just noisy but wrong. This retitles the server-filled _daily_rate field
   wherever it appears (matched by field NAME, so it covers every form that uses it), and
   replaces its helper text, which still promised a 役職別単価 from the old rate page.

   Version locking (CLAUDE.md, bug 058): submitted applications read their LOCKED version,
   so the canonical row AND every version are patched — otherwise old 出張 records keep the
   old label on their detail / approval pages. Label only; no stored value changes.

   Pattern of 058/082/085: targeted jsonb_agg CASE by field name, guarded with
   jsonb_typeof(...) = 'array', each SET wrapped in COALESCE(jsonb_set(...), original).
   Idempotent: re-running sets the same label.
   =========================================================================== */

UPDATE form_templates t
SET schema_definition = COALESCE(jsonb_set(t.schema_definition, '{fields}', (
  SELECT jsonb_agg(CASE WHEN e->>'name' = '_daily_rate'
                        THEN e || '{"label": "一日あたりの日当", "label_en": "Daily allowance (per day)", "helper_text": "申請者に設定された日当が自動で入ります"}'::jsonb
                        ELSE e END ORDER BY ord)
  FROM jsonb_array_elements(t.schema_definition->'fields') WITH ORDINALITY AS x(e, ord)
)), t.schema_definition)
WHERE jsonb_typeof(t.schema_definition->'fields') = 'array'
  AND t.schema_definition->'fields' @> '[{"name": "_daily_rate"}]';

UPDATE form_templates t
SET settlement_schema = COALESCE(jsonb_set(t.settlement_schema, '{fields}', (
  SELECT jsonb_agg(CASE WHEN e->>'name' = '_daily_rate'
                        THEN e || '{"label": "一日あたりの日当", "label_en": "Daily allowance (per day)", "helper_text": "申請者に設定された日当が自動で入ります"}'::jsonb
                        ELSE e END ORDER BY ord)
  FROM jsonb_array_elements(t.settlement_schema->'fields') WITH ORDINALITY AS x(e, ord)
)), t.settlement_schema)
WHERE jsonb_typeof(t.settlement_schema->'fields') = 'array'
  AND t.settlement_schema->'fields' @> '[{"name": "_daily_rate"}]';

UPDATE form_template_versions v
SET schema_definition = COALESCE(jsonb_set(v.schema_definition, '{fields}', (
  SELECT jsonb_agg(CASE WHEN e->>'name' = '_daily_rate'
                        THEN e || '{"label": "一日あたりの日当", "label_en": "Daily allowance (per day)", "helper_text": "申請者に設定された日当が自動で入ります"}'::jsonb
                        ELSE e END ORDER BY ord)
  FROM jsonb_array_elements(v.schema_definition->'fields') WITH ORDINALITY AS x(e, ord)
)), v.schema_definition)
WHERE jsonb_typeof(v.schema_definition->'fields') = 'array'
  AND v.schema_definition->'fields' @> '[{"name": "_daily_rate"}]';

UPDATE form_template_versions v
SET settlement_schema = COALESCE(jsonb_set(v.settlement_schema, '{fields}', (
  SELECT jsonb_agg(CASE WHEN e->>'name' = '_daily_rate'
                        THEN e || '{"label": "一日あたりの日当", "label_en": "Daily allowance (per day)", "helper_text": "申請者に設定された日当が自動で入ります"}'::jsonb
                        ELSE e END ORDER BY ord)
  FROM jsonb_array_elements(v.settlement_schema->'fields') WITH ORDINALITY AS x(e, ord)
)), v.settlement_schema)
WHERE jsonb_typeof(v.settlement_schema->'fields') = 'array'
  AND v.settlement_schema->'fields' @> '[{"name": "_daily_rate"}]';
