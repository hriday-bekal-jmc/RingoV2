import { Router, Request, Response } from 'express';
import crypto from 'crypto';
import { query } from '../../config/db';
import { getJsonCache, setJsonCache } from '../../services/cache';
import { validateBody } from '../../middlewares/validate';
import {
  ADMIN_REF_CACHE_TTL_SEC,
  adminRefCacheKey,
  invalidateAdminReferenceCache,
} from '../../services/adminReferenceCache';
import {
  upsertDeptSlotsSchema, type UpsertDeptSlotsBody,
  createDepartmentSchema, type CreateDepartmentBody,
  updateDepartmentSchema, type UpdateDepartmentBody,
} from '../../schemas/adminSchemas';

const router = Router();

// ─── Departments ──────────────────────────────────────────────────────────────
// Rename + create only — no delete (departments are FK-referenced everywhere;
// deletion needs a member-migration step nobody has asked for. Not built.)

router.get('/departments', async (_req: Request, res: Response): Promise<void> => {
  try {
    const cacheKey = adminRefCacheKey('departments');
    const cached = await getJsonCache<unknown[]>(cacheKey);
    if (cached) { res.json(cached); return; }

    const result = await query(`SELECT id, name, code FROM departments ORDER BY sort_order NULLS LAST, created_at`);
    void setJsonCache(cacheKey, result.rows, ADMIN_REF_CACHE_TTL_SEC);
    res.json(result.rows);
  } catch (err) {
    res.status(500).json({ error: '部署一覧の取得に失敗しました' });
  }
});

// PUT /departments/reorder — persist a new manual order (ids in desired order).
// sort_order = 1-based position; every department list orders by it.
router.put('/departments/reorder', async (req: Request, res: Response): Promise<void> => {
  const ids = (req.body as { ids?: unknown }).ids;
  if (!Array.isArray(ids) || ids.some((x) => typeof x !== 'string')) {
    res.status(400).json({ error: 'ids (string[]) required' }); return;
  }
  try {
    await query(
      `UPDATE departments d SET sort_order = t.ord
       FROM unnest($1::uuid[]) WITH ORDINALITY AS t(id, ord)
       WHERE t.id = d.id`,
      [ids],
    );
    void invalidateAdminReferenceCache('departments');
    res.json({ message: '並び順を更新しました' });
  } catch (err) {
    console.error('[admin] department reorder failed:', err);
    res.status(500).json({ error: '並び順の更新に失敗しました' });
  }
});

// Opaque internal identifier — DB requires it (NOT NULL, UNIQUE) but nothing
// in the app reads its value. Admins never type it, so a Japanese-only office
// is never asked to invent an English code for a label nobody uses.
function generateDeptCode(): string {
  return `D${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
}

router.post('/departments', validateBody(createDepartmentSchema), async (req: Request, res: Response): Promise<void> => {
  const { name } = req.body as CreateDepartmentBody;
  try {
    const result = await query(
      `INSERT INTO departments (name, code) VALUES ($1, $2) RETURNING id, name, code`,
      [name, generateDeptCode()],
    );
    await query(
      `INSERT INTO audit_logs (actor_id, action, entity_type, entity_id, metadata)
       VALUES ($1, 'DEPARTMENT_CREATE', 'department', $2, $3::jsonb)`,
      [req.user!.id, result.rows[0].id, JSON.stringify({ name })],
    );
    void invalidateAdminReferenceCache('departments');
    res.status(201).json(result.rows[0]);
  } catch (err: unknown) {
    const e = err as { code?: string; constraint?: string };
    if (e.code === '23505') { res.status(409).json({ error: 'この部署名は既に使用されています' }); return; }
    console.error('[admin] department create failed:', err);
    res.status(500).json({ error: '部署の作成に失敗しました' });
  }
});

router.patch('/departments/:id', validateBody(updateDepartmentSchema), async (req: Request, res: Response): Promise<void> => {
  const { name } = req.body as UpdateDepartmentBody;
  try {
    const result = await query(
      `UPDATE departments SET name = $1 WHERE id = $2 RETURNING id, name, code`,
      [name, req.params.id],
    );
    if (result.rows.length === 0) { res.status(404).json({ error: '部署が見つかりません' }); return; }
    await query(
      `INSERT INTO audit_logs (actor_id, action, entity_type, entity_id, metadata)
       VALUES ($1, 'DEPARTMENT_UPDATE', 'department', $2, $3::jsonb)`,
      [req.user!.id, req.params.id, JSON.stringify({ name })],
    );
    void invalidateAdminReferenceCache('departments');
    res.json(result.rows[0]);
  } catch (err: unknown) {
    const e = err as { code?: string };
    if (e.code === '23505') { res.status(409).json({ error: 'この部署名は既に使用されています' }); return; }
    console.error('[admin] department update failed:', err);
    res.status(500).json({ error: '部署の更新に失敗しました' });
  }
});

// ─── Department approval slots ────────────────────────────────────────────────

router.get('/departments/:id/approval-slots', async (req: Request, res: Response): Promise<void> => {
  try {
    const r = await query(
      `SELECT s.id AS slot_id, s.slot_code, s.label_ja, s.slot_type, s.sort_order,
              das.approver_id,
              u.full_name AS approver_name
       FROM approval_slots s
       LEFT JOIN dept_approval_slots das ON das.slot_id = s.id AND das.department_id = $1
       LEFT JOIN users u ON u.id = das.approver_id
       ORDER BY s.sort_order ASC`,
      [req.params.id],
    );
    res.json(r.rows);
  } catch (err) {
    console.error('[admin] dept slots GET failed:', err);
    res.status(500).json({ error: '部署スロットの取得に失敗しました' });
  }
});

router.put('/departments/:id/approval-slots', validateBody(upsertDeptSlotsSchema), async (req: Request, res: Response): Promise<void> => {
  const { slots } = req.body as UpsertDeptSlotsBody;
  try {
    await query(
      `INSERT INTO dept_approval_slots (department_id, slot_id, approver_id, updated_by)
       SELECT $1, unnest($2::uuid[]), unnest($3::uuid[]), $4
       ON CONFLICT (department_id, slot_id) DO UPDATE
         SET approver_id = EXCLUDED.approver_id, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
      [req.params.id, slots.map(s => s.slot_id), slots.map(s => s.approver_id), req.user!.id],
    );
    res.json({ message: '部署スロットを保存しました' });
  } catch (err) {
    console.error('[admin] dept slots PUT failed:', err);
    res.status(500).json({ error: '部署スロットの保存に失敗しました' });
  }
});

export default router;
