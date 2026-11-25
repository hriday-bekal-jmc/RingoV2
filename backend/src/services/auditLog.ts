/**
 * One way to write an audit_logs row.
 *
 * Fills what hand-written INSERTs kept forgetting: actor_id (CLAUDE.md: every insert must
 * set it), and the ip_address / user_agent columns that existed but were never written.
 *
 * Pass the transaction client for admin changes so the change and its audit row commit or
 * roll back together — an admin action must never succeed without its trail. Login-type
 * events call it outside any transaction and `.catch()` it: a failing audit write must not
 * stop someone from signing in.
 *
 * Writing through here with `req` also marks the response as audited, so the generic
 * admin-change middleware (middlewares/auditAdminChanges.ts) does not log it a second time.
 */
import { isIP } from 'node:net';
import type { Request } from 'express';
import { query } from '../config/db';

type Db = { query: (sql: string, params?: unknown[]) => Promise<unknown> };

export interface AuditEntry {
  action:      string;
  entityType:  string;
  entityId?:   string | null;
  /** Defaults to req.user.id. Pass null explicitly for anonymous events (failed login). */
  actorId?:    string | null;
  metadata?:   Record<string, unknown>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function writeAudit(e: AuditEntry, req?: Request, db?: Db): Promise<void> {
  const ip = req?.ip && isIP(req.ip) ? req.ip : null;          // trust proxy is set → real client IP
  const ua = req?.get('user-agent')?.slice(0, 300) ?? null;
  const actor = e.actorId !== undefined ? e.actorId : (req?.user?.id ?? null);
  const run = db ? (sql: string, p: unknown[]) => db.query(sql, p) : query;
  await run(
    `INSERT INTO audit_logs (actor_id, action, entity_type, entity_id, metadata, ip_address, user_agent)
     VALUES ($1, $2, $3, $4, $5::jsonb, $6::inet, $7)`,
    [actor, e.action, e.entityType, e.entityId && UUID.test(e.entityId) ? e.entityId : null,
     JSON.stringify(e.metadata ?? {}), ip, ua],
  );
  if (req?.res) req.res.locals.audited = true;
}

/** Field-level before → after for the keys that actually changed. */
export function diffFields(
  before: Record<string, unknown>, after: Record<string, unknown>,
): Record<string, { from: unknown; to: unknown }> {
  const out: Record<string, { from: unknown; to: unknown }> = {};
  for (const k of Object.keys(after)) {
    if (after[k] === undefined) continue;                       // not sent = not changed
    const a = before[k] ?? null, b = after[k] ?? null;
    if (JSON.stringify(a) !== JSON.stringify(b)) out[k] = { from: a, to: b };
  }
  return out;
}
