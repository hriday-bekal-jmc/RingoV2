/* ===========================================================================
   152: 入社時申請 (ONBOARDING) — 口座 fields like 給与振込口座届; 通勤 fields follow 通勤方法

   Request (RINGO_入社手続きに係る申請):
     ・給与振込口座届と同様に、銀行番号・支店番号・預金種別を入力できるようにする
     ・車通勤や徒歩・自転車通勤の情報が入力できない（通勤方法を変えても経路①・定期代のまま）

   口座 (bank_group): adds 銀行番号 after 銀行名, 支店番号 after 支店名, 預金種別 before
   口座番号 — same checks as 給与振込口座届 (4 / 3 digits, 普通・当座), OPTIONAL like the
   rest of this form's 口座 fields. Rows read 銀行名/銀行番号/支店名, 支店番号/預金種別/口座番号.

   通勤 (commute_group), the 通勤変更届 pattern:
     ・通勤方法 values become TRAIN / WALK / BICYCLE / DRIVE (labels unchanged) — the values
       the distance lookup understands. Stored applications are converted too, so their
       labels keep resolving.
     ・経路①〜③, 3ヶ月定期代, 定期領収, 合計 → shown only for 公共交通機関 (TRAIN).
     ・車 / 徒歩 / 自転車 → 有料道路 (車 only), 通勤距離の取得 (from 住宅申請's 現住所 to the
       applicant's 勤務地), 自宅から会社までの距離. All optional, like the rest of the group.

   Retrofit rule (058): canonical row AND every version. Added fields are dropped and
   re-added, so re-running is idempotent. Each SET wrapped in COALESCE(..., original),
   guarded on jsonb_typeof = 'array'.
   Paste-safe: block comments only, no backslash anywhere, no COMMIT.
   =========================================================================== */

CREATE OR REPLACE FUNCTION pg_temp.ob_bank(fs jsonb) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT COALESCE(jsonb_agg(x ORDER BY i, k), fs) FROM (
    SELECT i, 0 AS k, c AS x
      FROM jsonb_array_elements(fs) WITH ORDINALITY AS a(c, i)
     WHERE c->>'name' NOT IN ('bank_code', 'branch_code', 'account_type')
    UNION ALL
    SELECT i, CASE WHEN c->>'name' = 'account_number' THEN -1 ELSE 1 END, z.extra
      FROM jsonb_array_elements(fs) WITH ORDINALITY AS a(c, i)
     CROSS JOIN LATERAL (SELECT CASE c->>'name'
       WHEN 'bank_name' THEN
         '{"name":"bank_code","type":"text","label":"銀行番号","label_en":"Bank Code","required":false,"col_span":"third","placeholder":"例）0005","validation":{"regex":"^[0-9]{4}$"}}'::jsonb
       WHEN 'branch_name' THEN
         '{"name":"branch_code","type":"text","label":"支店番号","label_en":"Branch Code","required":false,"col_span":"third","placeholder":"例）123","validation":{"regex":"^[0-9]{3}$"}}'::jsonb
       WHEN 'account_number' THEN
         '{"name":"account_type","type":"select","label":"預金種別","label_en":"Account Type","required":false,"col_span":"third","options":[{"value":"futsu","label_ja":"普通","label_en":"Ordinary"},{"value":"toza","label_ja":"当座","label_en":"Current"}]}'::jsonb
       END AS extra) z
     WHERE z.extra IS NOT NULL
  ) e
$f$;

CREATE OR REPLACE FUNCTION pg_temp.ob_commute(fs jsonb) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT COALESCE(jsonb_agg(x ORDER BY i), fs) FROM (
    SELECT i,
      CASE
        WHEN c->>'name' = 'commute_method' THEN c || jsonb_build_object('options',
          '[{"value":"TRAIN","label_ja":"公共交通機関","label_en":"Public Transport"},{"value":"WALK","label_ja":"徒歩","label_en":"Walking"},{"value":"BICYCLE","label_ja":"自転車","label_en":"Bicycle"},{"value":"DRIVE","label_ja":"車","label_en":"Car"}]'::jsonb)
        WHEN c->>'name' ~ '^route[123]_(transport|section|quarterly_pass)$'
          OR c->>'name' IN ('commuter_pass_receipt', 'quarterly_total')
          THEN c || '{"conditional_on":{"field":"commute_method","equals":"TRAIN"}}'::jsonb
        ELSE c
      END AS x
      FROM jsonb_array_elements(fs) WITH ORDINALITY AS a(c, i)
     WHERE c->>'name' NOT IN ('commute_toll', 'commute_distance_lookup', 'commute_distance')
    UNION ALL
    SELECT 100000 + n, f FROM (VALUES
      (1, '{"name":"commute_toll","type":"select","label":"有料道路","label_en":"Toll roads","required":false,"col_span":"third","helper_text":"「利用しない」を選ぶと、有料道路を通らない経路で距離を取得します","options":[{"value":"USE","label_ja":"利用する","label_en":"Use"},{"value":"AVOID","label_ja":"利用しない","label_en":"Avoid"}],"conditional_on":{"field":"commute_method","equals":"DRIVE"}}'::jsonb),
      (2, '{"name":"commute_distance_lookup","type":"distance_lookup","label":"通勤距離の取得","label_en":"Fetch Distance","required":false,"col_span":"third","helper_text":"住宅申請の「現住所」から勤務地までの距離を取得します","source_mode_field":"commute_method","source_toll_field":"commute_toll","source_address_field":"current_address","target_distance_field":"commute_distance","conditional_on":{"field":"commute_method","equals":["DRIVE","BICYCLE","WALK"]}}'::jsonb),
      (3, '{"name":"commute_distance","type":"number","unit":"km","decimal":true,"label":"自宅から会社までの距離","label_en":"Distance from Home to Office","required":false,"col_span":"third","validation":{"min":0},"conditional_on":{"field":"commute_method","equals":["DRIVE","BICYCLE","WALK"]}}'::jsonb)
    ) AS v(n, f)
  ) e
$f$;

CREATE OR REPLACE FUNCTION pg_temp.ob_patch(s jsonb) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT CASE WHEN jsonb_typeof(s->'fields') <> 'array' THEN s ELSE COALESCE(jsonb_set(s, '{fields}', (
    SELECT jsonb_agg(
      CASE
        WHEN g->>'name' = 'bank_group'    AND jsonb_typeof(g->'fields') = 'array' THEN jsonb_set(g, '{fields}', pg_temp.ob_bank(g->'fields'))
        WHEN g->>'name' = 'commute_group' AND jsonb_typeof(g->'fields') = 'array' THEN jsonb_set(g, '{fields}', pg_temp.ob_commute(g->'fields'))
        ELSE g
      END ORDER BY i)
      FROM jsonb_array_elements(s->'fields') WITH ORDINALITY AS a(g, i))), s) END
$f$;

UPDATE form_templates
   SET schema_definition = pg_temp.ob_patch(schema_definition), updated_at = NOW()
 WHERE code = 'ONBOARDING';

UPDATE form_template_versions v
   SET schema_definition = pg_temp.ob_patch(v.schema_definition)
  FROM form_templates t
 WHERE v.template_id = t.id AND t.code = 'ONBOARDING';

/* Stored 通勤方法 values → the new ones (drafts, returned and submitted alike). */
UPDATE applications a
   SET form_data = jsonb_set(a.form_data, '{commute_method}', to_jsonb(CASE a.form_data->>'commute_method'
         WHEN 'public' THEN 'TRAIN' WHEN 'walking' THEN 'WALK' WHEN 'bicycle' THEN 'BICYCLE' WHEN 'car' THEN 'DRIVE' END))
  FROM form_templates t
 WHERE a.template_id = t.id AND t.code = 'ONBOARDING'
   AND a.form_data->>'commute_method' IN ('public', 'walking', 'bicycle', 'car');
