/* ===========================================================================
   113: 勤務地マスタ と 距離別通勤手当レート

   From the 通勤変更届 spec sheet:

     支給上限額を追加   高知：12,000円、大阪：25,000円、東京：28,000円
     距離に応じた通勤手当の金額（6区分 × 3拠点）

   ── WHY A TABLE AND NOT A CHECK CONSTRAINT ───────────────────────────────
   Migration 103 gave 日当 a per-user column with a CHECK, because the set of
   valid rates is a range. 勤務地 is not: an admin has to be able to add a new
   place the same way they add a 部署, without a deploy. So this is a reference
   table with a FK, modelled on `departments` — not an enum.

   ── WHY TWO TABLES ───────────────────────────────────────────────────────
   支給上限額 and the 45km band hold the same three numbers today, but they
   govern different calculations:

     cap   limits the 定期代 proration for公共交通機関 commuters (payment_amount)
     bands pay 徒歩・自転車・車 commuters by distance

   Merging them would mean neither could change without the other. They are
   equal by policy today, not by definition.

   `office_address` is the company building's own location — the destination the
   Google Maps distance lookup measures to. It belongs on the row because each
   拠点 has its own building.

   ── WHY users.work_location_id IS NULLABLE ───────────────────────────────
   103 made 日当 NOT NULL DEFAULT 2000 so an unconfigured account could never be
   overpaid. The same trick does not work here: there is no sensible default
   OFFICE for a person. So the FK is nullable (like department_id) and the
   safety moves elsewhere:

     • this migration backfills every existing user to the LOWEST-cap location,
       so nobody is uncapped on day one;
     • the resolver returns 0 — not "unlimited" — for a user with no 勤務地.
       An underpayment gets reported; an uncapped payment does not.

   Re-runnable: CREATE TABLE IF NOT EXISTS, ON CONFLICT DO NOTHING seeds, and a
   backfill guarded on work_location_id IS NULL.
   Paste-safe: block comments only, no backslash meta-commands.
   =========================================================================== */

BEGIN;

/* ── 1. 勤務地 ────────────────────────────────────────────────────────────── */

CREATE TABLE IF NOT EXISTS work_locations (
  id             UUID         PRIMARY KEY DEFAULT gen_random_uuid(),
  code           VARCHAR(32)  NOT NULL UNIQUE,
  name           VARCHAR(100) NOT NULL UNIQUE,
  /* 会社所在地 — the Maps lookup's destination. Nullable: a place can be created
     before anyone knows the address, and the distance feature degrades to manual
     entry rather than blocking. */
  office_address TEXT,
  /* 支給上限額 (yen/month). NOT NULL so a location always caps something; a
     deliberately uncapped place would be a policy decision, not a blank field. */
  cap_yen        INT          NOT NULL DEFAULT 0 CHECK (cap_yen >= 0),
  sort_order     INT          NOT NULL DEFAULT 0,
  created_at     TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  updated_at     TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

INSERT INTO work_locations (code, name, cap_yen, sort_order) VALUES
  ('KOCHI', '高知', 12000, 1),
  ('OSAKA', '大阪', 25000, 2),
  ('TOKYO', '東京', 28000, 3)
ON CONFLICT (code) DO NOTHING;


/* ── 2. 距離別通勤手当 ────────────────────────────────────────────────────── */
/* min_km is INCLUSIVE, max_km EXCLUSIVE, and max_km NULL means "and above".
   Stored in metres-free NUMERIC so 14.5km is expressible — the spec's bands are
   whole numbers but a distance from Google Maps is not. */

CREATE TABLE IF NOT EXISTS commute_allowance_bands (
  id          UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  location_id UUID        NOT NULL REFERENCES work_locations(id) ON DELETE CASCADE,
  min_km      NUMERIC(6,2) NOT NULL CHECK (min_km >= 0),
  max_km      NUMERIC(6,2) CHECK (max_km IS NULL OR max_km > min_km),
  amount_yen  INT         NOT NULL CHECK (amount_yen >= 0),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (location_id, min_km)
);

CREATE INDEX IF NOT EXISTS idx_commute_bands_location ON commute_allowance_bands(location_id);

/* The sheet's 18 values. 高知 flattens at 12,000 from 15km up; 大阪 and 東京 are
   identical until the final band. */
INSERT INTO commute_allowance_bands (location_id, min_km, max_km, amount_yen)
SELECT w.id, b.min_km, b.max_km, b.amount
  FROM work_locations w
  JOIN (VALUES
    ('KOCHI',  0,   10,   4200),
    ('KOCHI', 10,   15,   7100),
    ('KOCHI', 15,   25,  12000),
    ('KOCHI', 25,   35,  12000),
    ('KOCHI', 35,   45,  12000),
    ('KOCHI', 45, NULL,  12000),
    ('OSAKA',  0,   10,   4200),
    ('OSAKA', 10,   15,   7100),
    ('OSAKA', 15,   25,  12900),
    ('OSAKA', 25,   35,  18700),
    ('OSAKA', 35,   45,  24400),
    ('OSAKA', 45, NULL,  25000),
    ('TOKYO',  0,   10,   4200),
    ('TOKYO', 10,   15,   7100),
    ('TOKYO', 15,   25,  12900),
    ('TOKYO', 25,   35,  18700),
    ('TOKYO', 35,   45,  24400),
    ('TOKYO', 45, NULL,  28000)
  ) AS b(code, min_km, max_km, amount) ON b.code = w.code
ON CONFLICT (location_id, min_km) DO NOTHING;


/* ── 3. users.work_location_id ────────────────────────────────────────────── */

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS work_location_id UUID REFERENCES work_locations(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_users_work_location ON users(work_location_id);

/* Backfill to the LOWEST-cap location, the same reasoning migration 103 used when
   it defaulted 日当 to the cheapest rate: an account nobody has configured yet must
   never be the one that overpays. Guarded, so a re-run does not move anyone an
   admin has since reassigned. */
UPDATE users
   SET work_location_id = (SELECT id FROM work_locations ORDER BY cap_yen, sort_order LIMIT 1)
 WHERE work_location_id IS NULL;


/* ── 4. PROOF ──────────────────────────────────────────────────────────────
   3 locations, 6 bands each, every user assigned, and the three caps matching
   the top band of their own location. */
SELECT
  (SELECT count(*) FROM work_locations)                                AS locations,
  (SELECT count(*) FROM commute_allowance_bands)                       AS bands,
  (SELECT count(*) FROM users WHERE work_location_id IS NULL
                                AND deleted_at IS NULL)                AS users_unassigned,
  (SELECT count(*) FROM work_locations w
     JOIN commute_allowance_bands b ON b.location_id = w.id
    WHERE b.max_km IS NULL AND b.amount_yen <> w.cap_yen)              AS cap_band_mismatch;

/* Per-location breakdown, so the bands can be eyeballed against the sheet. */
SELECT w.name,
       w.cap_yen,
       count(b.id)                                   AS bands,
       string_agg(b.amount_yen::text, ' / ' ORDER BY b.min_km) AS amounts
  FROM work_locations w
  LEFT JOIN commute_allowance_bands b ON b.location_id = w.id
 GROUP BY w.id, w.name, w.cap_yen, w.sort_order
 ORDER BY w.sort_order;

COMMIT;
