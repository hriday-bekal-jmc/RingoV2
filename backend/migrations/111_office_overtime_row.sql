/* ===========================================================================
   111: 事務所閉鎖時の申請 — 担当者1名/行・出勤場所・行の複製・日付幅

   Five rules from the post-testing review of OFFICE_OVERTIME
   (事務所閉鎖時・早出・作業延長):

     1. 一行につき担当者一人まで（作業担当者1名に対して、代休の有無が1つのため）
     2. 担当者を選択できるようにする（既存の user_picker を再利用）
     3. 他の行（一つ上の行）をコピーできるようにする
     4. 日付のフォームが小さくて見えていないので、サイズ調整する
     5. 出勤場所（新規列）

   ── THE ACTUAL PROBLEM IS RULE 1, AND IT IS A DATA PROBLEM ───────────────
   Every 作業予定 row carries ONE 代休の有無 and ONE 代休取得予定日, but 担当者 was
   free text — so people typed 「谷岡、土居、椋本」 into one row. Three people then
   share a single 代休 answer, which cannot be correct for all of them. Everything
   else follows from fixing that: 担当者 must be one person (rule 2), and because
   one-person-per-row means retyping the same date / time / 業務 for each of them,
   a row has to be copyable (rule 3).

   ── 担当者: type `text` -> `user_picker` ─────────────────────────────────
   The picker the app already has — the one 同行者 and 参加者 use. Nothing new was
   written for this: `user_picker` had simply never been wired into repeat-group
   cells, so the cell renderer gained one branch calling the same component. Its
   「+ 外部追加」 box already covers naming a contractor or someone from another
   branch who has no account.

   The stored shape goes from a plain string to user_picker's JSON array, and the
   read side needs nothing — FieldValueContent already routes user_picker to
   UserPickerDisplay. Two 事務所閉鎖 applications exist, both holding throwaway test
   text ('fgds', 'a'); those parse as "no users" and show 「—」 on their locked
   version. Nothing of value is lost and nothing is rewritten.

   ── 行の複製 ─────────────────────────────────────────────────────────────
   Rule 3 is frontend (a 複製 button per row). The only schema part is
   `duplicate_clears`, naming the fields a copy must NOT inherit. Without it the
   feature defeats its own purpose: you copy a row to enter the NEXT person and
   silently get two rows naming the same one — precisely what rule 1 forbids.

   ── LAYOUT ───────────────────────────────────────────────────────────────
   The row was 7 fields of quarter/half wrapping arbitrarily, and `quarter`
   (3 of 12 columns) is the width that clipped a date to 「2026/1(」 on 休暇申請 —
   a date control carries an icon, the text, a clear × and a chevron. Rebuilt in
   the spec's own column order as three clean rows of 12:

     日付 third   | 開始時間 third | 終了時間 third
     業務 half    | 出勤場所 half
     担当者 full
     代休 third   | 代休取得予定日 third

   Every control is now third or wider, so the two times are fixed alongside the
   two dates.

   担当者 gets the FULL width on its own line, not a third: user_picker renders a
   pill per selected person, a 選択 button and a 外部追加 button, and opens its
   search panel inline underneath. At a third the pills wrap after one name and
   the panel is unusable.

   ── HISTORY IS NOT REWRITTEN ─────────────────────────────────────────────
   Canonical plus every version NOT locked to an application; a locked active
   version is superseded by a new one (the 097 / 106 / 107 / 108 pattern).

   ── NO "ALREADY RAN" GATE ────────────────────────────────────────────────
   Deliberately, for the reason 110 documents: an early-return on "the new field
   exists" makes a migration re-runnable but FROZEN, so a later label or option
   edit can never reach a database that ran an earlier draft. This transform is
   idempotent by construction — it rebuilds work_entries' children from a listed
   order rather than appending — so running it twice is a no-op and running it
   after an edit picks the edit up.
   =========================================================================== */

BEGIN;

/* ── 1. 出勤場所 — the one genuinely new field ─────────────────────────────── */

CREATE TEMP TABLE _oo_new AS
SELECT '{
   "name": "work_location", "label": "出勤場所", "label_en": "Work Location",
   "type": "text", "required": true, "col_span": "half",
   "placeholder": "例）本社 / 大阪事務所 / 客先"
 }'::jsonb AS work_location;


/* ── 2. The transform ─────────────────────────────────────────────────────── */
/* jsonb_agg over an empty array yields NULL and would violate the NOT NULL on
   schema_definition, so every jsonb_set is wrapped in COALESCE(..., original) —
   the guard migrations 082 / 085 established. */
CREATE OR REPLACE FUNCTION _oo111(schema JSONB) RETURNS JSONB AS $fn$
DECLARE
  f_loc JSONB;
BEGIN
  SELECT work_location INTO f_loc FROM _oo_new;

  IF jsonb_typeof(schema -> 'fields') <> 'array' THEN
    RETURN schema;
  END IF;

  RETURN COALESCE(
    jsonb_set(schema, '{fields}', (
      SELECT jsonb_agg(
               CASE
                 WHEN fld->>'name' = 'work_entries'
                      AND jsonb_typeof(fld->'fields') = 'array'
                 THEN COALESCE(
                        jsonb_set(
                          /* 複製 must not carry 担当者 to the copy. */
                          fld || '{"duplicate_clears": ["person"]}'::jsonb,
                          '{fields}',
                          /* Listed in reading order. Rebuilt rather than patched in
                             place, which is what makes a re-run a no-op: the order
                             and the spans come from here every time. `fld` is a
                             FROM-clause column, so each piece is a one-level
                             correlated subquery — a derived table over it would be
                             an invalid two-level correlation. */
                            COALESCE((SELECT jsonb_agg(k || '{"col_span": "third"}'::jsonb)
                                        FROM jsonb_array_elements(fld->'fields') AS a(k)
                                       WHERE k->>'name' = 'work_date'),  '[]'::jsonb)
                         || COALESCE((SELECT jsonb_agg(k || '{"col_span": "third"}'::jsonb)
                                        FROM jsonb_array_elements(fld->'fields') AS b(k)
                                       WHERE k->>'name' = 'start_time'), '[]'::jsonb)
                         || COALESCE((SELECT jsonb_agg(k || '{"col_span": "third"}'::jsonb)
                                        FROM jsonb_array_elements(fld->'fields') AS c(k)
                                       WHERE k->>'name' = 'end_time'),   '[]'::jsonb)
                         || COALESCE((SELECT jsonb_agg(k || '{"col_span": "half"}'::jsonb)
                                        FROM jsonb_array_elements(fld->'fields') AS d(k)
                                       WHERE k->>'name' = 'task'),       '[]'::jsonb)
                         || jsonb_build_array(f_loc)
                            /* 担当者: the app's existing user_picker, which simply
                               had never been wired into repeat-group cells. FULL
                               width — it renders a pill per person plus two
                               buttons, and opens its search panel inline. */
                         || COALESCE((SELECT jsonb_agg((k - 'placeholder')
                                               || '{"type": "user_picker"}'::jsonb
                                               || '{"col_span": "full"}'::jsonb)
                                        FROM jsonb_array_elements(fld->'fields') AS e(k)
                                       WHERE k->>'name' = 'person'),     '[]'::jsonb)
                         || COALESCE((SELECT jsonb_agg(k || '{"col_span": "third"}'::jsonb)
                                        FROM jsonb_array_elements(fld->'fields') AS g(k)
                                       WHERE k->>'name' = 'compensatory_leave'), '[]'::jsonb)
                         || COALESCE((SELECT jsonb_agg(k || '{"col_span": "third"}'::jsonb)
                                        FROM jsonb_array_elements(fld->'fields') AS h(k)
                                       WHERE k->>'name' = 'compensatory_leave_date'), '[]'::jsonb)
                            /* Anything a later migration adds keeps its place at the
                               end rather than being dropped by this rebuild. */
                         || COALESCE((SELECT jsonb_agg(k ORDER BY kord)
                                        FROM jsonb_array_elements(fld->'fields')
                                             WITH ORDINALITY AS i(k, kord)
                                       WHERE k->>'name' NOT IN (
                                         'work_date', 'start_time', 'end_time', 'task',
                                         'work_location', 'person',
                                         'compensatory_leave', 'compensatory_leave_date')
                                     ), '[]'::jsonb)
                        ), fld)
                 ELSE fld
               END
               ORDER BY ord)
        FROM jsonb_array_elements(schema->'fields') WITH ORDINALITY AS t(fld, ord)
    )),
    schema);
END;
$fn$ LANGUAGE plpgsql;


/* Canonical row. */
UPDATE form_templates
   SET schema_definition = _oo111(schema_definition), updated_at = NOW()
 WHERE code = 'OFFICE_OVERTIME';

/* Every version NOT locked to an application. */
UPDATE form_template_versions ftv
   SET schema_definition = _oo111(ftv.schema_definition)
  FROM form_templates ft
 WHERE ft.code = 'OFFICE_OVERTIME' AND ftv.template_id = ft.id
   AND NOT EXISTS (SELECT 1 FROM applications a WHERE a.template_version_id = ftv.id);


/* ── 3. If the ACTIVE version is locked, publish a new one ────────────────── */
DO $$
DECLARE
  tpl UUID; canon JSONB; canon_settle JSONB;
  act_id UUID; act_schema JSONB; next_no INT;
BEGIN
  SELECT id, schema_definition, settlement_schema
    INTO tpl, canon, canon_settle
    FROM form_templates WHERE code = 'OFFICE_OVERTIME';
  IF tpl IS NULL THEN RETURN; END IF;

  SELECT id, schema_definition INTO act_id, act_schema
    FROM form_template_versions
   WHERE template_id = tpl AND is_active = TRUE LIMIT 1;
  IF act_id IS NULL OR act_schema = canon THEN RETURN; END IF;

  /* Not locked — the UPDATE above already brought it in line. */
  IF NOT EXISTS (SELECT 1 FROM applications WHERE template_version_id = act_id) THEN
    RETURN;
  END IF;

  SELECT COALESCE(MAX(version_number), 0) + 1 INTO next_no
    FROM form_template_versions WHERE template_id = tpl;

  UPDATE form_template_versions SET is_active = FALSE WHERE template_id = tpl;
  INSERT INTO form_template_versions
    (template_id, version_number, schema_definition, settlement_schema, is_active, notes)
  VALUES (tpl, next_no, canon, canon_settle, TRUE,
          '担当者を選択式に（user_picker 再利用）/ 出勤場所を追加 / 行の複製 / 日付・時刻の幅調整 / 111');

  RAISE NOTICE '111: v% を発行しました（旧版は申請が参照しているため保持）。', next_no;
END $$;

DROP FUNCTION _oo111(JSONB);
DROP TABLE _oo_new;


/* ── 4. PROOF ──────────────────────────────────────────────────────────────
   In BOTH the canonical row and the ACTIVE version:
     work_location present                     = 1
     person is user_picker                     = 1
     duplicate_clears names person             = 1
     children narrower than `third`            = 0   <- the whole of rule 4
     child order                               = the spec's column order */
WITH src AS (
  SELECT 'canonical' AS where_, t.schema_definition AS sch
    FROM form_templates t WHERE t.code = 'OFFICE_OVERTIME'
  UNION ALL
  SELECT 'active_version', v.schema_definition
    FROM form_templates t
    JOIN form_template_versions v ON v.template_id = t.id AND v.is_active
   WHERE t.code = 'OFFICE_OVERTIME'
), grp AS (
  SELECT src.where_, f AS g
    FROM src, jsonb_array_elements(src.sch->'fields') AS a(f)
   WHERE f->>'name' = 'work_entries'
), kid AS (
  SELECT grp.where_, grp.g, k, kord
    FROM grp, jsonb_array_elements(grp.g->'fields') WITH ORDINALITY AS b(k, kord)
)
SELECT where_,
       count(*) FILTER (WHERE k->>'name' = 'work_location')                 AS work_location,
       count(*) FILTER (WHERE k->>'name' = 'person'
                          AND k->>'type' = 'user_picker')                   AS person_is_picker,
       count(*) FILTER (WHERE k->>'name' = 'person'
                          AND k->>'type' = 'text')                          AS person_still_text,
       count(*) FILTER (WHERE COALESCE(k->>'col_span','full') = 'quarter')  AS too_narrow,
       count(*) FILTER (WHERE k->>'name' = 'person'
                          AND k->>'col_span' = 'full')                      AS person_full_width,
       max((g->'duplicate_clears')::text)                                   AS duplicate_clears,
       string_agg(k->>'name', ' | ' ORDER BY kord)                          AS child_order
  FROM kid
 GROUP BY where_
 ORDER BY where_;

COMMIT;
