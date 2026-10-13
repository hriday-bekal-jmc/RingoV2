/* ===========================================================================
   123: 承認スロットに「振込予定日・金額調整の入力」フラグを追加

   「精算承認者4に機能追加 / 振込予定日を入れたうえで、承認を回す」
   「同じ担当者が 金額調整 もここでする」

   Until now 振込予定日 and 金額調整 were accounting-only: both live on
   `settlements` and both are written by the 精算管理 page after the route has
   finished. The spec moves them to the settlement approver who actually knows the
   payment date — but only to ONE designated approver, and which one is a company
   decision, not a code decision.

   ── ONE FLAG, TWO BEHAVIOURS ─────────────────────────────────────────────
   `payment_entry` rather than `requires_transfer_date`, because the same approver
   now does both:

     振込予定日  REQUIRED  — the approval is refused without it
     金額調整    OPTIONAL  — but a 調整理由 is required whenever the amount moves,
                             exactly as the accounting endpoint already demands

   ── WHY IT IS STAMPED ONTO THE STEP, NOT JOINED AT READ TIME ─────────────
   The flag is declared on the SLOT and copied onto each approval_step when the
   chain is built. That is this codebase's established shape:

     "buildChain() stamps SETTLE_MGR and CONFIRM as action_type='CONFIRM' — one
      line that makes them acknowledge-only everywhere."

   A read-time join would mean an admin moving the flag from 精算4 to 精算3
   retroactively changes what an ALREADY-PENDING step demands. The approver who
   opened the page a minute earlier would submit and get a 422 naming a field that
   was not on their screen. A step's obligations are fixed when the route is built.

   ── NO SEED UPDATE, DELIBERATELY ─────────────────────────────────────────
   'settle_4' is NOT pre-ticked here. Which approver enters payment details was
   decided to be admin-configurable, so seeding it would hardwire in SQL the very
   thing that choice avoided. The feature stays dark until an admin ticks a slot in
   管理者 → 承認ルート, and today they tick 精算4.

   Existing steps and in-flight routes get FALSE, so nothing already pending starts
   demanding a field mid-flight. The feature begins at the next chain build.

   Re-runnable: ADD COLUMN IF NOT EXISTS on both tables, no data written.
   Paste-safe: block comments only, no backslash meta-commands.
   =========================================================================== */

BEGIN;

/* The declaration: which slot in the catalog carries the obligation. */
ALTER TABLE approval_slots
  ADD COLUMN IF NOT EXISTS payment_entry BOOLEAN NOT NULL DEFAULT FALSE;

/* The stamp: what THIS step, on THIS application, was built to require. */
ALTER TABLE approval_steps
  ADD COLUMN IF NOT EXISTS payment_entry BOOLEAN NOT NULL DEFAULT FALSE;


/* ── PROOF ─────────────────────────────────────────────────────────────────
   1. both columns exist, both NOT NULL, both default false
   2. nothing was switched on: every slot and every existing step is false     */
SELECT table_name, column_name, data_type, is_nullable, column_default
  FROM information_schema.columns
 WHERE column_name = 'payment_entry'
   AND table_name IN ('approval_slots', 'approval_steps')
 ORDER BY table_name;

SELECT 'approval_slots' AS tbl,
       count(*)::int                                  AS rows,
       count(*) FILTER (WHERE payment_entry)::int     AS enabled
  FROM approval_slots
UNION ALL
SELECT 'approval_steps',
       count(*)::int,
       count(*) FILTER (WHERE payment_entry)::int
  FROM approval_steps;

/* The settlement slots an admin may tick, for reference. */
SELECT slot_code, label_ja, slot_type, sort_order, payment_entry
  FROM approval_slots
 WHERE slot_type IN ('SETTLEMENT', 'SETTLE_MGR')
 ORDER BY sort_order;

COMMIT;
