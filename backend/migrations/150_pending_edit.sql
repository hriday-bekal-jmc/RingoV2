/* ===========================================================================
   150: 差し戻し中の一時保存 — the applicant's work copy of a RETURNED application

   pending_edit     { "phase": "ringi" | "settlement", "data": { ...form values } }
   pending_edit_at  when it was last saved

   The application's real content (form_data / settlement_data) stays exactly what the
   approver returned until 再提出; 一時保存 writes here instead. Read back to the
   APPLICANT only (GET /applications/:id), moved into the real content and cleared by
   /resubmit and /resubmit-settlement, cleared by 「一時保存を破棄」.

   Idempotent (IF NOT EXISTS). Both nullable: no backfill, no lock-heavy rewrite.
   Paste-safe: block comments only, no backslash meta-commands, no COMMIT.
   =========================================================================== */

ALTER TABLE applications ADD COLUMN IF NOT EXISTS pending_edit    jsonb;
ALTER TABLE applications ADD COLUMN IF NOT EXISTS pending_edit_at timestamptz;
