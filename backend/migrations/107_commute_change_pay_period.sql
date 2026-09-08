/* ===========================================================================
   107: 通勤変更届 — 変更月度を変更日から自動入力

   The second of the spec sheet's "not calculated automatically" complaints.
   変更月度 is pure date arithmetic, so it can be derived; 所定労働日数 and
   変更前の日数 cannot (they need to know which days are 会社休日 / 祝日, which this
   database does not hold) and stay hand-entered by decision.

   HOW: 変更(予定)日 gains `pay_period_field: "change_month"`, the same
   "auto-fill a sibling" shape user_picker already uses with `count_field`. The
   client fills it live as the date is picked; applyComputedFormData recomputes it
   on submit, so the stored value never depends on the browser.

   THE RULE (from the 交通費変更申請書 GAS, which is what payroll applies):
   the company month runs 前月21日 〜 当月20日, so a date on or after the 21st
   belongs to the NEXT month's 月度.
     2026-07-20 -> 2026年7月度
     2026-07-21 -> 2026年8月度
     2026-12-21 -> 2027年1月度   (the year rolls)
   Boundaries are covered by backend/src/services/payPeriod.test.ts.

   change_month stays an editable text field. It is filled, not locked: if payroll
   ever needs to override one, they can type over it, and the next change to the
   date re-fills it.

   Idempotent and re-runnable. Paste-safe: block comments only, no backslash
   meta-commands.
   =========================================================================== */

BEGIN;

CREATE OR REPLACE FUNCTION _cc_set_pay_period(schema JSONB) RETURNS JSONB AS $fn$
BEGIN
  IF jsonb_typeof(schema -> 'fields') <> 'array' THEN
    RETURN schema;
  END IF;

  /* jsonb_agg over an empty array yields NULL and would violate NOT NULL, hence
     the COALESCE back to the original — the guard migrations 058/082/085 use. */
  RETURN COALESCE(
    jsonb_set(schema, '{fields}', (
      SELECT jsonb_agg(
               CASE
                 WHEN fld->>'name' = 'change_date'
                 THEN fld
                      || '{"pay_period_field": "change_month"}'::jsonb
                      || '{"helper_text": "この日付から変更月度を自動判定します（21日以降は翌月度）。"}'::jsonb
                 /* The target field: say that it fills itself, so nobody wonders
                    why typing into it gets overwritten. */
                 WHEN fld->>'name' = 'change_period_group'
                      AND jsonb_typeof(fld->'fields') = 'array'
                 THEN COALESCE(jsonb_set(fld, '{fields}', (
                        SELECT jsonb_agg(
                                 CASE WHEN c->>'name' = 'change_month'
                                      THEN c || '{"helper_text": "変更日から自動入力されます。"}'::jsonb
                                      ELSE c END
                                 ORDER BY cord)
                          FROM jsonb_array_elements(fld->'fields') WITH ORDINALITY AS ct(c, cord)
                      )), fld)
                 ELSE fld
               END
               ORDER BY ord)
        FROM jsonb_array_elements(schema->'fields') WITH ORDINALITY AS t(fld, ord)
    )),
    schema);
END;
$fn$ LANGUAGE plpgsql;


UPDATE form_templates
   SET schema_definition = _cc_set_pay_period(schema_definition), updated_at = NOW()
 WHERE code = 'COMMUTE_CHANGE';

/* Versions not locked to an application. A locked version is the schema its
   applications were submitted under; the block below publishes a new one instead. */
UPDATE form_template_versions ftv
   SET schema_definition = _cc_set_pay_period(ftv.schema_definition)
  FROM form_templates ft
 WHERE ft.code = 'COMMUTE_CHANGE' AND ftv.template_id = ft.id
   AND NOT EXISTS (SELECT 1 FROM applications a WHERE a.template_version_id = ftv.id);


DO $$
DECLARE
  tpl UUID; canon JSONB; canon_settle JSONB;
  act_id UUID; act_schema JSONB; next_no INT;
BEGIN
  SELECT id, schema_definition, settlement_schema
    INTO tpl, canon, canon_settle
    FROM form_templates WHERE code = 'COMMUTE_CHANGE';
  IF tpl IS NULL THEN RETURN; END IF;

  SELECT id, schema_definition INTO act_id, act_schema
    FROM form_template_versions
   WHERE template_id = tpl AND is_active = TRUE LIMIT 1;
  IF act_id IS NULL OR act_schema = canon THEN RETURN; END IF;

  IF NOT EXISTS (SELECT 1 FROM applications WHERE template_version_id = act_id) THEN
    RETURN;
  END IF;

  SELECT COALESCE(MAX(version_number), 0) + 1 INTO next_no
    FROM form_template_versions WHERE template_id = tpl;

  UPDATE form_template_versions SET is_active = FALSE WHERE template_id = tpl;
  INSERT INTO form_template_versions
    (template_id, version_number, schema_definition, settlement_schema, is_active, notes)
  VALUES (tpl, next_no, canon, canon_settle, TRUE, '変更月度の自動入力を追加 / 107');

  RAISE NOTICE '107: v% を発行しました（旧版は申請が参照しているため保持）。', next_no;
END $$;

DROP FUNCTION _cc_set_pay_period(JSONB);


/* ── PROOF: exactly one date field drives change_month, in the canonical row and
      in the active version. ─────────────────────────────────────────────────── */
SELECT
  (SELECT count(*) FROM form_templates t,
          jsonb_array_elements(t.schema_definition->'fields') f
    WHERE t.code='COMMUTE_CHANGE' AND f->>'pay_period_field'='change_month') AS in_canonical,
  (SELECT count(*) FROM form_templates t
     JOIN form_template_versions v ON v.template_id=t.id AND v.is_active,
          jsonb_array_elements(v.schema_definition->'fields') f
    WHERE t.code='COMMUTE_CHANGE' AND f->>'pay_period_field'='change_month') AS in_active_version;

COMMIT;
