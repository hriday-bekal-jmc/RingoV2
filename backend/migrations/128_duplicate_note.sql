/* ===========================================================================
   128: 重複を承知で提出した理由

   The duplicate check warns when another application by the same person already
   covers one of these days. It never blocks — a trip to Osaka and a separate
   evening client visit in Tokyo both legitimately claim the same date, and no
   matching rule can tell them apart.

   So when the applicant proceeds anyway they may write one line saying why, and
   that line travels to the approver with the application. It is the difference
   between the approver approving and the approver 差し戻し-ing to ask a question
   whose answer the applicant already knew.

   OPTIONAL on purpose: a mandatory box gets filled with 「。」 and then means
   nothing, while costing every legitimate filing a round of friction.

   ── WHY A COLUMN AND NOT form_data ───────────────────────────────────────
   applyComputedFormData whitelists form_data down to declared schema field
   names (services/formValidation.ts), with `_seed` hand-added as the single
   exception — a reserved key would be silently dropped on the next save. It is
   also not form content: it is a note ABOUT the submission, true of the act of
   filing rather than of the thing filed.

   Nullable, no backfill: NULL means "no reason given", which is correct for
   every application that exists today and for every one filed with no clash.

   Re-runnable: IF NOT EXISTS.
   Paste-safe: block comments only, no backslash meta-commands.
   =========================================================================== */

BEGIN;

ALTER TABLE applications
  ADD COLUMN IF NOT EXISTS duplicate_note TEXT;

COMMENT ON COLUMN applications.duplicate_note IS
  '重複チェックの警告を承知のうえ提出した理由（任意）。承認者に表示される。';


/* ── PROOF ───────────────────────────────────────────────────────────────── */
SELECT column_name, data_type, is_nullable
  FROM information_schema.columns
 WHERE table_name = 'applications' AND column_name = 'duplicate_note';

SELECT count(*) AS total,
       count(duplicate_note) AS with_note
  FROM applications;

COMMIT;
