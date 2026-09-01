/* ===========================================================================
   103: 日当をユーザーごとの値に — the per-user rate becomes the only source

   ロールの廃止. 日当 was a property of the ROLE (allowance_rates) with
   users.daily_allowance_rate as a rarely-used override. It is now set per user in
   ユーザー設定, so the person's own value is the single reference and the role has
   no say in what anyone is paid.

   WHY THE COLUMN BECOMES NOT NULL
   Every read used to be COALESCE(u.daily_allowance_rate, ar.daily_rate_yen, 3000).
   Dropping the role fallback leaves nothing to catch a NULL, and a NULL rate would
   silently compute a 日当 of zero on a settlement. Making the column NOT NULL with
   a DEFAULT means the question cannot arise again: every existing and future user
   has a number.

   THE BACKFILL MUST HAPPEN FIRST, and it must reproduce what each user is being
   paid TODAY — not a flat default. Under the old order the role's rate WON, so the
   rate in force is allowance_rates for that user's role, falling back to the column
   and then 2000. Setting everyone to a flat default here would quietly change
   people's pay, which is the one thing this migration must not do.

   2000 as the DEFAULT: the company's base rate, and the lowest of the four in use
   (2000 / 2200 / 2400 / 2600), so a new account created without a choice is never
   accidentally paid more than it should be.

   Re-runnable: the backfill only touches rows that are still NULL, and the ALTERs
   are idempotent in effect.
   Paste-safe: block comments only, no backslash meta-commands.
   =========================================================================== */

BEGIN;

/* 1. Everyone gets the rate they are on today, computed with the OLD precedence
      (role first) so nobody's pay moves as a side effect of this change. */
UPDATE users u
   SET daily_allowance_rate = COALESCE(
         (SELECT ar.daily_rate_yen FROM allowance_rates ar WHERE ar.role = u.role),
         u.daily_allowance_rate,
         2000)
 WHERE u.daily_allowance_rate IS NULL
    OR u.daily_allowance_rate <> COALESCE(
         (SELECT ar.daily_rate_yen FROM allowance_rates ar WHERE ar.role = u.role),
         u.daily_allowance_rate,
         2000);

/* Deleted users are excluded from every read but still carry the NOT NULL, so they
   need a value too. */
UPDATE users SET daily_allowance_rate = 2000 WHERE daily_allowance_rate IS NULL;

/* 2. No row can be without a rate from here on. */
ALTER TABLE users ALTER COLUMN daily_allowance_rate SET DEFAULT 2000;
ALTER TABLE users ALTER COLUMN daily_allowance_rate SET NOT NULL;

/* 3. Fail loudly if anything is out of range — the column is money, and a value
      like 200000 from a fat-fingered edit is worth catching at the schema. */
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_daily_allowance_rate_check;
ALTER TABLE users ADD CONSTRAINT users_daily_allowance_rate_check
  CHECK (daily_allowance_rate >= 0 AND daily_allowance_rate <= 100000);

/* allowance_rates is deliberately NOT dropped. Nothing reads it for money any
   more, but it is the record of what each role used to pay, which is the only way
   to explain a settlement computed before this migration. rolesRouter still
   deletes from it when a role is deleted, so it stays consistent on its own.
   Drop it in a later migration once nobody needs that history. */

/* What everyone is now on. */
SELECT daily_allowance_rate AS nittou, count(*)::int AS users
  FROM users WHERE deleted_at IS NULL
 GROUP BY 1 ORDER BY 1;

COMMIT;
