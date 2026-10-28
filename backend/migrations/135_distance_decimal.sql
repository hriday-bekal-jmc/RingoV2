/* ===========================================================================
   135 — 通勤変更届: allow decimals in 自宅から会社までの距離

   THE BUG (reported: 「小数点がダメと言われた」→ retried → 「使えた」)
   The field rendered as <input type="number"> with no `step`, so the browser
   defaulted to step = 1 and blocked 申請する on 12.3 with its own tooltip
   (「有効な値として最も近いのは 12 と 13 です」) — before the app's validation ran.
   Saving a 下書き skips that browser check and the server accepts decimals, so the
   same value later submitted fine from 申請履歴: it looked intermittent. The
   「距離を自動計算」 button writes 1-decimal values (e.g. 12.3), so it hit this too.

   THE FIX: a `decimal` field prop; StandardInput renders step="any" for it. Opt-in,
   because a 人数 or 日数 field should stay whole numbers.

   ── WHY EVERY VERSION, INCLUDING ONES APPLICATIONS REFERENCE ─────────────────
   `decimal` only changes how the input RENDERS — it computes nothing and stores
   nothing different. Drafts and 差し戻し applications are edited through their LOCKED
   version, so patching only the active one would leave exactly the people who hit
   this bug still hitting it. Same class of prop as show_proof (129–133).

   Re-runnable (setting the same prop twice is a no-op). Paste-safe: block comments
   only, no backslash meta-commands.
   =========================================================================== */

BEGIN;

/* Walk a fields array at any depth (field_group / repeat_group children) and mark
   every field named home_distance. plpgsql, not sql, so the self-reference resolves
   at call time. An empty array maps to an empty array, never NULL. */
CREATE OR REPLACE FUNCTION _m135_mark(flds JSONB) RETURNS JSONB AS $fn$
DECLARE out JSONB;
BEGIN
  IF jsonb_typeof(flds) IS DISTINCT FROM 'array' THEN RETURN flds; END IF;
  SELECT COALESCE(jsonb_agg(
           CASE
             WHEN f->>'name' = 'home_distance'
               THEN f || '{"decimal": true}'::jsonb
             WHEN jsonb_typeof(f->'fields') = 'array'
               THEN f || jsonb_build_object('fields', _m135_mark(f->'fields'))
             ELSE f
           END ORDER BY ord), '[]'::jsonb)
    INTO out
    FROM jsonb_array_elements(flds) WITH ORDINALITY AS t(f, ord);
  RETURN out;
END;
$fn$ LANGUAGE plpgsql;

UPDATE form_templates
   SET schema_definition = COALESCE(
         jsonb_set(schema_definition, '{fields}', _m135_mark(schema_definition->'fields')),
         schema_definition),
       updated_at = NOW()
 WHERE code = 'COMMUTE_CHANGE'
   AND jsonb_typeof(schema_definition->'fields') = 'array';

/* Every version — see the header for why referenced ones are included. */
UPDATE form_template_versions ftv
   SET schema_definition = COALESCE(
         jsonb_set(ftv.schema_definition, '{fields}', _m135_mark(ftv.schema_definition->'fields')),
         ftv.schema_definition)
  FROM form_templates ft
 WHERE ft.code = 'COMMUTE_CHANGE'
   AND ftv.template_id = ft.id
   AND jsonb_typeof(ftv.schema_definition->'fields') = 'array';

DROP FUNCTION _m135_mark(JSONB);

COMMIT;

/* ── PROOF ───────────────────────────────────────────────────────────────────
   Every row that HAS a home_distance must now have it marked decimal. Expect
   with_distance = marked_decimal on every line. */
SELECT 'canonical' AS where_,
       (t.schema_definition::text LIKE '%"home_distance"%')                         AS with_distance,
       (jsonb_path_exists(t.schema_definition,
          '$.**.fields[*] ? (@.name == "home_distance" && @.decimal == true)'))      AS marked_decimal
  FROM form_templates t WHERE t.code = 'COMMUTE_CHANGE'
UNION ALL
SELECT 'v' || v.version_number,
       (v.schema_definition::text LIKE '%"home_distance"%'),
       (jsonb_path_exists(v.schema_definition,
          '$.**.fields[*] ? (@.name == "home_distance" && @.decimal == true)'))
  FROM form_template_versions v
  JOIN form_templates t ON t.id = v.template_id
 WHERE t.code = 'COMMUTE_CHANGE'
 ORDER BY 1;
