/* ===========================================================================
   134: users に KOT（King of Time）の従業員コードを持たせる

   The KOT integration fetches a person's 打刻・申請・勤怠 for the dates an
   application claims. To ask KOT about someone we need KOT's own identifier,
   and nothing in `users` can supply it:

     id / google_oauth_sub   RINGO-internal, meaningless to KOT
     email                   KOT's WebAPI offers no lookup by email
     full_name               not unique, and not an identifier anyway

   So one nullable column. NULL = not mapped: the 「KOTから勤怠を取得」 button is
   disabled with a reason rather than erroring, so the feature is simply absent
   for anyone an admin has not linked yet.

   ── WHY THE CODE AND NOT THE KEY ─────────────────────────────────────────
   KOT addresses employees two ways: 従業員識別キー (employeeKey, stable, used by
   most endpoints) and 従業員コード (employeeCode, mutable, used by
   GET /employees/{employeeCode}). We store the CODE because it is what an admin
   can read off the KOT screen and type in here; services/kotService.ts resolves
   it to the key once and caches that. Storing the key instead would be more
   direct and completely unenterable by a human.

   Nullable, no backfill, no default: there is no sensible value to invent, and
   11 users means an admin can fill them in by hand in a few minutes.

   Re-runnable: IF NOT EXISTS.
   Paste-safe: block comments only, no backslash meta-commands.
   =========================================================================== */

BEGIN;

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS kot_employee_code VARCHAR(64);

COMMENT ON COLUMN users.kot_employee_code IS
  'King of Time の従業員コード。NULL = 未連携（勤怠取得ボタンは無効）。';

/* Two RINGO users pointing at one KOT employee would silently show one person's
   GPS to the other's approver. Partial, so the many NULLs stay allowed. */
CREATE UNIQUE INDEX IF NOT EXISTS users_kot_employee_code_uniq
  ON users (kot_employee_code)
  WHERE kot_employee_code IS NOT NULL;


/* ── PROOF ───────────────────────────────────────────────────────────────── */
SELECT column_name, data_type, character_maximum_length, is_nullable
  FROM information_schema.columns
 WHERE table_name = 'users' AND column_name = 'kot_employee_code';

SELECT indexname FROM pg_indexes
 WHERE tablename = 'users' AND indexname = 'users_kot_employee_code_uniq';

SELECT count(*) AS users_total, count(kot_employee_code) AS mapped FROM users;

COMMIT;
