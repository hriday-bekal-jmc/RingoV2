/* ===========================================================================
   099: 申請取り消し（キャンセル）機能
        Applicant-initiated cancellation, with a retention window before purge.

   THE MODEL
   Cancelling is a STATE TRANSITION, never a delete. An application that has
   been seen by an approver is a record of a decision process, so the row stays
   and keeps its 申請番号 forever. What "delete" means to the user is:

     status = 'CANCELLED'   the business fact
     cancelled_at           when, and the clock the retention window runs from
     cancel_reason          why — a terminal state with no explanation is
                            useless three months later
     archived_at = NOW()    the MECHANISM that hides it

   Setting archived_at is the whole reason this needs no new WHERE clauses: every
   hot query already filters `archived_at IS NULL` (that is what the partial
   indexes are built on), so a cancelled application drops out of history,
   search, dashboards and approval inboxes the moment it is cancelled — no extra
   server work, nothing to keep in sync. Admin sees it via the CANCELLED status
   filter.

   WHY A SEPARATE cancelled_at INSTEAD OF REUSING archived_at
   archived_at answers "is this hidden from hot queries" and is set by the
   auto-archive job on ordinary COMPLETED work too. Retention must only ever
   count from a real cancellation, so it needs its own timestamp — otherwise
   auto-archiving a finished application would eventually schedule it for
   deletion, which is the opposite of archiving.

   RETENTION
   The purge job deletes rows where status='CANCELLED' AND cancelled_at is older
   than the window, writing an audit row per application that carries the
   申請番号 — so the log survives the row, and the number is never reissued
   (application_number_sequences.last_seq only ever increments and is keyed by
   template/year/prefix, independent of these rows).

   Re-runnable. Paste-safe: block comments only, no backslash meta-commands.
   =========================================================================== */

ALTER TABLE applications
  ADD COLUMN IF NOT EXISTS cancelled_at  TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS cancel_reason TEXT,
  ADD COLUMN IF NOT EXISTS cancelled_by  UUID REFERENCES users(id) ON DELETE SET NULL;

/* The purge scan: cancelled rows in cancellation order. Partial, so it stays
   tiny — it only ever indexes rows awaiting purge, not the whole table. */
CREATE INDEX IF NOT EXISTS idx_apps_cancelled_purge
  ON applications (cancelled_at)
  WHERE status = 'CANCELLED';

/* Backfill: any row already sitting in CANCELLED predates this feature and has
   no cancellation timestamp. Give it one so the retention clock has somewhere to
   start rather than treating it as infinitely old and purging it on first run.
   COALESCE mirrors archiveCleanup's stable-timestamp choice — never updated_at,
   which a trigger bumps on every write. */
UPDATE applications
   SET cancelled_at = COALESCE(completed_at, submitted_at, created_at)
 WHERE status = 'CANCELLED' AND cancelled_at IS NULL;
