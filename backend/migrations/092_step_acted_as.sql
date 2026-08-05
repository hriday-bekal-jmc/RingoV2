/* 092: record UNDER WHAT AUTHORITY a step was acted on.
 *
 * approval_steps already knew who was required (approver_id) and who acted (acted_by),
 * but not why the actor was allowed to. That is the missing half of an approval trail:
 * "藤原志帆 approved 内木敦's step" is only explainable with the authority attached.
 *
 * Values (see middlewares/authz.ts ActedAs):
 *   SELF        the assigned approver acted (or a legacy unassigned, role-gated step)
 *   PROXY       a downstream approver covered for the assignee (代理承認)
 *   ADMIN       is_admin override (管理者代行)
 *   APPROVE_ALL 全社承認 capability override
 *
 * Stored, never derived. Authority is point-in-time: revoke someone's admin next month
 * and a computed `acted_by <> approver_id` view would silently relabel history. An audit
 * trail must not change its story.
 *
 * Idempotent.
 */

ALTER TABLE approval_steps ADD COLUMN IF NOT EXISTS acted_as TEXT;

/* Backfill, best available truth for rows written before this column existed:
 *   - proxy_approved_by set  → it went through the proxy endpoint
 *   - actor = assignee       → SELF
 *   - actor <> assignee      → an override. Which one is unknowable now (the admin flag
 *     may since have changed), so record the honest superset: ADMIN, which is what the
 *     approve path required at the time — it rejected everyone else.
 * Rows never acted on (PENDING / WAITING / CANCELLED) stay NULL.
 */
UPDATE approval_steps
   SET acted_as = CASE
         WHEN proxy_approved_by IS NOT NULL              THEN 'PROXY'
         WHEN approver_id IS NULL                        THEN 'SELF'
         WHEN acted_by = approver_id                     THEN 'SELF'
         ELSE 'ADMIN'
       END
 WHERE acted_as IS NULL
   AND acted_by IS NOT NULL;

/* Partial index: the only interesting query is "show me the overrides". */
CREATE INDEX IF NOT EXISTS idx_steps_acted_as_override
  ON approval_steps (application_id, acted_as)
  WHERE acted_as IS NOT NULL AND acted_as <> 'SELF';
