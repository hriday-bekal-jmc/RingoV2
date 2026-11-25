import { Router, Request, Response } from 'express';
import argon2 from 'argon2';
import jwt from 'jsonwebtoken';
import crypto from 'crypto';
import { OAuth2Client } from 'google-auth-library';
import { query, withTransaction } from '../config/db';
import {
  AUTH_PROFILE_PREFIX,
  invalidateUserStateCache,
  userCacheGen,
  setUserCacheIfCurrent,
  loadUserState,
  requireAuth,
  type JwtPayload, TokenPayload,
} from '../middlewares/authMiddleware';
import { authLimiter } from '../middlewares/rateLimit';
import { env, SUPER_ADMIN_EMAILS, MASTER_ADMIN_EMAILS } from '../config/env';
import { downloadGoogleAvatar } from './avatarRoutes';
import { getJsonCache } from '../services/cache';
import { isValidGChatWebhook, sendGChat } from '../services/gchatService';
import { invalidateAdminReferenceCache } from '../services/adminReferenceCache';
import { insertOutboxEvent } from '../services/eventOutbox';
import { writeAudit } from '../services/auditLog';

/* Auth events never block the response: a failed audit write is only logged. */
const auditAuth = (req: Request, action: string, userId: string | null, metadata: Record<string, unknown>): void => {
  writeAudit({ action, entityType: 'user', entityId: userId, actorId: action === 'LOGIN_FAILED' ? null : userId, metadata }, req)
    .catch((e) => console.error(`[audit] ${action} log failed:`, e));
};

const router = Router();
const AUTH_PROFILE_TTL_SEC = 5 * 60;
const authProfileInflight = new Map<string, Promise<Record<string, unknown> | null>>();

const COOKIE_OPTS = {
  httpOnly: true,
  secure: env.NODE_ENV === 'production',
  sameSite: 'strict' as const,
  maxAge: 7 * 24 * 60 * 60 * 1000,
};

interface UserRow {
  id: string;
  full_name: string;
  email: string;
  role: string;
  is_admin: boolean;
  department_id: string | null;
  password_hash: string | null;
  google_oauth_sub: string | null;
  is_active: boolean;
}

/**
 * 管理者代行 account logged in → audit row + Google Chat post. It is the emergency
 * account that can act on anyone's route, so a login is something people must see.
 * Never blocks or fails the login: a Chat/DB error is only logged.
 */
function notifyMasterLogin(user: { id: string; email: string; full_name?: string | null }, req: Request, method: 'password' | 'google'): void {
  if (!MASTER_ADMIN_EMAILS.has(user.email.toLowerCase())) return;
  const at = new Date().toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo' });
  const meta = { email: user.email, method, ip: req.ip, user_agent: req.get('user-agent') ?? null };
  query(
    `INSERT INTO audit_logs (actor_id, action, entity_type, entity_id, metadata)
     VALUES ($1, 'MASTER_ADMIN_LOGIN', 'user', $1, $2::jsonb)`,
    [user.id, JSON.stringify(meta)],
  ).catch((e) => console.error('[auth] master login audit failed:', e));
  if (!env.MASTER_ADMIN_LOGIN_WEBHOOK) {
    console.warn(`[auth] master admin ${user.email} logged in; MASTER_ADMIN_LOGIN_WEBHOOK not set`);
    return;
  }
  sendGChat(env.MASTER_ADMIN_LOGIN_WEBHOOK, {
    title: '管理者代行アカウントでログインしました',
    text:  `${user.full_name ?? ''} (${user.email})
日時: ${at}
方法: ${method === 'google' ? 'Google' : 'パスワード'}
IP: ${req.ip ?? '-'}`,
  }).catch((e) => console.error('[auth] master login chat failed:', e));
}

async function issueToken(
  user: Pick<UserRow, 'id' | 'email' | 'role' | 'is_admin' | 'department_id'>,
): Promise<string> {
  // Embed current token_version so future bumps revoke this token live.
  const tvRow = await query(
    `SELECT token_version, is_admin FROM users WHERE id = $1`,
    [user.id],
  );
  const tv = (tvRow.rows[0]?.token_version as number | undefined) ?? 0;
  const isAdmin = Boolean(tvRow.rows[0]?.is_admin) || user.is_admin || SUPER_ADMIN_EMAILS.has(user.email.toLowerCase());
  const payload: TokenPayload = {
    id:            user.id,
    email:         user.email,
    role:          user.role,
    is_admin:      isAdmin,
    department_id: user.department_id,
    tv,
  };
  /* Do NOT write user_state here. It used to be seeded with a PARTIAL state (no
     cap_overrides), so for the 60s TTL after every login the server treated the user
     as having no per-user grants: a 管理者パネルアクセス / 精算管理 user got 403 on
     every admin / accounting call until the entry expired ("works after a while").
     Drop both cached entries instead; the first request loads the full state. */
  await invalidateUserStateCache(user.id);
  return jwt.sign(payload, process.env.JWT_SECRET as string, { expiresIn: '7d' });
}

async function loadAuthProfile(userId: string): Promise<Record<string, unknown> | null> {
  const key = `${AUTH_PROFILE_PREFIX}:${userId}`;
  const cached = await getJsonCache<Record<string, unknown>>(key);
  if (cached) return cached;

  const inflight = authProfileInflight.get(userId);
  if (inflight) return inflight;

  const loadPromise = (async (): Promise<Record<string, unknown> | null> => {
    const gen = await userCacheGen(userId);
    const [profileRes, overridesRes] = await Promise.all([
      query(
        `SELECT u.id, u.full_name, u.email, u.role, u.is_admin, u.department_id, u.avatar_url,
                u.daily_allowance_rate AS daily_allowance_rate,
                u.commuter_pass,
                u.nav_pages,
                d.name AS department_name,
                u.notify_email, u.notify_gchat, u.gchat_webhook_url
         FROM users u
         LEFT JOIN departments d ON u.department_id = d.id
         WHERE u.id = $1 AND u.is_active = TRUE`,
        [userId],
      ),
      query(
        `SELECT capability, effect FROM user_capability_overrides WHERE user_id = $1`,
        [userId],
      ),
    ]);
    const user = profileRes.rows[0] as Record<string, unknown> | undefined;
    if (!user) return null;
    // Split by effect so the client mirrors the server's precedence (deny wins).
    user.cap_overrides = overridesRes.rows.filter((r: any) => r.effect !== 'DENY').map((r: any) => r.capability as string);
    user.cap_denies    = overridesRes.rows.filter((r: any) => r.effect === 'DENY').map((r: any) => r.capability as string);
    await setUserCacheIfCurrent(userId, gen, key, user, AUTH_PROFILE_TTL_SEC);
    return user;
  })();

  authProfileInflight.set(userId, loadPromise);
  try {
    return await loadPromise;
  } finally {
    authProfileInflight.delete(userId);
  }
}

function makeGoogleClient(): OAuth2Client {
  return new OAuth2Client(
    env.GOOGLE_CLIENT_ID,
    env.GOOGLE_CLIENT_SECRET,
    env.GOOGLE_CALLBACK_URL ?? 'http://localhost:3000/api/auth/google/callback',
  );
}

// GET /auth/me — verify cookie and return full user
router.get('/me', async (req: Request, res: Response): Promise<void> => {
  const token = req.cookies?.token as string | undefined;
  if (!token) { res.status(401).json({ error: 'Not authenticated' }); return; }
  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET as string) as JwtPayload;
    const state = await loadUserState(decoded.id);
    if (!state || !state.is_active) { res.status(401).json({ error: 'User not found or disabled' }); return; }
    if ((decoded.tv ?? 0) !== state.token_version) {
      res.status(401).json({ error: 'Session revoked - please log in again' });
      return;
    }
    const user = await loadAuthProfile(decoded.id);
    if (!user) { res.status(401).json({ error: 'User not found or disabled' }); return; }
    user.is_admin = Boolean(user.is_admin) || SUPER_ADMIN_EMAILS.has(String(user.email).toLowerCase());
    res.json({ user });
  } catch {
    res.status(401).json({ error: 'Invalid token' });
  }
});

// POST /auth/login — email + password
router.post('/login', authLimiter, async (req: Request, res: Response): Promise<void> => {
  const { email, password } = req.body as { email?: string; password?: string };
  if (!email || !password) { res.status(400).json({ error: 'メールとパスワードを入力してください' }); return; }

  try {
    const result = await query(
      `SELECT u.id, u.full_name, u.email, u.role, u.is_admin, u.department_id,
              u.password_hash, u.is_active, u.deleted_at
       FROM users u WHERE u.email = $1`,
      [email.toLowerCase().trim()],
    );

    if (result.rows.length === 0) {
      auditAuth(req, 'LOGIN_FAILED', null, { method: 'password', email: email.toLowerCase().trim().slice(0, 200), reason: 'unknown_email' });
      res.status(401).json({ error: 'メールアドレスまたはパスワードが正しくありません' }); return;
    }

    const user = result.rows[0] as UserRow & { is_active: boolean; deleted_at: string | null };

    // Account exists but is disabled or hard-deleted — tell the user so they can contact admin.
    if (!user.is_active || user.deleted_at) {
      auditAuth(req, 'LOGIN_FAILED', user.id, { method: 'password', email: user.email, reason: 'account_disabled' });
      res.status(401).json({ error: 'このアカウントは無効化されています。管理者にお問い合わせください。' }); return;
    }

    if (!user.password_hash) {
      auditAuth(req, 'LOGIN_FAILED', user.id, { method: 'password', email: user.email, reason: 'google_only' });
      res.status(401).json({ error: 'このアカウントはGoogleログインのみ対応しています' }); return;
    }

    const valid = await argon2.verify(user.password_hash, password);
    if (!valid) {
      auditAuth(req, 'LOGIN_FAILED', user.id, { method: 'password', email: user.email, reason: 'wrong_password' });
      res.status(401).json({ error: 'メールアドレスまたはパスワードが正しくありません' }); return;
    }

    const token = await issueToken(user);
    notifyMasterLogin(user, req, 'password');
    auditAuth(req, 'LOGIN', user.id, { method: 'password' });
    /* Return the SAME shape /auth/me does — this used to hand-assemble six fields and
       omit department_name, nav_pages, daily_allowance_rate and the capability lists.
       Anything reading those was wrong until the next /auth/me: the 参加者 picker lost
       its 所属部署 option (it keys off department_name) for a whole session, and the
       sidebar fell back to the dashboard-only default. One loader, one shape. */
    const profile = await loadAuthProfile(user.id);
    res.cookie('token', token, COOKIE_OPTS);
    res.json({
      user: {
        ...(profile ?? {}),
        /* SUPER_ADMIN_EMAILS is an env-level override the profile query does not know
           about. Keep OR-ing it here so a configured super admin is not demoted by the
           column alone. */
        is_admin: Boolean(user.is_admin) || SUPER_ADMIN_EMAILS.has(user.email.toLowerCase()),
      },
    });
  } catch (err) {
    console.error('[auth] login failed:', err);
    res.status(500).json({ error: 'ログインに失敗しました' });
  }
});

// PATCH /auth/me — update own profile (name only).
// requireAuth enforces token_version (revoked sessions rejected) + active user.
router.patch('/me', requireAuth, async (req: Request, res: Response): Promise<void> => {
  const { full_name } = req.body as { full_name?: string };
  if (!full_name?.trim()) { res.status(400).json({ error: '名前を入力してください' }); return; }
  try {
    const userId = req.user!.id;
    const prev = await query(`SELECT full_name FROM users WHERE id = $1`, [userId]);
    const result = await query(
      `UPDATE users SET full_name = $1, updated_at = CURRENT_TIMESTAMP
       WHERE id = $2 AND is_active = TRUE
       RETURNING id, full_name, email, role, is_admin, department_id`,
      [full_name.trim(), userId],
    );
    if (result.rows.length === 0) { res.status(404).json({ error: 'ユーザーが見つかりません' }); return; }
    await invalidateUserStateCache(userId);
    void invalidateAdminReferenceCache('users'); // open ユーザー管理 pages refresh live
    if (prev.rows[0]?.full_name !== full_name.trim()) {
      auditAuth(req, 'PROFILE_UPDATE', userId, { changes: { full_name: { from: prev.rows[0]?.full_name ?? null, to: full_name.trim() } } });
    }
    res.json({ user: result.rows[0] });
  } catch {
    res.status(500).json({ error: '更新に失敗しました' });
  }
});

// PATCH /auth/me/commuter-pass — own 定期区間 { from, to } (null clears it).
// Only pre-fills 外出届 legs; it changes no money (the fare is entered by the applicant),
// so the applicant may set it themselves.
router.patch('/me/commuter-pass', requireAuth, async (req: Request, res: Response): Promise<void> => {
  const body = (req.body ?? {}) as { from?: unknown; to?: unknown };
  const clean = (v: unknown) => (typeof v === 'string' ? v.trim().slice(0, 50) : '');
  const from = clean(body.from), to = clean(body.to);
  if ((from && !to) || (!from && to)) {
    res.status(400).json({ error: '乗車駅と降車駅の両方を入力してください' }); return;
  }
  const pass = from ? { from, to } : null;
  try {
    const r = await query(
      `UPDATE users SET commuter_pass = $1::jsonb, updated_at = NOW()
        WHERE id = $2 AND is_active = TRUE RETURNING commuter_pass`,
      [pass ? JSON.stringify(pass) : null, req.user!.id],
    );
    if (r.rows.length === 0) { res.status(404).json({ error: 'ユーザーが見つかりません' }); return; }
    await invalidateUserStateCache(req.user!.id);
    void invalidateAdminReferenceCache('users'); // open ユーザー管理 pages refresh live
    auditAuth(req, 'PROFILE_UPDATE', req.user!.id, { changes: { commuter_pass: { from: null, to: pass } } });
    res.json({ commuter_pass: r.rows[0].commuter_pass });
  } catch {
    res.status(500).json({ error: '更新に失敗しました' });
  }
});

// PATCH /auth/me/notifications — update own notification preferences
router.patch('/me/notifications', requireAuth, async (req: Request, res: Response): Promise<void> => {
  const { notify_email, notify_gchat, gchat_webhook_url } = req.body as {
    notify_email?: boolean;
    notify_gchat?: boolean;
    gchat_webhook_url?: string | null;
  };

  // Validate webhook URL if provided and non-empty
  /* Parsed hostname check, the same one the admin route uses. This path had only a
     startsWith test, so a user could save https://chat.googleapis.com@evil.com/... —
     prefix matches, hostname is evil.com — and have their own approval notifications
     posted to a server they control. */
  if (gchat_webhook_url && !isValidGChatWebhook(gchat_webhook_url)) {
    res.status(400).json({ error: 'Google Chat Webhook URLが無効です' }); return;
  }

  try {
    const r = await query(
      `UPDATE users
       SET notify_email      = COALESCE($1, notify_email),
           notify_gchat      = COALESCE($2, notify_gchat),
           /* $5 says whether the caller SENT the field at all, which is the only way
              to tell "leave it alone" from "clear it". Keyed on $3 IS NOT NULL, an
              empty box could never be saved: '' became NULL, NULL meant untouched,
              and the old webhook came straight back. */
           gchat_webhook_url = CASE WHEN $5::boolean THEN $3 ELSE gchat_webhook_url END,
           updated_at        = NOW()
       WHERE id = $4 AND is_active = TRUE
       RETURNING id, notify_email, notify_gchat, gchat_webhook_url`,
      [
        notify_email ?? null,
        notify_gchat ?? null,
        gchat_webhook_url ? gchat_webhook_url : null,
        req.user!.id,
        gchat_webhook_url !== undefined,
      ],
    );
    if (r.rows.length === 0) { res.status(404).json({ error: 'ユーザーが見つかりません' }); return; }

    /* The cached /auth/me profile is now wrong — it holds the OLD notification
       settings for up to its 5-minute TTL, which is why a save here did not show up
       on the admin screen (or on this user's next page load) until the cache aged
       out. Drop it, then tell the admin screens: their user list is server-cached
       too, and ADMIN_REF_UPDATED is what refreshes it live. */
    await invalidateUserStateCache(req.user!.id);
    void invalidateAdminReferenceCache('users');
    /* Also push to THIS user's other sessions — a second tab, or their phone. The
       tab that saved already has the values; the others would sit on the old ones
       until focus or the 30-minute backstop poll. Emitting here makes the rule
       uniform: every write to notification settings pushes, whoever made it. */
    await withTransaction(async (client) => {
      await insertOutboxEvent(client, {
        event_type:         'user-state-changed',
        entity_type:        'user',
        entity_id:          req.user!.id,
        recipient_user_ids: [req.user!.id],
        payload:            { reason: 'notifications-updated' },
      });
    });
    res.json({ notifications: r.rows[0] });
  } catch {
    res.status(500).json({ error: '通知設定の更新に失敗しました' });
  }
});

// Avatar endpoints moved to /api/avatars/ (avatarRoutes.ts)

// POST /auth/logout
router.post('/logout', (req: Request, res: Response): void => {
  try {
    const t = req.cookies?.token as string | undefined;
    const id = t ? (jwt.verify(t, process.env.JWT_SECRET as string) as { id?: string }).id : undefined;
    if (id) auditAuth(req, 'LOGOUT', id, {});
  } catch { /* expired / invalid cookie: nothing to attribute */ }
  res.clearCookie('token', { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'strict' });
  res.json({ message: 'ログアウトしました' });
});

/** Post-login landing path (QR on a printed PDF → /applications/<id>). Same rule as
 *  frontend/src/utils/safeNext.ts: a same-site path only — never `//host` or `/\host`,
 *  which browsers treat as protocol-relative, and no backslash/control characters. */
export function safeNext(raw: unknown, fallback = '/dashboard'): string {
  if (typeof raw !== 'string' || !raw || raw.length > 512) return fallback;
  if (!raw.startsWith('/') || raw.startsWith('//')) return fallback;
  if (/[\u0000-\u001f\\]/.test(raw)) return fallback;
  if (raw.startsWith('/login')) return fallback;
  return raw;
}

// GET /auth/google — redirect to Google OAuth consent screen
router.get('/google', authLimiter, (req: Request, res: Response): void => {
  if (!env.GOOGLE_CLIENT_ID) {
    res.status(503).json({ error: 'Google OAuth not configured — set GOOGLE_CLIENT_ID in .env' }); return;
  }
  // CSRF protection: random state stored in HttpOnly cookie, echoed by Google,
  // verified on callback. Without this, an attacker can trick a victim into
  // logging into the attacker's account (login CSRF / session fixation).
  const state = crypto.randomBytes(32).toString('hex');
  res.cookie('oauth_state', state, {
    httpOnly: true,
    secure:   env.NODE_ENV === 'production',
    sameSite: 'lax', // 'lax' so it survives the Google redirect back to us
    maxAge:   10 * 60 * 1000, // 10 minutes
  });
  // Where to land afterwards. Sanitised on the way IN and again on the way out.
  res.cookie('oauth_next', safeNext(req.query.next), {
    httpOnly: true,
    secure:   env.NODE_ENV === 'production',
    sameSite: 'lax',
    maxAge:   10 * 60 * 1000,
  });

  const opts: Parameters<OAuth2Client['generateAuthUrl']>[0] = {
    access_type: 'offline',
    scope: ['profile', 'email'],
    prompt: 'select_account',
    state,
  };
  // Restrict consent screen to a single Workspace domain when configured.
  // Note: hd is a UI hint — we still validate hd in the ID token below.
  if (env.GOOGLE_WORKSPACE_DOMAIN) opts.hd = env.GOOGLE_WORKSPACE_DOMAIN;

  res.redirect(makeGoogleClient().generateAuthUrl(opts));
});

// GET /auth/google/callback — exchange code, find/create user, issue JWT
router.get('/google/callback', authLimiter, async (req: Request, res: Response): Promise<void> => {
  const FRONTEND = env.FRONTEND_ORIGIN;
  const { code, error, state } = req.query as { code?: string; error?: string; state?: string };

  if (error || !code) { res.redirect(`${FRONTEND}/login?error=oauth_cancelled`); return; }

  // ── Verify state (CSRF defence) — must match the value we set in the cookie
  const cookieState = req.cookies?.oauth_state as string | undefined;
  res.clearCookie('oauth_state');
  if (!cookieState || !state || cookieState !== state) {
    console.warn('[auth] rejected OAuth callback: state mismatch', {
      ip: req.ip,
      hasCookieState: Boolean(cookieState),
      hasQueryState: Boolean(state),
      userAgent: req.get('user-agent') ?? 'unknown',
    });
    res.redirect(`${FRONTEND}/login?error=oauth_state_mismatch`);
    return;
  }

  try {
    const client = makeGoogleClient();
    const { tokens } = await client.getToken(code);
    client.setCredentials(tokens);

    const ticket = await client.verifyIdToken({
      idToken: tokens.id_token as string,
      audience: env.GOOGLE_CLIENT_ID,
    });
    const payload = ticket.getPayload();
    if (!payload) { res.redirect(`${FRONTEND}/login?error=oauth_failed`); return; }

    const { sub: google_sub, email, name, picture, hd } = payload;
    const normalizedEmail = email?.toLowerCase().trim();
    if (!normalizedEmail) {
      res.redirect(`${FRONTEND}/login?error=oauth_failed`);
      return;
    }

    // ── Workspace domain enforcement: reject anyone whose ID token doesn't
    //    show the correct hosted-domain claim (or whose email isn't in it).
    if (env.GOOGLE_WORKSPACE_DOMAIN) {
      const allowed = env.GOOGLE_WORKSPACE_DOMAIN.toLowerCase();
      const tokenHd = (hd ?? '').toLowerCase();
      const emailDomain = normalizedEmail.split('@')[1]?.toLowerCase() ?? '';
      if (tokenHd !== allowed || emailDomain !== allowed) {
        auditAuth(req, 'LOGIN_FAILED', null, { method: 'google', email: normalizedEmail.slice(0, 200), reason: 'domain_not_allowed' });
        res.redirect(`${FRONTEND}/login?error=domain_not_allowed`);
        return;
      }
    }

    let userRes = await query(
      `SELECT id, full_name, email, role, is_admin, department_id, is_active, google_oauth_sub, avatar_version
       FROM users WHERE google_oauth_sub = $1 AND is_active = TRUE LIMIT 1`,
      [google_sub],
    );

    if (userRes.rows.length === 0) {
      userRes = await query(
        `SELECT id, full_name, email, role, is_admin, department_id, is_active, google_oauth_sub, avatar_version
         FROM users WHERE lower(email) = $1 AND is_active = TRUE LIMIT 1`,
        [normalizedEmail],
      );
    }

    let createdUser = false;
    if (userRes.rows.length === 0) {
      // New user — no avatar yet; will be downloaded below
      createdUser = true;
      userRes = await query(
        `INSERT INTO users (full_name, email, google_oauth_sub, google_picture_url, role, is_active)
         VALUES ($1, $2, $3, $4, 'MEMBER', TRUE)
         RETURNING id, full_name, email, role, is_admin, department_id, is_active, avatar_version`,
        [name, normalizedEmail, google_sub, picture ?? null],
      );
    } else {
      // Clear sub from any other row first (handles recreated accounts where old
      // deleted row still holds the sub and would violate the unique constraint)
      await query(
        `UPDATE users SET google_oauth_sub = NULL, updated_at = NOW()
         WHERE google_oauth_sub = $1 AND id != $2`,
        [google_sub, userRes.rows[0].id],
      );
      // Existing user — store latest Google picture URL but never overwrite a custom upload
      await query(
        `UPDATE users
         SET google_oauth_sub   = COALESCE(google_oauth_sub, $1),
             google_picture_url = $2,
             updated_at         = NOW()
         WHERE id = $3`,
        [google_sub, picture ?? null, userRes.rows[0].id],
      );
    }

    // ── Download Google avatar to disk if user has no custom upload ────────────
    // avatar_version = 0 → Google/default image; > 0 → custom upload (never overwrite)
    const userId = (userRes.rows[0] as { id: string }).id;
    const avatarVersion = Number((userRes.rows[0] as { avatar_version?: number }).avatar_version ?? 0);
    if (picture && avatarVersion === 0) {
      try {
        await downloadGoogleAvatar(picture, userId);
        // Update avatar_url to the local endpoint URL (overwrites only if version still 0)
        await query(
          `UPDATE users
           SET avatar_url = $1, updated_at = NOW()
           WHERE id = $2 AND avatar_version = 0`,
          [`/api/avatars/${userId}?v=0`, userId],
        );
      } catch (dlErr) {
        const msg = dlErr instanceof Error ? dlErr.message : String(dlErr);
        console.warn(`[avatar] Google download failed for ${userId}: ${msg}`);
        // Non-fatal — user will see gradient initials
      }
    }

    const user = userRes.rows[0] as UserRow;
    if (!user.is_active) {
      auditAuth(req, 'LOGIN_FAILED', user.id, { method: 'google', email: user.email, reason: 'account_disabled' });
      res.redirect(`${FRONTEND}/login?error=account_disabled`); return;
    }

    await invalidateUserStateCache(user.id);
    /* First Google login auto-creates the account: without this, admins only saw the
       new user after reloading ユーザー管理. */
    if (createdUser) void invalidateAdminReferenceCache('users');
    const token = await issueToken(user);
    notifyMasterLogin(user, req, 'google');
    auditAuth(req, 'LOGIN', user.id, { method: 'google', ...(createdUser ? { first_login: true } : {}) });
    await loadAuthProfile(user.id);
    res.cookie('token', token, COOKIE_OPTS);
    const next = safeNext(req.cookies?.oauth_next);
    res.clearCookie('oauth_next');
    res.redirect(`${FRONTEND}${next}`);
  } catch (err) {
    console.error('[auth] google callback failed:', err);
    res.redirect(`${FRONTEND}/login?error=oauth_failed`);
  }
});

export default router;
