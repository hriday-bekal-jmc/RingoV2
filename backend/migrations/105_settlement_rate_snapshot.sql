/* ===========================================================================
   105: 適用日当単価の記録 — snapshot the 日当 rate onto the settlement

   WHY
   日当 is per user (ロールの廃止, migration 103) and an admin can change it at any
   time from ユーザー設定. The settlement amount was computed from whatever the
   column said at submission time, but nothing recorded WHICH rate that was — so
   after any later change to the user's 日当 the arithmetic on a past settlement
   could no longer be reproduced. 「日数 × 単価」 stopped adding up to the amount
   actually paid, and there was no way to tell whether that was a rate change, a
   bug, or an adjustment.

   A financial record has to carry the inputs it was computed from. This column is
   that record: written once, at submission, and NEVER updated afterwards. Changing
   a user's 日当 tomorrow cannot alter what a settlement submitted today says it
   applied.

   NULL means "submitted before this migration" — deliberately not backfilled. A
   backfill would have to guess from today's users.daily_allowance_rate, which is
   exactly the value that may have changed; writing that in would look like a
   record and be a fabrication. Read NULL as unknown.

   Idempotent. Paste-safe: block comments only, no backslash meta-commands.
   =========================================================================== */

BEGIN;

ALTER TABLE settlements
  ADD COLUMN IF NOT EXISTS daily_rate_applied INTEGER;

COMMENT ON COLUMN settlements.daily_rate_applied IS
  '適用された日当単価（円/日）。精算提出時の users.daily_allowance_rate のスナップショット。提出後は変更しない。NULL = 105 以前の精算（不明）。';

/* Sanity, not policy: a negative rate is always a bug, and 100,000/day is the same
   ceiling users.daily_allowance_rate carries (migration 103). NULL stays allowed for
   the pre-migration rows. */
ALTER TABLE settlements
  DROP CONSTRAINT IF EXISTS settlements_daily_rate_applied_check;
ALTER TABLE settlements
  ADD CONSTRAINT settlements_daily_rate_applied_check
  CHECK (daily_rate_applied IS NULL OR (daily_rate_applied >= 0 AND daily_rate_applied <= 100000));


/* ── PROOF ─────────────────────────────────────────────────────────────────
   Column exists, nothing was backfilled, and every existing row is NULL — i.e.
   this migration changed no money. */
SELECT
  (SELECT count(*) FROM information_schema.columns
    WHERE table_name = 'settlements' AND column_name = 'daily_rate_applied') AS column_added,
  (SELECT count(*) FROM settlements)                                          AS settlements_total,
  (SELECT count(*) FROM settlements WHERE daily_rate_applied IS NOT NULL)     AS rows_written_by_this_migration;

COMMIT;
