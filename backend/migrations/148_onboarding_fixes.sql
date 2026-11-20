/* ===========================================================================
   148: 入社時申請 (ONBOARDING) — two requested fixes

   1. 電子交付: the helper link pointed at the wrong form (forms.gle/GqxQ…). It now
      points at the correct 電子交付 application form. The label read 「電子支付」,
      which is a typo for 電子交付 — corrected too.
   2. 住宅手当 = 有: rakumo showed two more items; added after 住宅手当の有無, shown
      and required only when 有 is chosen:
        housing_area      エリア（近距離 / 遠距離）
        housing_contract  契約書（file）

   Retrofit rule (058): patch the canonical row AND every version, by field name,
   guarded on jsonb_typeof, each SET wrapped in COALESCE. Idempotent: the two new
   fields are only appended when housing_area is not there yet.
   Paste-safe: block comments only, no backslash meta-commands.
   =========================================================================== */

CREATE TEMP TABLE _ob AS SELECT
  '電子交付の申請フォーム: https://docs.google.com/forms/d/e/1FAIpQLSdpwpWUsKFoqvza1WMLLYjN8FHFDt_PxDdMlFydxTTHYZ6NLQ/viewform?usp=header'::text AS helper,
  '[
    { "name": "housing_area", "label": "エリア", "label_en": "Area", "type": "select",
      "required": true, "col_span": "half",
      "options": [
        { "value": "near", "label_ja": "近距離", "label_en": "Short distance" },
        { "value": "far",  "label_ja": "遠距離", "label_en": "Long distance" }
      ],
      "conditional_on": { "field": "housing_allowance", "equals": "yes" } },
    { "name": "housing_contract", "label": "賃貸借契約書", "label_en": "Lease contract", "type": "file",
      "required": true, "col_span": "full", "file_category": "other",
      "helper_text": "住宅手当を申請する場合は契約書を提出してください。",
      "conditional_on": { "field": "housing_allowance", "equals": "yes" } }
  ]'::jsonb AS added;

/* One schema in, the fixed schema out — applied to the template and every version. */
CREATE FUNCTION pg_temp.ob_fix(s jsonb) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT CASE WHEN jsonb_typeof(s->'fields') <> 'array' THEN s ELSE COALESCE(jsonb_set(s, '{fields}', (
    SELECT jsonb_agg(
      CASE
        WHEN g->>'name' = 'bank_group' AND jsonb_typeof(g->'fields') = 'array' THEN COALESCE(jsonb_set(g, '{fields}', (
          SELECT jsonb_agg(CASE WHEN c->>'name' = 'electronic_payment_consent'
                                THEN c || jsonb_build_object('helper_text', (SELECT helper FROM _ob),
                                                             'label', '電子交付への同意',
                                                             'label_en', 'Consent to electronic delivery')
                                ELSE c END ORDER BY co)
            FROM jsonb_array_elements(g->'fields') WITH ORDINALITY AS cc(c, co))), g)
        WHEN g->>'name' = 'housing_group' AND jsonb_typeof(g->'fields') = 'array'
             AND NOT (g->'fields' @> '[{"name":"housing_area"}]') THEN
          jsonb_set(g, '{fields}', (g->'fields') || (SELECT added FROM _ob))
        ELSE g END ORDER BY o)
    FROM jsonb_array_elements(s->'fields') WITH ORDINALITY AS x(g, o))), s) END
$f$;

UPDATE form_templates SET schema_definition = pg_temp.ob_fix(schema_definition), updated_at = NOW()
 WHERE code = 'ONBOARDING';

UPDATE form_template_versions v SET schema_definition = pg_temp.ob_fix(v.schema_definition)
  FROM form_templates t WHERE t.id = v.template_id AND t.code = 'ONBOARDING';

DROP FUNCTION pg_temp.ob_fix(jsonb);
DROP TABLE _ob;
