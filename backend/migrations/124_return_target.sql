/* ===========================================================================
   124: 差し戻し先 — どのステップへ差し戻したかを記録する

   「差し戻しの時は、差し戻し先を選択できるように変更する。
     通知は差し戻された人と申請者にいく」

   Until now 差し戻し had exactly one destination: the applicant. The application
   went to status RETURNED, every downstream step was cancelled, and NO step was
   left PENDING — so it left every approver's inbox and waited for the applicant to
   resubmit the whole route. 承認4 who disagreed with 承認2 had no way to send it
   back to 承認2; the only lever was to restart everything.

   ── WHAT THIS COLUMN IS ──────────────────────────────────────────────────
   On the step that was returned FROM, the step_order it was returned TO.

     NULL  → returned to the applicant   (every existing row, and still the
                                          behaviour when 申請者 is chosen)
     <int> → rewound to that step in the same stage and round

   NULL already means "to the applicant" for every row ever written, so there is
   nothing to backfill and no migration of existing data.

   ── WHY A COLUMN AND NOT JUST audit_logs ─────────────────────────────────
   The timeline has to render 「承認2へ差し戻し」 on the round divider and name the
   destination in the banner. Reading that from audit_logs would mean a second
   endpoint and a join from a display path to the audit table — audit is for
   investigating what happened, not for drawing the page. This sits on the step row
   beside `comment`, which is already the record of the same act.

   The target ALSO goes into the APPROVAL_RETURN audit metadata, so the trail states
   the destination independently of a column that later code could change.

   ── WHAT THIS MIGRATION DELIBERATELY DOES NOT DO ─────────────────────────
   No change to applications.status or its CHECK constraint. A rewind leaves the
   application in PENDING_APPROVAL / PENDING_SETTLEMENT and moves the PENDING step
   backwards instead. That matters: RETURNED means "back with the applicant" in six
   places (resubmit, resubmit-settlement, the DRAFT/RETURNED edit gate, the
   settlement_returned derivation, the dashboard buckets, and the PENDING inner-join
   that puts an application in an inbox). Leaving the status alone keeps all of them
   correct without touching one of them.

   Re-runnable: ADD COLUMN IF NOT EXISTS, no data written.
   Paste-safe: block comments only, no backslash meta-commands.
   =========================================================================== */

BEGIN;

ALTER TABLE approval_steps
  ADD COLUMN IF NOT EXISTS returned_to_order INT;

COMMENT ON COLUMN approval_steps.returned_to_order IS
  '差し戻し先の step_order（同一 stage・同一ラウンド）。NULL = 申請者へ差し戻し。';


/* ── PROOF ─────────────────────────────────────────────────────────────────
   1. the column exists and is nullable with no default
   2. nothing was backfilled: every existing RETURNED step is still NULL,
      i.e. still means "returned to the applicant"                           */
SELECT column_name, data_type, is_nullable, column_default
  FROM information_schema.columns
 WHERE table_name = 'approval_steps' AND column_name = 'returned_to_order';

SELECT count(*)::int                                            AS returned_steps,
       count(*) FILTER (WHERE returned_to_order IS NULL)::int    AS to_applicant,
       count(*) FILTER (WHERE returned_to_order IS NOT NULL)::int AS to_a_step
  FROM approval_steps
 WHERE status = 'RETURNED';

COMMIT;
