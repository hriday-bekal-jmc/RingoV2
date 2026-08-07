/* ===========================================================================
   094: 申請番号の桁数を6桁に統一する
        Normalise every 申請番号 to a 6-digit sequence.

   WHY
   app_number_digits only controls zero-padding width, so a mix of 4 and 6
   cannot collide — but it reads as an inconsistency: OVT-2026-0001 next to
   RC-2026-000010. 12 forms had been set to 4. Both the column default and the
   form builder already default to 6, so only existing DATA is out of line.

   WHAT THIS DOES
     1. Sets app_number_digits = 6 on every form (future numbering).
     2. Re-pads the sequence part of existing numbers to 6 digits
        (OVT-2026-0001 -> OVT-2026-000001).

   *** THIS REWRITES IDENTIFIERS USERS HAVE ALREADY SEEN. ***
   The number is the handle people quote in email and on paper. Re-padding
   changes the string (though not its meaning — the sequence value is
   identical). Anyone holding OVT-2026-0001 will now find OVT-2026-000001, and
   a search for the old string will not match. Section 2 of
   scripts/app-number-check.sql plus the preview query in this file's header
   comment let you see the full list before committing.

   SAFE BECAUSE
     - applications.application_number is the ONLY column in the database that
       stores a number string (verified against information_schema) — nothing
       else needs updating to stay consistent.
     - The sequence counters hold integers, not padded strings, so numbering
       continues correctly either way.
     - Step 2 ABORTS the whole migration if re-padding would land on a number
       that already exists, rather than corrupting anything.
     - Numbers not shaped PREFIX-YYYY-SEQ are left completely alone.

   PREVIEW FIRST (read-only, run this before the migration):

     SELECT a.application_number AS current,
            split_part(a.application_number,'-',1) || '-' ||
            split_part(a.application_number,'-',2) || '-' ||
            lpad(split_part(a.application_number,'-',3), 6, '0') AS becomes,
            ft.code, a.status
       FROM applications a JOIN form_templates ft ON ft.id = a.template_id
      WHERE a.application_number ~ '^[A-Z0-9]+-[0-9]{4}-[0-9]+$'
        AND length(split_part(a.application_number,'-',3)) <> 6
      ORDER BY ft.code, a.application_number;

   Idempotent and re-runnable — a second run finds nothing to change.
   Paste-safe: block comments only, no backslash meta-commands.
   =========================================================================== */

/* ── 1. future numbering: every form pads to 6 ─────────────────────────────── */
UPDATE form_templates
   SET app_number_digits = 6, updated_at = NOW()
 WHERE app_number_digits <> 6;


/* ── 2. existing numbers: re-pad, but refuse to do damage ──────────────────── */
DO $$
DECLARE
  clashes INT;
  fixed   INT;
BEGIN
  /* Would any rewrite hit a number that already exists, or would two rows
     collapse onto the same one? Either means stop — never guess. */
  WITH remapped AS (
    SELECT a.id,
           a.application_number AS old,
           split_part(a.application_number, '-', 1) || '-' ||
           split_part(a.application_number, '-', 2) || '-' ||
           lpad(split_part(a.application_number, '-', 3), 6, '0') AS new
      FROM applications a
     WHERE a.application_number ~ '^[A-Z0-9]+-[0-9]{4}-[0-9]+$'
  )
  SELECT count(*) INTO clashes
    FROM remapped r
   WHERE r.new <> r.old
     AND (EXISTS (SELECT 1 FROM applications b
                   WHERE b.application_number = r.new AND b.id <> r.id)
          OR EXISTS (SELECT 1 FROM remapped r2
                      WHERE r2.new = r.new AND r2.id <> r.id));

  IF clashes > 0 THEN
    RAISE EXCEPTION
      '094 aborted: % number(s) would collide when re-padded. Run section 4 of the preview in this file to list them; nothing has been changed.',
      clashes;
  END IF;

  UPDATE applications a
     SET application_number =
           split_part(a.application_number, '-', 1) || '-' ||
           split_part(a.application_number, '-', 2) || '-' ||
           lpad(split_part(a.application_number, '-', 3), 6, '0'),
         updated_at = CURRENT_TIMESTAMP
   WHERE a.application_number ~ '^[A-Z0-9]+-[0-9]{4}-[0-9]+$'
     AND length(split_part(a.application_number, '-', 3)) <> 6;

  GET DIAGNOSTICS fixed = ROW_COUNT;
  RAISE NOTICE '094: re-padded % application number(s) to 6 digits', fixed;
END $$;
