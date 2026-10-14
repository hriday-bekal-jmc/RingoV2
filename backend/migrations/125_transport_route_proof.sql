/* ===========================================================================
   125: 交通費精算 — ルート・金額の証拠欄

   Spec: 「ルート・金額の証拠を追加したい。画像でもURLでもアップロードできるように。
          交通系のAPIキーは有料のため、それ以外の方法で。」

   A fare is asserted today with nothing behind it. The approver either trusts
   大阪→淀屋橋 = 280円 or looks it up themselves. A paid 乗換案内 API was ruled
   out, so the evidence is manual: the applicant attaches the search result —
   as a link or as a screenshot — and the approver clicks it.

   ── WHAT CHANGES ─────────────────────────────────────────────────────────
   One field, `route_proof`, of the new `evidence` type, on each 交通費 entry
   row beside the existing 領収書. Optional.

   The TYPE is the real work and it is general, not a special case for this
   form: 証拠添付 is in the form builder palette, usable on any form, at top
   level or inside a repeat row, with the offered kinds (画像 / ファイル / URL)
   tickable per field. This migration is simply its first customer, and an
   admin can add the same field anywhere else without another migration.

   `evidence_kinds` is left UNSET on purpose — unset means all three, which is
   what this form wants. Setting it here would freeze the choice into data that
   an admin would then have to hunt for to change.

   ── WHY NO VALIDATION PROP ───────────────────────────────────────────────
   A `validation.regex` pinning the URL to jorudan.co.jp is deliberately NOT
   set. routes/applicationRoutes.ts does `const skipValidation = !!component_type`
   and this form is component_type='transportation', so the server validates
   nothing here; TransportationForm's own validator does not read
   validation.regex either. A rule that is enforced nowhere is worse than no
   rule, because it reads as a guarantee. The component still refuses a string
   that is not http(s), client-side.

   Re-runnable: the insert is skipped when a field named route_proof already
   exists. Paste-safe: block comments only, no backslash meta-commands.
   =========================================================================== */

BEGIN;

CREATE OR REPLACE FUNCTION _cc125(schema JSONB) RETURNS JSONB AS $fn$
DECLARE
  newf JSONB := jsonb_build_object(
    'name',          'route_proof',
    'label',         'ルート・金額の証拠',
    'label_en',      'Route / fare evidence',
    'type',          'evidence',
    'entry_field',   true,
    'file_category', 'transportation',
    'helper_text',   '乗換案内の検索結果URL、または運賃のわかる画像・ファイルを添付してください。'
  );
BEGIN
  IF jsonb_typeof(schema -> 'fields') <> 'array' THEN
    RETURN schema;
  END IF;

  /* Idempotent: a second run must not add a second copy. */
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(schema -> 'fields') AS e(f)
     WHERE f ->> 'name' = 'route_proof'
  ) THEN
    RETURN schema;
  END IF;

  /* Doubling the ordinal leaves an odd slot between every pair, so the new
     field slides in directly after 領収書 without renumbering anything. If
     receipt is ever removed it lands at the end instead of vanishing. */
  RETURN COALESCE(
    jsonb_set(schema, '{fields}', (
      WITH base AS (
        SELECT f, ford
          FROM jsonb_array_elements(schema -> 'fields') WITH ORDINALITY AS a(f, ford)
      ),
      anchor AS (
        SELECT COALESCE(
                 (SELECT ford FROM base WHERE f ->> 'name' = 'receipt' LIMIT 1),
                 (SELECT MAX(ford) FROM base)
               ) AS pos
      )
      SELECT jsonb_agg(x ORDER BY ord)
        FROM (
          SELECT f AS x, ford * 2 AS ord FROM base
          UNION ALL
          SELECT newf, (SELECT pos FROM anchor) * 2 + 1
        ) AS s(x, ord)
    )),
    schema);
END;
$fn$ LANGUAGE plpgsql IMMUTABLE;


UPDATE form_templates
   SET schema_definition = _cc125(schema_definition), updated_at = NOW()
 WHERE code = 'TRANSPORT_EXPENSE';

/* Versions no application is locked to can be patched in place. */
UPDATE form_template_versions ftv
   SET schema_definition = _cc125(ftv.schema_definition)
  FROM form_templates ft
 WHERE ft.code = 'TRANSPORT_EXPENSE' AND ftv.template_id = ft.id
   AND NOT EXISTS (SELECT 1 FROM applications a WHERE a.template_version_id = ftv.id);

/* A locked active version gets a NEW one published rather than rewritten: an
   application submitted before this change stays valid under the schema it was
   submitted against, and its detail page must not grow a field it never had.
   Same shape as 097 / 106 / 117 / 119 / 120 / 121. */
DO $$
DECLARE
  tpl UUID; canon JSONB; canon_settle JSONB; act_id UUID; act_schema JSONB; next_no INT;
BEGIN
  SELECT id, schema_definition, settlement_schema INTO tpl, canon, canon_settle
    FROM form_templates WHERE code = 'TRANSPORT_EXPENSE';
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
  VALUES (tpl, next_no, canon, canon_settle, TRUE, 'ルート・金額の証拠欄 / 125');
  RAISE NOTICE '125: v% を発行しました。', next_no;
END $$;

DROP FUNCTION _cc125(JSONB);


/* ── PROOF ─────────────────────────────────────────────────────────────────
   1. the field exists exactly ONCE, in the right place, on the canonical row
   2. the ACTIVE version carries it too — patching only the canonical row is the
      058 bug: already-submitted applications read the locked version, so the
      field would never appear for anyone
   3. no OTHER template gained an evidence field                               */
SELECT 'canonical' AS where_, f ->> 'name' AS field, f ->> 'type' AS type, ford AS position
  FROM form_templates t,
       jsonb_array_elements(t.schema_definition -> 'fields') WITH ORDINALITY AS a(f, ford)
 WHERE t.code = 'TRANSPORT_EXPENSE'
 ORDER BY ford;

SELECT v.version_number,
       v.is_active,
       (SELECT count(*) FROM applications a WHERE a.template_version_id = v.id) AS apps,
       EXISTS (SELECT 1 FROM jsonb_array_elements(v.schema_definition -> 'fields') AS e(f)
                WHERE f ->> 'name' = 'route_proof') AS has_proof
  FROM form_template_versions v
  JOIN form_templates t ON t.id = v.template_id
 WHERE t.code = 'TRANSPORT_EXPENSE'
 ORDER BY v.version_number;

SELECT t.code, count(*) AS evidence_fields
  FROM form_templates t,
       jsonb_array_elements(t.schema_definition -> 'fields') AS a(f)
 WHERE f ->> 'type' = 'evidence'
 GROUP BY t.code
 ORDER BY t.code;

COMMIT;
