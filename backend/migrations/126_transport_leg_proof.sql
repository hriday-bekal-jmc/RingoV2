/* ===========================================================================
   126: 交通費精算 — 証拠は「1日ごと」ではなく「経路1本ごと」へ

   125 put the evidence field at the ENTRY level, next to 領収書. That was the
   wrong level and this corrects it before anyone has stored a value.

   ── WHY ──────────────────────────────────────────────────────────────────
   The hierarchy is: entry (one day / visit) → routes (its legs).

       entries[]
         ├ routes   大阪→淀屋橋 ¥280, 淀屋橋→本町 ¥190, 本町→大阪 ¥280
         ├ receipt  (day-level attachment, already existed)
         └ route_proof  ← 125 put it HERE

   A 乗換案内 URL proves ONE leg. At the entry level, a three-journey day gets a
   single undifferentiated pile of links and the approver cannot tell which link
   proves which fare — which is the only question they are trying to answer.

   So the slot moves onto the leg, via `show_proof` on route_entry. That follows
   the existing per-leg toggle family (show_mode / show_date / show_round_trip /
   show_copy_return) rather than inventing a mechanism, and because it lives on
   route_entry itself, EVERY route_entry in the app can switch it on — 出張伺い
   included — instead of each form needing its own sibling field.

   ── WHY route_proof IS REMOVED, NOT KEPT ─────────────────────────────────
   Day-level attachment already exists on this form as `receipt`
   「領収書等（任意）」. Keeping route_proof too would leave two proof slots on one
   form with nothing to tell an applicant which to use.

   Safe to drop: it was introduced in 125 on version 6, which has ZERO
   applications, so no stored value can be lost. Versions 4 and 5 never had the
   field. The migration asserts this below rather than assuming it.

   Re-runnable: removal is a filter, the toggle is SET to a fixed value.
   Paste-safe: block comments only, no backslash meta-commands.
   =========================================================================== */

BEGIN;

CREATE OR REPLACE FUNCTION _cc126(schema JSONB) RETURNS JSONB AS $fn$
BEGIN
  IF jsonb_typeof(schema -> 'fields') <> 'array' THEN
    RETURN schema;
  END IF;

  RETURN COALESCE(
    jsonb_set(schema, '{fields}', COALESCE((
      SELECT jsonb_agg(
               CASE
                 WHEN f ->> 'name' = 'routes' AND f ->> 'type' = 'route_entry'
                 THEN f || '{"show_proof": true}'::jsonb
                 ELSE f
               END ORDER BY ford)
        FROM jsonb_array_elements(schema -> 'fields') WITH ORDINALITY AS a(f, ford)
       WHERE f ->> 'name' IS DISTINCT FROM 'route_proof'
    ), '[]'::jsonb)),
    schema);
END;
$fn$ LANGUAGE plpgsql IMMUTABLE;


/* GUARD — refuse to run if anything ever stored a route_proof value. The field is
   only two migrations old and should be unused, but "should be" is not a reason
   to delete someone's evidence. */
DO $$
DECLARE hits INT;
BEGIN
  SELECT count(*) INTO hits
    FROM applications a
    JOIN form_templates t ON t.id = a.template_id
   WHERE t.code = 'TRANSPORT_EXPENSE'
     AND a.form_data::text LIKE '%route_proof%';
  IF hits > 0 THEN
    RAISE EXCEPTION '126: % 件の申請が route_proof を保持しています。中止します。', hits;
  END IF;
END $$;


UPDATE form_templates
   SET schema_definition = _cc126(schema_definition), updated_at = NOW()
 WHERE code = 'TRANSPORT_EXPENSE';

/* Versions no application is locked to can be patched in place — v6 is the one
   125 published and it has no applications, so the stray field leaves with it and
   no v7 is needed. v4 and v5 are locked and never had the field. */
UPDATE form_template_versions ftv
   SET schema_definition = _cc126(ftv.schema_definition)
  FROM form_templates ft
 WHERE ft.code = 'TRANSPORT_EXPENSE' AND ftv.template_id = ft.id
   AND NOT EXISTS (SELECT 1 FROM applications a WHERE a.template_version_id = ftv.id);

/* Publish only if the ACTIVE version is locked and now differs — same shape as
   097 / 106 / 117 / 119-121 / 125. Expected to be a no-op here. */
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
  VALUES (tpl, next_no, canon, canon_settle, TRUE, '経路ごとの証拠添付 / 126');
  RAISE NOTICE '126: v% を発行しました。', next_no;
END $$;

DROP FUNCTION _cc126(JSONB);


/* ── PROOF ─────────────────────────────────────────────────────────────────
   1. route_proof is gone and routes carries show_proof, canonical AND active
   2. no other template's route_entry switched itself on — the toggle is opt-in,
      and 出張伺い's routes quietly sprouting an evidence slot would be a real bug */
SELECT f ->> 'name' AS field, f ->> 'type' AS type, f ->> 'show_proof' AS show_proof, ford AS position
  FROM form_templates t,
       jsonb_array_elements(t.schema_definition -> 'fields') WITH ORDINALITY AS a(f, ford)
 WHERE t.code = 'TRANSPORT_EXPENSE'
 ORDER BY ford;

SELECT v.version_number, v.is_active,
       (SELECT count(*) FROM applications a WHERE a.template_version_id = v.id) AS apps,
       EXISTS (SELECT 1 FROM jsonb_array_elements(v.schema_definition -> 'fields') AS e(f)
                WHERE f ->> 'name' = 'route_proof')                       AS stray_field,
       EXISTS (SELECT 1 FROM jsonb_array_elements(v.schema_definition -> 'fields') AS e(f)
                WHERE f ->> 'name' = 'routes' AND f ->> 'show_proof' = 'true') AS leg_proof
  FROM form_template_versions v
  JOIN form_templates t ON t.id = v.template_id
 WHERE t.code = 'TRANSPORT_EXPENSE'
 ORDER BY v.version_number;

SELECT t.code, f ->> 'name' AS route_field, COALESCE(f ->> 'show_proof', 'off') AS show_proof
  FROM form_templates t,
       jsonb_array_elements(t.schema_definition -> 'fields') AS a(f)
 WHERE f ->> 'type' = 'route_entry'
 ORDER BY t.code;

COMMIT;
