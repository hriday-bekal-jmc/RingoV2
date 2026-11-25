/**
 * Safety net for 監査ログ: every successful admin WRITE leaves a row, even on endpoints
 * that have no hand-written audit (forms, patterns, slots, notification templates…).
 *
 * Mounted on /api/admin before the routers. On `finish` it records method + path + the
 * first id in the path as ADMIN_CHANGE, unless:
 *   · the handler already wrote a semantic row through writeAudit (res.locals.audited), or
 *   · the path belongs to an area that writes its own audit rows with plain INSERTs
 *     (SELF_AUDITED below), or is a read disguised as a POST (preview / search / sync).
 * Bodies are NOT stored: form schemas are large and may carry personal data; the semantic
 * events carry the field-level diffs where they matter (users, permissions).
 */
import type { Request, Response, NextFunction } from 'express';
import { writeAudit } from '../services/auditLog';

const WRITE = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const SELF_AUDITED = [
  /^\/applications\b/, /^\/departments\b/, /^\/roles\b/, /^\/work-locations\b/,
  /^\/commute-rule-versions\b/, /^\/reminder-settings\b/, /\/daily-rates\b/,
];
const NOT_A_CHANGE = /(preview|search|\/sync)(\/|$)/;
const UUID_IN_PATH = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

export function auditAdminChanges(req: Request, res: Response, next: NextFunction): void {
  if (!WRITE.has(req.method)) { next(); return; }
  const path = req.path;                       // relative to /api/admin; captured before routing rewrites req.url
  if (SELF_AUDITED.some((r) => r.test(path)) || NOT_A_CHANGE.test(path)) { next(); return; }
  res.on('finish', () => {
    if (res.statusCode >= 400 || res.locals.audited || !req.user) return;
    const area = path.split('/')[1] || 'admin';
    writeAudit({
      action:     'ADMIN_CHANGE',
      /* /users/:id/... is about that user: entity_type 'user' lets 監査ログ show their name. */
      entityType: area === 'users' ? 'user' : area.slice(0, 50),
      entityId:   UUID_IN_PATH.exec(path)?.[0] ?? null,
      metadata:   { method: req.method, path, area },
    }, req).catch((e) => console.error('[audit] admin change log failed:', e));
  });
  next();
}
