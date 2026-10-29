import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { query, withTransaction } from '../config/db';
import { requireAuth } from '../middlewares/authMiddleware';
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
import { resolveActingAuthority, isMasterAdmin } from '../middlewares/authz';
import {
  selectableReturnTargets, planRewoundRound, nextRoundOffset, ordinalOf,
  type StepRow,
} from '../services/returnTarget';
import { nextApplicationNumber } from '../services/applicationNumber';

/* 承認時に支払情報を入力するステップ用 (migration 123).
   There was no body schema here at all — `const { comment } = req.body`. A payment
   date and an adjusted amount are not free text, so they get validated. */
/* 差し戻し先. 'APPLICANT' is the historical behaviour; a number is an absolute
   step_order in the same stage and round. There is deliberately NO default — the
   approver must choose, so a rewind is never the result of muscle memory. */
const ReturnSchema = z.object({
  comment:   z.string().max(2000).optional(),
  return_to: z.union([z.literal('APPLICANT'), z.number().int().nonnegative()]).optional(),
});

const ApproveSchema = z.object({
  comment:           z.string().max(2000).optional(),
  /* YYYY-MM-DD only. The same shape accountingRoutes uses, and the same shape the
     column is read back as — anything else and the batch grouping stops matching. */
  transfer_date:     z.string().regex(/^\d{4}-\d{2}-\d{2}$/, '振込予定日の形式が不正です').optional(),
  adjusted_amount:   z.number().nonnegative().finite().optional(),
  adjustment_reason: z.string().trim().min(1).max(2000).optional(),
});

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
        ? `SELECT COUNT(*)::int AS total
           FROM approval_steps s
           JOIN applications a ON a.id = s.application_id
           WHERE s.status = 'PENDING'
             AND ${stepActionable('s')}
             AND a.archived_at IS NULL`
        : `SELECT COUNT(*)::int AS total
           FROM approval_steps s
           JOIN applications a ON a.id = s.application_id
           WHERE s.status = 'PENDING'
             AND ${stepActionable('s')}
             AND a.archived_at IS NULL
             AND s.approver_id = $1`,
      systemView ? [] : [userId],
    );
    res.json({ total: r.rows[0]?.total ?? 0 });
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
  /* 並べ替え — 申請日. 古い順 (oldest first) is the spec default, so a caller that omits
     ?sort gets it too. A boolean, never input interpolated into SQL. */
  const asc = req.query.sort !== 'desc';
  // 承認 / 確認 tab split must happen HERE, not on the client: filtering a fetched
  // page hides matches that live on later pages and reports the wrong total.
  // The same reasoning governs every 絞り込み below — all of them are SQL predicates.
  const actionType = req.query.action_type === 'CONFIRM' || req.query.action_type === 'APPROVE'
    ? req.query.action_type : null;

  const { template_id, date_from, date_to, applicant, keyword } =
    req.query as Record<string, string | undefined>;
  /* 稟議 / 精算. `stage` only ever holds RINGI | SETTLEMENT (migration 091 keeps the
     acknowledgement phases in slot_type instead), so the whitelist is those two. */
  const stage = req.query.stage === 'RINGI' || req.query.stage === 'SETTLEMENT'
    ? req.query.stage : null;
  /* template_id goes to a uuid column. Postgres raises 22P02 on a malformed value, which
     would surface as a 500 for what is really a bad request, so it is shape-checked here
     and otherwise ignored. */
  const templateId = typeof template_id === 'string'
    && /^[0-9a-f-]{36}$/i.test(template_id) ? template_id : null;
  /* Condition array, same shape GET /approvals/history uses. Positional placeholders
     were fine while the filter set was fixed at five; with nine optional ones, a fixed
     $1..$n list means every addition renumbers the rest — and a renumbering mistake is
     silent, because the types still line up. */
  const conditions: string[] = [stepActionable('s'), 'a.archived_at IS NULL'];
  const params: unknown[] = [];
  let idx = 1;

  /* Not systemView = only your own steps. systemView adds no predicate at all, which is
     the point: it is capability-gated above, not filtered here. */
  if (!systemView) {
    conditions.push(`s.approver_id = $${idx++}`);
    params.push(userId);
  }
  if (actionType) {
    // COALESCE: legacy steps predate action_type and are approvals.
    conditions.push(`COALESCE(s.action_type, 'APPROVE') = $${idx++}`);
    params.push(actionType);
  }
  if (templateId) {
    conditions.push(`a.template_id = $${idx++}`);
    params.push(templateId);
  }
  if (date_from) {
    conditions.push(`a.created_at >= $${idx++}`);
    params.push(date_from);
  }
  if (date_to) {
    // Inclusive end-of-day: 「～10/13」 must include everything submitted ON the 13th.
    conditions.push(`a.created_at < ($${idx++}::date + INTERVAL '1 day')`);
    params.push(date_to);
  }
  if (applicant) {
    conditions.push(`u.full_name ILIKE $${idx++}`);
    params.push(`%${applicant}%`);
  }
  if (keyword) {
    // One param, three columns — 申請番号 or either title.
    params.push(`%${keyword}%`);
    const k = idx++;
    conditions.push(`(a.application_number ILIKE $${k} OR t.title_ja ILIKE $${k} OR t.title ILIKE $${k})`);
  }
  if (stage) {
    conditions.push(`s.stage = $${idx++}`);
    params.push(stage);
  }
  if (cursor) {
    // The keyset comparison follows the sort direction, or page 2 repeats / skips rows.
    conditions.push(`(a.created_at, a.id) ${asc ? '>' : '<'} ($${idx++}::timestamptz, $${idx++}::uuid)`);
    params.push(cursor.created_at, cursor.id);
  }
  const limitIdx  = idx++; params.push(limit + 1);
  const offsetIdx = idx++; params.push(cursor ? 0 : offset);

  try {
    const result = await query(
      `SELECT
         a.id, a.application_number, a.status, a.created_at,
         a.created_at::text AS cursor_ts,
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
       WHERE ${conditions.join('\n         AND ')}
       ORDER BY a.created_at ${asc ? 'ASC' : 'DESC'}, a.id ${asc ? 'ASC' : 'DESC'}
       LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
      params,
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
      const { form_data: _fd, settlement_data: _sd, template_id: _tid, template_version_id: _tvid, total_count: _, cursor_ts: _ct, ...rest } = r;
      return { ...rest, row_preview };
    });

    /* The bookmark carries the EXACT timestamp (cursor_ts, text with microseconds).
       created_at arrives as a JS Date, which keeps only milliseconds — a truncated
       bookmark sits just BEFORE the last row, so 古い順 re-served it on the next page
       (40 rows for 33 applications locally), and 新しい順 could skip rows sharing that
       millisecond. */
    const last = rows[rows.length - 1] as { cursor_ts?: string; id?: string } | undefined;
    res.json({
      items,
      hasMore,
      total,
      offset,
      nextCursor: hasMore && last ? encodeCursor({ created_at: last.cursor_ts, id: last.id }) : null,
    });
  } catch (err) {
    console.error('[approvals] pending fetch failed:', err);
    res.status(500).json({ error: '承認待ち一覧の取得に失敗しました' });
  }
});

// ── Shared approve logic — used by POST /:id/approve ──
// Takes the WHOLE actor, never loose fields: the authority resolver needs cap_overrides, and
// dropping it is exactly how per-user grants have silently stopped working before.
type Actor = NonNullable<Request['user']>;
interface PaymentEntry {
  transfer_date?:     string;
  adjusted_amount?:   number;
  adjustment_reason?: string;
}

async function processSingleApprove(
  appId: string,
  actor: Actor,
  comment: string | undefined,
  payment: PaymentEntry = {},
): Promise<Record<string, unknown>> {
  const userId  = actor.id;
  const isAdmin = isMasterAdmin(actor);
  let recipients: string[] = [];
  const result = await withTransaction(async (client: pg.PoolClient) => {
    const appRow = await client.query(
      `SELECT id, status, application_number, route_id, applicant_id FROM applications WHERE id = $1 FOR UPDATE`,
      [appId],
    );
    if (appRow.rows.length === 0) throw Object.assign(new Error('Application not found'), { status: 404 });
    const appStatus = String(appRow.rows[0].status);

    const currentStepRes = await client.query(
      `SELECT id, step_order, approver_id, stage, action_type, label, payment_entry FROM approval_steps
       WHERE application_id = $1 AND status = 'PENDING'
       ORDER BY step_order ASC LIMIT 1`,
      [appId],
    );
    if (currentStepRes.rows.length === 0) {
      throw Object.assign(new Error('No pending approval step found — data inconsistency'), { status: 409 });
    }
    const currentStep = currentStepRes.rows[0] as {
      id: string; step_order: number; approver_id: string | null; stage: string;
      action_type: string | null; label: string | null; payment_entry: boolean;
    };

    // Status gate — must run AFTER the step is known, because the answer depends on
    // the step type. An acknowledgment (精算管理 / 確認必須) is still owed once the
    // app has finalized past the route (精算承認済 / 完了); a real approval is not.
    // See services/stepGate.ts.
    if (!canActOnStatus(appStatus, currentStep.action_type)) {
      throw Object.assign(new Error(`Cannot approve from status: ${appStatus}`), { status: 409 });
    }

    // Single authority gate, shared with return/reject. Also writes the audit row for an
    // override, and tells us what to persist as acted_as.
    const actedAs = await resolveActingAuthority(client, actor, appId, currentStep);

    // Segregation of duties on legacy unassigned steps: whoever approved the previous step
    // may not approve the next one too. Master admin excepted (unblocks stuck routes).
    if (!isAdmin && !currentStep.approver_id) {
      /* Scoped to THIS stage and THIS round. It was stage = 'RINGI' hardcoded with no
         round filter, which is wrong two ways and was already wrong before rewinds
         existed: on a SETTLEMENT step it inspected the wrong phase entirely, and after
         any resubmit it could match the PREVIOUS round's last approver and refuse a
         legitimate step. A rewind only makes that collision more frequent. */
      const prevActorRes = await client.query(
        `SELECT acted_by FROM approval_steps
         WHERE application_id = $1 AND stage = $2 AND status = 'APPROVED'
           AND step_order / 100 = $3
         ORDER BY step_order DESC LIMIT 1`,
        [appId, currentStep.stage, Math.floor(currentStep.step_order / 100)],
      );
      if (prevActorRes.rows.length > 0 && prevActorRes.rows[0].acted_by === userId) {
        throw Object.assign(
          new Error('直前のステップを承認した方は、次のステップを承認できません。別の承認者が必要です。'),
          { status: 403 },
        );
      }
    }

    /* 振込予定日・金額調整 — only the step an admin designated collects them.
     *
     * Placed AFTER resolveActingAuthority deliberately: an actor with no authority over
     * this step must be refused before anything of theirs is written, and before the
     * error message tells them what the step wants.
     *
     * Everything here runs inside the transaction processSingleApprove already opened,
     * so the payment data and the approval commit together. There is no state where the
     * route advanced without the date it was supposed to carry.
     */
    const wantsPayment = payment.transfer_date !== undefined
                      || payment.adjusted_amount !== undefined;

    /* BOTH FIELDS ARE OPTIONAL. The designated step OFFERS 振込予定日 and 金額調整;
       it does not demand them. An approver who does not yet know the payment date
       approves without one, and 経理 fills it in on the 精算管理 page exactly as before —
       which is the behaviour every settlement had before this feature existed, so
       nothing regresses when the field is left blank. */
    /* Refuse payment data on a step that was never given that job. Cheap, and it stops
       any approver writing a payment instruction through a step the admin did not
       designate — the client only sends these when the step asks for them, so a request
       that carries them anyway is either stale or hand-made. */
    if (!currentStep.payment_entry && wantsPayment) {
      throw Object.assign(
        new Error('この承認ステップでは振込予定日・金額調整を入力できません'),
        { status: 400 },
      );
    }
    /* Same rule the accounting endpoint enforces: an adjusted payment amount with no
       recorded reason is the thing an audit asks about later. */
    if (payment.adjusted_amount !== undefined && !payment.adjustment_reason) {
      throw Object.assign(new Error('調整理由を入力してください'), { status: 422 });
    }

    if (currentStep.payment_entry && wantsPayment) {
      const adjusting = payment.adjusted_amount !== undefined;
      /* Only the fields actually supplied are written. Blanking the whole row when an
         approver skips a field would ERASE a 振込予定日 経理 had already set — the exact
         kind of silent data loss that is hard to notice and impossible to recover.
         Nothing supplied at all means no UPDATE runs (the `wantsPayment` guard above).

         processed_by / processed_at are deliberately NOT touched. They mean "経理 handled
         this"; an approver is not 経理, and overwriting them would make the accounting
         page claim work that never happened. version is bumped on an amount change so
         the accounting page's optimistic lock still notices the row moved under it. */
      const sets: string[] = ['updated_at = CURRENT_TIMESTAMP'];
      const vals: unknown[] = [appId];
      if (payment.transfer_date !== undefined) {
        vals.push(payment.transfer_date);
        sets.push(`transfer_date = $${vals.length}::date`);
      }
      if (adjusting) {
        vals.push(payment.adjusted_amount);   sets.push(`adjusted_amount = $${vals.length}`);
        vals.push(payment.adjustment_reason); sets.push(`adjustment_reason = $${vals.length}`);
        vals.push(userId);                    sets.push(`adjusted_by = $${vals.length}`);
        sets.push('adjusted_at = CURRENT_TIMESTAMP', 'version = version + 1');
      }
      const upd = await client.query(
        `UPDATE settlements SET ${sets.join(', ')} WHERE application_id = $1`,
        vals,
      );
      if (upd.rowCount !== 1) {
        throw Object.assign(new Error('精算記録が見つかりません'), { status: 409 });
      }

      if (adjusting) {
        /* The SAME action name 経理's own adjuster writes, so one query still finds every
           amount change whoever made it. Splitting it would hide half the history. */
        await client.query(
          `INSERT INTO audit_logs (actor_id, action, entity_type, entity_id, metadata)
           VALUES ($3, 'SETTLEMENT_AMOUNT_ADJUSTED', 'application', $1, $2::jsonb)`,
          [appId, JSON.stringify({
            adjusted_amount:   payment.adjusted_amount,
            adjustment_reason: payment.adjustment_reason,
            via:               'approval',
            step:              currentStep.step_order,
            label:             currentStep.label,
          }), userId],
        );
      }
    }

    await client.query(
      `UPDATE approval_steps
       SET status = 'APPROVED', comment = $2, acted_at = CURRENT_TIMESTAMP,
           acted_by = $3, acted_as = $4
       WHERE id = $1`,
      /* proxy_approved_by is deliberately NOT written any more — 代理承認 is retired.
         The COLUMN stays: migration 092 backfilled acted_as from it, and rows approved
         by proxy before the feature was withdrawn still carry both. Dropping it would
         rewrite approved history. */
      [currentStep.id, comment ?? null, userId, actedAs],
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
      const tmplRes = await client.query(
        `SELECT ft.pattern_id
         FROM applications a
         JOIN form_templates ft ON ft.id = a.template_id
         WHERE a.id = $1`,
        [appId],
      );
      const patternId: number = tmplRes.rows[0]?.pattern_id ?? 1;
      // Shared allocator — this used to be a third hand-rolled copy with a `?? 'RNG'`
      // fallback, which is what let two templates mint the same number.
      const appNumber = await nextApplicationNumber(client, appId);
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
        ...(payment.transfer_date !== undefined
          ? { transfer_date: payment.transfer_date }
          : {}),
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

// POST /approvals/:id/approve
router.post('/:id/approve', async (req: Request, res: Response): Promise<void> => {
  const { id } = req.params;
  const parsed = ApproveSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? '入力内容が不正です' });
    return;
  }
  const { comment, ...payment } = parsed.data;
  const { id: userId } = req.user!;
  try {
    const result = await processSingleApprove(String(id), req.user!, comment, payment);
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

// POST /approvals/:id/return
router.post('/:id/return', async (req: Request, res: Response): Promise<void> => {
  const { id } = req.params;
  const parsedReturn = ReturnSchema.safeParse(req.body ?? {});
  if (!parsedReturn.success) {
    res.status(400).json({ error: '入力内容が不正です' });
    return;
  }
  const { comment, return_to } = parsedReturn.data;
  const { id: userId } = req.user!;
  let returnRecipients: string[] = [];
  let rewound = false;   // true = sent back to a step, not to the applicant
  let returnedToLabel = '申請者';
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

      /* 差し戻し先を決める. Every row of this stage, locked, so a concurrent approve
         or a second return cannot move the route under us between the validation and
         the insert. */
      const stageRes = await client.query(
        `SELECT step_order, stage, status, action_type, approver_id, slot_type, label,
                payment_entry
           FROM approval_steps
          WHERE application_id = $1 AND stage = $2
          ORDER BY step_order
          FOR UPDATE`,
        [id, pendingStage],
      );
      const stageRows = stageRes.rows as StepRow[];

      if (return_to === undefined) {
        throw httpErr(400, '差し戻し先を選択してください');
      }
      if (return_to !== 'APPLICANT') {
        const allowed = selectableReturnTargets(stageRows, currentStep.step_order);
        if (!allowed.includes(return_to)) {
          throw httpErr(400, '差し戻し先が不正です');
        }
      }
      rewound = return_to !== 'APPLICANT';
      /* A name for the destination, for the response, the audit-adjacent notification
         var and the toast. Resolved here while the rows are already loaded. */
      returnedToLabel = rewound
        ? (stageRows.find((r) => r.step_order === return_to)?.label
            || `${ordinalOf(return_to as number)}番目のステップ`)
        : '申請者';

      /* THE STATUS IS ONLY WRITTEN ON THE APPLICANT PATH.
         RETURNED means "back with the applicant" in six places — resubmit,
         resubmit-settlement, the DRAFT/RETURNED edit gate, the settlement_returned
         derivation, the dashboard buckets, and the PENDING inner-join that puts an
         application in an inbox. A rewind leaves the application PENDING_* and moves
         the PENDING step backwards instead, so all six stay correct without one of
         them being touched. */
      if (return_to === 'APPLICANT') {
        await client.query(
          `UPDATE applications SET status = 'RETURNED' WHERE id = $1`,
          [id],
        );
      } else {
        /* Copy the round BEFORE anything is mutated — the plan is built from the rows
           as they stand, and the cancel below would otherwise eat the new WAITING
           rows we are about to insert. */
        const maxOrder = Math.max(...stageRows.map((r) => r.step_order));
        const offset   = nextRoundOffset(maxOrder);
        const planned  = planRewoundRound(stageRows, currentStep.step_order, return_to, offset);

        const values: unknown[] = [];
        const rows = planned.map((pl, i) => {
          const b = i * 9;
          values.push(id, pl.step_order, pl.stage, pl.slot_type, pl.approver_id,
                      pl.label, pl.action_type, pl.status, pl.payment_entry);
          return `($${b + 1}, $${b + 2}, $${b + 3}, $${b + 4}, $${b + 5}, $${b + 6}, $${b + 7}, $${b + 8}, $${b + 9})`;
        });
        await client.query(
          `INSERT INTO approval_steps
             (application_id, step_order, stage, slot_type, approver_id, label,
              action_type, status, payment_entry)
           VALUES ${rows.join(', ')}`,
          values,
        );
      }

      // Mark the pending step as RETURNED (with comment)
      await client.query(
        `UPDATE approval_steps
         SET status = 'RETURNED', comment = $2, acted_at = CURRENT_TIMESTAMP,
             acted_by = $3, acted_as = $4, returned_to_order = $5
         WHERE id = $1`,
        /* NULL = to the applicant, which is what every pre-existing row means. */
        [currentStep.id, comment ?? null, userId, currentStep.acted_as,
         rewound ? return_to : null],
      );

      /* Cancel the dead branch — the WAITING steps of THIS round only.
         The round filter is load-bearing, not tidiness: without it this cancels every
         WAITING row in the stage, which now includes the rewound round inserted a few
         lines above. The application would be left with a PENDING step and no way
         forward. */
      await client.query(
        `UPDATE approval_steps SET status = 'CANCELLED'
         WHERE application_id = $1 AND stage = $2 AND status = 'WAITING'
           AND step_order / 100 = $3`,
        [id, pendingStage, Math.floor(currentStep.step_order / 100)],
      );
      await client.query(
        `INSERT INTO audit_logs (actor_id, action, entity_type, entity_id, metadata)
         VALUES ($3, 'APPROVAL_RETURN', 'application', $1, $2::jsonb)`,
        [id, JSON.stringify({
          step:        currentStep.step_order,
          acted_as:    currentStep.acted_as,
          assigned_to: currentStep.approver_id,
          comment:     comment ?? null,
          /* Stated here as well as on the step row, so the trail says where it went
             even if the column is ever changed by later code. */
          target:      rewound ? return_to : 'APPLICANT',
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
    /* 「通知は差し戻した人と申請者にいく」.
       APP_RETURNED resolves to the applicant. STEP_ACTION_REQUIRED is an EXISTING event
       that resolves to the first PENDING step's approver — which, after a rewind, is the
       person it was returned to. So both audiences are covered with no new event type,
       no new template and no change to VALID_EVENT_TYPES.
       On the applicant path there IS no PENDING step, so the second call resolves to an
       empty recipient list and sends nothing. Correct by construction, not by a flag. */
    notifyApplicationEvent('APP_RETURNED', String(id), {
      actor_id: userId,
      comment:  comment ?? '',
      return_to: returnedToLabel,
    });
    if (rewound) {
      notifyApplicationEvent('STEP_ACTION_REQUIRED', String(id), {
        actor_id: userId, comment: comment ?? '',
      });
    }
    res.json({ message: rewound ? `${returnedToLabel}に差し戻しました` : '差し戻しました' });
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
