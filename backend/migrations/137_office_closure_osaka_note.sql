/* ===========================================================================
   137: 事務所閉鎖時の申請 — 出勤場所に大阪本部の注意書き

   From the spec sheet (事務所閉鎖時の出勤 → 出勤場所に追加):
     ※大阪本部出勤：空調の事前申請が必要です。入館・エレベーター利用もご注意ください。
     + the procedure document (Google Docs).

   HOW: `helper_text` on work_entries.work_location — the same 補足説明 the 出張申請
   大阪本部セキュリティカード貸出 note uses; URLs in it render as links. Row columns did
   not draw helper text until this change (RepeatCell, StandardInput.tsx), which is
   why this needed code at all.

   It is a read-time display prop, so it goes on the canonical row AND EVERY version —
   drafts and returned applications see the note too (CLAUDE.md, version locking).
   After this, admins can edit the wording in the builder (補足説明) like any field.

   Idempotent: SETs a fixed value by field name. Paste-safe: block comments only, no
   backslash meta-commands.
   =========================================================================== */

BEGIN;

CREATE OR REPLACE FUNCTION _m137(schema JSONB) RETURNS JSONB AS $fn$
DECLARE
  note TEXT := '※大阪本部出勤：空調の事前申請が必要です。入館・エレベーター利用もご注意ください。詳細：https://docs.google.com/document/d/15I9LzlU_zwpgdCXw20prBv2XHDa3jBoCx557hnQB2_8/edit?tab=t.67iaxm9nxjme';
BEGIN
  IF jsonb_typeof(schema -> 'fields') <> 'array' THEN
    RETURN schema;
  END IF;

  /* jsonb_agg over an empty array yields NULL and would violate NOT NULL — hence the
     COALESCE back to the original (guard from 058/082/085). */
  RETURN COALESCE(jsonb_set(schema, '{fields}', (
    SELECT jsonb_agg(
      CASE
        WHEN f->>'name' = 'work_entries' AND jsonb_typeof(f -> 'fields') = 'array' THEN
          COALESCE(jsonb_set(f, '{fields}', (
            SELECT jsonb_agg(
              CASE WHEN c->>'name' = 'work_location'
                   THEN c || jsonb_build_object('helper_text', note)
                   ELSE c END
              ORDER BY ci)
            FROM jsonb_array_elements(f -> 'fields') WITH ORDINALITY AS cc(c, ci)
          )), f)
        ELSE f
      END
      ORDER BY i)
    FROM jsonb_array_elements(schema -> 'fields') WITH ORDINALITY AS t(f, i)
  )), schema);
END;
$fn$ LANGUAGE plpgsql;

UPDATE form_templates
   SET schema_definition = _m137(schema_definition)
 WHERE code = 'OFFICE_OVERTIME';

UPDATE form_template_versions ftv
   SET schema_definition = _m137(ftv.schema_definition)
  FROM form_templates ft
 WHERE ft.code = 'OFFICE_OVERTIME' AND ftv.template_id = ft.id;

DROP FUNCTION _m137(JSONB);

COMMIT;
