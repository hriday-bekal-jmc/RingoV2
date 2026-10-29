/* ===========================================================================
   140: 日当の改定（適用開始日つき）— テストが必要なケース ①

   「元: 2000円 → 11/21〜 2200円。出張精算において 11/20 は 2000円、11/21 以降の
   日程は 2200円で計算される」

   1. user_daily_rates — dated changes to a user's 日当. The rate for a date is the
      latest row on or before it; before the first row users.daily_allowance_rate
      (the base) applies. No rows = exactly today's behaviour.
   2. BUSINESS_TRIP 精算: 日当合計（円） changes from `daily_allowance_days_total *
      _daily_rate` (one rate for the whole trip) to `_daily_allowance_amount` — Σ
      日当区分 × the rate on each 日当明細 row's 日付, computed on the server
      (services/dailyRates.ts). `_daily_allowance_amount` is declared hidden so the
      schema whitelist keeps it.

   This is a CALCULATION change, so the 114/136 version rule applies: versions no
   application is locked to are patched in place; if the active version is referenced
   a new active version is issued. Applications already filed keep their stored
   amounts — and their versions keep days × rate if they are ever resubmitted.

   Idempotent. Paste-safe: block comments only, no backslash meta-commands.
   =========================================================================== */

BEGIN;

/* ── 1. History ──────────────────────────────────────────────────────────── */
CREATE TABLE IF NOT EXISTS user_daily_rates (
  user_id        UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  effective_from DATE        NOT NULL,
  amount         INT         NOT NULL CHECK (amount BETWEEN 0 AND 100000),
  created_by     UUID        REFERENCES users(id) ON DELETE SET NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, effective_from)
);

/* ── 2. BUSINESS_TRIP 精算 formula ───────────────────────────────────────── */
CREATE OR REPLACE FUNCTION _m140(schema JSONB) RETURNS JSONB AS $fn$
DECLARE
  out JSONB := '[]'::jsonb;
  f   JSONB;
BEGIN
  IF jsonb_typeof(schema -> 'fields') IS DISTINCT FROM 'array' THEN RETURN schema; END IF;
  IF schema::text NOT LIKE '%daily_allowance_days_total*_daily_rate%' THEN RETURN schema; END IF;
  FOR f IN SELECT e FROM jsonb_array_elements(schema -> 'fields') WITH ORDINALITY AS t(e, i) ORDER BY i LOOP
    IF f->>'name' = 'daily_allowance_total' THEN
      out := out || jsonb_build_array(f || jsonb_build_object(
        'formula', '_daily_allowance_amount',
        'helper_text', '日当明細の各日付時点の日当単価で計算されます'));
    ELSIF f->>'name' = '_daily_rate' THEN
      out := out || jsonb_build_array(f, jsonb_build_object(
        'name', '_daily_allowance_amount', 'type', 'number', 'computed', true, 'hidden', true,
        'label', '日当金額（日付別単価）', 'label_en', 'Per diem (dated rates)', 'unit', '円'));
    ELSE
      out := out || jsonb_build_array(f);
    END IF;
  END LOOP;
  RETURN jsonb_set(schema, '{fields}', out);
END;
$fn$ LANGUAGE plpgsql;

UPDATE form_templates
   SET settlement_schema = _m140(settlement_schema), updated_at = NOW()
 WHERE code = 'BUSINESS_TRIP';

UPDATE form_template_versions ftv
   SET settlement_schema = _m140(ftv.settlement_schema)
  FROM form_templates ft
 WHERE ft.code = 'BUSINESS_TRIP' AND ftv.template_id = ft.id
   AND NOT EXISTS (SELECT 1 FROM applications a WHERE a.template_version_id = ftv.id);

DO $$
DECLARE
  tpl UUID; canon JSONB; canon_settle JSONB;
  act_id UUID; act_settle JSONB; next_no INT;
BEGIN
  SELECT id, schema_definition, settlement_schema INTO tpl, canon, canon_settle
    FROM form_templates WHERE code = 'BUSINESS_TRIP';
  IF tpl IS NULL THEN RETURN; END IF;

  SELECT id, settlement_schema INTO act_id, act_settle
    FROM form_template_versions WHERE template_id = tpl AND is_active = TRUE LIMIT 1;
  IF act_id IS NULL OR act_settle = canon_settle THEN RETURN; END IF;
  IF NOT EXISTS (SELECT 1 FROM applications WHERE template_version_id = act_id) THEN RETURN; END IF;

  SELECT COALESCE(MAX(version_number), 0) + 1 INTO next_no
    FROM form_template_versions WHERE template_id = tpl;

  UPDATE form_template_versions SET is_active = FALSE WHERE template_id = tpl;
  INSERT INTO form_template_versions
    (template_id, version_number, schema_definition, settlement_schema, is_active, notes)
  VALUES (tpl, next_no, canon, canon_settle, TRUE, '日当を日付別単価で計算 / 140');

  RAISE NOTICE '140: v% を発行しました（旧版は申請が参照しているため保持）。', next_no;
END $$;

DROP FUNCTION _m140(JSONB);

COMMIT;
