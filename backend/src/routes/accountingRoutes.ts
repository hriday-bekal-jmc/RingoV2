import { Router, Request, Response, NextFunction } from 'express';
import fs from 'fs';
import path from 'path';
import { z } from 'zod';
import { query, withTransaction } from '../config/db';
import { isAdminUser, requireAuth } from '../middlewares/authMiddleware';
import { can } from '../services/capabilities';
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
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const PatchSettlementSchema = z.object({
  /* isoDate, not a bare string. This accepted ANY string and leaned on Postgres to
     reject garbage — while the filter params on this same router already validated.
     A 振込日 is a payment instruction; it gets the same check. */
  transfer_date:   isoDate.nullable().optional(),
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

/* 精算管理 guard. Goes through the one resolver like every other capability check.
   It used to call canRoleSettle(role, isAdmin, capOverrides) — which read the ROLE's
   flag and, worse, took only the ALLOW list: a per-user DENY on can_settle did not
   close this page. Passing the whole actor is exactly why can() takes one. */
async function requireAccounting(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const allowed = await can(req.user, 'can_settle');
    if (!allowed) {
      res.status(403).json({ error: 'この機能は精算管理権限を持つユーザーのみ利用できます' });
      return;
    }
    next();
  } catch (err) {
    // DB/Redis failure — fall back to admin-only to avoid silently opening access
    if (isAdminUser(req.user)) { next(); return; }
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
           AND a.archived_at IS NULL AND a.settlement_waived_at IS NULL${countDateClause}`,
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
         /* TO_CHAR, not the bare column. node-postgres has no DATE type parser here,
            so a DATE arrives as a JS Date at server-local midnight and JSON-serialises
            to the PREVIOUS day under JST (2026-05-14 -> "2026-05-13T15:00:00.000Z").
            That already blanked the 振込日 input in DateEditor — the value is not
            YYYY-MM-DD, so input[type=date] rejects it — and any client slicing the
            first 10 chars booked the payment a day early. */
         TO_CHAR(s.transfer_date, 'YYYY-MM-DD') AS transfer_date,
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
         AND a.archived_at IS NULL
         /* 未精算のまま完了 (144): no money moved — not accounting's 完了. */
         AND a.settlement_waived_at IS NULL${dateClause}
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
/* REGISTERED BEFORE /settlements/:id ON PURPOSE. Express matches in declaration
   order and both are PATCH /settlements/<one segment>, so declared after the :id
   route this would never run — 'transfer-date' would be read as an id and fail as
   a malformed uuid. Keep it above. */
// ── 振込予定日の一括変更 ─────────────────────────────────────────────
// Operates on the EXPLICIT selection, not on "everything sharing a date": moving a
// payment run is a selective act, closing one is not.
router.patch('/settlements/transfer-date', async (req: Request, res: Response): Promise<void> => {
  const parsed = z.object({
    ids:           z.array(z.string().uuid()).min(1).max(MAX_BATCH),
    transfer_date: isoDate.nullable(),
  }).safeParse(req.body ?? {});
  if (!parsed.success) { res.status(400).json({ error: '入力内容が不正です' }); return; }
  const { ids, transfer_date } = parsed.data;

  try {
    const result = await withTransaction(async (client: pg.PoolClient) => {
      /* The status guard stops a date being rewritten on a settlement that has already
         been closed — that row's money has moved, and its date is now history. */
      const upd = await client.query(
        `UPDATE settlements
            SET transfer_date = $2::date, updated_at = CURRENT_TIMESTAMP
          WHERE id = ANY($1::uuid[]) AND status = 'PENDING_VERIFICATION'
          RETURNING application_id`,
        [ids, transfer_date],
      );
      const appIds = (upd.rows as { application_id: string }[]).map((r) => r.application_id);

      /* One audit row for the act. The single PATCH writes none at all — a pre-existing
         gap this one does not inherit. */
      await client.query(
        `INSERT INTO audit_logs (actor_id, action, entity_type, entity_id, metadata)
         VALUES ($1, 'SETTLEMENT_TRANSFER_DATE_BULK', 'settlement', NULL, $2::jsonb)`,
        [req.user!.id, JSON.stringify({
          transfer_date, requested: ids.length, updated: appIds.length,
          application_ids: appIds,
        })],
      );

      const recipients = new Set<string>();
      for (const appId of appIds) {
        const r = await computeApplicationRecipients(client, appId, { includeAccounting: true });
        r.forEach((x) => recipients.add(x));
        await insertOutboxEvent(client, {
          event_type:         'SETTLEMENT_ACTION',
          entity_type:        'application',
          entity_id:          appId,
          recipient_user_ids: r,
          payload:            { type: 'update', applicationId: appId },
        });
      }
      return { appIds, recipients: [...recipients] };
    });

    invalidateDashboardCache(result.recipients);
    res.json({
      message: `${result.appIds.length}件の振込予定日を更新しました`,
      updated: result.appIds.length,
      skipped: ids.length - result.appIds.length,
    });
  } catch (err: unknown) {
    const e = err as { status?: number; message?: string };
    if (e.status) { res.status(e.status).json({ error: e.message }); return; }
    console.error('[accounting] bulk transfer-date failed:', err);
    res.status(500).json({ error: '振込予定日の一括変更に失敗しました' });
  }
});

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
         RETURNING id, application_id, TO_CHAR(transfer_date, 'YYYY-MM-DD') AS transfer_date,
                   accounting_note, processed_at`,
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
/**
 * Close ONE settlement. The single 確定 button and the 一括確定 batch both call this.
 *
 * Extracted rather than copied, and that is the whole reason a bulk close is
 * defensible at all. Because the batch loops THIS function, it writes one
 * `audit_logs` ACCOUNTING_CLOSE row and one outbox event PER APPLICATION — never one
 * per batch. Nothing downstream (notifications, SSE, 承認履歴) can tell a batch from N
 * individual clicks, which is the condition under which closing in bulk is the same
 * act as closing one at a time.
 *
 * Caller owns the transaction and the row lock.
 */
async function closeOne(
  client: pg.PoolClient,
  settlementId: string,
  actorId: string,
): Promise<{ application_id: string; recipients: string[] }> {
  const sRow = await client.query(
    `SELECT s.id, TO_CHAR(s.transfer_date, 'YYYY-MM-DD') AS transfer_date,
            a.id AS application_id, a.status
     FROM settlements s
     JOIN applications a ON a.id = s.application_id
     WHERE s.id = $1 FOR UPDATE`,
    [settlementId],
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

  await client.query(
    `UPDATE applications SET status = 'COMPLETED', completed_at = CURRENT_TIMESTAMP WHERE id = $1`,
    [row.application_id],
  );
  await client.query(
    `UPDATE settlements
     SET status = 'PROCESSED', processed_at = CURRENT_TIMESTAMP, processed_by = $2
     WHERE id = $1`,
    [settlementId, actorId],
  );
  await client.query(
    `INSERT INTO audit_logs (actor_id, action, entity_type, entity_id, metadata)
     VALUES ($2, 'ACCOUNTING_CLOSE', 'application', $1, '{}'::jsonb)`,
    [row.application_id, actorId],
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
}

router.post('/settlements/:id/close', async (req: Request, res: Response): Promise<void> => {
  const { id } = req.params;

  try {
    const result = await withTransaction(
      (client: pg.PoolClient) => closeOne(client, String(id), req.user!.id),
    );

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


// ── 一括確定 ──────────────────────────────────────────────────────────
// 「現在の精算を締める」— the batch is exactly what the operator TICKED.
//
// It was briefly keyed on 振込予定日 instead, so one click closed every settlement
// scheduled for that date. That reads well — a date is a bank transfer run — but it
// reaches rows beyond the page, refuses a mixed selection, and cannot touch the rows
// that have no date yet, which in practice is most of them. Closing what is on screen
// and ticked is both safer and what 一括確定 was actually asked for.
//
// WHY THIS IS NOT THE 一括承認 WE JUST DELETED. Bulk approve collapsed N distinct
// authority decisions into one click: each step encodes who held authority over THAT
// step, and resolveActingAuthority had to run per step with its own override audit row.
// Closing has none of that shape. One actor, one capability (can_settle, enforced on the
// whole router), and every row has ALREADY passed its full audited route —
// `a.status = 'SETTLEMENT_APPROVED'` is the proof. This grants nothing the operator did
// not already have on each row's own 確定 button, and because it loops closeOne the audit
// trail is identical to clicking them one by one.

const MAX_BATCH = 500;

/** Rows a 一括確定 for this date would actually close, and how many it would skip. */
const closeBatchIds = z.object({
  ids: z.array(z.string().uuid()).min(1).max(MAX_BATCH),
});

/**
 * What a 一括確定 of THIS selection would actually do.
 *
 * Takes ids rather than a date: the batch is exactly what the operator ticked, so a
 * row they cannot see can never be closed by it. That also means mixed 振込予定日 and
 * rows with no date at all are fine — the only thing that decides eligibility is
 * whether the settlement finished its route.
 *
 * Still a server-side count rather than one taken from the page: some ticked rows may
 * have been closed by another accountant since the list was loaded, and the dialog
 * should say so before anything happens.
 */
router.post('/settlements/close-batch/preview', async (req: Request, res: Response): Promise<void> => {
  const parsed = closeBatchIds.safeParse(req.body ?? {});
  if (!parsed.success) { res.status(400).json({ error: '選択内容が不正です' }); return; }
  try {
    const r = await query(
      `SELECT count(*) FILTER (WHERE a.status = 'SETTLEMENT_APPROVED'
                                 AND s.status = 'PENDING_VERIFICATION')::int AS eligible,
              count(*) FILTER (WHERE NOT (a.status = 'SETTLEMENT_APPROVED'
                                      AND s.status = 'PENDING_VERIFICATION'))::int AS ineligible,
              /* NAMED, not merely counted. 「3件に振込予定日がありません」 sends the
                 operator hunting through the list; the application numbers tell them
                 exactly which rows to fix. */
              COALESCE(array_agg(a.application_number ORDER BY a.application_number)
                       FILTER (WHERE s.transfer_date IS NULL
                                 AND a.status = 'SETTLEMENT_APPROVED'
                                 AND s.status = 'PENDING_VERIFICATION'), '{}') AS missing_date
         FROM settlements s
         JOIN applications a ON a.id = s.application_id
        WHERE s.id = ANY($1::uuid[])`,
      [parsed.data.ids],
    );
    const row = r.rows[0] as { eligible: number; ineligible: number; missing_date: string[] };
    res.json({ selected: parsed.data.ids.length, ...row });
  } catch (err) {
    console.error('[accounting] close-batch preview failed:', err);
    res.status(500).json({ error: '対象件数の取得に失敗しました' });
  }
});

router.post('/settlements/close-batch', async (req: Request, res: Response): Promise<void> => {
  const parsed = closeBatchIds.safeParse(req.body ?? {});
  if (!parsed.success) { res.status(400).json({ error: '選択内容が不正です' }); return; }
  const { ids } = parsed.data;

  try {
    const result = await withTransaction(async (client: pg.PoolClient) => {
      /* ORDER BY s.id gives a deterministic lock order, so two accountants running a
         batch at the same moment queue behind each other instead of deadlocking.
         Deliberately NOT SKIP LOCKED: skipping would silently under-close and then
         report a count that never happened.

         The status filter means a row someone else closed a second ago is simply not
         in the set, rather than throwing and losing the whole batch. */
      const targets = (await client.query(
        `SELECT s.id, s.transfer_date, a.application_number
           FROM settlements s
           JOIN applications a ON a.id = s.application_id
          WHERE s.id = ANY($1::uuid[])
            AND a.status = 'SETTLEMENT_APPROVED'
            AND s.status = 'PENDING_VERIFICATION'
          ORDER BY s.id
          FOR UPDATE OF s`,
        [ids],
      )) as { rows: { id: string; transfer_date: string | null; application_number: string | null }[] };
      if (targets.rows.length === 0) {
        throw Object.assign(
          new Error('確定できる精算が選択されていません（承認完了前または確定済みです）'),
          { status: 422 },
        );
      }

      /* FAIL FAST on a missing 振込予定日, before a single row is closed.
         closeOne refuses one without a date — the same rule the per-row 確定 button has
         always had — so without this check a batch of fifty containing one dateless row
         would close nothing and roll the whole transaction back with an error naming
         only that row's settlement. Checking here turns that into a clear refusal that
         names every row needing attention, and nothing is attempted. */
      const missing = targets.rows.filter((t) => !t.transfer_date);
      if (missing.length > 0) {
        const nums = missing.map((m) => m.application_number ?? m.id).join('、');
        throw Object.assign(
          new Error(`振込予定日が未入力の精算があります。先に入力してください：${nums}`),
          { status: 422, missing: missing.map((m) => m.application_number) },
        );
      }

      const applicationIds: string[] = [];
      const recipients = new Set<string>();
      for (const t of targets.rows) {
        const one = await closeOne(client, t.id, req.user!.id);
        applicationIds.push(one.application_id);
        one.recipients.forEach((r) => recipients.add(r));
      }
      return { applicationIds, recipients: [...recipients] };
    });

    invalidateDashboardCache(result.recipients);
    const skipped = ids.length - result.applicationIds.length;
    res.json({
      message: skipped > 0
        ? `${result.applicationIds.length}件の精算を確定しました（${skipped}件は対象外）`
        : `${result.applicationIds.length}件の精算を確定しました`,
      closed:          result.applicationIds.length,
      skipped,
      application_ids: result.applicationIds,
    });
  } catch (err: unknown) {
    const e = err as { status?: number; message?: string };
    if (e.status) { res.status(e.status).json({ error: e.message }); return; }
    console.error('[accounting] close-batch failed:', err);
    res.status(500).json({ error: '一括確定に失敗しました' });
  }
});

export default router;
