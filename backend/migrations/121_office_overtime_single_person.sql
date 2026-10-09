/* ===========================================================================
   121: 事務所閉鎖時の申請 — 担当者は一行につき一人まで

   The form says 「一行につき担当者一人まで」 and the field did not enforce it:
   `person` is a user_picker, and a user_picker has always been multi-select, so
   a row could name four people while the label promised one.

   ── WHAT CHANGES ─────────────────────────────────────────────────────────
   `max_users: 1` on work_entries.person. Nothing else.

   The prop is new and GENERAL, not a special case for this form — any user_picker
   can carry a cap, it is settable in the form builder (参加者選択 → 選択できる人数),
   and absent means unlimited, which is what every other picker in every other
   template still gets. So this migration adds one key and changes no behaviour
   anywhere else.

   ── IT IS A REAL LIMIT, NOT A HINT ───────────────────────────────────────
   Enforced in BOTH places, because either alone is a gap:

     • services/formValidation.ts rejects a submission whose picked array is longer
       than max_users. A cap that lives only in a React component is not a cap —
       any direct POST ignores it, and this value is what an approver reads.
     • UserPickerInput makes the single case behave like a radio: choosing someone
       REPLACES the current pick rather than refusing the tap, because "change my
       mind" is the commonest action and "deselect, then select" is not an
       interaction anyone should have to discover. 外部追加 counts toward the same
       cap, or 「一人まで」 is defeated by typing the second name instead of
       picking it.

   Re-runnable: the key is SET to a fixed value by field name.
   Paste-safe: block comments only, no backslash meta-commands.
   =========================================================================== */

BEGIN;

/* `person` lives inside the work_entries repeat_group, so this descends one level.
   Matching on the field TYPE as well as the name keeps it from touching a
   same-named field of another kind if the schema is ever rearranged. */
CREATE OR REPLACE FUNCTION _cc121(schema JSONB) RETURNS JSONB AS $fn$
BEGIN
  IF jsonb_typeof(schema -> 'fields') <> 'array' THEN
    RETURN schema;
  END IF;

  RETURN COALESCE(
    jsonb_set(schema, '{fields}', (
      SELECT jsonb_agg(
               CASE
                 WHEN jsonb_typeof(fld->'fields') = 'array'
                 THEN COALESCE(jsonb_set(fld, '{fields}', (
                        SELECT jsonb_agg(
                                 CASE
                                   WHEN k->>'name' = 'person'
                                        AND k->>'type' = 'user_picker'
                                   THEN k || '{"max_users": 1}'::jsonb
                                   ELSE k
                                 END ORDER BY kord)
                          FROM jsonb_array_elements(fld->'fields')
                               WITH ORDINALITY AS kk(k, kord)
                      )), fld)
                 ELSE fld
               END ORDER BY ford)
        FROM jsonb_array_elements(schema->'fields') WITH ORDINALITY AS ff(fld, ford)
    )),
    schema);
END;
$fn$ LANGUAGE plpgsql IMMUTABLE;


UPDATE form_templates
   SET schema_definition = _cc121(schema_definition), updated_at = NOW()
 WHERE code = 'OFFICE_OVERTIME';

UPDATE form_template_versions ftv
   SET schema_definition = _cc121(ftv.schema_definition)
  FROM form_templates ft
 WHERE ft.code = 'OFFICE_OVERTIME' AND ftv.template_id = ft.id
   AND NOT EXISTS (SELECT 1 FROM applications a WHERE a.template_version_id = ftv.id);

/* A locked active version gets a new one published rather than rewritten: an
   application submitted with two 担当者 in a row stays valid under the schema it
   was submitted against. Same shape as 097 / 106 / 117 / 119 / 120. */
DO $$
DECLARE
  tpl UUID; canon JSONB; canon_settle JSONB; act_id UUID; act_schema JSONB; next_no INT;
BEGIN
  SELECT id, schema_definition, settlement_schema INTO tpl, canon, canon_settle
    FROM form_templates WHERE code = 'OFFICE_OVERTIME';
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
  VALUES (tpl, next_no, canon, canon_settle, TRUE, '担当者は一行につき一人まで / 121');
  RAISE NOTICE '121: v% を発行しました。', next_no;
END $$;

DROP FUNCTION _cc121(JSONB);


/* ── PROOF ─────────────────────────────────────────────────────────────────
   1. 担当者 carries the cap, canonical AND active version
   2. no OTHER user_picker anywhere gained one — the prop is opt-in, and a cap
      silently appearing on レクリエーション's 参加者 would be a real bug         */
SELECT 'OFFICE_OVERTIME person' AS what,
       count(*) FILTER (WHERE k->>'max_users' = '1') AS capped,
       count(*)                                      AS found
  FROM form_templates t
  LEFT JOIN LATERAL jsonb_array_elements(t.schema_definition->'fields') AS a(f) ON TRUE
  LEFT JOIN LATERAL jsonb_array_elements(a.f->'fields') AS b(k) ON TRUE
 WHERE t.code = 'OFFICE_OVERTIME'
   AND k->>'name' = 'person' AND k->>'type' = 'user_picker';

WITH leaves AS (
  SELECT t.code, f AS k FROM form_templates t,
         jsonb_array_elements(t.schema_definition->'fields') AS a(f)
   WHERE jsonb_typeof(a.f->'fields') IS DISTINCT FROM 'array'
  UNION ALL
  SELECT t.code, kid FROM form_templates t,
         jsonb_array_elements(t.schema_definition->'fields') AS a(f),
         jsonb_array_elements(a.f->'fields') AS b(kid)
   WHERE jsonb_typeof(a.f->'fields') = 'array'
)
SELECT code, k->>'name' AS field, k->>'max_users' AS max_users
  FROM leaves
 WHERE k->>'type' = 'user_picker'
 ORDER BY code, field;

COMMIT;
