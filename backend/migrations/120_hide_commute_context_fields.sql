/* ===========================================================================
   120: 通勤変更届 — 文脈フィールドを非表示にする

   The four `_`-prefixed fields on this form are PLUMBING, not questions. They
   carry values only the server can resolve — the 勤務地's 支給上限額, the 距離別
   band amount, the working-day counts — and they exist as declared fields for
   one reason, spelled out by 114:

     applyComputedFormData runs a WHITELIST. A key that is not a declared field
     is stripped before any formula runs, and evalFormula substitutes a missing
     variable with 0 silently. An undeclared `_commute_cap` would turn
     Math.min(…, _commute_cap) into Math.min(…, 0) — 支給額 0円, no error.

   117 marked its two `hidden`. 114 did not mark its two. Same purpose, opposite
   flag — an oversight rather than a decision, and the result is two extra
   自動計算 boxes drawn below その他備考:

     支給上限額（勤務地）      12,000円
     距離別通勤手当（基準額）    4,200円   ← the same number as 通勤手当（距離別）
                                           directly above it, relabelled

   Both read 0円 until the client began seeding the context, which is why nobody
   noticed; now that they hold real numbers they are actively confusing.

   ── WHAT CHANGES ─────────────────────────────────────────────────────────
   `hidden: true` on _commute_cap and _commute_allowance. Nothing else. They keep
   their names, their `computed` flag and their place in the whitelist, so every
   formula that reads them is untouched — they simply stop being drawn
   (DynamicForm skips `field.hidden`).

   支給上限額 is not lost to the applicant: 支給額's helper_text already says
   「勤務地の支給上限額が適用されます」, which is the sentence that belongs on screen
   rather than a bare number under a 「（基準額）」 label.

   Re-runnable: the flag is SET to a fixed value by field name.
   Paste-safe: block comments only, no backslash meta-commands.
   =========================================================================== */

BEGIN;

/* Both targets are TOP-LEVEL leaves — 114 appended them after その他備考, not into
   a 変更内容 group — so this walks the outer array only. A group is returned
   untouched rather than skipped, so a future move into one fails visibly in the
   proof instead of silently doing nothing. */
CREATE OR REPLACE FUNCTION _cc120(schema JSONB) RETURNS JSONB AS $fn$
BEGIN
  IF jsonb_typeof(schema -> 'fields') <> 'array' THEN
    RETURN schema;
  END IF;

  RETURN COALESCE(
    jsonb_set(schema, '{fields}', (
      SELECT jsonb_agg(
               CASE
                 WHEN fld->>'name' IN ('_commute_cap', '_commute_allowance')
                 THEN fld || '{"hidden": true}'::jsonb
                 ELSE fld
               END ORDER BY ord)
        FROM jsonb_array_elements(schema->'fields') WITH ORDINALITY AS f(fld, ord)
    )),
    schema);
END;
$fn$ LANGUAGE plpgsql IMMUTABLE;


UPDATE form_templates
   SET schema_definition = _cc120(schema_definition), updated_at = NOW()
 WHERE code = 'COMMUTE_CHANGE';

/* Versions not yet locked to a submitted application. A locked version describes
   what that application was submitted under and is left alone. */
UPDATE form_template_versions ftv
   SET schema_definition = _cc120(ftv.schema_definition)
  FROM form_templates ft
 WHERE ft.code = 'COMMUTE_CHANGE' AND ftv.template_id = ft.id
   AND NOT EXISTS (SELECT 1 FROM applications a WHERE a.template_version_id = ftv.id);

/* If the ACTIVE version is locked, publish a new one carrying the canonical
   schema. Same shape as 097 / 106 / 107 / 108 / 117 / 119. */
DO $$
DECLARE
  tpl UUID; canon JSONB; canon_settle JSONB; act_id UUID; act_schema JSONB; next_no INT;
BEGIN
  SELECT id, schema_definition, settlement_schema INTO tpl, canon, canon_settle
    FROM form_templates WHERE code = 'COMMUTE_CHANGE';
  IF tpl IS NULL THEN RETURN; END IF;

  SELECT id, schema_definition INTO act_id, act_schema
    FROM form_template_versions WHERE template_id = tpl AND is_active = TRUE LIMIT 1;
  IF act_id IS NULL OR act_schema = canon THEN RETURN; END IF;
  IF NOT EXISTS (SELECT 1 FROM applications WHERE template_version_id = act_id) THEN RETURN; END IF;

  SELECT COALESCE(MAX(version_number), 0) + 1 INTO next_no
    FROM form_template_versions WHERE template_id = tpl;
  UPDATE form_template_versions SET is_active = FALSE WHERE template_id = tpl;
  INSERT INTO form_template_versions
    (template_id, version_number, schema_definition, settlement_schema, is_active, notes)
  VALUES (tpl, next_no, canon, canon_settle, TRUE, '文脈フィールドを非表示 / 120');
  RAISE NOTICE '120: v% を発行しました。', next_no;
END $$;

DROP FUNCTION _cc120(JSONB);


/* ── PROOF ─────────────────────────────────────────────────────────────────
   1. all four `_` fields are hidden, canonical AND active version
   2. all four are STILL DECLARED — dropping one would re-arm the whitelist trap
   3. the fields that read them still carry their formulas
   4. exactly one active version                                              */
WITH src AS (
  SELECT 'canonical' AS where_, t.schema_definition AS s
    FROM form_templates t WHERE t.code = 'COMMUTE_CHANGE'
  UNION ALL
  SELECT 'active_version', v.schema_definition
    FROM form_templates t
    JOIN form_template_versions v ON v.template_id = t.id AND v.is_active
   WHERE t.code = 'COMMUTE_CHANGE'
), leaves AS (
  SELECT src.where_, f AS k FROM src, jsonb_array_elements(src.s->'fields') AS a(f)
   WHERE jsonb_typeof(a.f->'fields') IS DISTINCT FROM 'array'
  UNION ALL
  SELECT src.where_, kid
    FROM src, jsonb_array_elements(src.s->'fields') AS a(f),
         jsonb_array_elements(a.f->'fields') AS b(kid)
   WHERE jsonb_typeof(a.f->'fields') = 'array'
)
SELECT where_,
       count(*) FILTER (WHERE k->>'name' LIKE '\_%')                      AS ctx_declared,
       count(*) FILTER (WHERE k->>'name' LIKE '\_%'
                          AND k->>'hidden' = 'true')                      AS ctx_hidden,
       count(*) FILTER (WHERE k->>'name' = 'commute_allowance'
                          AND k->>'formula' = '_commute_allowance')       AS allowance_ok,
       count(*) FILTER (WHERE k->>'name' = 'payment_amount'
                          AND k->>'formula' LIKE '%_commute_cap%')        AS payment_ok
  FROM leaves
 GROUP BY where_
 ORDER BY where_;

SELECT count(*) AS active_versions
  FROM form_templates t
  JOIN form_template_versions v ON v.template_id = t.id AND v.is_active
 WHERE t.code = 'COMMUTE_CHANGE';

COMMIT;
