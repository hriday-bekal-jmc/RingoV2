import { Router, Request, Response } from 'express';
import { query, withTransaction } from '../config/db';
import { isAdminUser, requireAuth } from '../middlewares/authMiddleware';
import { assertCanActOnStep, httpErr } from '../middlewares/authz';
import { mutationLimiter } from '../middlewares/rateLimit';
import { insertOutboxEvent } from '../services/eventOutbox';
import { computeApplicationRecipients } from '../services/eventRecipients';
import { invalidateDashboardCache } from '../services/dashboardCache';
import { notifyApplicationEvent }  from '../services/notificationService';
import { decodeCursor, encodeCursor, parsePageLimit } from '../services/pagination';
import { extractRowPreview } from '../services/rowPreview';
import { swrJson, SWR_HARD_TTL_SEC, invalidateCachePattern } from '../services/cache';
import type pg from 'pg';
import { canSeeAllApplications } from '../services/capabilities';
import { ROUTE_ACTIVE_STATUSES, canActOnStatus, stepActionable } from '../services/stepGate';
import { resolveActingAuthority } from '../middlewares/authz';

const router = Router();
router.use(requireAuth);
router.use(mutationLimiter);

// GET /approvals/pending/count — just total, no rows. For sidebar badge.
// Sub-millisecond: single indexed COUNT on approval_steps.
router.get('/pending/count', async (req: Request, res: Response): Promise<void> => {
  const { id: userId } = req.user!;
  // Company-wide view is a CAPABILITY (全社閲覧 / 全社承認), not just is_admin.
  const systemView = req.query.all === 'true' && await canSeeAllApplications(req.user);
  try {
    const r = await query(
      systemView
        ? `SELECT COUNT(*)::int AS total, 0::int AS proxy_total
           FROM approval_steps s
           JOIN applications a ON a.id = s.application_id
           WHERE s.status = 'PENDING'
             AND ${stepActionable('s')}
             AND a.archived_at IS NULL`
        : `SELECT
             (SELECT COUNT(*)::int FROM approval_steps s
              JOIN applications a ON a.id = s.application_id
              WHERE s.status = 'PENDING'
                AND ${stepActionable('s')}
                AND a.archived_at IS NULL
                AND s.approver_id = $1) AS total,
             (SELECT COUNT(DISTINCT a.id)::int
              FROM applications a
              JOIN approval_steps ps ON ps.application_id = a.id AND ps.status = 'PENDING'
              WHERE ${stepActionable('ps')}
                AND a.archived_at IS NULL
                AND EXISTS (
                  SELECT 1 FROM approval_steps ms
                  WHERE ms.application_id = a.id
                    AND ms.stage = ps.stage
                    AND ms.status = 'WAITING'
                    AND ms.approver_id = $1
                    AND ms.step_order > ps.step_order
                )) AS proxy_total`,
      systemView ? [] : [userId],
    );
    res.json({ total: r.rows[0]?.total ?? 0, proxy_total: r.rows[0]?.proxy_total ?? 0 });
  } catch (err) {
    console.error('[approvals] count failed:', err);
    res.status(500).json({ error: 'カウント取得に失敗しました' });
  }
});

// GET /approvals/pending — steps assigned to current user  (paginated)
// ?all=true (ADMIN only) → system-wide view
// ?limit=25&offset=0
const APPROVAL_PAGE_SIZE = 25;
router.get('/pending', async (req: Request, res: Response): Promise<void> => {
  const { id: userId } = req.user!;
  // Company-wide view is a CAPABILITY (全社閲覧 / 全社承認), not just is_admin.
  const systemView = req.query.all === 'true' && await canSeeAllApplications(req.user);
  const limit  = parsePageLimit(req.query.limit, APPROVAL_PAGE_SIZE, 100);
  const offset = Math.max(Number(req.query.offset ?? 0), 0);
  const cursor = decodeCursor(req.query.cursor);
  // 承認 / 確認 tab split must happen HERE, not on the client: filtering a fetched
  // page hides matches that live on later pages and reports the wrong total.
  const actionType = req.query.action_type === 'CONFIRM' || req.query.action_type === 'APPROVE'
    ? req.query.action_type : null;
  try {
    const result = await query(
      `SELECT
         a.id, a.application_number, a.status, a.created_at,
         a.form_data, a.settlement_data, a.template_id, a.template_version_id,
         t.title_ja AS template_name, t.title AS template_title_en,
         t.pattern_id,
         u.full_name AS applicant_name,
         u.avatar_url AS applicant_avatar,
         COALESCE(d.name, '—') AS department_name,
         s.id AS current_step_id,
         step_cnt.current_step,
         s.stage AS current_stage,
         s.label AS current_step_label,
         s.action_type AS current_step_action,
         approver.full_name AS current_approver_name,
         approver.avatar_url AS current_approver_avatar,
         step_cnt.total_steps,
         COUNT(*) OVER() AS total_count
       FROM applications a
       JOIN form_templates t ON a.template_id = t.id
       LEFT JOIN users u ON a.applicant_id = u.id
       LEFT JOIN departments d ON d.id = u.department_id
       JOIN approval_steps s
         ON s.application_id = a.id AND s.status = 'PENDING'
       LEFT JOIN users approver ON s.approver_id = approver.id
       LEFT JOIN LATERAL (
         SELECT
           COUNT(*) FILTER (WHERE status != 'CANCELLED' AND step_order <= s.step_order)::int AS current_step,
           COUNT(*) FILTER (WHERE status != 'CANCELLED')::int AS total_steps
         FROM approval_steps
         WHERE application_id = a.id AND stage = s.stage AND step_order / 100 = s.step_order / 100
       ) step_cnt ON TRUE
       WHERE ${stepActionable('s')}
         AND a.archived_at IS NULL
         AND ($1 OR s.approver_id = $2)
         AND ($7::text IS NULL OR COALESCE(s.action_type, 'APPROVE') = $7)
         AND (
           $3::timestamptz IS NULL
           OR (a.created_at, a.id) < ($3::timestamptz, $4::uuid)
         )
       ORDER BY a.created_at DESC, a.id DESC
       LIMIT $5 OFFSET $6`,
      [systemView, userId, cursor?.created_at ?? null, cursor?.id ?? null, limit + 1, cursor ? 0 : offset, actionType],
    );
    const rows    = result.rows;
    const total   = Number(rows[0]?.total_count ?? 0);
    const hasMore = rows.length > limit;
    if (hasMore) rows.pop();

    // Batch-load each app's LOCKED schema version (falls back to the template's
    // active version for legacy apps with no version_id) — see History's list
    // query for why: editing a form later must never corrupt an older row's
    // subject/amount display.
    const versionIds  = [...new Set(rows.map((r: any) => r.template_version_id).filter(Boolean) as string[])];
    const templateIds = [...new Set(rows.map((r: any) => r.template_id as string))];
    const byVersion  = new Map<string, { schema_definition: any; settlement_schema: any }>();
    const byTemplate = new Map<string, { schema_definition: any; settlement_schema: any }>();
    if (versionIds.length > 0) {
      const sr = await query(
        `SELECT id, schema_definition, settlement_schema
         FROM form_template_versions WHERE id = ANY($1::uuid[])`,
        [versionIds],
      );
      for (const s of sr.rows) byVersion.set(s.id as string, { schema_definition: s.schema_definition, settlement_schema: s.settlement_schema });
    }
    if (templateIds.length > 0) {
      const sr = await query(
        `SELECT template_id, schema_definition, settlement_schema
         FROM form_template_versions
         WHERE is_active = TRUE AND template_id = ANY($1::uuid[])`,
        [templateIds],
      );
      for (const s of sr.rows) byTemplate.set(s.template_id as string, { schema_definition: s.schema_definition, settlement_schema: s.settlement_schema });
    }

    // Build items: extract row_preview, strip raw blobs and internal fields
    const items = rows.map((r: any) => {
      const schemas = (r.template_version_id && byVersion.get(r.template_version_id)) || byTemplate.get(r.template_id);
      const row_preview = extractRowPreview(
        schemas?.schema_definition,
        r.form_data,
        schemas?.settlement_schema,
        r.settlement_data,
      );
      const { form_data: _fd, settlement_data: _sd, template_id: _tid, template_version_id: _tvid, total_count: _, ...rest } = r;
      return { ...rest, row_preview };
    });

    res.json({
      items,
      hasMore,
      total,
      offset,
      nextCursor: hasMore ? encodeCursor(items[items.length - 1]) : null,
    });
  } catch (err) {
    console.error('[approvals] pending fetch failed:', err);
    res.status(500).json({ error: '承認待ち一覧の取得に失敗しました' });
  }
});

// GET /approvals/pending/proxy — apps the current user can proxy-approve
// A user can proxy-approve when they have a WAITING step with step_order > the current PENDING step
// in the same application+stage (i.e. they are a downstream approver in the chain).
router.get('/pending/proxy', async (req: Request, res: Response): Promise<void> => {
  const { id: userId } = req.user!;
  const limit  = parsePageLimit(req.query.limit, APPROVAL_PAGE_SIZE, 100);
  const cursor = decodeCursor(req.query.cursor);
  try {
    const result = await query(
      `SELECT
         a.id, a.application_number, a.status, a.created_at,
         a.form_data, a.settlement_data, a.template_id, a.template_version_id,
         t.title_ja AS template_name, t.title AS template_title_en,
         t.pattern_id,
         u.full_name   AS applicant_name,
         u.avatar_url  AS applicant_avatar,
         COALESCE(d.name, '—') AS department_name,
         ps.id          AS current_step_id,
         step_cnt.current_step,
         ps.stage       AS current_stage,
         ps.label       AS current_step_label,
         ps.action_type AS current_step_action,
         approver.full_name  AS current_approver_name,
         approver.avatar_url AS current_approver_avatar,
         step_cnt.total_steps,
         COUNT(*) OVER() AS total_count
       FROM applications a
       JOIN form_templates t ON a.template_id = t.id
       LEFT JOIN users u ON a.applicant_id = u.id
       LEFT JOIN departments d ON d.id = u.department_id
       JOIN approval_steps ps ON ps.application_id = a.id AND ps.status = 'PENDING'
       LEFT JOIN users approver ON ps.approver_id = approver.id
       LEFT JOIN LATERAL (
         SELECT
           COUNT(*) FILTER (WHERE status != 'CANCELLED' AND step_order <= ps.step_order)::int AS current_step,
           COUNT(*) FILTER (WHERE status != 'CANCELLED')::int AS total_steps
         FROM approval_steps
         WHERE application_id = a.id AND stage = ps.stage AND step_order / 100 = ps.step_order / 100
       ) step_cnt ON TRUE
       WHERE ${stepActionable('ps')}
         AND a.archived_at IS NULL
         AND EXISTS (
           SELECT 1 FROM approval_steps ms
           WHERE ms.application_id = a.id
             AND ms.stage       = ps.stage
             AND ms.status      = 'WAITING'
             AND ms.approver_id = $1
             AND ms.step_order  > ps.step_order
         )
         AND (
           $2::timestamptz IS NULL
           OR (a.created_at, a.id) < ($2::timestamptz, $3::uuid)
         )
       ORDER BY a.created_at DESC, a.id DESC
       LIMIT $4`,
      [userId, cursor?.created_at ?? null, cursor?.id ?? null, limit + 1],
    );

    const rows  = result.rows;
    const total = Number(rows[0]?.total_count ?? 0);
    const hasMore = rows.length > limit;
    if (hasMore) rows.pop();

    // Locked-version resolution — see /pending above for why (editing a form
    // later must never corrupt an older row's subject/amount display).
    const versionIds  = [...new Set(rows.map((r: any) => r.template_version_id).filter(Boolean) as string[])];
    const templateIds = [...new Set(rows.map((r: any) => r.template_id as string))];
    const byVersion  = new Map<string, { schema_definition: any; settlement_schema: any }>();
    const byTemplate = new Map<string, { schema_definition: any; settlement_schema: any }>();
    if (versionIds.length > 0) {
      const sr = await query(
        `SELECT id, schema_definition, settlement_schema
         FROM form_template_versions WHERE id = ANY($1::uuid[])`,
        [versionIds],
      );
      for (const s of sr.rows) byVersion.set(s.id as string, { schema_definition: s.schema_definition, settlement_schema: s.settlement_schema });
    }
    if (templateIds.length > 0) {
      const sr = await query(
        `SELECT template_id, schema_definition, settlement_schema
         FROM form_template_versions
         WHERE is_active = TRUE AND template_id = ANY($1::uuid[])`,
        [templateIds],
      );
      for (const s of sr.rows) byTemplate.set(s.template_id as string, { schema_definition: s.schema_definition, settlement_schema: s.settlement_schema });
    }

    const items = rows.map((r: any) => {
      const schemas = (r.template_version_id && byVersion.get(r.template_version_id)) || byTemplate.get(r.template_id);
      const row_preview = extractRowPreview(schemas?.schema_definition, r.form_data, schemas?.settlement_schema, r.settlement_data);
      const { form_data: _fd, settlement_data: _sd, template_id: _tid, template_version_id: _tvid, total_count: _, ...rest } = r;
      return { ...rest, row_preview };
    });

    res.json({ items, hasMore, total, nextCursor: hasMore ? encodeCursor(items[items.length - 1]) : null });
  } catch (err) {
    console.error('[approvals] proxy pending failed:', err);
    res.status(500).json({ error: '代理承認待ち一覧の取得に失敗しました' });
  }
});

// ── Shared approve logic — used by single /:id/approve, bulk /bulk-approve, and /:id/proxy-approve ──
// Takes the WHOLE actor, never loose fields: the authority resolver needs cap_overrides, and
// dropping it is exactly how per-user grants have silently stopped working before.
type Actor = NonNullable<Request['user']>;
async function processSingleApprove(
  appId: string,
  actor: Actor,
  comment: string | undefined,
  proxyUserId?: string, // When set: proxy route — records acted_as='PROXY'
): Promise<Record<string, unknown>> {
  const userId  = actor.id;
  const isAdmin = isAdminUser(actor);
  let recipients: string[] = [];
  const result = await withTransaction(async (client: pg.PoolClient) => {
    const appRow = await client.query(
      `SELECT id, status, application_number, route_id, applicant_id FROM applications WHERE id = $1 FOR UPDATE`,
      [appId],
    );
    if (appRow.rows.length === 0) throw Object.assign(new Error('Application not found'), { status: 404 });
    const appStatus = String(appRow.rows[0].status);

    const currentStepRes = await client.query(
      `SELECT id, step_order, approver_id, stage, action_type, label FROM approval_steps
       WHERE application_id = $1 AND status = 'PENDING'
       ORDER BY step_order ASC LIMIT 1`,
      [appId],
    );
    if (currentStepRes.rows.length === 0) {
      throw Object.assign(new Error('No pending approval step found — data inconsistency'), { status: 409 });
    }
    const currentStep = currentStepRes.rows[0] as {
      id: string; step_order: number; approver_id: string | null; stage: string;
      action_type: string | null; label: string | null;
    };

    // Status gate — must run AFTER the step is known, because the answer depends on
    // the step type. An acknowledgment (精算管理 / 確認必須) is still owed once the
    // app has finalized past the route (精算承認済 / 完了); a real approval is not.
    // See services/stepGate.ts.
    if (!canActOnStatus(appStatus, currentStep.action_type)) {
      throw Object.assign(new Error(`Cannot approve from status: ${appStatus}`), { status: 409 });
    }

    if (proxyUserId && !isAdmin) {
      // Proxy-specific precondition: the actor must hold a WAITING step further down the
      // same stage, i.e. be a downstream approver covering for the assignee.
      const myStepRes = await client.query(
        `SELECT id FROM approval_steps
         WHERE application_id = $1 AND stage = $2 AND status = 'WAITING'
           AND approver_id = $3 AND step_order > $4
         LIMIT 1`,
        [appId, currentStep.stage, proxyUserId, currentStep.step_order],
      );
      if (myStepRes.rows.length === 0) {
        throw Object.assign(
          new Error('この申請を代理承認する権限がありません'),
          { status: 403 },
        );
      }
    }

    // Single authority gate, shared with return/reject. Also writes the audit row for an
    // override, and tells us what to persist as acted_as.
    const actedAs = await resolveActingAuthority(client, actor, appId, currentStep, {
      proxy: Boolean(proxyUserId),
    });

    // Segregation of duties on legacy unassigned steps: whoever approved the previous step
    // may not approve the next one too. Admins excepted (they unblock stuck routes).
    if (!proxyUserId && !isAdmin && !currentStep.approver_id) {
      const prevActorRes = await client.query(
        `SELECT acted_by FROM approval_steps
         WHERE application_id = $1 AND stage = 'RINGI' AND status = 'APPROVED'
         ORDER BY step_order DESC LIMIT 1`,
        [appId],
      );
      if (prevActorRes.rows.length > 0 && prevActorRes.rows[0].acted_by === userId) {
        throw Object.assign(
          new Error('直前のステップを承認した方は、次のステップを承認できません。別の承認者が必要です。'),
          { status: 403 },
        );
      }
    }

    await client.query(
      `UPDATE approval_steps
       SET status = 'APPROVED', comment = $2, acted_at = CURRENT_TIMESTAMP,
           acted_by = $3, acted_as = $4, proxy_approved_by = $5
       WHERE id = $1`,
      [currentStep.id, comment ?? null, userId, actedAs, proxyUserId ?? null],
    );

    const nextStepRes = await client.query(
      `SELECT id, step_order FROM approval_steps
       WHERE application_id = $1 AND stage = $2 AND status = 'WAITING'
       ORDER BY step_order ASC LIMIT 1`,
      [appId, currentStep.stage],
    );

    let updatedApp: Record<string, unknown>;

    // Advance the chain: the next waiting step becomes pending (sequential, and
    // acknowledgment steps take their turn here too so they land in the right inbox).
    let advancedTo: number | null = null;
    if (nextStepRes.rows.length > 0) {
      const nextStep = nextStepRes.rows[0] as { id: string; step_order: number };
      await client.query(`UPDATE approval_steps SET status = 'PENDING' WHERE id = $1`, [nextStep.id]);
      advancedTo = nextStep.step_order;
    }

    // Does a real APPROVAL still owe this stage? Acknowledgment steps (精算管理 /
    // 確認必須, action_type='CONFIRM') deliberately do NOT count: the settlement is
    // approved once the last approver signs, so the app moves to 精算管理一覧 while
    // the acknowledgments stay open. Otherwise 精算管理 could never reach the page
    // where their own work happens.
    const blockingRes = await client.query(
      `SELECT 1 FROM approval_steps
       WHERE application_id = $1 AND stage = $2
         AND status IN ('PENDING', 'WAITING')
         AND COALESCE(action_type, 'APPROVE') <> 'CONFIRM'
       LIMIT 1`,
      [appId, currentStep.stage],
    );
    const stageStillBlocked = blockingRes.rows.length > 0;

    // Only finalize from a not-yet-finalized status — an acknowledgment arriving
    // after accounting already closed the app must never drag it back from
    // COMPLETED to SETTLEMENT_APPROVED.
    const preFinalRes = await client.query(`SELECT status FROM applications WHERE id = $1`, [appId]);
    const notFinalizedYet = ROUTE_ACTIVE_STATUSES
      .includes(String(preFinalRes.rows[0]?.status ?? ''));

    if (stageStillBlocked || !notFinalizedYet) {
      const appRes = await client.query(
        `SELECT id, status, application_number FROM applications WHERE id = $1`, [appId],
      );
      updatedApp = advancedTo !== null
        ? { ...appRes.rows[0], advanced_to_step: advancedTo }
        : appRes.rows[0];
    } else {
      const year = new Date().getFullYear();
      const tmplRes = await client.query(
        `SELECT ft.app_number_prefix, ft.app_number_digits, ft.pattern_id
         FROM applications a
         JOIN form_templates ft ON ft.id = a.template_id
         WHERE a.id = $1`,
        [appId],
      );
      const prefix: string    = tmplRes.rows[0]?.app_number_prefix ?? 'RNG';
      const digits: number    = tmplRes.rows[0]?.app_number_digits  ?? 6;
      const patternId: number = tmplRes.rows[0]?.pattern_id         ?? 1;
      const seqRes = await client.query(
        `INSERT INTO application_number_sequences (template_id, year, prefix, last_seq)
         SELECT a.template_id, $2, $3, 1
         FROM applications a WHERE a.id = $1
         ON CONFLICT (template_id, year, prefix) DO UPDATE
           SET last_seq = application_number_sequences.last_seq + 1
         RETURNING last_seq`,
        [appId, year, prefix],
      );
      const appNumber = `${prefix}-${year}-${String(seqRes.rows[0].last_seq).padStart(digits, '0')}`;
      // Pattern 1 = ringi-only: RINGI approval done → COMPLETED immediately (no settlement phase)
      // Pattern 3 = ringi+settlement: RINGI approval done → APPROVED (applicant starts settlement next)
      const newStatus = currentStep.stage === 'SETTLEMENT'
        ? 'SETTLEMENT_APPROVED'
        : (patternId === 1 ? 'COMPLETED' : 'APPROVED');
      const completedNow = newStatus === 'COMPLETED';
      const appRes = await client.query(
        `UPDATE applications
         SET status = $2,
             application_number = COALESCE(application_number, $3)
             ${completedNow ? ', completed_at = CURRENT_TIMESTAMP' : ''}
         WHERE id = $1
         RETURNING id, status, application_number`,
        [appId, newStatus, appNumber],
      );
      updatedApp = advancedTo !== null
        ? { ...appRes.rows[0], advanced_to_step: advancedTo }
        : appRes.rows[0];
    }

    await client.query(
      `INSERT INTO audit_logs (actor_id, action, entity_type, entity_id, metadata)
       VALUES ($3, 'APPROVAL_APPROVE', 'application', $1, $2::jsonb)`,
      [appId, JSON.stringify({
        step:        currentStep.step_order,
        label:       currentStep.label,
        acted_as:    actedAs,
        assigned_to: currentStep.approver_id,
        comment:     comment ?? null,
      }), userId],
    );

    const isSettlementStage = currentStep.stage === 'SETTLEMENT';
    const computedRecipients = await computeApplicationRecipients(client, appId, {
      includeAccounting: isSettlementStage,
    });
    const isFinalForOutbox =
      ((updatedApp as { status?: string }).status === 'APPROVED') ||
      ((updatedApp as { status?: string }).status === 'COMPLETED') ||
      ((updatedApp as { status?: string }).status === 'SETTLEMENT_APPROVED');
    await insertOutboxEvent(client, {
      event_type:         'APPROVAL_ACTION',
      entity_type:        'application',
      entity_id:          appId,
      recipient_user_ids: computedRecipients,
      payload:            { type: 'approve', applicationId: appId, final: isFinalForOutbox },
    });

    recipients = computedRecipients;
    return updatedApp;
  });

  invalidateDashboardCache(recipients);

  // Fire-and-forget notifications — never blocks response
  const resultStatus = (result as { status?: string }).status;
  const isFinalApprove = resultStatus === 'APPROVED' || resultStatus === 'COMPLETED';
  const isSettleFinal  = resultStatus === 'SETTLEMENT_APPROVED';
  if (isFinalApprove || isSettleFinal) {
    // Final approval — notify applicant
    notifyApplicationEvent(
      isSettleFinal ? 'SETTLEMENT_APPROVED' : 'APP_APPROVED',
      appId,
      { actor_id: userId },
    );
  } else {
    // Intermediate step — notify next assigned approver
    notifyApplicationEvent('STEP_ACTION_REQUIRED', appId, { actor_id: userId });
  }

  return result as Record<string, unknown>;
}

// POST /approvals/bulk-approve — approve multiple applications at once
// Each runs in its own transaction → partial success allowed.
// Body: { applicationIds: string[], comment?: string }
router.post('/bulk-approve', async (req: Request, res: Response): Promise<void> => {
  const { applicationIds, comment } = (req.body ?? {}) as {
    applicationIds?: unknown;
    comment?: string;
  };
  const { id: userId } = req.user!;
  const isAdmin = isAdminUser(req.user);

  if (!Array.isArray(applicationIds) || applicationIds.length === 0) {
    res.status(400).json({ error: 'applicationIds (array) required' });
    return;
  }
  if (applicationIds.length > 50) {
    res.status(400).json({ error: 'Max 50 applications per bulk request' });
    return;
  }

  try {
    const results = await Promise.allSettled(
      (applicationIds as string[]).map((id) =>
        processSingleApprove(String(id), req.user!, comment),
      ),
    );

    const succeeded: string[] = [];
    const failed: { applicationId: string; reason: string }[] = [];
    results.forEach((r, i) => {
      if (r.status === 'fulfilled') {
        succeeded.push((applicationIds as string[])[i]);
      } else {
        failed.push({
          applicationId: (applicationIds as string[])[i],
          reason: (r.reason as { message?: string })?.message ?? 'Unknown error',
        });
      }
    });

    void invalidateHistoryCache(userId);
    res.json({ succeeded: succeeded.length, failed });
  } catch (err) {
    console.error('[approvals] bulk-approve failed:', err);
    res.status(500).json({ error: '一括承認に失敗しました' });
  }
});

// POST /approvals/bulk-proxy-approve — proxy-approve multiple applications at once
// Body: { applicationIds: string[], comment?: string }
router.post('/bulk-proxy-approve', async (req: Request, res: Response): Promise<void> => {
  const { applicationIds, comment } = (req.body ?? {}) as { applicationIds?: unknown; comment?: string };
  const { id: userId } = req.user!;
  const isAdmin = isAdminUser(req.user);

  if (!Array.isArray(applicationIds) || applicationIds.length === 0) {
    res.status(400).json({ error: 'applicationIds (array) required' });
    return;
  }
  if (applicationIds.length > 50) {
    res.status(400).json({ error: 'Max 50 applications per bulk request' });
    return;
  }

  try {
    const results = await Promise.allSettled(
      (applicationIds as string[]).map((id) =>
        processSingleApprove(String(id), req.user!, comment, userId),
      ),
    );

    const succeeded: string[] = [];
    const failed: { applicationId: string; reason: string }[] = [];
    results.forEach((r, i) => {
      if (r.status === 'fulfilled') succeeded.push((applicationIds as string[])[i]);
      else failed.push({ applicationId: (applicationIds as string[])[i], reason: (r.reason as { message?: string })?.message ?? 'Unknown error' });
    });

    void invalidateHistoryCache(userId);
    res.json({ succeeded: succeeded.length, failed });
  } catch (err) {
    console.error('[approvals] bulk-proxy-approve failed:', err);
    res.status(500).json({ error: '一括代理承認に失敗しました' });
  }
});

// POST /approvals/:id/approve
router.post('/:id/approve', async (req: Request, res: Response): Promise<void> => {
  const { id } = req.params;
  const { comment } = (req.body ?? {}) as { comment?: string };
  const { id: userId } = req.user!;
  try {
    const result = await processSingleApprove(String(id), req.user!, comment);
    void invalidateHistoryCache(userId);
    const status = (result as { status?: string }).status;
    const isFinal = status === 'APPROVED' || status === 'COMPLETED' || status === 'SETTLEMENT_APPROVED';
    const isSettlementApproved = status === 'SETTLEMENT_APPROVED';
    const isCompleted = status === 'COMPLETED';
    res.json({
      message: isSettlementApproved
        ? '精算承認完了 — 経理担当者が振込確認後に締めます'
        : isCompleted
          ? '精算完了 — 申請が完了しました'
          : isFinal
            ? '最終承認しました — 申請番号を発行しました'
            : '承認しました — 次の承認者に送付しました',
      application: result,
      final: isFinal,
      completed: isCompleted,
    });
  } catch (err: unknown) {
    const e = err as { status?: number; message?: string };
    if (e.status) { res.status(e.status).json({ error: e.message }); return; }
    console.error('[approvals] approve failed:', err);
    res.status(500).json({ error: '承認処理に失敗しました' });
  }
});

// POST /approvals/:id/proxy-approve
// Actor must be an assigned downstream approver (WAITING step at higher step_order).
// Approves the current PENDING step on behalf of its assigned approver, then
// advances the workflow — actor's own WAITING step becomes PENDING as usual.
router.post('/:id/proxy-approve', async (req: Request, res: Response): Promise<void> => {
  const { id } = req.params;
  const { comment } = (req.body ?? {}) as { comment?: string };
  const { id: userId } = req.user!;
  try {
    const result = await processSingleApprove(String(id), req.user!, comment, userId);
    const status = (result as { status?: string }).status;
    const isFinal = status === 'APPROVED' || status === 'COMPLETED' || status === 'SETTLEMENT_APPROVED';
    res.json({
      message: isFinal ? '代理承認（最終）しました' : '代理承認しました — 次のステップに送付しました',
      application: result,
      final: isFinal,
    });
  } catch (err: unknown) {
    const e = err as { status?: number; message?: string };
    if (e.status) { res.status(e.status).json({ error: e.message }); return; }
    console.error('[approvals] proxy-approve failed:', err);
    res.status(500).json({ error: '代理承認処理に失敗しました' });
  }
});

// POST /approvals/:id/return
router.post('/:id/return', async (req: Request, res: Response): Promise<void> => {
  const { id } = req.params;
  const { comment } = (req.body ?? {}) as { comment?: string };
  const { id: userId, role } = req.user!;
  let returnRecipients: string[] = [];
  try {
    await withTransaction(async (client: pg.PoolClient) => {
      // ── Authorization: only assigned approver / role-gated MANAGER+ on
      //    unassigned step / ADMIN. Locks app row + verifies status.
      const currentStep = await assertCanActOnStep(
        client,
        req.user!,
        String(id),
        ['PENDING_APPROVAL', 'PENDING_SETTLEMENT'],
      );

      // CONFIRM steps are acknowledgment-only — return/reject not permitted.
      if (currentStep.action_type === 'CONFIRM') {
        throw httpErr(403, 'このステップは確認のみです。差し戻しはできません。');
      }

      const pendingStage = currentStep.stage;

      await client.query(
        `UPDATE applications SET status = 'RETURNED' WHERE id = $1`,
        [id],
      );

      // Mark the pending step as RETURNED (with comment)
      await client.query(
        `UPDATE approval_steps
         SET status = 'RETURNED', comment = $2, acted_at = CURRENT_TIMESTAMP,
             acted_by = $3, acted_as = $4
         WHERE id = $1`,
        [currentStep.id, comment ?? null, userId, currentStep.acted_as],
      );

      // Cancel any downstream WAITING steps in the same stage — they are dead branches now.
      // This prevents stale WAITING rows from polluting the next round's step chain.
      await client.query(
        `UPDATE approval_steps SET status = 'CANCELLED'
         WHERE application_id = $1 AND stage = $2 AND status = 'WAITING'`,
        [id, pendingStage],
      );
      await client.query(
        `INSERT INTO audit_logs (actor_id, action, entity_type, entity_id, metadata)
         VALUES ($3, 'APPROVAL_RETURN', 'application', $1, $2::jsonb)`,
        [id, JSON.stringify({
          step:        currentStep.step_order,
          acted_as:    currentStep.acted_as,
          assigned_to: currentStep.approver_id,
          comment:     comment ?? null,
        }), userId],
      );

      const recipients = await computeApplicationRecipients(client, String(id), {
        includeAccounting: pendingStage === 'SETTLEMENT',
      });
      await insertOutboxEvent(client, {
        event_type:         'APPROVAL_ACTION',
        entity_type:        'application',
        entity_id:          String(id),
        recipient_user_ids: recipients,
        payload:            { type: 'return', applicationId: id },
      });
      returnRecipients = recipients;
    });
    invalidateDashboardCache(returnRecipients);
    void invalidateHistoryCache(userId);
    notifyApplicationEvent('APP_RETURNED', String(id), { actor_id: userId, comment: comment ?? '' });
    res.json({ message: '差し戻しました' });
  } catch (err: unknown) {
    const e = err as { status?: number; message?: string };
    if (e.status) { res.status(e.status).json({ error: e.message }); return; }
    console.error('[approvals] return failed:', err);
    res.status(500).json({ error: '差し戻し処理に失敗しました' });
  }
});

// POST /approvals/:id/reject
router.post('/:id/reject', async (req: Request, res: Response): Promise<void> => {
  const { id } = req.params;
  const { comment } = (req.body ?? {}) as { comment?: string };
  const { id: userId, role } = req.user!;
  let rejectRecipients: string[] = [];
  try {
    await withTransaction(async (client: pg.PoolClient) => {
      // ── Authorization: only assigned approver / role-gated / ADMIN
      const currentStep = await assertCanActOnStep(
        client,
        req.user!,
        String(id),
        ['PENDING_APPROVAL', 'PENDING_SETTLEMENT'],
      );

      // CONFIRM steps are acknowledgment-only — reject not permitted.
      if (currentStep.action_type === 'CONFIRM') {
        throw httpErr(403, 'このステップは確認のみです。却下はできません。');
      }

      await client.query(
        `UPDATE applications SET status = 'REJECTED' WHERE id = $1`,
        [id],
      );
      await client.query(
        `UPDATE approval_steps
         SET status = 'REJECTED', comment = $2, acted_at = CURRENT_TIMESTAMP,
             acted_by = $3, acted_as = $4
         WHERE id = $1`,
        [currentStep.id, comment ?? null, userId, currentStep.acted_as],
      );
      await client.query(
        `INSERT INTO audit_logs (actor_id, action, entity_type, entity_id, metadata)
         VALUES ($3, 'APPROVAL_REJECT', 'application', $1, $2::jsonb)`,
        [id, JSON.stringify({
          step:        currentStep.step_order,
          acted_as:    currentStep.acted_as,
          assigned_to: currentStep.approver_id,
          comment:     comment ?? null,
        }), userId],
      );

      const recipients = await computeApplicationRecipients(client, String(id), {
        includeAccounting: currentStep.stage === 'SETTLEMENT',
      });
      await insertOutboxEvent(client, {
        event_type:         'APPROVAL_ACTION',
        entity_type:        'application',
        entity_id:          String(id),
        recipient_user_ids: recipients,
        payload:            { type: 'reject', applicationId: id },
      });
      rejectRecipients = recipients;
    });
    invalidateDashboardCache(rejectRecipients);
    void invalidateHistoryCache(userId);
    notifyApplicationEvent('APP_REJECTED', String(id), { actor_id: userId, comment: comment ?? '' });
    res.json({ message: '却下しました' });
  } catch (err: unknown) {
    const e = err as { status?: number; message?: string };
    if (e.status) { res.status(e.status).json({ error: e.message }); return; }
    console.error('[approvals] reject failed:', err);
    res.status(500).json({ error: '却下処理に失敗しました' });
  }
});

// GET /approvals/history — steps acted on (approved/rejected/returned)
// ?all=true  (admin only) → company-wide; otherwise scoped to req.user
// ?approver  (admin + all=true) → filter by approver name (ILIKE)
router.get('/history', async (req: Request, res: Response): Promise<void> => {
  const userId    = req.user!.id;
  // Company-wide view is a CAPABILITY (全社閲覧 / 全社承認), not just is_admin.
  const systemView = req.query.all === 'true' && await canSeeAllApplications(req.user);
  const { template_id, date_from, date_to, applicant, approver, keyword, completion, action_type } = req.query as Record<string, string>;
  const cursor = decodeCursor(req.query.cursor);

  // Personal view: scope to acting user. System view: all actors.
  const conditions: string[] = [
    "s.status IN ('APPROVED', 'REJECTED', 'RETURNED')",
  ];
  const params: unknown[] = [];
  let idx = 1;

  if (!systemView) {
    conditions.push(`s.acted_by = $${idx++}`);
    params.push(userId);
  }

  if (template_id && template_id !== 'ALL') {
    conditions.push(`a.template_id = $${idx++}`);
    params.push(template_id);
  }
  if (date_from) {
    conditions.push(`a.created_at >= $${idx++}`);
    params.push(date_from);
  }
  if (date_to) {
    conditions.push(`a.created_at < ($${idx++}::date + INTERVAL '1 day')`);
    params.push(date_to);
  }
  if (applicant) {
    conditions.push(`u_app.full_name ILIKE $${idx++}`);
    params.push(`%${applicant}%`);
  }
  if (systemView && approver) {
    conditions.push(`u_act.full_name ILIKE $${idx++}`);
    params.push(`%${approver}%`);
  }
  if (keyword) {
    params.push(`%${keyword}%`);
    const kIdx = idx++;
    conditions.push(`(a.application_number ILIKE $${kIdx} OR t.title_ja ILIKE $${kIdx} OR t.title ILIKE $${kIdx})`);
  }
  if (completion === 'INCOMPLETE') {
    conditions.push(`a.status NOT IN ('COMPLETED', 'REJECTED')`);
  } else if (completion === 'COMPLETE') {
    conditions.push(`a.status IN ('COMPLETED', 'REJECTED')`);
  }
  if (action_type === 'CONFIRM' || action_type === 'APPROVE') {
    conditions.push(`s.action_type = $${idx++}`);
    params.push(action_type);
  }
  if (cursor) {
    conditions.push(`(s.acted_at, s.id) < ($${idx++}::timestamptz, $${idx++}::uuid)`);
    params.push(cursor.created_at, cursor.id);
  }

  const limit  = parsePageLimit(req.query.limit, APPROVAL_PAGE_SIZE, 100);
  const offset = Math.max(Number(req.query.offset ?? 0), 0);
  params.push(limit + 1);
  const limitIdx = idx++;
  params.push(cursor ? 0 : offset);
  const offsetIdx = idx++;

  // Cache key: scoped to user (or system) + full filter params + cursor.
  // History steps are immutable once written — 60s fresh / 300s hard is safe.
  // Invalidated via invalidateHistoryCache() on any approval action.
  const histCacheKey = systemView
    ? `approval:history:system:${req.query.cursor ?? ''}:${conditions.join('|')}:${params.slice(0, -2).join(',')}`
    : `approval:history:${userId}:${req.query.cursor ?? ''}:${conditions.join('|')}:${params.slice(0, -2).join(',')}`;

  try {
    const sql = `
      SELECT
        s.id AS step_id,
        s.application_id,
        a.application_number,
        t.title_ja AS template_name, t.title AS template_title_en,
        t.id AS template_id,
        s.stage,
        s.label AS step_label,
        s.action_type,
        s.status AS action,
        s.comment,
        s.acted_at,
        u_app.full_name AS applicant_name,
        u_app.avatar_url AS applicant_avatar,
        -- approver_name kept for compatibility, but it is the ACTOR. acted_as + assigned_name
        -- say whether that actor was the person the route asked for.
        u_act.full_name AS approver_name,
        u_act.full_name AS actor_name,
        s.acted_as,
        s.approver_id  AS assigned_approver_id,
        u_asg.full_name AS assigned_name,
        a.status AS app_status
      FROM approval_steps s
      JOIN applications a ON s.application_id = a.id
      JOIN form_templates t ON a.template_id = t.id
      LEFT JOIN users u_app ON a.applicant_id = u_app.id
      LEFT JOIN users u_act ON s.acted_by = u_act.id
      LEFT JOIN users u_asg ON s.approver_id = u_asg.id
      WHERE ${conditions.join(' AND ')}
      ORDER BY s.acted_at DESC NULLS LAST, s.id DESC
      LIMIT $${limitIdx} OFFSET $${offsetIdx}`;

    const payload = await swrJson(histCacheKey, 60, SWR_HARD_TTL_SEC, async () => {
      const result = await query(sql, params);
      const rows    = result.rows;
      const hasMore = rows.length > limit;
      if (hasMore) rows.pop();
      return {
        items: rows,
        hasMore,
        offset,
        nextCursor: hasMore
          ? encodeCursor({ created_at: rows[rows.length - 1].acted_at, id: rows[rows.length - 1].step_id })
          : null,
      };
    });

    res.json(payload);
  } catch (err) {
    console.error('[approvals] history failed:', err);
    res.status(500).json({ error: '承認履歴の取得に失敗しました' });
  }
});

// Invalidate all approval history cache entries for a user (called after any action).
export async function invalidateHistoryCache(userId: string): Promise<void> {
  await invalidateCachePattern(`approval:history:${userId}:*`);
}

export default router;
