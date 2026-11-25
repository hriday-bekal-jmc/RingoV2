/**
 * 監査ログ — company-wide audit trail for the admin panel.
 *
 * Read-only. Mounted under /api/admin, so requireAuth + requireAdmin already applied.
 *
 * Actor resolution: rows written before the actor_id fix carried the actor inside
 * metadata->>'actor' instead of the column, and there are hundreds of them. Both are
 * resolved here so history is not silently anonymous — the guarded regex cast keeps a
 * malformed value from erroring the whole page.
 */
import { Router, Request, Response } from 'express';
import { query } from '../../config/db';
import { parsePageLimit } from '../../services/pagination';
import { auditActorFilter, auditEntityFilter } from '../../services/adminSearch';

const router = Router();

/** actor_id column first, legacy metadata.actor second. */
const ACTOR_EXPR = `COALESCE(
  l.actor_id,
  CASE WHEN l.metadata->>'actor' ~ '^[0-9a-fA-F-]{36}$' THEN (l.metadata->>'actor')::uuid END
)`;

// GET /admin/audit-logs/actions — distinct action names, for the filter dropdown.
// ponytail: plain DISTINCT. Add a cache if the table ever gets big enough to feel it.
router.get('/audit-logs/actions', async (_req: Request, res: Response): Promise<void> => {
  try {
    const r = await query(
      `SELECT action, COUNT(*)::int AS n
       FROM audit_logs
       GROUP BY action
       ORDER BY action ASC`,
    );
    res.json({ items: r.rows });
  } catch (err) {
    console.error('[admin] audit action list failed:', err);
    res.status(500).json({ error: '監査ログの種別取得に失敗しました' });
  }
});

/* 申請 vs システム: what a row is ABOUT. Application trail = the record, its steps and its
   files; everything else (logins, users, permissions, settings) is システム. */
const APP_ENTITY_TYPES = ['application', 'approval_step', 'file'];

// GET /admin/audit-logs?category=&action=&actor=&entity_id=&from=&to=&limit=&before_id=
//
// Keyset pagination on the bigserial id: it is monotonic with created_at, so `id < before_id`
// is the same page boundary as a timestamp cursor without the tie-breaking.
router.get('/audit-logs', async (req: Request, res: Response): Promise<void> => {
  const action   = ((req.query.action    as string | undefined) ?? '').trim();
  const actor    = ((req.query.actor     as string | undefined) ?? '').trim();
  const entityId = ((req.query.entity_id as string | undefined) ?? '').trim();
  const from     = ((req.query.from      as string | undefined) ?? '').trim();
  const to       = ((req.query.to        as string | undefined) ?? '').trim();
  const beforeId = ((req.query.before_id as string | undefined) ?? '').trim();
  const category = ((req.query.category  as string | undefined) ?? '').trim();
  const limit    = parsePageLimit(req.query.limit, 50, 200);

  try {
    const conditions: string[] = [];
    const params: unknown[] = [];
    let idx = 1;

    if (action)   { conditions.push(`l.action = $${idx++}`);                params.push(action); }
    if (category === 'application' || category === 'system') {
      conditions.push(`${category === 'system' ? 'NOT ' : ''}(l.entity_type = ANY($${idx++}::text[]))`);
      params.push(APP_ENTITY_TYPES);
    }

    // 実行者 takes a name or a user id; 申請 takes an app id, an id prefix, or a 申請番号.
    // Both shapes live in services/adminSearch so the branch is unit-tested — 申請 used to be
    // `= $n::uuid` unconditionally, so any non-uuid term aborted the query with a 500 rather
    // than returning an empty list.
    // Built lazily one at a time: each filter's placeholders depend on how many slots the
    // previous one consumed, so they must not both be constructed with the same `idx`.
    for (const build of [
      () => auditActorFilter(actor, idx, ACTOR_EXPR),
      () => auditEntityFilter(entityId, idx),
    ]) {
      const f = build();
      if (!f) continue;
      conditions.push(f.sql);
      params.push(...f.params);
      idx += f.params.length;
    }
    if (from)     { conditions.push(`l.created_at >= $${idx++}::date`);     params.push(from); }
    // `to` is inclusive of the whole day, hence < to + 1 day.
    if (to)       { conditions.push(`l.created_at < ($${idx++}::date + 1)`); params.push(to); }
    if (beforeId && /^\d+$/.test(beforeId)) {
      conditions.push(`l.id < $${idx++}::bigint`);
      params.push(beforeId);
    }
    const whereSql = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    params.push(limit + 1);
    const limitIdx = idx++;

    const r = await query(
      `SELECT
         l.id::text AS id,
         l.action, l.entity_type, l.entity_id, l.metadata, l.created_at,
         ${ACTOR_EXPR} AS actor_id,
         actor.full_name  AS actor_name,
         actor.avatar_url AS actor_avatar,
         app.application_number,
         tmpl.title_ja AS template_name,
         -- Context, NOT a guess at the actor: rows with no recorded actor stay unattributed.
         applicant.full_name AS applicant_name,
         -- Who the route had asked for, when the metadata names an override
         asg.full_name AS assigned_name,
         -- The user a システム row is about (login / user edit / permission change).
         target.full_name AS target_name,
         host(l.ip_address) AS ip_address
       FROM audit_logs l
       LEFT JOIN users actor ON actor.id = ${ACTOR_EXPR}
       LEFT JOIN applications app ON l.entity_type = 'application' AND app.id = l.entity_id
       LEFT JOIN form_templates tmpl ON tmpl.id = app.template_id
       LEFT JOIN users applicant ON applicant.id = app.applicant_id
       LEFT JOIN users target ON l.entity_type = 'user' AND target.id = l.entity_id
       LEFT JOIN users asg ON l.metadata->>'assigned_to' ~ '^[0-9a-fA-F-]{36}$'
                          AND asg.id = (l.metadata->>'assigned_to')::uuid
       ${whereSql}
       ORDER BY l.id DESC
       LIMIT $${limitIdx}`,
      params,
    );

    const rows = r.rows;
    const hasMore = rows.length > limit;
    if (hasMore) rows.pop();
    res.json({
      items: rows,
      hasMore,
      nextBeforeId: hasMore ? rows[rows.length - 1].id : null,
    });
  } catch (err) {
    console.error('[admin] audit log list failed:', err);
    res.status(500).json({ error: '監査ログの取得に失敗しました' });
  }
});

export default router;
