/* ===========================================================================
   116: 会社休日カレンダー

   Spec line: 変更月度の所定労働日数 / 変更前の日数 / 変更後の日数 を自動入力する

   ── THE GAP THIS FILLS, NAMED IN TWO EARLIER MIGRATIONS ──────────────────
   106 and 107 both left 所定労働日数 and 変更前の日数 hand-entered, and 106 said
   why:

     "Nothing in this database knows which days are holidays. The GAS reads two
      spreadsheet tabs — 会社休日 and 祝日 — and RINGO has no equivalent table.
      Counting weekdays only would be wrong in any month containing a holiday,
      and these numbers are divisors for a payment."

   services/payPeriod.ts says the same at :14-17, and its payPeriodRange() was
   written and left unused specifically so the 前月21日〜当月20日 boundary would
   live in one place when the counting landed. This is that.

   ── THE SEEDED 祝日 MUST BE CHECKED BEFORE YOU TRUST THEM ────────────────
   The 2026/2027 国民の祝日 below were entered by hand. 春分の日 and 秋分の日 are
   set by astronomical calculation and announced by 官報 each February, and
   振替休日 depends on which weekday a holiday lands on — so this list is a
   STARTING POINT, not an authority. The proof query at the end prints every
   seeded date with its weekday so it can be read against 内閣府's official list,
   and the admin screen exists to correct it.

   Getting one wrong does not corrupt anything: it changes a divisor, so a
   payment comes out slightly wrong and visibly so.

   ── kind ─────────────────────────────────────────────────────────────────
   PUBLIC  = 国民の祝日 — the same for every company
   COMPANY = 会社休日 — 年末年始, 夏季休暇, and anything else this company closes for

   Both count as non-working days. The distinction exists so a future year's 祝日
   can be re-seeded without touching what the admin entered by hand.

   Re-runnable: ON CONFLICT DO NOTHING, so a re-run never overwrites an edit.
   Paste-safe: block comments only, no backslash meta-commands.
   =========================================================================== */

BEGIN;

CREATE TABLE IF NOT EXISTS company_holidays (
  holiday_date DATE        PRIMARY KEY,
  label        VARCHAR(80) NOT NULL,
  kind         VARCHAR(16) NOT NULL DEFAULT 'PUBLIC'
                           CHECK (kind IN ('PUBLIC', 'COMPANY')),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_by   UUID        REFERENCES users(id) ON DELETE SET NULL
);

/* Range scans by date are the only access pattern — countWorkingDays asks for one
   月度 at a time. */
CREATE INDEX IF NOT EXISTS idx_company_holidays_date ON company_holidays(holiday_date);

INSERT INTO company_holidays (holiday_date, label, kind) VALUES
  /* ── 2026 ── */
  ('2026-01-01', '元日',         'PUBLIC'),
  ('2026-01-12', '成人の日',     'PUBLIC'),
  ('2026-02-11', '建国記念の日', 'PUBLIC'),
  ('2026-02-23', '天皇誕生日',   'PUBLIC'),
  ('2026-03-20', '春分の日',     'PUBLIC'),
  ('2026-04-29', '昭和の日',     'PUBLIC'),
  ('2026-05-03', '憲法記念日',   'PUBLIC'),
  ('2026-05-04', 'みどりの日',   'PUBLIC'),
  ('2026-05-05', 'こどもの日',   'PUBLIC'),
  ('2026-05-06', '振替休日',     'PUBLIC'),
  ('2026-07-20', '海の日',       'PUBLIC'),
  ('2026-08-11', '山の日',       'PUBLIC'),
  ('2026-09-21', '敬老の日',     'PUBLIC'),
  ('2026-09-23', '秋分の日',     'PUBLIC'),
  ('2026-10-12', 'スポーツの日', 'PUBLIC'),
  ('2026-11-03', '文化の日',     'PUBLIC'),
  ('2026-11-23', '勤労感謝の日', 'PUBLIC'),
  /* ── 2027 ── */
  ('2027-01-01', '元日',         'PUBLIC'),
  ('2027-01-11', '成人の日',     'PUBLIC'),
  ('2027-02-11', '建国記念の日', 'PUBLIC'),
  ('2027-02-23', '天皇誕生日',   'PUBLIC'),
  ('2027-03-21', '春分の日',     'PUBLIC'),
  ('2027-03-22', '振替休日',     'PUBLIC'),
  ('2027-04-29', '昭和の日',     'PUBLIC'),
  ('2027-05-03', '憲法記念日',   'PUBLIC'),
  ('2027-05-04', 'みどりの日',   'PUBLIC'),
  ('2027-05-05', 'こどもの日',   'PUBLIC'),
  ('2027-07-19', '海の日',       'PUBLIC'),
  ('2027-08-11', '山の日',       'PUBLIC'),
  ('2027-09-20', '敬老の日',     'PUBLIC'),
  ('2027-09-23', '秋分の日',     'PUBLIC'),
  ('2027-10-11', 'スポーツの日', 'PUBLIC'),
  ('2027-11-03', '文化の日',     'PUBLIC'),
  ('2027-11-23', '勤労感謝の日', 'PUBLIC')
ON CONFLICT (holiday_date) DO NOTHING;


/* ── PROOF ─────────────────────────────────────────────────────────────────
   Every seeded date with its weekday, so the list can be read against the
   official 内閣府 calendar. A 祝日 falling on a Sunday should normally have a
   振替休日 on the following working day — if one is listed below with Sun and no
   振替休日 after it, that is the thing to check first. */
SELECT holiday_date,
       to_char(holiday_date, 'Dy') AS weekday,
       label,
       kind
  FROM company_holidays
 ORDER BY holiday_date;

SELECT count(*) FILTER (WHERE kind = 'PUBLIC')  AS public_holidays,
       count(*) FILTER (WHERE kind = 'COMPANY') AS company_holidays,
       count(*) FILTER (WHERE EXTRACT(DOW FROM holiday_date) IN (0, 6)) AS on_a_weekend,
       min(holiday_date) AS first_date,
       max(holiday_date) AS last_date
  FROM company_holidays;

COMMIT;
