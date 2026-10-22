// PM2 ecosystem config — runs 3 procs:
//   1. ringo-backend      (Express API on :3000)
//   2. ringo-csv-worker   (BullMQ worker for CSV exports)
//   3. ringo-outbox       (event_outbox publisher → Redis pub/sub)
//
// All 3 should be running for full functionality:
//   - ringo-backend alone:    HTTP works but SSE events never reach clients
//   - +ringo-outbox:          SSE events delivered via Redis pub/sub fanout
//   - +ringo-csv-worker:      CSV exports become possible
//
// ── THE NAME IS `ringo-backend`, NOT `ringo-api` ─────────────────────────────
// This file used to call the API `ringo-api` while production ran it as
// `ringo-backend` (and aws-deploy.sh restarts `ringo-backend`). So prod was never
// started from this file, and nothing below — the memory cap included — was applied.
// The name now matches what is actually running. Do not rename it in one place only.
//
// ── RECOVERY ─────────────────────────────────────────────────────────────────
// Layer 1 of scripts/recovery-setup.sh. What each setting is FOR:
//   autorestart              a crash → restarted (pm2's default, stated so it is obvious)
//   exp_backoff_restart_delay a crash LOOP backs off (100ms → … → 15s) instead of
//                            hammering a broken DB connection thousands of times a minute
//   max_memory_restart       a slow leak → restarted before the box runs out of RAM
//   kill_timeout             a restart of a FROZEN process still happens: shutdown awaits
//                            pool.end(), which never returns if the pool is wedged, so
//                            after 5s pm2 SIGKILLs it. This is what lets the watchdog
//                            (scripts/ringo-watchdog.sh) recover a hung API.
//   max_restarts / min_uptime a process that dies within 10s of starting, 10 times running,
//                            is treated as broken and LEFT DOWN — restarting it forever would
//                            hide the real error in an endless log and burn CPU credits.
//
// Usage:
//   pm2 startOrReload ecosystem.config.js --update-env   (what aws-deploy.sh runs)
//   pm2 logs ringo-backend
//
// For multi-instance API (horizontal scale on single box):
//   instances: 1 → 2 and exec_mode: 'fork' → 'cluster'.
//   CAVEAT: the rate limiters (middlewares/rateLimit.ts) are in-memory, so each
//   process keeps its own count — 10 logins/min per IP becomes 10/min per process.

const path = require('path');

const common = {
  /* Absolute, from this file's own location — './backend' resolved against wherever pm2
     happened to be invoked, and the deploy runs it via sudo from a different directory. */
  cwd: path.join(__dirname, 'backend'),
  exec_mode: 'fork',
  instances: 1,
  watch: false,
  autorestart: true,
  exp_backoff_restart_delay: 100,
  kill_timeout: 5000,
  min_uptime: '10s',
  max_restarts: 10,
  time: true,               // timestamp every log line — needed to line logs up with the watchdog's
  env: { NODE_ENV: 'production' },
};

module.exports = {
  apps: [
    { ...common, name: 'ringo-backend',    script: 'dist/server.js',                  max_memory_restart: '512M' },
    { ...common, name: 'ringo-outbox',     script: 'dist/workers/outboxPublisher.js', max_memory_restart: '256M' },
    { ...common, name: 'ringo-csv-worker', script: 'dist/workers/csvExportWorker.js', max_memory_restart: '512M' },
  ],
};
