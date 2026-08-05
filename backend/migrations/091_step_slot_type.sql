/* 091: remember WHICH slot a step came from.
 *
 * PROBLEM: approval_steps.stage only ever holds 'RINGI' or 'SETTLEMENT' — the phase
 * GROUP the chain was inserted under. buildChain() knows the real slot_type
 * (RINGI / SETTLEMENT / SETTLE_MGR / CONFIRM) but insertApprovalSteps threw it away, so a
 * stored step could only be identified as "some acknowledgment" via action_type='CONFIRM'.
 * 精算管理 and 確認必須 were therefore indistinguishable in every timeline, and the route
 * preview (which reads buildChain directly) disagreed with the submitted route.
 *
 * FIX: a display-only slot_type column. stage is deliberately UNTOUCHED so every existing
 * `stage = 'SETTLEMENT'` query (the blocking check, dashboards, migration 090) keeps working.
 *
 * Idempotent.
 */

/* 1. Column */
ALTER TABLE approval_steps ADD COLUMN IF NOT EXISTS slot_type TEXT;

/* 2. Backfill from the slot catalog by label. approval_steps stores the slot's label,
      not slot_id, so the label is the only link back. */
UPDATE approval_steps s
   SET slot_type = sl.slot_type
  FROM approval_slots sl
 WHERE s.slot_type IS NULL
   AND s.label = sl.label_ja;

/* 3. Remaining rows (empty or renamed labels): infer what we can. A real approval belongs
      to its stage; an acknowledgment we cannot resolve is treated as 確認必須, which is the
      generic ack phase — never as 精算管理, since that would invent a money step. */
UPDATE approval_steps
   SET slot_type = CASE
         WHEN COALESCE(action_type, 'APPROVE') <> 'CONFIRM' THEN stage
         ELSE 'CONFIRM'
       END
 WHERE slot_type IS NULL;
