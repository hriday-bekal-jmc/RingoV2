/* ===========================================================================
   144: 未精算のまま完了 — close an approved 申請 without ever settling it

   Spec: 「未精算のまま完了とする機能を追加する。この場合、二度と精算できない。→確認画面は必要」
   (e.g. the trip was approved but never happened).

   The application ends as status COMPLETED — no new status, because dozens of filters,
   badges and lists key on the status names — and these columns record that it closed
   WITHOUT a settlement, who closed it (applicant or 精算管理) and why. Provenance is
   stored, never derived.

   "二度と精算できない" needs no extra guard: start-settlement / resubmit-settlement only
   accept APPROVED / RETURNED, and /cancel refuses COMPLETED.

   Idempotent; no backfill (nothing has been closed this way before).
   =========================================================================== */

ALTER TABLE applications ADD COLUMN IF NOT EXISTS settlement_waived_at    TIMESTAMPTZ;
ALTER TABLE applications ADD COLUMN IF NOT EXISTS settlement_waived_by    UUID REFERENCES users(id);
ALTER TABLE applications ADD COLUMN IF NOT EXISTS settlement_waive_reason TEXT;

/* A waived application must be COMPLETED — the marker can never sit on a live one. */
ALTER TABLE applications DROP CONSTRAINT IF EXISTS applications_settlement_waived_completed;
ALTER TABLE applications ADD CONSTRAINT applications_settlement_waived_completed
  CHECK (settlement_waived_at IS NULL OR status = 'COMPLETED');
