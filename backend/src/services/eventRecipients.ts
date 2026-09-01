// Compute recipient user IDs for each event type.
//
// Why this exists:
//   Previous design used emitAll(...) — every connected user got every event,
//   then every browser React-Query-invalidated and refetched data it didn't
//   even care about. Wasted bandwidth, wasted DB, noisy SSE log.
//
// Now: routes call computeApplicationRecipients(client, applicationId) etc.
// which returns the minimal set of user IDs that actually care:
//   - applicant
//   - previous approver (if any)
//   - current/next approver (if any)
//   - accounting/soumu users (only for settlement-stage events)
//
// All queries are read-only and run inside the same tx as the business
// change, so the recipient list reflects the post-change state — important
// because we want the NEXT approver to be notified, not the previous one.

import type pg from 'pg';

/**
 * Recipients for any application-scoped event (submit, approve, reject,
 * return, settlement actions). Returns deduped UUID list.
 *
 * Includes:
 *   - applicant_id from applications
 *   - approver_id from approval_steps with status='PENDING' (current active step)
 *   - approver_id from approval_steps with status IN ('APPROVED','REJECTED','RETURNED')
 *     (last actor, so they see what happened next)
 *
 * For settlement-stage events, additionally:
 *   - all active users with role SOUMU or admin flag enabled
 *     (accounting dashboards rely on real-time updates)
 */
export async function computeApplicationRecipients(
  client:           pg.PoolClient | { query: pg.PoolClient['query'] },
  applicationId:    string,
  options: { includeAccounting?: boolean } = {},
): Promise<string[]> {
  const recipients = new Set<string>();

  const appRes = await client.query(
    `SELECT applicant_id FROM applications WHERE id = $1`,
    [applicationId],
  );
  if (appRes.rows.length === 0) return [];
  recipients.add(appRes.rows[0].applicant_id as string);

  // Every approver who has touched or is touching this app (across both stages)
  const stepRes = await client.query(
    `SELECT DISTINCT approver_id
     FROM approval_steps
     WHERE application_id = $1 AND approver_id IS NOT NULL`,
    [applicationId],
  );
  for (const r of stepRes.rows as Array<{ approver_id: string }>) {
    recipients.add(r.approver_id);
  }

  if (options.includeAccounting) {
    /* Everyone who holds 精算管理アクセス, plus admins. Per user now, not per role:
       this join was the last place a role still decided something at runtime, and it
       disagreed with can() the moment an admin granted can_settle to one person.
       An explicit DENY is honoured here too — the EXISTS is effect='ALLOW' only. */
    const acctRes = await client.query(
      `SELECT u.id FROM users u
       WHERE u.is_active = TRUE
         AND (u.is_admin = TRUE
              OR EXISTS (SELECT 1 FROM user_capability_overrides o
                          WHERE o.user_id = u.id
                            AND o.capability = 'can_settle'
                            AND o.effect = 'ALLOW'))`,
    );
    for (const r of acctRes.rows as Array<{ id: string }>) {
      recipients.add(r.id);
    }
  }

  return [...recipients];
}

/**
 * Recipients for events targeted at a single user (CSV export ready,
 * user-state-changed). Just wraps a UUID in a list for type symmetry.
 */
export function singleUserRecipient(userId: string): string[] {
  return [userId];
}
