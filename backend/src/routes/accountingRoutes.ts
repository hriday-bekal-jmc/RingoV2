import { Router, Request, Response, NextFunction } from 'express';
import fs from 'fs';
import path from 'path';
import { z } from 'zod';
import { query, withTransaction } from '../config/db';
import { isAdminUser, requireAuth } from '../middlewares/authMiddleware';
import { canRoleSettle } from '../services/rolePermissionsCache';
import { insertOutboxEvent } from '../services/eventOutbox';
import { computeApplicationRecipients } from '../services/eventRecipients';
import { invalidateDashboardCache } from '../services/dashboardCache';
import { addCsvExportJob, getCsvExportMeta } from '../services/csvExportQueue';
import { decodeCursor, encodeCursor, parsePageLimit } from '../services/pagination';
import { pickAmount, resolveFinalAmount, type FormSchema } from '../services/settlementAmount';
import { parseDateFilters, appendDateFilters } from '../services/settlementDateBasis';
import { notifyApplicationEvent } from '../services/notificationService';
import type pg from 'pg';

// ── Request schemas ───────────────────────────────────────────────────────────
const PatchSettlementSchema = z.object({
  transfer_date:   z.string().nullable().optional(),
  accounting_note: z.string().max(2000).optional(),
});

const AdjustAmountSchema = z.object({
  adjusted_amount:   z.number().nonnegative().finite(),
  adjustment_reason: z.string().trim().min(1, '調整理由を入力してください').max(2000),
  notify_applicant:  z.boolean().optional().default(false),
  // Optimistic-lock token the client last read; rejects stale concurrent edits.
  version:           z.number().int().positive().optional(),
});

const yen = (n: number): string => Math.round(n).toLocaleString('ja-JP');

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const CsvExportSchema = z.object({
  ids:       z.array(z.string().uuid()).optional(),
  selectAll: z.boolean().optional(),
  filter:    z.enum(['ALL', 'PENDING', 'DONE']).optional(),
  approvedFrom: isoDate.optional(),
  approvedTo:   isoDate.optional(),
  transferFrom: isoDate.optional(),
  transferTo:   isoDate.optional(),
});

const router = Router();
router.use(requireAuth);

// Dynamic settle guard — reads can_settle from role_permissions table (Redis-cached, 60s TTL).
// Admin flag (is_admin) always passes. No hardcoded role list.
async function requireAccounting(req: Request, res: Response, next: NextFunction): Promise<void> {
  const role         = req.user?.role          ?? '';
  const isAdmin      = isAdminUser(req.user);
  const capOverrides = req.user?.cap_overrides ?? [];
  try {
    const allowed = await canRoleSettle(role, isAdmin, capOverrides);
    if (!allowed) {
      res.status(403).json({ error: 'この機能は精算管理権限を持つユーザーのみ利用できます' });
      return;
    }
    next();
  } catch (err) {
    // DB/Redis failure — fall back to admin-only to avoid silently opening access
    if (isAdmin) { next(); return; }
    res.status(403).json({ error: 'この機能は精算管理権限を持つユーザーのみ利用できます' });
  }
}
router.use(requireAccounting);



// ── GET /accounting/settlements  (paginated, server-side filter)
// ?filter=ALL|PENDING|DONE
// &approved_from=YYYY-MM-DD &approved_to=YYYY-MM-DD   (最終承認日 range)
// &transfer_from=YYYY-MM-DD &transfer_to=YYYY-MM-DD   (振込日 range)
// &limit=25
// The two date ranges are independent and AND-combined — the accounting screen
// filters on approval date AND transfer date at the same time. See
// settlementDateBasis.ts for the shared clause builder (list/count/CSV match).
const SETTLE_PAGE_SIZE = 25;
router.get('/settlements', async (req: Request, res: Response): Promise<void> => {
  const filter    = ((req.query.filter as string | undefined) ?? 'ALL').toUpperCase();
  const dateFilters = parseDateFilters(req.query as Record<string, unknown>);
  const limit     = parsePageLimit(req.query.limit, SETTLE_PAGE_SIZE, 100);
  const offset    = Math.max(Number(req.query.offset ?? 0), 0);
  const cursor    = decodeCursor(req.query.cursor);
  try {
    // Total matching count — powers the export-count chip. The frontend only
    // ever reads it off page 0 (queryKey changes on any filter edit, so page 0
    // is always refetched fresh) — skip the COUNT entirely on cursor-paginated
    // "load more" scroll requests, where the answer would just be discarded.
    let total: number | null = null;
    if (!cursor) {
      const countParams: unknown[] = [filter];
      const countDateClause = appendDateFilters(dateFilters, countParams);
      const countResult = await query(
        `SELECT COUNT(*)::int AS total
         FROM settlements s
         JOIN applications a ON a.id = s.application_id
         WHERE (($1 = 'ALL'     AND a.status IN ('SETTLEMENT_APPROVED', 'COMPLETED'))
            OR ($1 = 'PENDING' AND a.status = 'SETTLEMENT_APPROVED')
            OR ($1 = 'DONE'    AND a.status = 'COMPLETED'))
           AND a.archived_at IS NULL${countDateClause}`,
        countParams,
      );
      total = countResult.rows[0].total as number;
    }

    // Build params in order: filter, [date bounds…], cursor(created_at,id), limit, offset
    const params: unknown[] = [filter];
    const dateClause = appendDateFilters(dateFilters, params);
    const cursorCreatedP = (params.push(cursor?.created_at ?? null), `$${params.length}`);
    const cursorIdP      = (params.push(cursor?.id ?? null),         `$${params.length}`);
    const limitP         = (params.push(limit + 1),                  `$${params.length}`);
    const offsetP        = (params.push(cursor ? 0 : offset),        `$${params.length}`);

    const result = await query(
      `SELECT
         s.id            AS settlement_id,
         s.expected_amount,
         s.actual_amount,
         s.currency,
         s.status        AS settlement_status,
         s.transfer_date,
         s.accounting_note,
         s.adjusted_amount,
         s.adjustment_reason,
         s.adjusted_at,
         s.version,
         adj_user.full_name AS adjusted_by_name,
         s.processed_at,
         s.created_at,
         a.id            AS application_id,
         a.application_number,
         a.status        AS app_status,
         a.settlement_submitted_at,
         a.completed_at,
         a.form_data,
         a.settlement_data,
         ft.schema_definition,
         ft.settlement_schema,
         ft.title_ja     AS template_name,
         u.full_name     AS applicant_name,
         d.name          AS department_name,
         pending_step.id                  AS pending_step_id,
         pending_step.approver_id         AS pending_approver_id,
         pending_step.label               AS pending_step_label,
         pending_approver.full_name       AS pending_approver_name
       FROM settlements s
       JOIN applications a  ON a.id = s.application_id
       JOIN form_templates ft ON ft.id = a.template_id
       JOIN users u         ON u.id = a.applicant_id
       LEFT JOIN departments d ON d.id = u.department_id
       LEFT JOIN LATERAL (
         SELECT id, approver_id, label
         FROM approval_steps
         WHERE application_id = a.id AND stage = 'SETTLEMENT' AND status = 'PENDING'
         ORDER BY step_order ASC LIMIT 1
       ) pending_step ON TRUE
       LEFT JOIN users pending_approver ON pending_approver.id = pending_step.approver_id
       LEFT JOIN users adj_user ON adj_user.id = s.adjusted_by
       WHERE (($1 = 'ALL'     AND a.status IN ('SETTLEMENT_APPROVED', 'COMPLETED'))
          OR ($1 = 'PENDING' AND a.status = 'SETTLEMENT_APPROVED')
          OR ($1 = 'DONE'    AND a.status = 'COMPLETED'))
         AND a.archived_at IS NULL${dateClause}
         AND (
           ${cursorCreatedP}::timestamptz IS NULL
           OR (s.created_at, s.id) < (${cursorCreatedP}::timestamptz, ${cursorIdP}::uuid)
         )
       ORDER BY s.created_at DESC, s.id DESC
       LIMIT ${limitP} OFFSET ${offsetP}`,
      params,
    );
    const rows    = result.rows;
    const hasMore = rows.length > limit;
    if (hasMore) rows.pop();

    // Amounts recomputed live from form_data + current schema so stale stored
    // values (pre-amount_field submissions) are never shown. Accounting's
    // adjusted_amount override always wins for the actual (final) amount.
    //
    // Fallback to the stored settlements columns when the schema-recompute yields
    // 0: custom-renderer forms (e.g. TRANSPORT_EXPENSE) keep their amount in
    // form_data with a non-standard shape and have no amount_field in the schema,
    // so pickAmount can't see it — but the correct total is already persisted in
    // settlements.expected_amount / actual_amount via detectSettlementAmount.
    const num = (v: unknown) => { const n = typeof v === 'number' ? v : parseFloat(String(v ?? 0)); return isFinite(n) ? n : 0; };
    const items = rows.map((r: any) => {
      const expected_amount  = pickAmount(r.schema_definition, r.form_data) || num(r.expected_amount);
      const submitted_amount = pickAmount(r.settlement_schema, r.settlement_data) || num(r.actual_amount);
      const is_adjusted = r.adjusted_amount !== null && r.adjusted_amount !== undefined;
      const actual_amount = is_adjusted ? num(r.adjusted_amount) : submitted_amount;
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      const { form_data: _fd, settlement_data: _sd, schema_definition: _sc, settlement_schema: _ss, ...rest } = r;
      return {
        ...rest,
        expected_amount,
        actual_amount,
        // original applicant-submitted amount, kept so the UI can show original → adjusted
        submitted_amount,
        is_adjusted,
        adjusted_amount: is_adjusted ? Number(r.adjusted_amount) : null,
        can_close:   r.app_status === 'SETTLEMENT_APPROVED',
        can_approve: false,
      };
    });
    res.json({
      items,
      hasMore,
      offset,
      total,
      nextCursor: hasMore
        ? encodeCursor({ created_at: rows[rows.length - 1].created_at, id: rows[rows.length - 1].settlement_id })
        : null,
    });
  } catch (err) {
    console.error('[accounting] settlements list failed:', err);
    res.status(500).json({ error: '精算一覧の取得に失敗しました' });
  }
});

// REMOVED: POST /accounting/settlements/:id/approve
// Old code-path bypassed transfer_date + proof checks. All settlement
// finalisation must now go via /close (which enforces both). Workflow-step
// approvals happen via the normal /api/approvals/:id/approve flow on the
// Approvals page; accounting only does the final close.

// ── PATCH /accounting/settlements/:id ────────────────────────────────────────
router.patch('/settlements/:id', async (req: Request, res: Response): Promise<void> => {
  const parsed = PatchSettlementSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid request' }); return; }
  const { transfer_date, accounting_note } = parsed.data;

  const setClauses: string[] = [];
  const values: unknown[] = [];
  let idx = 1;

  if (transfer_date !== undefined) {
    setClauses.push(`transfer_date = $${idx++}`);
    values.push(transfer_date || null);
  }
  if (accounting_note !== undefined) {
    setClauses.push(`accounting_note = $${idx++}`);
    values.push(accounting_note);
  }
  if (setClauses.length === 0) {
    res.status(400).json({ error: '更新するフィールドがありません' });
    return;
  }

  setClauses.push(
    `processed_by = $${idx++}`,
    `processed_at = CURRENT_TIMESTAMP`,
    `updated_at   = CURRENT_TIMESTAMP`,
  );
  values.push(req.user!.id);
  values.push(req.params.id);

  try {
    // Wrap in tx so settlement UPDATE + outbox insert commit atomically.
    const result = await withTransaction(async (client: pg.PoolClient) => {
      const r = await client.query(
        `UPDATE settlements
         SET ${setClauses.join(', ')}
         WHERE id = $${idx}
         RETURNING id, application_id, transfer_date, accounting_note, processed_at`,
        values,
      );
      if (r.rows.length === 0) {
        throw Object.assign(new Error('精算記録が見つかりません'), { status: 404 });
      }
      const row = r.rows[0] as { application_id: string };
      const recipients = await computeApplicationRecipients(client, row.application_id, { includeAccounting: true });
      await insertOutboxEvent(client, {
        event_type:         'SETTLEMENT_ACTION',
        entity_type:        'application',
        entity_id:          row.application_id,
        recipient_user_ids: recipients,
        payload:            { type: 'update', applicationId: row.application_id },
      });
      return { ...r.rows[0], recipients };
    });
    invalidateDashboardCache((result as any).recipients ?? []);
    res.json({ settlement: result });
  } catch (err) {
    const e = err as { status?: number; message?: string };
    if (e.status) { res.status(e.status).json({ error: e.message }); return; }
    console.error('[accounting] settlement patch failed:', err);
    res.status(500).json({ error: '精算の更新に失敗しました' });
  }
});

// ── PATCH /accounting/settlements/:id/amount ─────────────────────────────────
// Accounting (soumu) corrects the final settlement TOTAL after verification,
// without returning the whole application. The original applicant submission
// (settlement_data) is never mutated — we write an override + audit trail.
// Only allowed while SETTLEMENT_APPROVED (verified, awaiting close).
// Optimistic-locked via settlements.version to block concurrent clobbers.
router.patch('/settlements/:id/amount', async (req: Request, res: Response): Promise<void> => {
  const parsed = AdjustAmountSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid request' }); return; }
  const { adjusted_amount, adjustment_reason, notify_applicant, version } = parsed.data;
  const { id } = req.params;

  try {
    const result = await withTransaction(async (client: pg.PoolClient) => {
      // Lock the settlement + pull schema/data so we can compute the pre-edit amount.
      const sRow = await client.query(
        `SELECT s.id, s.version, s.adjusted_amount, s.actual_amount, s.settlement_data,
                a.id AS application_id, a.status AS app_status,
                ft.settlement_schema
         FROM settlements s
         JOIN applications a    ON a.id = s.application_id
         JOIN form_templates ft ON ft.id = a.template_id
         WHERE s.id = $1 FOR UPDATE OF s`,
        [id],
      );
      if (sRow.rows.length === 0) {
        throw Object.assign(new Error('精算記録が見つかりません'), { status: 404 });
      }
      const row = sRow.rows[0] as {
        id: string; version: number; adjusted_amount: string | null; actual_amount: string | null;
        settlement_data: Record<string, unknown> | null;
        application_id: string; app_status: string;
        settlement_schema: FormSchema | null;
      };

      if (row.app_status !== 'SETTLEMENT_APPROVED') {
        throw Object.assign(
          new Error(`この状態では金額を調整できません (現在: ${row.app_status})。承認完了後・締め前のみ可能です。`),
          { status: 409 },
        );
      }
      // Optimistic-lock check — if the client read an older version, reject.
      if (version !== undefined && version !== row.version) {
        throw Object.assign(
          new Error('他のユーザーが更新したため操作を完了できませんでした。再読み込みしてください。'),
          { status: 409 },
        );
      }

      // Pre-edit amount: adjusted override → schema recompute → stored column
      // (the column covers custom-renderer forms whose total isn't in the schema).
      const recomputed = resolveFinalAmount(row.adjusted_amount, row.settlement_schema, row.settlement_data);
      const storedActual = Number(row.actual_amount) || 0;
      const oldAmount = recomputed || storedActual;

      const upd = await client.query(
        `UPDATE settlements
         SET adjusted_amount   = $2,
             adjustment_reason = $3,
             adjusted_by       = $4,
             adjusted_at       = CURRENT_TIMESTAMP,
             version           = version + 1,
             updated_at        = CURRENT_TIMESTAMP
         WHERE id = $1
         RETURNING id, application_id, adjusted_amount, adjustment_reason, adjusted_at, version`,
        [id, adjusted_amount, adjustment_reason, req.user!.id],
      );
      const updated = upd.rows[0];

      await client.query(
        `INSERT INTO audit_logs (action, entity_type, entity_id, actor_id, metadata)
         VALUES ('SETTLEMENT_AMOUNT_ADJUSTED', 'application', $1, $2, $3::jsonb)`,
        [row.application_id, req.user!.id, JSON.stringify({
          settlement_id: id,
          old_amount:    oldAmount,
          new_amount:    adjusted_amount,
          reason:        adjustment_reason,
          notified:      notify_applicant === true,
        })],
      );

      const recipients = await computeApplicationRecipients(client, row.application_id, { includeAccounting: true });
      await insertOutboxEvent(client, {
        event_type:         'SETTLEMENT_ACTION',
        entity_type:        'application',
        entity_id:          row.application_id,
        recipient_user_ids: recipients,
        payload:            { type: 'amount_adjusted', applicationId: row.application_id },
      });

      return { updated, application_id: row.application_id, oldAmount, recipients };
    });

    // Notify applicant only when the accounting user opted in. Fire-and-forget.
    if (notify_applicant) {
      notifyApplicationEvent('SETTLEMENT_AMOUNT_ADJUSTED', result.application_id, {
        actor_id:          req.user!.id,
        old_amount:        yen(result.oldAmount),
        new_amount:        yen(adjusted_amount),
        adjustment_reason: adjustment_reason,
      });
    }
    invalidateDashboardCache(result.recipients);

    res.json({ settlement: result.updated });
  } catch (err) {
    const e = err as { status?: number; message?: string };
    if (e.status) { res.status(e.status).json({ error: e.message }); return; }
    console.error('[accounting] amount adjust failed:', err);
    res.status(500).json({ error: '金額の調整に失敗しました' });
  }
});

// ── POST /accounting/settlements/:id/close ────────────────────────────────────
// Phase 2 closure: settlement workflow already done (SETTLEMENT_APPROVED),
// accounting user confirms transfer_date then marks COMPLETED.
router.post('/settlements/:id/close', async (req: Request, res: Response): Promise<void> => {
  const { id } = req.params;

  try {
    const result = await withTransaction(async (client: pg.PoolClient) => {
      // Lock + validate
      const sRow = await client.query(
        `SELECT s.id, s.transfer_date, a.id AS application_id, a.status
         FROM settlements s
         JOIN applications a ON a.id = s.application_id
         WHERE s.id = $1 FOR UPDATE`,
        [id],
      );
      if (sRow.rows.length === 0) {
        throw Object.assign(new Error('精算記録が見つかりません'), { status: 404 });
      }
      const row = sRow.rows[0] as {
        id: string; transfer_date: string | null;
        application_id: string; status: string;
      };

      if (row.status !== 'SETTLEMENT_APPROVED') {
        throw Object.assign(
          new Error(`承認が完了していないため精算を締めることができません (現在: ${row.status})`),
          { status: 409 },
        );
      }
      if (!row.transfer_date) {
        throw Object.assign(new Error('振込日を入力してから締めてください'), { status: 422 });
      }

      // Mark application COMPLETED
      await client.query(
        `UPDATE applications SET status = 'COMPLETED', completed_at = CURRENT_TIMESTAMP WHERE id = $1`,
        [row.application_id],
      );
      // Mark settlement PROCESSED
      await client.query(
        `UPDATE settlements
         SET status = 'PROCESSED', processed_at = CURRENT_TIMESTAMP, processed_by = $2
         WHERE id = $1`,
        [id, req.user!.id],
      );
      await client.query(
        `INSERT INTO audit_logs (action, entity_type, entity_id, metadata)
         VALUES ('ACCOUNTING_CLOSE', 'application', $1, $2::jsonb)`,
        [row.application_id, JSON.stringify({ actor: req.user!.id })],
      );

      const recipients = await computeApplicationRecipients(client, row.application_id, { includeAccounting: true });
      await insertOutboxEvent(client, {
        event_type:         'APPROVAL_ACTION',
        entity_type:        'application',
        entity_id:          row.application_id,
        recipient_user_ids: recipients,
        payload:            { type: 'accounting_close', applicationId: row.application_id },
      });

      return { application_id: row.application_id, recipients };
    });

    // Bust Redis dashboard caches so the next refetch (triggered by SSE) gets fresh counts.
    // Same pattern as approvalRoutes / applicationRoutes.
    invalidateDashboardCache(result.recipients);

    res.json({ message: '精算を完了しました — 申請が完了状態になりました' });
  } catch (err: unknown) {
    const e = err as { status?: number; message?: string };
    if (e.status) { res.status(e.status).json({ error: e.message }); return; }
    console.error('[accounting] close failed:', err);
    res.status(500).json({ error: '精算の完了処理に失敗しました' });
  }
});

// ── CSV export — async via BullMQ worker ─────────────────────────────────────
//
// Why async? Sync CSV blocks the event loop and OOMs on big result sets.
// New flow:
//   1. POST /accounting/settlements/csv/export   → enqueue, return { jobId }
//   2. GET  /accounting/settlements/csv/:jobId   → poll status
//   3. GET  /accounting/settlements/csv/:jobId/download → stream file when ready
//
// Backward-compat: GET /accounting/settlements/csv (no jobId) still works,
// but now redirects to the async flow internally for any size.

// POST /accounting/settlements/csv/export — enqueue export job
router.post('/settlements/csv/export', async (req: Request, res: Response): Promise<void> => {
  const parsed = CsvExportSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid request' }); return; }
  const { ids, selectAll, filter, approvedFrom, approvedTo, transferFrom, transferTo } = parsed.data;
  try {
    const jobId = await addCsvExportJob({
      userId:    req.user!.id,
      ids:       Array.isArray(ids) && ids.length > 0 ? ids : undefined,
      selectAll: selectAll === true,
      filter:    filter ?? 'ALL',
      approvedFrom, approvedTo, transferFrom, transferTo,
    });
    res.status(202).json({ jobId, status: 'queued' });
  } catch (err) {
    console.error('[accounting] CSV enqueue failed:', err);
    res.status(500).json({ error: 'エクスポートのキューイングに失敗しました' });
  }
});

// GET /accounting/settlements/csv/:jobId — status poll
router.get('/settlements/csv/:jobId', async (req: Request, res: Response): Promise<void> => {
  const { jobId } = req.params;
  try {
    const meta = await getCsvExportMeta(String(jobId));
    if (!meta) { res.status(404).json({ error: 'ジョブが見つかりません' }); return; }
    if (meta.userId !== req.user!.id && !isAdminUser(req.user)) {
      res.status(403).json({ error: 'このジョブにアクセスする権限がありません' });
      return;
    }
    res.json({
      jobId,
      status:    meta.status,
      rowCount:  meta.rowCount,
      error:     meta.error,
      createdAt: meta.createdAt,
      finishedAt: meta.finishedAt,
    });
  } catch (err) {
    console.error('[accounting] CSV status failed:', err);
    res.status(500).json({ error: 'ステータス取得に失敗しました' });
  }
});

// GET /accounting/settlements/csv/:jobId/download — stream the CSV file
router.get('/settlements/csv/:jobId/download', async (req: Request, res: Response): Promise<void> => {
  const { jobId } = req.params;
  try {
    const meta = await getCsvExportMeta(String(jobId));
    if (!meta) { res.status(404).json({ error: 'ジョブが見つかりません' }); return; }
    if (meta.userId !== req.user!.id && !isAdminUser(req.user)) {
      res.status(403).json({ error: 'このジョブにアクセスする権限がありません' });
      return;
    }
    if (meta.status !== 'ready' || !meta.filename) {
      res.status(409).json({ error: 'ファイルはまだ準備できていません', status: meta.status });
      return;
    }

    const exportsDir = path.join(__dirname, '../../exports');
    const filepath   = path.join(exportsDir, meta.filename);

    // Path-traversal guard — meta.filename should never contain ".." but defend in depth
    const resolved = path.resolve(filepath);
    if (!resolved.startsWith(path.resolve(exportsDir))) {
      res.status(400).json({ error: 'invalid path' }); return;
    }
    if (!fs.existsSync(resolved)) {
      res.status(404).json({ error: 'ファイルが見つかりません（期限切れの可能性）' }); return;
    }

    const downloadName = `settlements_${new Date().toISOString().slice(0, 10).replace(/-/g, '')}.csv`;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${downloadName}"`);
    fs.createReadStream(resolved).pipe(res);
  } catch (err) {
    console.error('[accounting] CSV download failed:', err);
    res.status(500).json({ error: 'ダウンロードに失敗しました' });
  }
});

// LEGACY: GET /accounting/settlements/csv — kept so existing frontend doesn't 404.
// Returns 410 Gone with hint to use new async flow. Update frontend to call
// POST /export then poll, then GET /download.
router.get('/settlements/csv', async (_req: Request, res: Response): Promise<void> => {
  res.status(410).json({
    error:  'この同期エンドポイントは廃止されました。POST /accounting/settlements/csv/export を使用してください。',
    hint:   'See accountingRoutes.ts header comment for the new flow.',
  });
});

export default router;
