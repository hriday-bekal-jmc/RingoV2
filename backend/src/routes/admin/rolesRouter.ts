import { Router, Request, Response } from 'express';
import crypto from 'crypto';
import { query, withTransaction } from '../../config/db';
import { getJsonCache, setJsonCache } from '../../services/cache';
import { validateBody } from '../../middlewares/validate';
import {
  ADMIN_REF_CACHE_TTL_SEC,
  adminRefCacheKey,
  invalidateAdminReferenceCache,
} from '../../services/adminReferenceCache';
import {
  createRoleSchema, type CreateRoleBody,
  updateRoleSchema, type UpdateRoleBody,
} from '../../schemas/adminSchemas';
import type pg from 'pg';

const router = Router();

// ─── Roles ─────────────────────────────────────────────────────────────────────
// Rename + create + delete-if-unused, mirroring departments (see
// departmentsRouter.ts) — an admin creates a role here with just a label, then
// configures its capabilities (submit/approve/settle/admin + nav pages) in the
// existing Permissions tab, which already reads role_permissions dynamically.
//
// is_system roles (the 12 seeded in migration 076) can be relabeled but not
// deleted — they're load-bearing (approval-chain escalation, allowance rates,
// approver-role matching all reference the CODE, not the label).
//
// No requireSuperAdmin here deliberately: per capabilities.ts, "ROLE TIER IS
// GONE" (migration 104) — role code grants no capability any more, all grants
// live in user_capability_overrides (which IS requireSuperAdmin-gated, see
// usersRouter.ts PUT /users/:id/capability-overrides). A delegated (can_admin)
// user can rename/reorder/delete a role LABEL here but cannot grant themselves
// or anyone else any capability through this surface. Do not "fix" this by
// adding requireSuperAdmin — that would just lock ordinary admins out of
// relabeling roles for no security gain.

router.get('/roles', async (_req: Request, res: Response): Promise<void> => {
  try {
    const cacheKey = adminRefCacheKey('roles');
    const cached = await getJsonCache<unknown[]>(cacheKey);
    if (cached) { res.json(cached); return; }

    const result = await query(
      `SELECT code, label_ja, label_en, is_system,
              (SELECT COUNT(*)::int FROM users WHERE role = roles.code) AS user_count
       FROM roles ORDER BY sort_order NULLS LAST, created_at ASC`,
    );
    void setJsonCache(cacheKey, result.rows, ADMIN_REF_CACHE_TTL_SEC);
    res.json(result.rows);
  } catch (err) {
    console.error('[admin] roles list failed:', err);
    res.status(500).json({ error: 'ロール一覧の取得に失敗しました' });
  }
});

// PUT /roles/reorder — persist a new manual order (codes in desired order).
router.put('/roles/reorder', async (req: Request, res: Response): Promise<void> => {
  const codes = (req.body as { codes?: unknown }).codes;
  if (!Array.isArray(codes) || codes.some((x) => typeof x !== 'string')) {
    res.status(400).json({ error: 'codes (string[]) required' }); return;
  }
  try {
    await query(
      `UPDATE roles r SET sort_order = t.ord
       FROM unnest($1::text[]) WITH ORDINALITY AS t(code, ord)
       WHERE t.code = r.code`,
      [codes],
    );
    void invalidateAdminReferenceCache('roles');
    res.json({ message: '並び順を更新しました' });
  } catch (err) {
    console.error('[admin] role reorder failed:', err);
    res.status(500).json({ error: '並び順の更新に失敗しました' });
  }
});

// Opaque internal code — admin only ever types the label. Matches
// generateDeptCode()'s reasoning: nothing in the app displays this value.
function generateRoleCode(): string {
  return `ROLE_${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
}

router.post('/roles', validateBody(createRoleSchema), async (req: Request, res: Response): Promise<void> => {
  const { label_ja } = req.body as CreateRoleBody;
  const code = generateRoleCode();
  try {
    const result = await withTransaction(async (client: pg.PoolClient) => {
      // label_en mirrors label_ja — English display comes from an i18n
      // dictionary key (role_<CODE>) a developer adds when needed, not this
      // field. It only exists as a graceful fallback for languages without one.
      const r = await client.query(
        `INSERT INTO roles (code, label_ja, label_en, is_system)
         VALUES ($1, $2, $2, FALSE)
         RETURNING code, label_ja, label_en, is_system`,
        [code, label_ja],
      );
      // Default capabilities: submit-only (like MEMBER) — admin adjusts in the
      // Permissions tab. Without this row the role would work but show as
      // "no permissions configured" until an admin visits that tab first.
      await client.query(
        `INSERT INTO role_permissions (role, can_submit, can_approve, can_settle, can_admin, nav_pages)
         VALUES ($1, TRUE, FALSE, FALSE, FALSE, ARRAY['/dashboard', '/history'])`,
        [code],
      );
      return r.rows[0];
    });
    await query(
      `INSERT INTO audit_logs (actor_id, action, entity_type, entity_id, metadata)
       VALUES ($1, 'ROLE_CREATE', 'role', $2, $3::jsonb)`,
      [req.user!.id, code, JSON.stringify({ label_ja })],
    );
    void invalidateAdminReferenceCache('roles');
    res.status(201).json({ ...result, user_count: 0 });
  } catch (err: unknown) {
    const e = err as { code?: string };
    if (e.code === '23505') { res.status(409).json({ error: 'このロール名は既に使用されています' }); return; }
    console.error('[admin] role create failed:', err);
    res.status(500).json({ error: 'ロールの作成に失敗しました' });
  }
});

router.patch('/roles/:code', validateBody(updateRoleSchema), async (req: Request, res: Response): Promise<void> => {
  const { label_ja } = req.body as UpdateRoleBody;
  try {
    // label_en re-mirrors label_ja for CUSTOM roles only (they never had a real
    // English label to begin with — see the create handler). System roles keep
    // their seeded English label untouched; renaming their Japanese label here
    // must not clobber it, even though i18n normally takes priority anyway.
    const result = await query(
      `UPDATE roles
          SET label_ja = $1,
              label_en = CASE WHEN is_system THEN label_en ELSE $1 END
        WHERE code = $2
        RETURNING code, label_ja, label_en, is_system`,
      [label_ja, req.params.code],
    );
    if (result.rows.length === 0) { res.status(404).json({ error: 'ロールが見つかりません' }); return; }
    await query(
      `INSERT INTO audit_logs (actor_id, action, entity_type, entity_id, metadata)
       VALUES ($1, 'ROLE_UPDATE', 'role', $2, $3::jsonb)`,
      [req.user!.id, req.params.code, JSON.stringify({ label_ja })],
    );
    void invalidateAdminReferenceCache('roles');
    res.json(result.rows[0]);
  } catch (err: unknown) {
    const e = err as { code?: string };
    if (e.code === '23505') { res.status(409).json({ error: 'このロール名は既に使用されています' }); return; }
    console.error('[admin] role update failed:', err);
    res.status(500).json({ error: 'ロールの更新に失敗しました' });
  }
});

// Delete only a custom (non-system) role with zero users currently assigned —
// same "delete needs a member-migration step" guard as everywhere else in the
// admin panel (form templates, etc.), just enforced up front instead of by FK error.
router.delete('/roles/:code', async (req: Request, res: Response): Promise<void> => {
  try {
    const roleRow = await query(`SELECT is_system FROM roles WHERE code = $1`, [req.params.code]);
    if (roleRow.rows.length === 0) { res.status(404).json({ error: 'ロールが見つかりません' }); return; }
    if (roleRow.rows[0].is_system) {
      res.status(403).json({ error: 'このロールは標準ロールのため削除できません' });
      return;
    }
    const userCount = await query(`SELECT COUNT(*)::int AS n FROM users WHERE role = $1`, [req.params.code]);
    if (userCount.rows[0].n > 0) {
      res.status(409).json({ error: `このロールは ${userCount.rows[0].n} 名のユーザーに割り当てられているため削除できません` });
      return;
    }
    await withTransaction(async (client: pg.PoolClient) => {
      await client.query(`DELETE FROM role_permissions WHERE role = $1`, [req.params.code]);
      await client.query(`DELETE FROM allowance_rates WHERE role = $1`, [req.params.code]);
      await client.query(`DELETE FROM roles WHERE code = $1`, [req.params.code]);
    });
    void invalidateAdminReferenceCache('roles');
    res.json({ message: 'ロールを削除しました' });
  } catch (err) {
    console.error('[admin] role delete failed:', err);
    res.status(500).json({ error: 'ロールの削除に失敗しました' });
  }
});

export default router;
