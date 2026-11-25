/**
 * Regression test for the "permission works only after a while" bug.
 *
 *  1. A load that read the DB BEFORE an invalidation must not write its stale result
 *     back to Redis AFTER it (cache-aside race → stale grants for the whole TTL).
 *  2. After an invalidation the next load returns the fresh grants, cap_overrides
 *     included (login used to seed user_state without them → 403 for 60s).
 *
 * Run: npx vitest run src/middlewares/authMiddleware.cache.test.ts
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

/* ── fakes ─────────────────────────────────────────────────────────────────── */
/* vi.hoisted: vi.mock factories run before module body, so the fakes must too. */
const h = vi.hoisted(() => {
  const store = new Map<string, string>();
  const fakeRedis = {
    get: async (k: string) => store.get(k) ?? null,
    set: async (k: string, v: string) => { store.set(k, v); return 'OK'; },
    del: async (...ks: string[]) => { ks.forEach((k) => store.delete(k)); return ks.length; },
    /* Same semantics as the SET_IF_GEN Lua script. ioredis order:
       eval(script, numKeys, KEYS[1]=gen key, KEYS[2]=key, ARGV[1]=gen seen, ARGV[2]=value, ARGV[3]=ttl) */
    eval: async (_s: string, _n: number, genK: string, key: string, gen: string, val: string) => {
      if ((store.get(genK) ?? '0') !== String(gen)) return 0;
      store.set(key, val); return 1;
    },
    multi() {
      const ops: (() => void)[] = [];
      const m = {
        incr: (k: string) => { ops.push(() => store.set(k, String(Number(store.get(k) ?? '0') + 1))); return m; },
        expire: () => m,
        del: (...ks: string[]) => { ops.push(() => ks.forEach((k) => store.delete(k))); return m; },
        exec: async () => { ops.forEach((f) => f()); return []; },
      };
      return m;
    },
  };
  const grants: { capability: string; effect: string }[] = [];
  const gate: Promise<void> = Promise.resolve();
  return { store, fakeRedis, db: { grants, gate } };
});
const { store } = h;
vi.mock('../config/redis', () => ({ redis: h.fakeRedis }));
vi.mock('../config/env', () => ({ SUPER_ADMIN_EMAILS: new Set<string>() }));
vi.mock('../config/db', () => ({
  query: async (sql: string) => {
    const snapshot = h.db.grants;            // what the DB holds when the read happens
    await h.db.gate;                         // lets a test hold the load "in flight"
    if (sql.includes('user_capability_overrides')) return { rows: snapshot };
    return { rows: [{ is_active: true, token_version: 0, role: 'MEMBER', is_admin: false, email: 'u@x' }] };
  },
}));

import { loadUserState, invalidateUserStateCache } from './authMiddleware'; // vi.mock is hoisted above this
const U = 'user-1';

describe('user_state cache', () => {
  beforeEach(() => { store.clear(); h.db.grants = []; h.db.gate = Promise.resolve(); });

  it('a load started before an invalidation does not write stale state back', async () => {
    let release!: () => void;
    h.db.gate = new Promise((r) => { release = r; });
    const stale = loadUserState(U);                 // reads DB: no grants yet
    await new Promise((r) => setTimeout(r, 0));

    h.db.grants = [{ capability: 'can_admin', effect: 'ALLOW' }];
    await invalidateUserStateCache(U);              // admin saves the grant
    release();
    expect((await stale)?.cap_overrides).toEqual([]);   // that request saw the old world…
    expect(store.has(`user_state:${U}`)).toBe(false);   // …but did not cache it

    h.db.gate = Promise.resolve();
    expect((await loadUserState(U))?.cap_overrides).toEqual(['can_admin']);
  });

  it('after invalidation (e.g. login) the full state incl. cap_overrides is loaded and cached', async () => {
    h.db.grants = [{ capability: 'can_admin', effect: 'ALLOW' }, { capability: 'can_settle', effect: 'DENY' }];
    await invalidateUserStateCache(U);
    const s = await loadUserState(U);
    expect(s?.cap_overrides).toEqual(['can_admin']);
    expect(s?.cap_denies).toEqual(['can_settle']);
    expect(JSON.parse(store.get(`user_state:${U}`)!).cap_overrides).toEqual(['can_admin']);
  });
});
