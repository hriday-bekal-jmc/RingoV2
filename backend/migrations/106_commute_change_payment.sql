/* ===========================================================================
   106: 通勤変更届 — 支給額の自動計算

   The spec sheet's four "not calculated automatically" fields are:
     変更月度 / 所定労働日数 / 変更前の日数 / 変更後の日数 / 支給額

   This migration does the LAST one, because it is the only one the existing
   formula engine can express. The three day counts need business-day counting
   against a holiday calendar (weekends + 会社休日 + 祝日), which is neither a
   formula nor data this database holds yet — see the note at the bottom.

   THE FORMULA, ported from the 交通費変更申請書 GAS
   (calculateTransportationForm):

     old1m = floor(old_total_3m / 3)                     -- already in the schema
     new1m = floor(new_total_3m / 3)                     -- already in the schema
     支給額 = ceil(old1m * 変更前日数 / 所定労働日数)
            + ceil(new1m * 変更後日数 / 所定労働日数)

   Two details kept deliberately faithful to the original:
     * floor on the monthly figure, ceil on each prorated half. Rounding each
       half UP can make the total exceed one month's pass by a yen or two. That
       is what the spreadsheet pays today, so changing it would change payroll —
       a decision for whoever owns the rule, not for a migration.
     * The change date itself counts as AFTER the change (the GAS compares
       `dateStr < changeDateStr`), which is why 変更後日数 = 所定労働日数 −
       変更前日数 rather than the other way round.

   DIVISION GUARD: 所定労働日数 is entered by hand right now, so it can be 0
   while the form is being filled in. Math.max(..., 1) keeps the result 0
   instead of Infinity/NaN — a NaN would be stored as the amount_field and
   reach the accounting page.

   amount_field: 支給額 becomes the single headline value for this form — the
   approval-page chip and the accounting amount. COMMUTE_CHANGE had none, so
   approvers saw no figure at all next to a request that costs money.

   Idempotent and re-runnable. Paste-safe: block comments only, no backslash
   meta-commands.
   =========================================================================== */

BEGIN;

/* ── 1. Add 支給額 to the 変更期間 group, after the day counts ─────────────── */
CREATE TEMP TABLE _cc_new AS
SELECT '{
  "name":        "payment_amount",
  "label":       "支給額",
  "label_en":    "Payment Amount",
  "type":        "number",
  "required":    false,
  "computed":    true,
  "money":       true,
  "amount_field": true,
  "col_span":    "half",
  "formula":     "Math.ceil(old_monthly * days_before_change / Math.max(scheduled_work_days, 1)) + Math.ceil(new_monthly * days_after_change / Math.max(scheduled_work_days, 1))",
  "helper_text": "旧定期代・新定期代を所定労働日数で日割りした合計です（自動計算）。",
  "detail_visibility": "always"
}'::jsonb AS f;


/* Rebuild change_period_group's children with 支給額 appended, unless it is
   already there. Guarded exactly like migrations 058 / 082 / 085: jsonb_agg over
   an empty array yields NULL and would violate NOT NULL, so every jsonb_set is
   wrapped in COALESCE(..., original).

   NOTE the group's fields are rebuilt, not the top level — 支給額 has to sit
   beside the day counts it divides by, or the form reads as two unrelated halves. */
CREATE OR REPLACE FUNCTION _cc_add_payment(schema JSONB) RETURNS JSONB AS $fn$
DECLARE
  newf JSONB;
BEGIN
  SELECT f INTO newf FROM _cc_new;

  IF jsonb_typeof(schema -> 'fields') <> 'array' THEN
    RETURN schema;
  END IF;

  /* Already present anywhere in the schema: nothing to do (re-run safe). */
  IF schema::text LIKE '%"payment_amount"%' THEN
    RETURN schema;
  END IF;

  RETURN COALESCE(
    jsonb_set(schema, '{fields}', (
      SELECT jsonb_agg(
               CASE
                 WHEN fld->>'name' = 'change_period_group'
                      AND jsonb_typeof(fld->'fields') = 'array'
                 THEN COALESCE(jsonb_set(fld, '{fields}', (fld->'fields') || newf), fld)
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
   SET schema_definition = _cc_add_payment(schema_definition), updated_at = NOW()
 WHERE code = 'COMMUTE_CHANGE';

/* Every version NOT locked to an application. A version with applications is the
   schema those applications were submitted under; the guarded block below
   publishes a new version instead of rewriting history. */
UPDATE form_template_versions ftv
   SET schema_definition = _cc_add_payment(ftv.schema_definition)
  FROM form_templates ft
 WHERE ft.code = 'COMMUTE_CHANGE' AND ftv.template_id = ft.id
   AND NOT EXISTS (SELECT 1 FROM applications a WHERE a.template_version_id = ftv.id);


/* ── 2. If the ACTIVE version is locked, publish a new one ─────────────────── */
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
          '支給額（日割り自動計算）を追加 / 106');

  RAISE NOTICE '106: v% を発行しました（旧版は申請が参照しているため保持）。', next_no;
END $$;

DROP FUNCTION _cc_add_payment(JSONB);
DROP TABLE _cc_new;


/* ── 3. PROOF ──────────────────────────────────────────────────────────────
   支給額 must exist in the canonical row and in the ACTIVE version, exactly
   once each, and carry amount_field. */
SELECT
  (SELECT count(*) FROM form_templates t,
          jsonb_array_elements(t.schema_definition->'fields') g,
          jsonb_array_elements(g->'fields') c
    WHERE t.code='COMMUTE_CHANGE' AND c->>'name'='payment_amount')      AS in_canonical,
  (SELECT count(*) FROM form_templates t
     JOIN form_template_versions v ON v.template_id=t.id AND v.is_active,
          jsonb_array_elements(v.schema_definition->'fields') g,
          jsonb_array_elements(g->'fields') c
    WHERE t.code='COMMUTE_CHANGE' AND c->>'name'='payment_amount')      AS in_active_version,
  (SELECT count(*) FROM form_templates t,
          jsonb_array_elements(t.schema_definition->'fields') g,
          jsonb_array_elements(g->'fields') c
    WHERE t.code='COMMUTE_CHANGE' AND c->>'amount_field'='true')        AS amount_fields;

COMMIT;


/* ===========================================================================
   STILL MANUAL — 変更月度 / 所定労働日数 / 変更前の日数

   These three cannot be formulas. Two reasons:

   1. The formula language has numbers and Math.* only: no dates, no loops. The
      GAS walks every day from 前月21日 to 当月20日 and asks "is this a working
      day, and is it before the change date?".
   2. Nothing in this database knows which days are holidays. The GAS reads two
      spreadsheet tabs — 会社休日 and 祝日 — and RINGO has no equivalent table.

   Counting weekdays only would be wrong in any month containing a holiday, and
   these numbers are divisors for a payment. So they stay hand-entered until a
   holiday calendar exists to count against.
   =========================================================================== */
