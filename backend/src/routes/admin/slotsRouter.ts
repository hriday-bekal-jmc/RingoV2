import { Router, Request, Response } from 'express';
import { query, withTransaction } from '../../config/db';
import { validateBody } from '../../middlewares/validate';
import { invalidateUserChainPreviews, emitRouteChangedOutbox } from '../applicationRoutes';
import { emitAll } from '../sseRoutes';
import {
  createSlotSchema, type CreateSlotBody,
  bulkUpdateSlotSchema, type BulkUpdateSlotBody,
  replaceApproverSchema, type ReplaceApproverBody,
  slotPaymentEntrySchema, type SlotPaymentEntryBody,
} from '../../schemas/adminSchemas';

const router = Router();

// Seeded system slots — immutable, never deletable.
const SYSTEM_SLOT_CODES = new Set([
  'ringi_1','ringi_2','ringi_2_5','ringi_3','ringi_4','ringi_5','ringi_6',
  'settle_1','settle_2','settle_3','settle_4','settle_5','settle_6','settle_mgr',
  'confirm_1','confirm_2','confirm_3',
]);

// ─── Approval Slots catalog ───────────────────────────────────────────────────

router.get('/approval-slots', async (_req: Request, res: Response): Promise<void> => {
  try {
    const r = await query(
      `SELECT id, slot_code, label_ja, slot_type, sort_order, payment_entry
       FROM approval_slots ORDER BY sort_order ASC`,
    );
    res.json(r.rows);
  } catch (err) {
    console.error('[admin] approval-slots list failed:', err);
    res.status(500).json({ error: 'スロット一覧の取得に失敗しました' });
  }
});

/**
 * 振込予定日・金額調整 を入力するスロットの切り替え。
 *
 * SETTLEMENT only. buildChain stamps the flag onto a step with
 * `slot_type === 'SETTLEMENT' && payment_entry`, so setting it on a 稟議 or 確認必須
 * slot would store a value that is silently ignored — a setting that appears to be on
 * and does nothing. Refused here instead, so the stored state always matches behaviour.
 *
 * Takes effect on NEWLY BUILT routes. Steps already pending keep the flag they were
 * created with (migration 123), so an approver mid-task is never asked for a field
 * that was not on their screen when they opened it.
 */
router.patch('/approval-slots/:id/payment-entry', validateBody(slotPaymentEntrySchema), async (req: Request, res: Response): Promise<void> => {
  const { id } = req.params;
  const { payment_entry } = req.body as SlotPaymentEntryBody;
  try {
    const r = await query(
      `UPDATE approval_slots
          SET payment_entry = $2
        WHERE id = $1 AND slot_type = 'SETTLEMENT'
        RETURNING id, slot_code, label_ja, slot_type, sort_order, payment_entry`,
      [id, payment_entry],
    );
    if (r.rows.length === 0) {
      /* Either no such slot, or not a SETTLEMENT one. Same answer either way: this
         slot cannot carry the setting. */
      res.status(422).json({ error: '振込予定日の入力は精算スロットにのみ設定できます' });
      return;
    }
    // Global catalog change — every open admin editor needs it, not just this browser.
    emitAll('ROUTE_CHANGED');
    res.json(r.rows[0]);
  } catch (err) {
    console.error('[admin] slot payment-entry failed:', err);
    res.status(500).json({ error: '設定の更新に失敗しました' });
  }
});

router.post('/approval-slots', validateBody(createSlotSchema), async (req: Request, res: Response): Promise<void> => {
  const { label_ja, slot_type } = req.body as CreateSlotBody;
  // slot_code prefix + sort_order band per phase. Bands keep the phases ordered
  // 稟議 → 精算 → 精算管理 → 確認 no matter what order slots are created in.
  const PHASE = {
    RINGI:      { prefix: 'ringi',      offset: 0   },
    SETTLEMENT: { prefix: 'settle',     offset: 100 },
    SETTLE_MGR: { prefix: 'settle_mgr', offset: 200 },
    CONFIRM:    { prefix: 'confirm',    offset: 300 },
  } as const;
  const phase = PHASE[slot_type as keyof typeof PHASE] ?? PHASE.CONFIRM;
  const prefix = phase.prefix;
  try {
    const r = await withTransaction(async (client) => {
      const countRes = await client.query(
        `SELECT COUNT(*) AS cnt, COALESCE(MAX(sort_order), 0) AS max_order
         FROM approval_slots WHERE slot_type = $1`,
        [slot_type],
      );
      const n         = Number((countRes.rows[0] as any).cnt) + 1;
      const maxOrder  = Number((countRes.rows[0] as any).max_order);
      const slotCode  = `${prefix}_${n}`;
      const typeOffset = phase.offset;
      const sortOrder = maxOrder > 0 ? maxOrder + 1 : typeOffset + n;
      const ins = await client.query(
        `INSERT INTO approval_slots (slot_code, label_ja, slot_type, sort_order)
         VALUES ($1, $2, $3, $4) RETURNING id, slot_code, label_ja, slot_type, sort_order`,
        [slotCode, label_ja, slot_type, sortOrder],
      );
      return ins.rows[0];
    });
    // The slot catalog is global: every admin's open editor needs the new phase/slot,
    // not just the browser that created it. Broadcast rather than target users.
    emitAll('ROUTE_CHANGED');
    res.status(201).json(r);
  } catch (err) {
    console.error('[admin] create slot failed:', err);
    res.status(500).json({ error: 'スロットの作成に失敗しました' });
  }
});

// GET /admin/approval-slots/:id/usage — impact counts before deletion
router.get('/approval-slots/:id/usage', async (req: Request, res: Response): Promise<void> => {
  try {
    const slotRes = await query(`SELECT id, slot_code, label_ja FROM approval_slots WHERE id = $1`, [req.params.id]);
    if (slotRes.rows.length === 0) { res.status(404).json({ error: 'スロットが見つかりません' }); return; }
    const slot = slotRes.rows[0] as { id: string; slot_code: string; label_ja: string };

    const [userCount, patternCount, conditionCount] = await Promise.all([
      query(`SELECT COUNT(*) AS cnt FROM user_approval_slots  WHERE slot_id        = $1`, [req.params.id]),
      query(`SELECT COUNT(*) AS cnt FROM approval_pattern_slots WHERE slot_id      = $1`, [req.params.id]),
      query(`SELECT COUNT(*) AS cnt FROM approval_conditions WHERE stop_at_slot_id = $1`, [req.params.id]),
    ]);
    res.json({
      label_ja:          slot.label_ja,
      is_system:         SYSTEM_SLOT_CODES.has(slot.slot_code),
      user_assignments:  Number((userCount.rows[0] as any).cnt),
      pattern_count:     Number((patternCount.rows[0] as any).cnt),
      condition_count:   Number((conditionCount.rows[0] as any).cnt),
    });
  } catch (err) {
    console.error('[admin] slot usage failed:', err);
    res.status(500).json({ error: '使用状況の取得に失敗しました' });
  }
});

// DELETE /admin/approval-slots/:id
// Blocks system slots. CASCADE removes: pattern_slots, user_slots, dept_slots, conditions.
// In-flight approval_steps are unaffected (slot_id not stored on steps).
router.delete('/approval-slots/:id', async (req: Request, res: Response): Promise<void> => {
  try {
    const slotRes = await query(`SELECT id, slot_code FROM approval_slots WHERE id = $1`, [req.params.id]);
    if (slotRes.rows.length === 0) { res.status(404).json({ error: 'スロットが見つかりません' }); return; }
    const slot = slotRes.rows[0] as { id: string; slot_code: string };

    if (SYSTEM_SLOT_CODES.has(slot.slot_code)) {
      res.status(403).json({ error: 'システムスロットは削除できません。パターンから外すだけにしてください。' });
      return;
    }

    let affectedUserIds: string[] = [];
    let patternCnt = 0;
    let conditionCnt = 0;
    await withTransaction(async (client) => {
      // Collect impact + affected user IDs before CASCADE removes them
      const [affectedUsersRes, patternCount, conditionCount] = await Promise.all([
        client.query(`SELECT DISTINCT user_id FROM user_approval_slots WHERE slot_id = $1`, [req.params.id]),
        client.query(`SELECT COUNT(*) AS cnt FROM approval_pattern_slots WHERE slot_id = $1`, [req.params.id]),
        client.query(`SELECT COUNT(*) AS cnt FROM approval_conditions WHERE stop_at_slot_id = $1`, [req.params.id]),
      ]);
      affectedUserIds = affectedUsersRes.rows.map((r: { user_id: string }) => r.user_id);
      patternCnt = Number((patternCount.rows[0] as any).cnt);
      conditionCnt = Number((conditionCount.rows[0] as any).cnt);

      await client.query(`DELETE FROM approval_slots WHERE id = $1`, [req.params.id]);
      await emitRouteChangedOutbox(client, affectedUserIds); // durable, commits with the delete
    });

    for (const uid of affectedUserIds) void invalidateUserChainPreviews(uid); // clear server cache post-commit
    emitAll('ROUTE_CHANGED'); // catalog shrank — refresh every admin's editor too

    res.json({
      message: 'スロットを削除しました',
      removed: { user_assignments: affectedUserIds.length, patterns: patternCnt, conditions: conditionCnt },
    });
  } catch (err) {
    console.error('[admin] delete slot failed:', err);
    res.status(500).json({ error: 'スロットの削除に失敗しました' });
  }
});

// ─── Bulk slot operations ─────────────────────────────────────────────────────

router.post('/approval-slots/bulk-update', validateBody(bulkUpdateSlotSchema), async (req: Request, res: Response): Promise<void> => {
  const { department_id, slot_id, approver_id } = req.body as BulkUpdateSlotBody;
  try {
    let userIds: string[] = [];
    let updatedCount = 0;
    await withTransaction(async (client) => {
      const usersRes = await client.query(
        `SELECT id FROM users WHERE department_id = $1 AND is_active = TRUE AND deleted_at IS NULL`,
        [department_id],
      );
      userIds = usersRes.rows.map((r: { id: string }) => r.id);
      if (userIds.length === 0) return;

      const r = await client.query(
        `INSERT INTO user_approval_slots (user_id, slot_id, approver_id, updated_by)
         SELECT unnest($1::uuid[]), $2, $3, $4
         ON CONFLICT (user_id, slot_id) DO UPDATE
           SET approver_id = EXCLUDED.approver_id, updated_by = EXCLUDED.updated_by`,
        [userIds, slot_id, approver_id, req.user!.id],
      );
      updatedCount = r.rowCount ?? 0;
      await emitRouteChangedOutbox(client, userIds);
    });
    for (const uid of userIds) void invalidateUserChainPreviews(uid);
    res.json({ updated_count: updatedCount });
  } catch (err) {
    console.error('[admin] bulk-update slots failed:', err);
    res.status(500).json({ error: '一括更新に失敗しました' });
  }
});

router.post('/approval-slots/replace-approver', validateBody(replaceApproverSchema), async (req: Request, res: Response): Promise<void> => {
  const { from_user_id, to_user_id, slot_id, dry_run } = req.body as ReplaceApproverBody;
  try {
    // Preview: report impact without mutating. slot_count = future submissions
    // affected; pending_step_count = in-flight approvals that stay with the old
    // approver (frozen by design — replacement only changes future routes).
    if (dry_run) {
      const [slotRes, stepRes] = await Promise.all([
        slot_id
          ? query(`SELECT COUNT(*)::int AS cnt FROM user_approval_slots WHERE approver_id = $1 AND slot_id = $2`, [from_user_id, slot_id])
          : query(`SELECT COUNT(*)::int AS cnt FROM user_approval_slots WHERE approver_id = $1`, [from_user_id]),
        query(`SELECT COUNT(*)::int AS cnt FROM approval_steps WHERE approver_id = $1 AND status = 'PENDING'`, [from_user_id]),
      ]);
      res.json({ slot_count: slotRes.rows[0].cnt, pending_step_count: stepRes.rows[0].cnt });
      return;
    }

    let updatedCount = 0;
    let affectedOwners: string[] = [];
    await withTransaction(async (client) => {
      // Capture affected slot owners BEFORE the update — once approver_id is
      // rewritten (esp. to NULL) we can no longer find them by from_user_id.
      const owners = slot_id
        ? await client.query(
            `SELECT DISTINCT user_id FROM user_approval_slots WHERE approver_id = $1 AND slot_id = $2`,
            [from_user_id, slot_id],
          )
        : await client.query(
            `SELECT DISTINCT user_id FROM user_approval_slots WHERE approver_id = $1`,
            [from_user_id],
          );
      affectedOwners = (owners.rows as { user_id: string }[]).map(r => r.user_id);

      const base = `UPDATE user_approval_slots SET approver_id = $1, updated_by = $2 WHERE approver_id = $3`;
      const r = slot_id
        ? await client.query(`${base} AND slot_id = $4`, [to_user_id, req.user!.id, from_user_id, slot_id])
        : await client.query(base, [to_user_id, req.user!.id, from_user_id]);
      updatedCount = r.rowCount ?? 0;
      await emitRouteChangedOutbox(client, affectedOwners);
    });
    for (const userId of affectedOwners) void invalidateUserChainPreviews(userId);
    res.json({ updated_count: updatedCount });
  } catch (err) {
    console.error('[admin] replace-approver failed:', err);
    res.status(500).json({ error: '一括置き換えに失敗しました' });
  }
});

export default router;
