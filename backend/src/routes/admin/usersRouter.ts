import { Router, Request, Response } from 'express';
import argon2 from 'argon2';
import { query, withTransaction, pool } from '../../config/db';
import { invalidateUserStateCache, requireSuperAdmin, isAdminUser } from '../../middlewares/authMiddleware';
import { insertOutboxEvent } from '../../services/eventOutbox';
import { writeAudit, diffFields } from '../../services/auditLog';
import { SUPER_ADMIN_EMAILS, MASTER_ADMIN_EMAILS } from '../../config/env';
import { invalidateAdminReferenceCache } from '../../services/adminReferenceCache';
import { validateBody } from '../../middlewares/validate';
import { isValidGChatWebhook } from '../../services/gchatService';
import { invalidateUserChainPreviews, emitRouteChangedOutbox } from '../applicationRoutes';
import {
  createUserSchema, type CreateUserBody,
  updateUserSchema, type UpdateUserBody,
  upsertUserSlotsSchema, type UpsertUserSlotsBody,
  copyFromUserSchema, type CopyFromUserBody,
} from '../../schemas/adminSchemas';

const router = Router();

async function hasOtherActiveAdmin(userId: string): Promise<boolean> {
  const r = await query(
    `SELECT EXISTS (
       SELECT 1 FROM users
       WHERE id <> $1
         AND is_active = TRUE
         AND (is_admin = TRUE OR lower(email) = ANY($2::text[]))
     ) AS ok`,
    [userId, [...SUPER_ADMIN_EMAILS]],
  );
  return Boolean(r.rows[0]?.ok);
}

// Must match the CHECK constraint in migration 088 and Capability in
// services/capabilities.ts.
/* All six. can_submit was missing, so the endpoint answered
   400 Invalid capabilities: can_submit even after the DB constraint allowed it
   (migration 104) — the capability lived only on the role and could not be
   expressed per user at all. Page access is on users.nav_pages, handled by the
   user PATCH rather than here, because it is a list and not a tri-state. */
const VALID_CAPABILITIES = new Set([
  'can_submit', 'can_approve', 'can_settle', 'can_admin', 'can_view_all', 'can_approve_all',
]);

// ─── Users ────────────────────────────────────────────────────────────────────

router.get('/users', async (_req: Request, res: Response): Promise<void> => {
  try {
    const result = await query(`
      SELECT u.id, u.full_name, u.email, u.role,
             (u.is_admin OR lower(u.email) = ANY($1::text[])) AS is_admin,
             u.is_active, u.department_id,
             u.avatar_url,
             u.notify_email, u.notify_gchat, u.gchat_webhook_url,
             u.daily_allowance_rate, u.nav_pages, u.kot_employee_code, u.commuter_pass,
             d.name AS department_name,
             u.work_location_id, w.name AS work_location_name
      FROM users u
      LEFT JOIN departments d ON u.department_id = d.id
      LEFT JOIN work_locations w ON w.id = u.work_location_id
      WHERE u.deleted_at IS NULL
      ORDER BY u.created_at DESC, u.id
    `, [[...SUPER_ADMIN_EMAILS]]);
    res.json(result.rows);
  } catch (err) {
    console.error('[admin] users list failed:', err);
    res.status(500).json({ error: 'ユーザー一覧の取得に失敗しました' });
  }
});

/**
 * A delegated admin (管理者パネルアクセス) must not modify an account that holds MORE
 * privilege than they do — otherwise they could set a full admin's email or password and
 * sign in as them. Covers every write under /users/:id (profile, slots, 日当, notifications).
 */
router.use('/users/:id', async (req: Request, res: Response, next) => {
  if (req.method === 'GET' || isAdminUser(req.user)) { next(); return; }
  try {
    const t = await query(`SELECT email, is_admin FROM users WHERE id = $1`, [req.params.id]);
    const row = t.rows[0] as { email: string; is_admin: boolean } | undefined;
    const email = String(row?.email ?? '').toLowerCase();
    if (row && (row.is_admin || SUPER_ADMIN_EMAILS.has(email) || MASTER_ADMIN_EMAILS.has(email))) {
      res.status(403).json({ error: '管理者アカウントの変更は管理者のみ実行できます' });
      return;
    }
  } catch { /* malformed id etc.: the route itself answers */ }
  next();
});

/**
 * Only a true admin may grant/revoke the admin flag. A delegated admin
 * (can_admin) can manage users but must not be able to mint admins — otherwise
 * the delegation boundary is decorative. Returns true if the request was rejected.
 */
function blockedAdminFlagChange(req: Request, res: Response, wants: boolean | undefined): boolean {
  if (wants === undefined) return false;
  if (isAdminUser(req.user)) return false;
  res.status(403).json({ error: '管理者権限の付与・変更は管理者のみ実行できます' });
  return true;
}

router.post('/users', validateBody(createUserSchema), async (req: Request, res: Response): Promise<void> => {
  const { full_name, email, role, is_admin, department_id, work_location_id, password, is_active,
          daily_allowance_rate, nav_pages, kot_employee_code } = req.body as CreateUserBody;
  if (is_admin && blockedAdminFlagChange(req, res, is_admin)) return;
  try {
    const hash = password ? await argon2.hash(password) : null;
    /* 日当 comes from the form. Omitting it falls to the column DEFAULT (2000,
       migration 103) rather than to the role's rate — the role has no say in pay
       any more, and the column is NOT NULL so there is no NULL to worry about. */
    const dailyRate: number = daily_allowance_rate ?? 2000;

    /* RETURNING id: the create modal now also sets capability overrides, the
       approval route and notification prefs, and each of those is its own
       :id-scoped endpoint. Without the id the client had to refetch the user list
       and match on email to find the row it had just made. */
    const created = await query(
      `INSERT INTO users (full_name, email, role, is_admin, department_id, password_hash, is_active,
                          daily_allowance_rate, nav_pages, work_location_id, kot_employee_code)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9,
               /* No 勤務地 means a 通勤手当 cap of 0, not "unlimited" — so a new
                  account falls back to the cheapest location rather than to NULL,
                  the same reasoning migration 113 used for the backfill. */
               COALESCE($10, (SELECT id FROM work_locations ORDER BY cap_yen, sort_order LIMIT 1)),
               /* Empty becomes NULL, not '': the partial unique index would otherwise
                  reject the second account created with the field left blank. */
               $11)
       RETURNING id`,
      /* A new account with no pages would log in to an empty app, so an unspecified
         list falls back to the dashboard — the floor every role in this database
         already grants. Not the role's page list: the role is a label now. */
      [full_name, email.toLowerCase().trim(), role, is_admin ?? false, department_id ?? null, hash,
       is_active ?? true, dailyRate, nav_pages ?? ['/dashboard'], work_location_id ?? null,
       (kot_employee_code ?? '').trim() || null],
    );
    await writeAudit({
      action: 'USER_CREATE', entityType: 'user', entityId: created.rows[0].id as string,
      metadata: { full_name, email: email.toLowerCase().trim(), is_admin: is_admin ?? false, nav_pages: nav_pages ?? ['/dashboard'] },
    }, req);
    void invalidateAdminReferenceCache('users', 'routes');
    res.status(201).json({ id: created.rows[0].id as string, message: 'ユーザーを作成しました' });
  } catch (err: unknown) {
    const e = err as { code?: string; message?: string };
    if (e.code === '23505') { res.status(409).json({ error: 'このメールアドレスは既に使用されています' }); return; }
    if (e.code === '23503') { res.status(400).json({ error: `無効なロール: ${role}` }); return; }
    console.error('[admin] user create failed:', err);
    res.status(500).json({ error: 'ユーザーの作成に失敗しました' });
  }
});

router.patch('/users/:id', validateBody(updateUserSchema), async (req: Request, res: Response): Promise<void> => {
  const { id } = req.params;
  const { full_name, email, role, is_admin, department_id, work_location_id, password, is_active,
          daily_allowance_rate, nav_pages, kot_employee_code, commuter_pass } = req.body as UpdateUserBody;

  try {
    // ─── SUPER ADMIN SAFEGUARD ───
    const targetRes = await query(`SELECT email FROM users WHERE id = $1`, [id]);
    if (targetRes.rows.length > 0) {
      const targetEmail = targetRes.rows[0].email;
      if (SUPER_ADMIN_EMAILS.has(String(targetEmail).toLowerCase())) {
        if (is_active === false) {
          res.status(403).json({ error: 'システム管理者のアカウントは無効化できません。' });
          return;
        }
        if (is_admin === false) {
          res.status(403).json({ error: 'システム管理者の権限（ロール）は変更できません。' });
          return;
        }
      }
    }

    const beforeRes = await query(
      `SELECT full_name, email, role, is_admin, department_id, is_active,
              daily_allowance_rate, work_location_id, nav_pages, kot_employee_code, commuter_pass
         FROM users WHERE id = $1`,
      [id],
    );
    const before = beforeRes.rows[0] as {
      full_name: string; email: string; role: string; is_admin: boolean;
      department_id: string | null; is_active: boolean;
    } | undefined;
    if (!before) {
      res.status(404).json({ error: 'User not found' });
      return;
    }
    /* The edit modal always sends is_admin / is_active. Compare with the current value:
       an unchanged flag is not a change, and rejecting it used to make every save by a
       delegated admin fail. 有効/無効 is a delete in disguise, so it is admin-only too. */
    if (is_admin !== undefined && is_admin !== before.is_admin && blockedAdminFlagChange(req, res, is_admin)) return;
    if (is_active !== undefined && is_active !== before.is_active && !isAdminUser(req.user)) {
      res.status(403).json({ error: '有効・無効の切り替えは管理者のみ実行できます' });
      return;
    }
    const roleChanged       = before && role !== undefined && before.role !== role;
    const adminChanged      = before && is_admin !== undefined && before.is_admin !== is_admin;
    const activationChanged = before && is_active !== undefined && before.is_active !== is_active;
    const passwordChanged   = !!password;
    const bumpTokenVersion  = roleChanged || adminChanged || activationChanged || passwordChanged;
    const demotingAdmin     = before.is_admin && (is_admin === false || is_active === false);

    const passwordHash = password ? await argon2.hash(password) : null;

    const params: unknown[] = [
      full_name ?? before.full_name,
      email?.toLowerCase().trim() ?? before.email,
      role ?? before.role,
      is_admin ?? before.is_admin,
      department_id === undefined ? before.department_id : department_id ?? null,
      is_active ?? before.is_active,
    ];
    let q = `UPDATE users SET full_name=$1, email=$2, role=$3, is_admin=$4, department_id=$5, is_active=$6`;
    /* Only written when the caller actually sent it, so a PATCH that touches the
       name cannot blank someone's 日当 by omission. */
    if (daily_allowance_rate !== undefined) {
      params.push(daily_allowance_rate);
      q += `, daily_allowance_rate=$${params.length}`;
    }
    /* Same omission rule: a PATCH that renames someone must not clear their 勤務地
       and silently drop their 通勤手当 cap to 0. */
    if (work_location_id !== undefined) {
      params.push(work_location_id ?? null);
      q += `, work_location_id=$${params.length}`;
    }
    /* Page access. Same omission rule: absent means "leave it alone", NOT "revoke
       every page" — a PATCH that renames someone must not lock them out of the app.
       An explicit empty array is a real instruction and is honoured. */
    if (nav_pages !== undefined) {
      params.push(nav_pages);
      q += `, nav_pages=$${params.length}`;
    }
    /* Same omission rule as the fields above: absent means "leave it alone".
       An explicit empty string is a real instruction — "unlink from KOT" — and
       becomes NULL, because '' would collide on the unique index the moment a
       second user was also unlinked that way. */
    if (kot_employee_code !== undefined) {
      params.push((kot_employee_code ?? '').trim() || null);
      q += `, kot_employee_code=$${params.length}`;
    }
    /* 定期区間: absent = leave alone, null = clear (same omission rule). */
    if (commuter_pass !== undefined) {
      params.push(commuter_pass ? JSON.stringify(commuter_pass) : null);
      q += `, commuter_pass=$${params.length}::jsonb`;
    }
    if (passwordHash) {
      params.push(passwordHash);
      q += `, password_hash=$${params.length}`;
    }
    if (bumpTokenVersion) {
      q += `, token_version = token_version + 1`;
    }
    q += ` WHERE id=$${params.length + 1}`;
    params.push(id);

    try {
      await withTransaction(async (client) => {
        if (demotingAdmin) {
          await client.query(`SELECT pg_advisory_xact_lock(hashtext('ringo-admin-guard'))`);
          const others = await client.query(
            `SELECT 1 FROM users WHERE is_admin = TRUE AND is_active = TRUE AND id != $1 LIMIT 1`,
            [id],
          );
          if (others.rowCount === 0) {
            throw Object.assign(new Error('At least one active admin is required'), { status: 409 });
          }
        }
        await client.query(q, params);
        /* 監査ログ, in the same transaction as the change. Password: the fact, never the value. */
        const changes: Record<string, unknown> = diffFields(before as unknown as Record<string, unknown>, {
          full_name, email: email?.toLowerCase().trim(), role, is_admin, department_id, is_active,
          daily_allowance_rate, work_location_id, nav_pages,
          kot_employee_code: kot_employee_code === undefined ? undefined : ((kot_employee_code ?? '').trim() || null),
          commuter_pass,
        });
        if (passwordChanged) changes.password = { from: '•••', to: '変更' };
        if (adminChanged) {
          await writeAudit({ action: is_admin ? 'ADMIN_GRANTED' : 'ADMIN_REVOKED', entityType: 'user', entityId: String(id), metadata: {} }, req, client);
        }
        if (Object.keys(changes).length > 0) {
          await writeAudit({ action: 'USER_UPDATE', entityType: 'user', entityId: String(id), metadata: { changes } }, req, client);
        }
        /* A role change used to overwrite daily_allowance_rate from allowance_rates,
           which silently threw away a per-user 日当 the admin had just set. Now that
           the rate is edited per user, the role has no say in it. */
        /* Page access changed → push, even when nothing bumped the token. nav_pages
           is not in the JWT; it reaches the client through /auth/me, and the client
           only refetches that on this event (otherwise: tab focus, or the 30-minute
           backstop poll). Without it an admin removes a page and the user keeps
           seeing it in their sidebar until they switch tabs. */
        if (bumpTokenVersion || nav_pages !== undefined) {
          await insertOutboxEvent(client, {
            event_type:         'user-state-changed',
            entity_type:        'user',
            entity_id:          String(id),
            recipient_user_ids: [String(id)],
            payload:            { reason: 'profile-updated' },
          });
        }
      });
    } catch (txErr) {
      const te = txErr as { status?: number; message?: string };
      if (te.status === 409) { res.status(409).json({ error: te.message }); return; }
      throw txErr;
    }

    await invalidateUserStateCache(String(id));
    void invalidateAdminReferenceCache('users', 'routes');
    res.json({ message: 'ユーザーを更新しました' });
  } catch (err: unknown) {
    const e = err as { code?: string };
    if (e.code === '23505') { res.status(409).json({ error: 'このメールアドレスは既に使用されています' }); return; }
    if (e.code === '23503') { res.status(400).json({ error: `無効なロール: ${role}` }); return; }
    console.error('[admin] user update failed:', err);
    res.status(500).json({ error: 'ユーザーの更新に失敗しました' });
  }
});

router.delete('/users/:id', async (req: Request, res: Response): Promise<void> => {
  try {
    const targetRes = await query(`SELECT email, is_admin, is_active FROM users WHERE id = $1`, [req.params.id]);
    if (targetRes.rows.length > 0) {
      const targetEmail = targetRes.rows[0].email;
      const targetIsActiveAdmin = Boolean(targetRes.rows[0].is_admin) && Boolean(targetRes.rows[0].is_active);
      if (SUPER_ADMIN_EMAILS.has(String(targetEmail).toLowerCase())) {
        res.status(403).json({ error: 'システム管理者のアカウントは削除できません。' });
        return;
      }
      if (targetIsActiveAdmin) {
        const otherAdminExists = await hasOtherActiveAdmin(String(req.params.id));
        if (!otherAdminExists) {
          res.status(409).json({ error: 'At least one active admin is required' });
          return;
        }
      }
    }

    const [pendingSteps, slotAssignments] = await Promise.all([
      query(
        `SELECT a.application_number, ast.label, ast.stage
         FROM approval_steps ast
         JOIN applications a ON a.id = ast.application_id
         WHERE ast.approver_id = $1 AND ast.status = 'PENDING'
         ORDER BY a.created_at DESC LIMIT 50`,
        [req.params.id],
      ),
      query(
        `SELECT owner.full_name AS owner_name, s.label_ja AS slot_label
         FROM user_approval_slots uas
         JOIN users owner ON owner.id = uas.user_id AND owner.is_active = TRUE
         JOIN approval_slots s ON s.id = uas.slot_id
         WHERE uas.approver_id = $1`,
        [req.params.id],
      ),
    ]);
    if (pendingSteps.rows.length > 0 || slotAssignments.rows.length > 0) {
      res.status(409).json({
        error:            'slot_and_step_assignments',
        pending_steps:    pendingSteps.rows,
        slot_assignments: slotAssignments.rows,
      });
      return;
    }

    if (req.query.hard === 'true') {
      await query(
        `UPDATE users
         SET deleted_at    = NOW(),
             is_active     = FALSE,
             token_version = token_version + 1,
             email         = 'deleted_' || id::text,
             full_name     = '削除済みユーザー',
             password_hash = NULL,
             avatar_url    = NULL
         WHERE id = $1`,
        [req.params.id],
      );
    } else {
      await query(
        `UPDATE users SET is_active = FALSE, token_version = token_version + 1 WHERE id = $1`,
        [req.params.id],
      );
    }
    await writeAudit({
      action: 'USER_DELETE', entityType: 'user', entityId: String(req.params.id),
      metadata: { hard: req.query.hard === 'true', email: targetRes.rows[0]?.email ?? null },
    }, req);
    await invalidateUserStateCache(String(req.params.id));
    // Also refresh the ADMIN side: invalidateUserStateCache only reaches the affected user,
    // so another admin's open 権限 tab kept showing the pre-change toggles.
    void invalidateAdminReferenceCache('users');
    await withTransaction(async (client) => {
      await insertOutboxEvent(client, {
        event_type:         'user-state-changed',
        entity_type:        'user',
        entity_id:          String(req.params.id),
        recipient_user_ids: [String(req.params.id)],
        payload:            { reason: 'deactivated' },
      });
    });
    void invalidateAdminReferenceCache('users', 'routes');
    res.json({ message: 'ユーザーを削除/無効化しました' });
  } catch (err) {
    console.error('[admin] user delete failed:', err);
    res.status(500).json({ error: 'ユーザーの削除に失敗しました' });
  }
});

// ─── User Notification Settings ──────────────────────────────────────────────

router.patch('/users/:id/notifications', async (req: Request, res: Response): Promise<void> => {
  const targetId = String(req.params.id);
  const { notify_email, notify_gchat, gchat_webhook_url } = req.body as {
    notify_email?: boolean;
    notify_gchat?: boolean;
    gchat_webhook_url?: string | null;
  };

  if (gchat_webhook_url !== undefined && gchat_webhook_url !== null && gchat_webhook_url !== '') {
    if (!isValidGChatWebhook(gchat_webhook_url)) {
      res.status(400).json({ error: 'Google Chat Webhook URLが無効です。https://chat.googleapis.com/ で始まる必要があります。' });
      return;
    }
  }

  try {
    const r = await pool.query(
      `UPDATE users
       SET notify_email      = COALESCE($1, notify_email),
           notify_gchat      = COALESCE($2, notify_gchat),
           /* $5 says whether the caller SENT the field at all, which is the only way
              to tell "leave it alone" from "clear it". Keyed on $3 IS NOT NULL, an
              empty box could never be saved: '' became NULL, NULL meant untouched,
              and the old webhook came straight back. */
           gchat_webhook_url = CASE WHEN $5::boolean THEN $3 ELSE gchat_webhook_url END,
           updated_at        = NOW()
       WHERE id = $4 AND deleted_at IS NULL
       RETURNING id, notify_email, notify_gchat, gchat_webhook_url`,
      [
        notify_email ?? null,
        notify_gchat ?? null,
        gchat_webhook_url ? gchat_webhook_url : null,
        targetId,
        gchat_webhook_url !== undefined,
      ],
    );
    if (r.rows.length === 0) {
      res.status(404).json({ error: 'ユーザーが見つかりません' }); return;
    }

    /* Push it to the person whose settings these are. Their browser holds them in
       AuthContext (from /auth/me) and had no way to learn they changed — the admin
       screen and the user's own 通知設定 page showed different things until that
       user happened to reload. The cache drop must come first, or the /auth/me the
       event triggers just re-serves the stale copy. */
    await invalidateUserStateCache(targetId);
    void invalidateAdminReferenceCache('users');
    await withTransaction(async (client) => {
      await insertOutboxEvent(client, {
        event_type:         'user-state-changed',
        entity_type:        'user',
        entity_id:          targetId,
        recipient_user_ids: [targetId],
        payload:            { reason: 'notifications-updated' },
      });
    });
    res.json(r.rows[0]);
  } catch (err) {
    console.error('[admin] user notification update failed:', err);
    res.status(500).json({ error: '通知設定の更新に失敗しました' });
  }
});

// ─── User capability overrides ───────────────────────────────────────────────

router.get('/users/:id/capability-overrides', async (req: Request, res: Response): Promise<void> => {
  try {
    const res2 = await query(
      `SELECT capability, effect, created_at FROM user_capability_overrides WHERE user_id = $1`,
      [req.params.id],
    );
    res.json(res2.rows);
  } catch (err) {
    console.error('[admin] get overrides failed:', err);
    res.status(500).json({ error: '権限オーバーライドの取得に失敗しました' });
  }
});

// Granting capabilities is itself a privilege-escalation surface → true admin only.
router.put('/users/:id/capability-overrides', requireSuperAdmin, async (req: Request, res: Response): Promise<void> => {
  // Accepts either ['can_settle'] (legacy, = ALLOW) or
  // [{ capability: 'can_settle', effect: 'DENY' }]. DENY revokes a capability the
  // ROLE grants — the "everyone in this role except this person" case.
  type CapInput = string | { capability?: string; effect?: string };
  const raw = (req.body as { capabilities?: CapInput[] }).capabilities;
  if (!Array.isArray(raw)) {
    res.status(400).json({ error: 'capabilities must be an array' }); return;
  }
  const parsed = raw.map((c) => (typeof c === 'string'
    ? { capability: c, effect: 'ALLOW' }
    : { capability: String(c?.capability ?? ''), effect: c?.effect === 'DENY' ? 'DENY' : 'ALLOW' }));
  const capabilities = parsed.map((c) => c.capability);
  const invalid = capabilities.filter((c) => !VALID_CAPABILITIES.has(c));
  if (invalid.length > 0) {
    res.status(400).json({ error: `Invalid capabilities: ${invalid.join(', ')}` }); return;
  }

  try {
    await withTransaction(async (client) => {
      const prev = await client.query(
        `SELECT capability, effect FROM user_capability_overrides WHERE user_id = $1 ORDER BY capability`,
        [req.params.id],
      );
      await client.query(
        `DELETE FROM user_capability_overrides WHERE user_id = $1`,
        [req.params.id],
      );
      if (parsed.length > 0) {
        // ($1 = user, $2 = granted_by, then (capability, effect) pairs)
        const placeholders = parsed
          .map((_, i) => `($1, $${i * 2 + 3}, $2, $${i * 2 + 4})`)
          .join(', ');
        await client.query(
          `INSERT INTO user_capability_overrides (user_id, capability, granted_by, effect)
           VALUES ${placeholders}`,
          [req.params.id, req.user!.id, ...parsed.flatMap((c) => [c.capability, c.effect])],
        );
      }
      /* 監査ログ: per capability, from → to (none / ALLOW / DENY). */
      const was = new Map<string, string>(prev.rows.map((r: any) => [r.capability, r.effect]));
      const now = new Map<string, string>(parsed.map((c) => [c.capability, c.effect]));
      const changes: Record<string, { from: string; to: string }> = {};
      for (const cap of new Set([...was.keys(), ...now.keys()])) {
        const f = was.get(cap) ?? 'NONE', t = now.get(cap) ?? 'NONE';
        if (f !== t) changes[cap] = { from: f, to: t };
      }
      if (Object.keys(changes).length > 0) {
        await writeAudit({ action: 'PERMISSION_CHANGE', entityType: 'user', entityId: String(req.params.id), metadata: { changes } }, req, client);
      }
      /* These rows ARE the permissions now (the role tier is gone), so the client's
         menus, nav and buttons all derive from them via /auth/me. Push, or the user
         keeps the old UI until their next tab focus. Server-side is already correct:
         invalidateUserStateCache below drops the cached state. */
      await insertOutboxEvent(client, {
        event_type:         'user-state-changed',
        entity_type:        'user',
        entity_id:          String(req.params.id),
        recipient_user_ids: [String(req.params.id)],
        payload:            { reason: 'permissions-updated' },
      });
    });
    await invalidateUserStateCache(String(req.params.id));
    void invalidateAdminReferenceCache('users'); // open ユーザー管理 pages refresh live
    res.json({ capabilities: parsed });
  } catch (err) {
    // 23514 = CHECK violation. The only way to hit it here is a capability the app
    // knows about but the DB constraint doesn't — i.e. migration 088 has not been
    // applied to this environment. Say so instead of a bare 500, which looked like
    // "the toggle just won't save".
    if ((err as { code?: string }).code === '23514') {
      console.error('[admin] set overrides rejected by CHECK — migration 088 not applied?', err);
      res.status(409).json({
        error: 'この権限はデータベースに未登録です。マイグレーション 088 を適用してください。',
      });
      return;
    }
    console.error('[admin] set overrides failed:', err);
    res.status(500).json({ error: '権限オーバーライドの更新に失敗しました' });
  }
});

// ─── User approval slots ─────────────────────────────────────────────────────

router.get('/users/:id/approval-slots', async (req: Request, res: Response): Promise<void> => {
  try {
    const r = await query(
      `SELECT s.id AS slot_id, s.slot_code, s.label_ja, s.slot_type, s.sort_order,
              uas.approver_id,
              u.full_name AS approver_name, u.avatar_url AS approver_avatar
       FROM approval_slots s
       LEFT JOIN user_approval_slots uas ON uas.slot_id = s.id AND uas.user_id = $1
       LEFT JOIN users u ON u.id = uas.approver_id
       ORDER BY s.sort_order ASC`,
      [req.params.id],
    );
    res.json(r.rows);
  } catch (err) {
    console.error('[admin] user approval-slots get failed:', err);
    res.status(500).json({ error: 'ユーザーのスロット取得に失敗しました' });
  }
});

router.put('/users/:id/approval-slots', validateBody(upsertUserSlotsSchema), async (req: Request, res: Response): Promise<void> => {
  const { slots } = req.body as UpsertUserSlotsBody;
  try {
    await withTransaction(async (client) => {
      const prev = await client.query(
        `SELECT slot_id, approver_id FROM user_approval_slots WHERE user_id = $1`, [req.params.id]);
      await client.query(
        `INSERT INTO user_approval_slots (user_id, slot_id, approver_id, updated_by)
         SELECT $1, unnest($2::uuid[]), unnest($3::uuid[]), $4
         ON CONFLICT (user_id, slot_id) DO UPDATE
           SET approver_id = EXCLUDED.approver_id, updated_by = EXCLUDED.updated_by`,
        [req.params.id, slots.map(s => s.slot_id), slots.map(s => s.approver_id), req.user!.id],
      );
      await emitRouteChangedOutbox(client, [String(req.params.id)]); // durable, in-tx
      /* 監査ログ: slot label + approver names, so the row reads without lookups. */
      const was = new Map<string, string | null>(prev.rows.map((r: any) => [String(r.slot_id), r.approver_id ?? null]));
      const changed = slots.filter((s) => (was.get(s.slot_id) ?? null) !== (s.approver_id ?? null));
      if (changed.length > 0) {
        const names = await client.query(
          `SELECT id::text, full_name AS name FROM users WHERE id = ANY($1::uuid[])
           UNION ALL SELECT id::text, label_ja FROM approval_slots WHERE id = ANY($2::uuid[])`,
          [changed.flatMap((s) => [s.approver_id, was.get(s.slot_id)]).filter(Boolean), changed.map((s) => s.slot_id)],
        );
        const n = new Map<string, string>(names.rows.map((r: any) => [r.id, r.name]));
        const changes: Record<string, { from: string | null; to: string | null }> = {};
        for (const s of changed) {
          const from = was.get(s.slot_id) ?? null;
          changes[n.get(s.slot_id) ?? s.slot_id] = { from: from ? (n.get(from) ?? from) : null, to: s.approver_id ? (n.get(s.approver_id) ?? s.approver_id) : null };
        }
        await writeAudit({ action: 'ROUTE_SLOTS_UPDATE', entityType: 'user', entityId: String(req.params.id), metadata: { changes } }, req, client);
      }
    });
    void invalidateUserChainPreviews(String(req.params.id));
    res.json({ message: 'スロットを更新しました' });
  } catch (err) {
    console.error('[admin] user approval-slots upsert failed:', err);
    res.status(500).json({ error: 'スロットの更新に失敗しました' });
  }
});

router.post('/users/:id/approval-slots/copy-from', validateBody(copyFromUserSchema), async (req: Request, res: Response): Promise<void> => {
  const { source_user_id, force } = req.body as CopyFromUserBody;
  try {
    let copied = 0;
    await withTransaction(async (client) => {
      const r = await client.query(
        `INSERT INTO user_approval_slots (user_id, slot_id, approver_id, updated_by)
         SELECT $1, slot_id, approver_id, $3
         FROM user_approval_slots
         WHERE user_id = $2 AND approver_id IS NOT NULL
         ON CONFLICT (user_id, slot_id) DO ${force ? 'UPDATE SET approver_id = EXCLUDED.approver_id, updated_by = EXCLUDED.updated_by' : 'NOTHING'}`,
        [req.params.id, source_user_id, req.user!.id],
      );
      copied = r.rowCount ?? 0;
      await emitRouteChangedOutbox(client, [String(req.params.id)]);
    });
    void invalidateUserChainPreviews(String(req.params.id));
    res.json({ copied });
  } catch (err) {
    console.error('[admin] copy-from-user slots failed:', err);
    res.status(500).json({ error: 'スロットのコピーに失敗しました' });
  }
});

// ─── 日当の改定（適用開始日つき） — migration 140, services/dailyRates.ts ────────────

const jstToday = (): string => new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);

router.get('/users/:id/daily-rates', async (req: Request, res: Response): Promise<void> => {
  try {
    const r = await query(
      `SELECT to_char(effective_from, 'YYYY-MM-DD') AS effective_from, amount
         FROM user_daily_rates WHERE user_id = $1 ORDER BY effective_from`,
      [req.params.id],
    );
    res.json({ today: jstToday(), rates: r.rows });
  } catch (err) {
    console.error('[admin] daily-rates fetch failed:', err);
    res.status(500).json({ error: '日当の改定履歴の取得に失敗しました' });
  }
});

router.post('/users/:id/daily-rates', async (req: Request, res: Response): Promise<void> => {
  const { effective_from, amount } = req.body as { effective_from?: unknown; amount?: unknown };
  if (typeof effective_from !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(effective_from)
      || Number.isNaN(Date.parse(`${effective_from}T00:00:00Z`))) {
    res.status(400).json({ error: '適用開始日を YYYY-MM-DD で指定してください' }); return;
  }
  if (!Number.isInteger(amount) || (amount as number) < 0 || (amount as number) > 100000) {
    res.status(400).json({ error: '日当は 0〜100,000 円の整数で指定してください' }); return;
  }
  try {
    /* Upsert on the date: correcting a mistyped future amount should not need a delete. */
    await query(
      `INSERT INTO user_daily_rates (user_id, effective_from, amount, created_by)
       VALUES ($1, $2::date, $3, $4)
       ON CONFLICT (user_id, effective_from) DO UPDATE SET amount = EXCLUDED.amount, created_by = EXCLUDED.created_by, created_at = NOW()`,
      [req.params.id, effective_from, amount, req.user!.id],
    );
    await query(
      `INSERT INTO audit_logs (actor_id, action, entity_type, entity_id, metadata)
       VALUES ($1, 'DAILY_RATE_SCHEDULED', 'user', $2, $3::jsonb)`,
      [req.user!.id, req.params.id, JSON.stringify({ effective_from, amount })],
    );
    void invalidateAdminReferenceCache('users'); // open ユーザー管理 pages refresh live
    res.json({ ok: true });
  } catch (err) {
    console.error('[admin] daily-rate save failed:', err);
    res.status(500).json({ error: '日当の改定の保存に失敗しました' });
  }
});

/* Only a FUTURE change can be removed. A rate that has taken effect is what past
   settlements were priced with; deleting it would let them be re-priced differently. */
router.delete('/users/:id/daily-rates/:date', async (req: Request, res: Response): Promise<void> => {
  const date = String(req.params.date);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) { res.status(400).json({ error: '日付が不正です' }); return; }
  if (date <= jstToday()) {
    res.status(409).json({ error: '適用済みの日当は削除できません（過去の精算の根拠のため）。新しい改定を追加してください。' });
    return;
  }
  try {
    const r = await query(`DELETE FROM user_daily_rates WHERE user_id = $1 AND effective_from = $2::date`, [req.params.id, date]);
    if ((r.rowCount ?? 0) > 0) {
      await query(
        `INSERT INTO audit_logs (actor_id, action, entity_type, entity_id, metadata)
         VALUES ($1, 'DAILY_RATE_UNSCHEDULED', 'user', $2, $3::jsonb)`,
        [req.user!.id, req.params.id, JSON.stringify({ effective_from: date })],
      );
      void invalidateAdminReferenceCache('users'); // open ユーザー管理 pages refresh live
    }
    res.json({ ok: true });
  } catch (err) {
    console.error('[admin] daily-rate delete failed:', err);
    res.status(500).json({ error: '日当の改定の削除に失敗しました' });
  }
});

export default router;
