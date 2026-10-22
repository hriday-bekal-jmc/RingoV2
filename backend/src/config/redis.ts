import Redis from 'ioredis';
import dotenv from 'dotenv';

dotenv.config();

// Shared connection options. ioredis requires SEPARATE connections for
// pub/sub subscribers vs everything else, because .subscribe() puts a
// connection into pub/sub mode where regular commands are blocked.
//
// Three clients:
//   - redis        — general purpose (cache reads/writes, ratelimit, etc.)
//   - redisSub     — dedicated subscriber for SSE event bus
//   - bullConnection — config object that BullMQ creates its own clients from
// When REDIS_HOST is not explicitly set, Redis is optional — stop retrying on
// first failure so the app runs silently without it. All callers have try/catch
// fallbacks; the only loss is caching (every request hits Postgres directly).
const redisOptional = !process.env.REDIS_HOST;

const baseOptions = {
  host:     process.env.REDIS_HOST || 'localhost',
  port:     Number(process.env.REDIS_PORT) || 6379,
  password: process.env.REDIS_PASSWORD || undefined,
  maxRetriesPerRequest: null as null,
  enableReadyCheck: !redisOptional,
  lazyConnect: false,
  // Optional mode: try once, give up — no retry spam.
  // Required mode: exponential backoff up to 3 s (production resilience).
  retryStrategy: redisOptional ? () => null : (times: number) => Math.min(times * 100, 3000),
};

/* ── THE SHARED CLIENT FAILS FAST ────────────────────────────────────────────
   Every logged-in request starts with `await redis.get('user_state:…')`, and every
   caller wraps Redis in try/catch so a miss falls through to Postgres. That fallback
   only works if a command REJECTS when Redis is down.

   `maxRetriesPerRequest: null` (still on baseOptions, which BullMQ genuinely needs)
   makes a command wait in the offline queue forever instead. Measured against a dead
   Redis: still waiting after 6 s, with no upper bound — so a Redis outage froze the
   ENTIRE site rather than just losing the cache, while /health (which only reads
   `redis.status`) went on reporting "ok".

   `enableOfflineQueue: false` is what makes it FAST, not just finite. While
   disconnected, a command rejects immediately instead of queueing. The obvious-looking
   fix, `maxRetriesPerRequest: 1` alone, was measured and is not enough: a command then
   waits for one reconnect attempt to fail, and retryStrategy backs that off to 3 s — so
   with Redis down every request still took 1–5 s (one wait per Redis call). With the
   queue off, the same requests run at Postgres speed. Cost: a command issued in the
   first moments of boot, before the first connect, also rejects — a cache miss, which
   every caller already handles.

   `maxRetriesPerRequest: 1` stays for the other case: commands already IN FLIGHT when
   the connection drops are rejected after one retry rather than held forever.

   `commandTimeout` covers the case neither can see: a connection that is
   still "open" but no longer answering (a half-dead TCP link after a network blip),
   where nothing triggers a reconnect. 1 s is far above any real command here — the
   slowest is a SCAN batch, sub-millisecond on this box.

   Fail-fast means a command can now REJECT where it used to hang, so every call site
   must handle a rejection: 30 of 32 already did, and the two that would have become
   unhandled rejections (csvExportWorker's 'failed' listener, server.ts shutdown) were
   fixed alongside this. A new fire-and-forget Redis call needs a .catch. */
export const redis = new Redis({
  ...baseOptions,
  enableOfflineQueue:   false,
  maxRetriesPerRequest: 1,
  commandTimeout:       1000,
});

// Subscriber: separate connection, ONLY used by sseEventBus.subscribe().
// Do NOT issue regular commands on this client — they'll fail.
// Keeps baseOptions' `null` on purpose: SUBSCRIBE is issued once at boot and must
// survive a Redis restart (ioredis re-subscribes on reconnect) rather than give up.
export const redisSub = new Redis(baseOptions);

// Helpful logging — but DEDUPED so a flapping connection doesn't flood logs.
// ioredis fires 'error' on EVERY retry (100ms-3s). Log once per disconnect
// cycle: first error → log it + set flag. Reconnect ('ready' event) clears
// flag and logs once. All retries in between are silent.
function attachDedupedLogging(client: Redis, label: string): void {
  let disconnectLogged = false;
  client.on('error', (err: Error) => {
    if (disconnectLogged) return;
    disconnectLogged = true;
    console.warn(`[${label}] disconnected: ${err.message} (retries silent until reconnect)`);
  });
  client.on('ready', () => {
    if (disconnectLogged) console.log(`[${label}] reconnected`);
    else                  console.log(`[${label}] connected`);
    disconnectLogged = false;
  });
  client.on('end', () => {
    if (!disconnectLogged) {
      disconnectLogged = true;
      console.warn(`[${label}] connection closed`);
    }
  });
}

attachDedupedLogging(redis,    'redis');
attachDedupedLogging(redisSub, 'redis-sub');

// BullMQ wants a plain options object, not a client — it manages its own
// connections internally for queue + worker pairs.
export const bullConnection = {
  host:            process.env.REDIS_HOST || 'localhost',
  port:            Number(process.env.REDIS_PORT) || 6379,
  password:        process.env.REDIS_PASSWORD || undefined,
  maxRetriesPerRequest: null as null,
  retryStrategy:   redisOptional ? (() => null) : undefined,
};
