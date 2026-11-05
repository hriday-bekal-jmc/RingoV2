/*
  KOT取得に使う日付の一覧 — read-only. Paste into psql on any environment.

  KOT fetches attendance for the dates marked 重複チェック (claim_date) in the form
  builder: 単日 = that day, 開始 + 終了 = the period between them. A repeat-group date
  counts once per row. Marks come from the form's CURRENT setting (canonical
  form_templates), the same rule as the duplicate check.

  Query 1: every marked date, per active form, in field order.
  Query 2: active forms with no marked date (KOT fetch is unavailable for them).
*/

WITH phases AS (
  SELECT t.id, t.code, COALESCE(t.title_ja, t.title) AS form, t.component_type,
         x.phase_no, x.phase, x.sch
    FROM form_templates t
   CROSS JOIN LATERAL (VALUES (1, '稟議', t.schema_definition),
                              (2, '精算', t.settlement_schema)) AS x(phase_no, phase, sch)
   WHERE t.is_active
),
top AS (
  SELECT p.*, f.fld, f.ord
    FROM phases p,
         jsonb_array_elements(CASE WHEN jsonb_typeof(p.sch->'fields') = 'array'
                                   THEN p.sch->'fields' ELSE '[]'::jsonb END)
           WITH ORDINALITY AS f(fld, ord)
),
flat AS (
  SELECT id, code, form, component_type, phase_no, phase, ord * 1000 AS ord,
         NULL::text AS grp, fld
    FROM top
  UNION ALL
  SELECT top.id, top.code, top.form, top.component_type, top.phase_no, top.phase,
         top.ord * 1000 + c.ord,
         COALESCE(top.fld->>'label_ja', top.fld->>'label', top.fld->>'name')
           || CASE WHEN top.fld->>'type' = 'repeat_group' THEN '（各行）' ELSE '' END,
         c.fld
    FROM top,
         jsonb_array_elements(CASE WHEN jsonb_typeof(top.fld->'fields') = 'array'
                                   THEN top.fld->'fields' ELSE '[]'::jsonb END)
           WITH ORDINALITY AS c(fld, ord)
)
SELECT form, code, phase,
       grp AS group_name,
       COALESCE(fld->>'label_ja', fld->>'label', fld->>'name') AS field,
       fld->>'name' AS field_name,
       CASE fld->>'claim_date' WHEN 'single' THEN '単日' WHEN 'start' THEN '開始' WHEN 'end' THEN '終了' END AS kot_date,
       CASE WHEN component_type = 'transportation' AND fld->>'entry_field' = 'true' THEN '各明細' END AS note
  FROM flat
 WHERE fld->>'type' = 'date'
   AND fld->>'claim_date' IN ('single', 'start', 'end')
 ORDER BY form, phase_no, ord;

SELECT COALESCE(t.title_ja, t.title) AS form_without_kot_dates, t.code
  FROM form_templates t
 WHERE t.is_active
   AND COALESCE(t.schema_definition::text, '') NOT SIMILAR TO '%"claim_date": ?"(single|start|end)"%'
   AND COALESCE(t.settlement_schema::text, '') NOT SIMILAR TO '%"claim_date": ?"(single|start|end)"%'
 ORDER BY 1;
