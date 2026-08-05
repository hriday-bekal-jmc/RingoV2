-- 090: 精算管理 becomes its own route phase, and acknowledgment steps stop
--      blocking the money.
--
-- BEFORE: 精算管理 (settle_mgr) was the LAST slot of the SETTLEMENT phase, i.e. a
-- real approval step. The settlement stage could not finalize until that person
-- pressed 承認, so the application never reached 精算管理一覧 (the accounting page)
-- — the exact place that person actually does their work. Chicken and egg.
--
-- AFTER: four phases, and the last two are acknowledge-only (確認), never 承認:
--   RINGI       承認1-6      approve / return / reject
--   SETTLEMENT  精算1-6      approve / return / reject
--   SETTLE_MGR  精算管理     確認 only, non-blocking   ← new phase
--   CONFIRM     確認必須1-3  確認 only, non-blocking
--
-- Once the last SETTLEMENT approval is done the app becomes 精算承認済 and appears
-- in 精算管理一覧; the acknowledgment steps stay open alongside it (see the
-- "blocking step" logic in approvalRoutes).
--
-- Idempotent.

-- ── 1. Allow the new slot_type ────────────────────────────────────────────────
ALTER TABLE approval_slots DROP CONSTRAINT IF EXISTS approval_slots_slot_type_check;
ALTER TABLE approval_slots
  ADD CONSTRAINT approval_slots_slot_type_check
  CHECK (slot_type IN ('RINGI', 'SETTLEMENT', 'SETTLE_MGR', 'CONFIRM'));

-- ── 2. Move 精算管理 out of the settlement path into its own phase ────────────
-- sort_order is untouched (14), so it still sits after 精算6 and before 確認必須1.
UPDATE approval_slots SET slot_type = 'SETTLE_MGR' WHERE slot_code = 'settle_mgr';

-- ── 3. Existing in-flight applications (option A: convert, don't strand) ──────
-- Steps already created carry action_type='APPROVE'; without this they would still
-- demand an approval that no longer exists in the UI. approval_steps stores the
-- slot's label, not slot_id, so match on the label.
UPDATE approval_steps s
   SET action_type = 'CONFIRM'
 WHERE s.action_type <> 'CONFIRM'
   AND s.status IN ('PENDING', 'WAITING')
   AND s.label = (SELECT label_ja FROM approval_slots WHERE slot_code = 'settle_mgr');

-- ── 4. Release apps that were only waiting on an acknowledgment ───────────────
-- Their settlement approvals are all done, so they belong in 精算管理一覧 now.
UPDATE applications a
   SET status = 'SETTLEMENT_APPROVED'
 WHERE a.status = 'PENDING_SETTLEMENT'
   AND NOT EXISTS (
     SELECT 1 FROM approval_steps s
     WHERE s.application_id = a.id
       AND s.stage = 'SETTLEMENT'
       AND s.status IN ('PENDING', 'WAITING')
       AND COALESCE(s.action_type, 'APPROVE') <> 'CONFIRM'
   );
