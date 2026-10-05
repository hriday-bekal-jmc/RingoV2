/* ===========================================================================
   118: 会社休日カレンダー — 土日出勤（WORKDAY）の登録

   116 gave the calendar two kinds, both meaning "not a working day":

     PUBLIC   国民の祝日
     COMPANY  会社休日

   Weekends were handled by a rule rather than by data — isWorkingDay() simply
   returns false for Sat/Sun. That is right almost always and wrong exactly when
   a company works a weekend: a 休日出勤 day is a working day, and 所定労働日数
   must count it, or the 支給額 divisor is one short.

   So the calendar gains a third kind:

     WORKDAY  土日出勤 — a Sat/Sun that IS a working day

   and the rule becomes: an explicit WORKDAY beats the weekend rule, an explicit
   PUBLIC/COMPANY beats everything, and a date with no row falls back to
   "weekday = working". The override is deliberately explicit rather than
   inferred — a weekend only counts when someone said so.

   Re-runnable: the CHECK is dropped and re-added, and nothing is inserted.
   Paste-safe: block comments only, no backslash meta-commands.
   =========================================================================== */

BEGIN;

/* The constraint is named by Postgres from the table + column, so drop by that
   name rather than guessing; IF EXISTS makes a re-run a no-op either way. */
ALTER TABLE company_holidays DROP CONSTRAINT IF EXISTS company_holidays_kind_check;

ALTER TABLE company_holidays
  ADD CONSTRAINT company_holidays_kind_check
  CHECK (kind IN ('PUBLIC', 'COMPANY', 'WORKDAY'));


/* ── PROOF ─────────────────────────────────────────────────────────────────
   The new kind is accepted and the old rows are untouched. */
SELECT kind, count(*)::int AS rows
  FROM company_holidays
 GROUP BY kind
 ORDER BY kind;

COMMIT;
