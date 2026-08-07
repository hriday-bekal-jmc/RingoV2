import { Router, Request, Response } from 'express';
import { withTransaction, pool } from '../../config/db';
import { insertOutboxEvent } from '../../services/eventOutbox';
import { invalidateAdminReferenceCache } from '../../services/adminReferenceCache';
import { invalidateRolePermissionsCache } from '../../services/rolePermissionsCache';
import { validateBody } from '../../middlewares/validate';
import { updatePermissionsSchema, type UpdatePermissionsBody } from '../../schemas/adminSchemas';
import type pg from 'pg';
import { requireSuperAdmin } from '../../middlewares/authMiddleware';

const router = Router();

interface RolePermRowAdmin {
  role: string;
  can_submit: boolean;
  can_approve: boolean;
  can_settle: boolean;
  can_admin: boolean;
  nav_pages: string[];
  updated_at: Date;
}

// ─── Role Permissions ─────────────────────────────────────────────────────────

router.get('/role-permissions', async (_req: Request, res: Response): Promise<void> => {
  try {
    const result = await pool.query<RolePermRowAdmin>('SELECT * FROM role_permissions ORDER BY role');
    const data: Record<string, {
      canSubmit: boolean;
      canApprove: boolean;
      canSettle: boolean;
      canAdmin: boolean;
      navPages: string[];
    }> = {};

    for (const row of result.rows) {
      data[row.role] = {
        canSubmit:  row.can_submit,
        canApprove: row.can_approve,
        canSettle:  row.can_settle,
        canAdmin:   row.can_admin,
        navPages:   row.nav_pages,
      };
    }

    res.json(data);
  } catch (err) {
    console.error('[admin] role-permissions fetch failed:', err);
    res.status(500).json({ error: '権限情報の取得に失敗しました' });
  }
});

// Editing a role's capabilities can widen access for everyone holding it → true admin only.
router.patch('/role-permissions/:role', requireSuperAdmin, validateBody(updatePermissionsSchema), async (req: Request, res: Response): Promise<void> => {
  const role = String(req.params.role);

  // Role validity is enforced by the role_permissions_role_fkey FK to roles(code)
  // (migration 076) — an unknown role fails the INSERT below with 23503, caught
  // in the catch block. No app-level role list to keep in sync.
  if (role === 'ADMIN') {
    res.status(403).json({ error: 'システム管理者の権限は変更できません' });
    return;
  }

  const { canSubmit, canApprove, canSettle, canAdmin, navPages } = req.body as UpdatePermissionsBody;

  try {
    const { rows: allUsers } = await pool.query<{ id: string }>(
      'SELECT id FROM users WHERE is_active = TRUE',
    );
    const recipientIds = allUsers.map((u) => u.id);

    const updated = await withTransaction(async (client: pg.PoolClient) => {
      const updateRes = await client.query<RolePermRowAdmin>(
        `INSERT INTO role_permissions (role, can_submit, can_approve, can_settle, can_admin, nav_pages, updated_at)
         VALUES ($6, $1, $2, $3, $4, $5, NOW())
         ON CONFLICT (role) DO UPDATE
           SET can_submit  = EXCLUDED.can_submit,
               can_approve = EXCLUDED.can_approve,
               can_settle  = EXCLUDED.can_settle,
               can_admin   = EXCLUDED.can_admin,
               nav_pages   = EXCLUDED.nav_pages,
               updated_at  = NOW()
         RETURNING *`,
        [canSubmit, canApprove, canSettle, canAdmin, navPages, role],
      );

      await insertOutboxEvent(client, {
        event_type:         'PERMISSIONS_UPDATED',
        entity_type:        'role_permission',
        entity_id:          null,
        recipient_user_ids: recipientIds,
        payload:            { role },
      });

      return updateRes.rows[0];
    });

    invalidateRolePermissionsCache();
    // Also push: PERMISSIONS_UPDATED only refreshes the viewer's own effective
    // permissions, not another admin's open permissions table.
    void invalidateAdminReferenceCache('permissions');

    res.json({
      role:       updated.role,
      canSubmit:  updated.can_submit,
      canApprove: updated.can_approve,
      canSettle:  updated.can_settle,
      canAdmin:   updated.can_admin,
      navPages:   updated.nav_pages,
    });
  } catch (err: unknown) {
    const e = err as { code?: string };
    if (e.code === '23503') { res.status(400).json({ error: '無効なロールです' }); return; }
    console.error('[admin] role-permissions update failed:', err);
    res.status(500).json({ error: '権限の更新に失敗しました' });
  }
});

export default router;
