/**
 * ETag revalidation for read-only reference (org metadata) endpoints.
 *
 * WHY: every /api response is `Cache-Control: no-store` and `app.set('etag', false)`,
 * so a client re-checking whether anything changed always paid for a full JSON body.
 * That made short staleTimes look expensive — the answer "nothing changed" cost the
 * same as the answer itself.
 *
 * With this, an unchanged reference fetch returns **304 Not Modified with an empty
 * body** (~100 bytes, no client-side parse). Combined with SSE push invalidation,
 * that gives live data without polling cost:
 *
 *   SSE            → instant refresh when something actually changes
 *   ETag / 304     → "nothing changed" is nearly free
 *   Redis cache    → the check never reaches Postgres
 *   short staleTime→ safety net for what SSE cannot see (migrations / direct SQL)
 *
 * SCOPE IS DELIBERATELY NARROW: only non-personal, non-financial org metadata is
 * listed. Everything else keeps `no-store` — application, settlement and approval
 * data must never sit in a browser's disk cache. `private` also keeps it out of any
 * shared proxy, and `no-cache` means "store, but ALWAYS revalidate", so a stale copy
 * is never served without asking the server first.
 */
import crypto from 'crypto';
import type { Request, Response, NextFunction } from 'express';

const REVALIDATE_PATHS = new Set([
  '/api/permissions',            // role capability matrix
  '/api/templates',              // form template list
  '/api/admin/roles',
  '/api/admin/departments',
  '/api/admin/approval-slots',   // slot catalog (phases)
  '/api/admin/work-locations',   // 勤務地 + 距離別通勤手当
  '/api/admin/holidays',         // 会社休日カレンダー — 所定労働日数 counts against it
]);

export function referenceRevalidation(req: Request, res: Response, next: NextFunction): void {
  if (req.method !== 'GET') { next(); return; }
  const pathname = req.originalUrl.split('?')[0];
  if (!REVALIDATE_PATHS.has(pathname)) { next(); return; }

  const originalJson = res.json.bind(res);
  res.json = (body: unknown): Response => {
    // Weak validator: the payload is semantically equal if the hash matches.
    const etag = `W/"${crypto.createHash('sha1').update(JSON.stringify(body) ?? '').digest('base64')}"`;
    res.setHeader('ETag', etag);
    // Overrides the blanket no-store set for /api — intentional, see header comment.
    res.setHeader('Cache-Control', 'private, no-cache');

    if (req.headers['if-none-match'] === etag) {
      res.status(304).end();
      return res;
    }
    return originalJson(body);
  };
  next();
}
