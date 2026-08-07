/* ===========================================================================
   098: 承認条件 — 対象パターンを任意にし、段階スキップと金額比較元を追加
        Approval conditions: optional pattern scope, whole-phase skip, and a
        nameable amount source.

   WHY pattern_id becomes optional
   A condition already knows which form it belongs to (template_id), and a form
   already declares its approval patterns (form_template_patterns). Forcing the
   admin to also pick a pattern meant re-entering information the system had, and
   it failed silently in the worst way: a condition bound to pattern A simply did
   nothing when the application ran pattern B, with no warning anywhere.

   NULL now means "every approval pattern this template uses", which is what an
   admin means the overwhelming majority of the time. An explicit pattern_id is
   still honoured, for the rare form that runs several patterns and wants the rule
   scoped to one of them.

   Existing rows keep their pattern_id and behave exactly as before.

   Paired code change: services/approvalChainService.ts matches with
     (ac.pattern_id IS NULL OR ac.pattern_id = $2)

   Re-runnable. Paste-safe: block comments only, no backslash meta-commands.
   =========================================================================== */

ALTER TABLE approval_conditions ALTER COLUMN pattern_id DROP NOT NULL;

/* The lookup index leads on template_id, so it still serves the new
   "pattern_id IS NULL OR = x" predicate. Recreated only if missing. */
CREATE INDEX IF NOT EXISTS idx_cond_template
  ON approval_conditions(template_id, pattern_id);


/* ── 段階まるごとスキップ / 金額の比較元指定 ────────────────────────────────
   Added in the same migration: a condition may skip an ENTIRE phase instead of
   stopping at a slot, and an AMOUNT rule may name the field it reads.

   WHY skip_phase
   A cut-off always INCLUDES its stop slot, so the shortest chain expressible was
   "approve the first slot, then stop". There was no way to say 「この段階は不要」
   — e.g. 美容 needs no 精算 approvals at all. Admins were faking it by pointing
   at the first slot, which still required one approval.

   WHY amount_field_name
   An AMOUNT rule compares against the schema declared amount_field. That is the
   right default, but a form can hold several numbers and the admin may want the
   rule to read a different one (page count, distance, a subtotal) without
   changing which field the accounting page treats as the headline amount.
   NULL = use amount_field, as before.                                        */
ALTER TABLE approval_conditions ALTER COLUMN stop_at_slot_id DROP NOT NULL;

ALTER TABLE approval_conditions
  ADD COLUMN IF NOT EXISTS skip_phase        VARCHAR(20),
  ADD COLUMN IF NOT EXISTS amount_field_name VARCHAR(100);

/* skip_phase must name a real phase. */
ALTER TABLE approval_conditions DROP CONSTRAINT IF EXISTS approval_conditions_skip_phase_check;
ALTER TABLE approval_conditions ADD CONSTRAINT approval_conditions_skip_phase_check
  CHECK (skip_phase IS NULL OR skip_phase IN ('RINGI','SETTLEMENT','SETTLE_MGR','CONFIRM'));

/* A condition either stops AT a slot or skips a whole phase — never both, never
   neither. Without this a row could exist that does nothing at all. */
ALTER TABLE approval_conditions DROP CONSTRAINT IF EXISTS approval_conditions_target_check;
ALTER TABLE approval_conditions ADD CONSTRAINT approval_conditions_target_check
  CHECK (
    (stop_at_slot_id IS NOT NULL AND skip_phase IS NULL)
    OR
    (stop_at_slot_id IS NULL     AND skip_phase IS NOT NULL)
  );
