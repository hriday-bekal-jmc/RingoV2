/**
 * ⚠️ TEMPORARY DIAGNOSTIC — delete this file when the perf work is done.
 *
 * Splits each request's wall time into DB / Redis / app so "the page feels slow"
 * becomes an exact number. psql already proved the DB is ~5ms per page, so the
 * time is elsewhere; this finds where without guessing.
 *
 * Output:
 *   1. `Server-Timing` response header → visible in browser DevTools ▸ Network ▸
 *      Timing for every request, no tooling needed.
 *   2. A server log line for anything slower than SLOW_REQUEST_MS.
 *
 * TO REMOVE: delete this file, plus
 *   - the `requestTiming` import + `app.use(requestTiming)` line in server.ts
 *   - the two `trackDb(...)` calls in config/db.ts
 */
import type { Request, Response, NextFunction } from 'express';
import { AsyncLocalStorage } from 'node:async_hooks';

interface Timings { db: number; dbCount: number; redis: number; redisCount: number }

const als = new AsyncLocalStorage<Timings>();

/** Log requests slower than this (ms). */
const SLOW_REQUEST_MS = Number(process.env.SLOW_REQUEST_MS ?? 300);

/** Called by the db wrapper. No-op outside a request (background jobs, startup). */
export function trackDb(ms: number): void {
  const t = als.getStore();
  if (t) { t.db += ms; t.dbCount += 1; }
}

/** Called by the patched Redis client. */
export function trackRedis(ms: number): void {
  const t = als.getStore();
  if (t) { t.redis += ms; t.redisCount += 1; }
}

/**
 * Patch ioredis once so EVERY redis command is timed — cheaper than instrumenting
 * each call site (auth, caches, SWR, rate limits all go through sendCommand).
 */
export function instrumentRedis(client: { sendCommand: (...a: any[]) => any }): void {
  const orig = client.sendCommand.bind(client);
  (client as any).sendCommand = function (cmd: any, ...rest: any[]) {
    if (!als.getStore()) return orig(cmd, ...rest);   // outside a request → skip
    const start = process.hrtime.bigint();
    const done = () => trackRedis(Number(process.hrtime.bigint() - start) / 1e6);
    try {
      const out = orig(cmd, ...rest);
      // ioredis commands expose a promise on the command object
      const p = cmd?.promise ?? out;
      if (p && typeof p.then === 'function') p.then(done, done); else done();
      return out;
    } catch (err) {
      done();
      throw err;
    }
  };
}

export function requestTiming(req: Request, res: Response, next: NextFunction): void {
  const store: Timings = { db: 0, dbCount: 0, redis: 0, redisCount: 0 };
  const start = process.hrtime.bigint();
  const elapsed = () => Number(process.hrtime.bigint() - start) / 1e6;

  // Headers must be set BEFORE they flush — writeHead is the last safe hook.
  const origWriteHead = res.writeHead.bind(res);
  (res as any).writeHead = (...args: any[]) => {
    const total = elapsed();
    const app = Math.max(0, total - store.db - store.redis);
    try {
      res.setHeader(
        'Server-Timing',
        `total;dur=${total.toFixed(1)}, ` +
        `db;dur=${store.db.toFixed(1)};desc="${store.dbCount} queries", ` +
        `redis;dur=${store.redis.toFixed(1)};desc="${store.redisCount} ops", ` +
        `app;dur=${app.toFixed(1)}`,
      );
    } catch { /* headers already sent (e.g. SSE) — ignore */ }
    return origWriteHead(...(args as [number]));
  };

  res.on('finish', () => {
    const total = elapsed();
    if (total < SLOW_REQUEST_MS) return;
    const app = Math.max(0, total - store.db - store.redis);
    console.warn(
      `[slow] ${total.toFixed(0)}ms ${req.method} ${req.originalUrl} ` +
      `db=${store.db.toFixed(0)}ms/${store.dbCount}q ` +
      `redis=${store.redis.toFixed(0)}ms/${store.redisCount}op ` +
      `app=${app.toFixed(0)}ms status=${res.statusCode}`,
    );
  });

  als.run(store, next);
}
