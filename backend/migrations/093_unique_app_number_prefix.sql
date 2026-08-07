/* ===========================================================================
   093: 申請番号プレフィックスを一意にし、既定値 'RNG' を廃止する
        Make the 申請番号 prefix unique per form and remove the 'RNG' default.

   WHY
   applications.application_number is GLOBALLY UNIQUE, but the counter in
   application_number_sequences is keyed per (template_id, year, prefix). Two
   templates sharing a prefix therefore keep SEPARATE counters and both mint
   PREFIX-YEAR-000001. The second one violates the unique index, the whole
   transaction rolls back (taking the counter increment with it), and every
   retry mints the same number again — submitting that form becomes
   permanently impossible.

   This actually happened: migration 031 added the column as
       app_number_prefix VARCHAR(10) NOT NULL DEFAULT 'RNG'
   so every form created since then that did not set a prefix silently got
   'RNG'. 立替精算申請 was one of them and could not be submitted at all.

   WHAT THIS DOES
     1. Drops the 'RNG' column default — a shared default is the defect.
     2. Gives every form that has no prefix, or that LOST a duplicate, a new
        prefix derived from its code. The form with the most existing
        applications keeps the contested prefix, so live numbering is
        undisturbed.
     3. Adds a UNIQUE index so this can never recur.

   Existing application_number values are NEVER touched — they stay valid
   history. Only future numbering changes, and only for forms that had no
   prefix of their own to begin with.

   Auto-derived prefixes are a starting point, not a decision: run
   scripts/app-number-check.sql afterwards to see which forms got one and
   rename them in 管理者パネル → フォーム設定 if you want something better.

   Idempotent and re-runnable. Paste-safe: block comments only, no backslash
   meta-commands.
   =========================================================================== */

/* ── 1. no more shared default ─────────────────────────────────────────────── */
ALTER TABLE form_templates ALTER COLUMN app_number_prefix DROP DEFAULT;


/* ── 2. resolve missing + duplicate prefixes ────────────────────────────────
   Losers of a duplicate and blank prefixes both need a fresh value. Keeper =
   the template with the most applications already issued under that prefix
   (tie-break: oldest), so the busiest form keeps its numbering continuous.   */
DO $$
DECLARE
  r        RECORD;
  base     TEXT;
  cand     TEXT;
  n        INT;
  assigned INT := 0;
BEGIN
  /* Dropped explicitly as well as ON COMMIT: re-running the file inside one
     transaction would otherwise fail on the leftover table. */
  DROP TABLE IF EXISTS _needs_prefix;
  CREATE TEMP TABLE _needs_prefix ON COMMIT DROP AS
    /* blank or NULL */
    SELECT ft.id, ft.code
      FROM form_templates ft
     WHERE COALESCE(ft.app_number_prefix, '') = ''
    UNION
    /* duplicate losers */
    SELECT s.id, s.code
      FROM (
        SELECT ft.id, ft.code,
               row_number() OVER (
                 PARTITION BY ft.app_number_prefix
                 ORDER BY (SELECT count(*) FROM applications a WHERE a.template_id = ft.id) DESC,
                          ft.created_at,
                          ft.id
               ) AS rn
          FROM form_templates ft
         WHERE COALESCE(ft.app_number_prefix, '') <> ''
      ) s
     WHERE s.rn > 1;

  FOR r IN SELECT id, code FROM _needs_prefix LOOP
    /* Letters/digits of the code, e.g. EXPENSE_CLAIM -> EXPENSECLAIM */
    base := upper(regexp_replace(COALESCE(r.code, 'FORM'), '[^A-Za-z0-9]', '', 'g'));
    IF base = '' THEN base := 'FORM'; END IF;

    cand := NULL;
    /* Prefer a short, readable prefix: 3 chars, then 4, ... up to 10. */
    FOR n IN 3..10 LOOP
      IF NOT EXISTS (SELECT 1 FROM form_templates WHERE app_number_prefix = left(base, n)) THEN
        cand := left(base, n);
        EXIT;
      END IF;
    END LOOP;

    /* Still taken (short code, many collisions): append a counter. */
    IF cand IS NULL THEN
      n := 2;
      LOOP
        cand := left(base, 8) || n::text;
        EXIT WHEN NOT EXISTS (SELECT 1 FROM form_templates WHERE app_number_prefix = cand);
        n := n + 1;
      END LOOP;
    END IF;

    UPDATE form_templates SET app_number_prefix = cand, updated_at = NOW() WHERE id = r.id;
    assigned := assigned + 1;
    RAISE NOTICE '093: % -> prefix %', r.code, cand;
  END LOOP;

  RAISE NOTICE '093: assigned % prefix(es)', assigned;
END $$;


/* ── 3. make it impossible to repeat ───────────────────────────────────────── */
CREATE UNIQUE INDEX IF NOT EXISTS uq_form_templates_app_number_prefix
  ON form_templates (app_number_prefix);


/* ── 4. counters must never re-issue an existing number ─────────────────────
   A prefix that changed hands (or a number inserted by hand) can leave a
   counter behind the highest number actually used. The allocator now raises
   itself past the maximum issued, but bring the stored counters up to date so
   the very first submit after this migration is already correct.            */
UPDATE application_number_sequences s
   SET last_seq = GREATEST(s.last_seq, m.max_seq)
  FROM (
    SELECT split_part(application_number, '-', 1)      AS prefix,
           split_part(application_number, '-', 2)::int  AS year,
           MAX(split_part(application_number, '-', 3)::int) AS max_seq
      FROM applications
     WHERE application_number ~ '^[A-Z0-9]+-[0-9]{4}-[0-9]+$'
     GROUP BY 1, 2
  ) m
 WHERE m.prefix = s.prefix AND m.year = s.year
   AND s.last_seq < m.max_seq;
