/* ===========================================================================
   141: 通勤ルールの改定（適用開始日つき）— テストが必要なケース ② Case 1

   「申請日 11/1・変更日 11/21。11/21〜 支給上限額が変更、通勤手当が増額・減額。
    新ルールが適用されるか？ 申請済データが書き変らないか？」

   The admin grid (管理者パネル → 通勤) is ONE table: shared 距離区分 rows × 勤務地
   columns, plus a 支給上限額 per 勤務地. A rule change is a dated VERSION of that whole
   table:

     commute_rule_versions  (effective_from)          — 2000-01-01 = the rules today
     commute_rule_caps      (version, location) → cap — 支給上限額 per version
     commute_allowance_bands.version_id               — bands now belong to a version

   A 通勤変更届 is calculated with the version in effect on its 変更日 (latest
   effective_from ≤ 変更日; services/commuteRates.ts). Submitted applications keep the
   amounts they were stored with — this changes how NEW calculations pick their rules,
   never what is already saved.

   work_locations.cap_yen stays (the new-user default orders by it) and is kept in step
   with the version in effect today by the admin route; money no longer reads it.

   Idempotent. Paste-safe: block comments only, no backslash meta-commands.
   =========================================================================== */

BEGIN;

CREATE TABLE IF NOT EXISTS commute_rule_versions (
  id             UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  effective_from DATE        NOT NULL UNIQUE,
  created_by     UUID        REFERENCES users(id) ON DELETE SET NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

/* The rules as they stand become the first version, in effect since "always". */
INSERT INTO commute_rule_versions (effective_from) VALUES ('2000-01-01')
ON CONFLICT (effective_from) DO NOTHING;

CREATE TABLE IF NOT EXISTS commute_rule_caps (
  version_id  UUID NOT NULL REFERENCES commute_rule_versions(id) ON DELETE CASCADE,
  location_id UUID NOT NULL REFERENCES work_locations(id)        ON DELETE CASCADE,
  cap_yen     INT  NOT NULL CHECK (cap_yen >= 0),
  PRIMARY KEY (version_id, location_id)
);

INSERT INTO commute_rule_caps (version_id, location_id, cap_yen)
SELECT v.id, w.id, w.cap_yen
  FROM work_locations w
  CROSS JOIN commute_rule_versions v
 WHERE v.effective_from = '2000-01-01'
ON CONFLICT (version_id, location_id) DO NOTHING;

ALTER TABLE commute_allowance_bands
  ADD COLUMN IF NOT EXISTS version_id UUID REFERENCES commute_rule_versions(id) ON DELETE CASCADE;

UPDATE commute_allowance_bands
   SET version_id = (SELECT id FROM commute_rule_versions WHERE effective_from = '2000-01-01')
 WHERE version_id IS NULL;

ALTER TABLE commute_allowance_bands ALTER COLUMN version_id SET NOT NULL;

/* The old uniqueness was (location_id, min_km) — one band per start per place. Each
   version now has its own copy, so the key gains the version. The old constraint is
   found by its columns rather than assumed by name. */
DO $$
DECLARE c TEXT;
BEGIN
  FOR c IN
    SELECT con.conname FROM pg_constraint con
     WHERE con.conrelid = 'commute_allowance_bands'::regclass AND con.contype = 'u'
       AND (SELECT array_agg(att.attname::text ORDER BY att.attname)
              FROM unnest(con.conkey) k JOIN pg_attribute att
                ON att.attrelid = con.conrelid AND att.attnum = k) = ARRAY['location_id','min_km']
  LOOP
    EXECUTE format('ALTER TABLE commute_allowance_bands DROP CONSTRAINT %I', c);
  END LOOP;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'commute_bands_version_location_min_key') THEN
    ALTER TABLE commute_allowance_bands
      ADD CONSTRAINT commute_bands_version_location_min_key UNIQUE (version_id, location_id, min_km);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_commute_bands_version ON commute_allowance_bands(version_id, location_id);

COMMIT;
