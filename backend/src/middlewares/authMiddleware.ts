import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { query } from '../config/db';
import { redis } from '../config/redis';
import { SUPER_ADMIN_EMAILS } from '../config/env';
import { can } from '../services/capabilities';

export interface JwtPayload {
  id:            string;
  email:         string;
  role:          string;
  is_admin:      boolean;
  department_id: string | null;
  /**
   * Per-user capability grants. Always populated by requireAuth (defaults to []),
   * so it is NOT optional — that guarantee is what lets authz helpers demand it
   * and stops overrides from being silently dropped at a call site.
   */
  cap_overrides: string[];
  /** Capabilities explicitly revoked for this user — beats the role (migration 089). */
  cap_denies:    string[];
  tv?:           number;
  iat?:          number;
  exp?:          number;
}

/**
 * What actually goes INTO the signed token. cap_overrides is deliberately absent:
 * capabilities are resolved per request (Redis/DB) so a revoked grant takes effect
 * immediately instead of living in an un-revocable token until it expires.
 */
export type TokenPayload = Omit<JwtPayload, 'cap_overrides' | 'cap_denies'>;

export interface UserState {
  is_active:      boolean;
  token_version:  number;
  role:           string;
  is_admin:       boolean;
  /** Capabilities granted to this specific user beyond their role */
  cap_overrides?: string[];
  /** Capabilities revoked for this specific user despite their role */
  cap_denies?:    string[];
}

const USER_STATE_TTL_SEC = 60;
/* Version suffix: /auth/me gained nav_pages, and entries cached under the old key
   have no such field — for the 5-minute TTL after a deploy every signed-in user's
   sidebar would fall back to just the dashboard. Bump this whenever the cached
   profile SHAPE changes; it is cheaper and more reliable than a FLUSHDB. */
export const AUTH_PROFILE_PREFIX = 'auth_profile:v2';
const userStateInflight = new Map<string, Promise<UserState | null>>();

/* ── Per-user cache generation ────────────────────────────────────────────────
   Classic cache-aside race: a request misses, reads the DB, and is still in flight
   when an admin changes that user's permissions and invalidates. The stale load then
   lands in Redis AFTER the delete and is served for the whole TTL — "the grant only
   works after a while".

   Fix: every invalidation bumps `user_cache_gen:<id>`. A loader notes the generation
   BEFORE it reads the DB and writes back only if it is unchanged, checked and set
   atomically in one Lua script, so nothing can slip in between. Used for both
   user_state (server authz) and auth_profile (/auth/me, the client's menus). */
const GEN_TTL_SEC = 24 * 60 * 60; // far longer than any load; expiry only makes writes skip (safe side)
const genKey = (userId: string) => `user_cache_gen:${userId}`;
const SET_IF_GEN = `
if (redis.call('GET', KEYS[1]) or '0') == ARGV[1] then
  redis.call('SET', KEYS[2], ARGV[2], 'EX', ARGV[3])
  return 1
end
return 0`;

/** Snapshot of the user's cache generation; take it BEFORE reading the DB. */
export async function userCacheGen(userId: string): Promise<string> {
  try { return (await redis.get(genKey(userId))) ?? '0'; } catch { return '0'; }
}

/** Write `value` under `key` only if no invalidation happened since `gen`. */
export async function setUserCacheIfCurrent(
  userId: string, gen: string, key: string, value: unknown, ttlSec: number,
): Promise<void> {
  try {
    await redis.eval(SET_IF_GEN, 2, genKey(userId), key, gen, JSON.stringify(value), ttlSec);
  } catch {
    // Cache write failure should not block auth.
  }
}

// Cache user state in Redis and coalesce same-process misses. On first page load
// many authenticated requests start together; without this, each can miss Redis
// and run the same primary-key lookup before the first one populates the cache.
export async function loadUserState(userId: string): Promise<UserState | null> {
  const key = `user_state:${userId}`;
  try {
    const cached = await redis.get(key);
    if (cached) return JSON.parse(cached) as UserState;
  } catch {
    // Redis down: fall through to DB.
  }

  const inflight = userStateInflight.get(userId);
  if (inflight) return inflight;

  const loadPromise = (async (): Promise<UserState | null> => {
    const gen = await userCacheGen(userId);
    const [userRes, overridesRes] = await Promise.all([
      query(`SELECT is_active, token_version, role, is_admin, email FROM users WHERE id = $1`, [userId]),
      query(`SELECT capability, effect FROM user_capability_overrides WHERE user_id = $1`, [userId]),
    ]);
    if (userRes.rows.length === 0) return null;

    const state: UserState = {
      is_active:     userRes.rows[0].is_active,
      token_version: userRes.rows[0].token_version ?? 0,
      role:          userRes.rows[0].role,
      is_admin:      Boolean(userRes.rows[0].is_admin) || SUPER_ADMIN_EMAILS.has(String(userRes.rows[0].email).toLowerCase()),
      cap_overrides: overridesRes.rows.filter((r: any) => r.effect !== 'DENY').map((r: any) => r.capability as string),
      cap_denies:    overridesRes.rows.filter((r: any) => r.effect === 'DENY').map((r: any) => r.capability as string),
    };
    await setUserCacheIfCurrent(userId, gen, key, state, USER_STATE_TTL_SEC);
    return state;
  })();

  userStateInflight.set(userId, loadPromise);
  try {
    return await loadPromise;
  } finally {
    userStateInflight.delete(userId);
  }
}

export function invalidateUserStateCache(userId: string): Promise<unknown> {
  userStateInflight.delete(userId);
  /* Bump first (same MULTI): a load that started before this can no longer write back. */
  return redis.multi()
    .incr(genKey(userId))
    .expire(genKey(userId), GEN_TTL_SEC)
    .del(`user_state:${userId}`, `${AUTH_PROFILE_PREFIX}:${userId}`)
    .exec()
    .catch(() => null);
}

export async function requireAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
  const token = req.cookies?.token as string | undefined;
  if (!token) {
    res.status(401).json({ error: 'Not authenticated' });
    return;
  }

  let decoded: JwtPayload;
  try {
    decoded = jwt.verify(token, process.env.JWT_SECRET as string) as JwtPayload;
  } catch {
    res.status(401).json({ error: 'Invalid or expired token' });
    return;
  }

  const state = await loadUserState(decoded.id);
  if (!state) { res.status(401).json({ error: 'User not found' }); return; }
  if (!state.is_active) { res.status(401).json({ error: 'Account disabled' }); return; }
  if ((decoded.tv ?? 0) !== state.token_version) {
    res.status(401).json({ error: 'Session revoked - please log in again' });
    return;
  }

  decoded.role         = state.role;
  decoded.is_admin     = state.is_admin || SUPER_ADMIN_EMAILS.has(decoded.email.toLowerCase());
  decoded.cap_overrides = state.cap_overrides ?? [];
  decoded.cap_denies    = state.cap_denies ?? [];
  req.user = decoded;
  markSeenToday(decoded.id);
  next();
}

/**
 * users.last_seen_at — 未処理リマインド's 除外条件 (「前所定労働日にログイン」 means "used
 * RINGO that day": a session cookie lasts days, so a password login is not the signal).
 * At most ONE DB write per user per JST day: Redis SET NX gates it. Redis down → the
 * SET rejects and nothing is written, which only means a reminder may go to someone who
 * was in — never a blocked request.
 */
function markSeenToday(userId: string): void {
  const day = new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);
  redis.set(`seen:${userId}:${day}`, '1', 'EX', 172800, 'NX')
    .then((ok) => {
      if (ok) {
        query(`UPDATE users SET last_seen_at = NOW() WHERE id = $1`, [userId])
          .catch((e) => console.error('[auth] last_seen update failed:', e));
      }
    })
    .catch(() => { /* Redis unavailable — skip, see above */ });
}

export function isAdminUser(user?: { role?: string; is_admin?: boolean | null } | null): boolean {
  return Boolean(user?.is_admin);
}

/**
 * Admin PANEL access — `is_admin` OR the can_admin capability (role flag or
 * per-user 管理者パネルアクセス). Delegated admins can manage masters but must NOT
 * be able to grant permissions or create admins: guard those specific endpoints
 * with `requireSuperAdmin` below, never with this.
 */
export function requireAdmin(req: Request, res: Response, next: NextFunction): void {
  if (!req.user) {
    res.status(401).json({ error: 'Not authenticated' });
    return;
  }
  void can(req.user, 'can_admin')
    .then((allowed) => {
      if (!allowed) { res.status(403).json({ error: 'Admin permissions required' }); return; }
      next();
    })
    .catch(() => {
      // Capability lookup failed (DB/Redis) → fail CLOSED unless truly is_admin.
      if (isAdminUser(req.user)) { next(); return; }
      res.status(403).json({ error: 'Admin permissions required' });
    });
}

/**
 * 管理者パネルアクセス (can_admin) = view everything + day-to-day edits. Deleting is for a
 * true admin only: every DELETE, and the one delete that is a POST (bulk-delete). Mounted
 * right after requireAdmin on both /api/admin routers, so a new delete endpoint is covered
 * without anyone remembering to guard it. Archive stays allowed — it is reversible.
 */
export function blockDelegatedDeletes(req: Request, res: Response, next: NextFunction): void {
  if (isAdminUser(req.user)) { next(); return; }
  if (req.method === 'DELETE' || /\/bulk-delete\/?$/.test(req.path)) {
    res.status(403).json({ error: '削除は管理者のみ実行できます' });
    return;
  }
  next();
}

/**
 * Privilege-escalation guard: TRUE `is_admin` only, never satisfiable by a
 * capability override. Required on anything that can widen access — granting
 * admin, editing per-user capability overrides, editing role permissions,
 * creating/deleting roles. Without this, a can_admin user could simply grant
 * themselves is_admin and the delegation boundary would be decorative.
 */
export function requireSuperAdmin(req: Request, res: Response, next: NextFunction): void {
  if (!req.user) {
    res.status(401).json({ error: 'Not authenticated' });
    return;
  }
  if (!isAdminUser(req.user)) {
    res.status(403).json({ error: 'この操作は管理者のみ実行できます' });
    return;
  }
  next();
}


