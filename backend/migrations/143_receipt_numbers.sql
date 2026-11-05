/* ===========================================================================
   143: 領収書番号 — 自動付与「申請番号-001」、変更不可

   Spec: 「領収書番号: 自動付与の領収書番号（変更できないようにする）申請番号-001」, for every
   form that takes receipts.

   1. receipt_numbers — the server's numbering record. A number, once given, is never
      reassigned or reused (a deleted receipt leaves a gap), whatever the browser sends:
        kind 'file'                  key = uploaded file id   (receipt uploads)
        kind '<phase>:<group>.<col>' key = repeat-row id      (locked 自動採番 columns)
      The visible number is 「<申請番号>-<seq, 3 digits>」, built from application_number.
      Assigned by services/receiptNumbers.ts inside the submit / resubmit / 精算
      transaction, once the 申請番号 exists (a draft has none, so it waits).

   2. Field props (set in the builder from now on; this migration sets today's forms):
        receipt_number: true           on receipt FILE fields — each uploaded file gets
                                       its own 「申請番号-NNN」
        auto_number_locked: true,      on レクリエーション費's 領収書番号 column — the row
        auto_number_prefix: application  number IS the receipt number, server-assigned
      These decide how numbers are assigned and displayed, not what was calculated, so —
      like the other read-time props — they go on the canonical row AND every version.

   Idempotent. Paste-safe: block comments only, no backslash meta-commands.
   =========================================================================== */

BEGIN;

CREATE TABLE IF NOT EXISTS receipt_numbers (
  application_id UUID        NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  kind           TEXT        NOT NULL,
  item_key       TEXT        NOT NULL,
  seq            INT         NOT NULL CHECK (seq > 0),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (application_id, kind, item_key),
  UNIQUE (application_id, kind, seq)
);

/* Merge `prop` into every field named in `names`, at any depth (groups, repeat rows). */
CREATE OR REPLACE FUNCTION _m143_mark(arr JSONB, names TEXT[], prop JSONB) RETURNS JSONB AS $fn$
DECLARE
  out JSONB := '[]'::jsonb;
  f   JSONB;
BEGIN
  IF jsonb_typeof(arr) IS DISTINCT FROM 'array' THEN RETURN arr; END IF;
  FOR f IN SELECT e FROM jsonb_array_elements(arr) WITH ORDINALITY AS t(e, i) ORDER BY i LOOP
    IF jsonb_typeof(f -> 'fields') = 'array' THEN
      f := f || jsonb_build_object('fields', _m143_mark(f -> 'fields', names, prop));
    END IF;
    IF (f ->> 'name') = ANY(names) THEN
      f := f || prop;
    END IF;
    out := out || jsonb_build_array(f);
  END LOOP;
  RETURN out;
END;
$fn$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION _m143(schema JSONB, names TEXT[], prop JSONB) RETURNS JSONB AS $fn$
BEGIN
  IF schema IS NULL OR jsonb_typeof(schema -> 'fields') IS DISTINCT FROM 'array' THEN RETURN schema; END IF;
  RETURN COALESCE(jsonb_set(schema, '{fields}', _m143_mark(schema -> 'fields', names, prop)), schema);
END;
$fn$ LANGUAGE plpgsql;

/* (code, phase, field names, prop) — phase 'ringi' = schema_definition, 'settle' = settlement_schema. */
CREATE TEMP TABLE _m143_targets (code TEXT, phase TEXT, names TEXT[], prop JSONB) ON COMMIT DROP;
INSERT INTO _m143_targets VALUES
  ('ENTERTAINMENT',     'settle', ARRAY['receipts'],              '{"receipt_number": true}'),
  ('EXPENSE_CLAIM',     'settle', ARRAY['receipts'],              '{"receipt_number": true}'),
  ('MEETING_RECORD',    'settle', ARRAY['receipts'],              '{"receipt_number": true}'),
  ('MILEAGE',           'ringi',  ARRAY['receipts'],              '{"receipt_number": true}'),
  ('MILEAGE',           'settle', ARRAY['receipts'],              '{"receipt_number": true}'),
  ('TRANSPORT_EXPENSE', 'ringi',  ARRAY['receipt'],               '{"receipt_number": true}'),
  ('COMMUTE_CHANGE',    'ringi',  ARRAY['commuter_pass_receipt'], '{"receipt_number": true}'),
  ('ONBOARDING',        'ringi',  ARRAY['commuter_pass_receipt'], '{"receipt_number": true}'),
  ('BUSINESS_TRIP',     'settle', ARRAY['receipt_file'],          '{"receipt_number": true}'),
  ('RECREATION',        'settle', ARRAY['receipt_number'],
     '{"auto_number": true, "auto_number_locked": true, "auto_number_prefix": "application"}');

/* Canonical rows. */
UPDATE form_templates ft
   SET schema_definition = _m143(ft.schema_definition, t.names, t.prop)
  FROM _m143_targets t WHERE t.code = ft.code AND t.phase = 'ringi';
UPDATE form_templates ft
   SET settlement_schema = _m143(ft.settlement_schema, t.names, t.prop)
  FROM _m143_targets t WHERE t.code = ft.code AND t.phase = 'settle';

/* Every version (display/assignment props — applications on old versions get numbers too). */
UPDATE form_template_versions v
   SET schema_definition = _m143(v.schema_definition, t.names, t.prop)
  FROM form_templates ft, _m143_targets t
 WHERE v.template_id = ft.id AND t.code = ft.code AND t.phase = 'ringi';
UPDATE form_template_versions v
   SET settlement_schema = _m143(v.settlement_schema, t.names, t.prop)
  FROM form_templates ft, _m143_targets t
 WHERE v.template_id = ft.id AND t.code = ft.code AND t.phase = 'settle';

DROP FUNCTION _m143(JSONB, TEXT[], JSONB);
DROP FUNCTION _m143_mark(JSONB, TEXT[], JSONB);

COMMIT;
