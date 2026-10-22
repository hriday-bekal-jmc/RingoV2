// CSV export worker. Runs as a SEPARATE process from the API.
//
// Start in dev:    npm run worker:csv     (tsx watch)
// Start in prod:   pm2 start dist/workers/csvExportWorker.js --name ringo-worker
//
// Responsibilities:
//   1. Pull job from BullMQ queue
//   2. Stream settlement rows from Postgres via pg-cursor (no full-result buffer)
//   3. Write CSV to backend/exports/<jobId>.csv as rows arrive
//   4. Update Redis metadata so API can report status to user
//   5. Retry once on transient failure (BullMQ default)
//
// Why streaming + cursor:
//   - 10k-row export buffered in memory + concatenated into a string can OOM
//     a small Node process. Cursor reads N rows at a time.
//   - File write is append-only — RAM stays bounded regardless of result size.

// Boot env first — fail-fast if config malformed
import '../config/env';

import { Worker, Job } from 'bullmq';
import fs from 'fs';
import path from 'path';
import Cursor from 'pg-cursor';
import { workerPool as pool } from '../config/db';
import { bullConnection } from '../config/redis';
import {
  CSV_EXPORT_QUEUE_NAME,
  CsvExportPayload,
  setCsvExportMeta,
  CSV_RETENTION_HOURS,
} from '../services/csvExportQueue';
import { withTransaction } from '../config/db';
import { insertOutboxEvent } from '../services/eventOutbox';
import { appendDateFilters } from '../services/settlementDateBasis';

// ── Output directory ─────────────────────────────────────────────────────────
const EXPORTS_DIR = path.join(__dirname, '../../exports');
fs.mkdirSync(EXPORTS_DIR, { recursive: true });

// ── CSV helpers ──────────────────────────────────────────────────────────────
const HEADERS = [
  '申請番号', '申請者', '部署', '申請種別',
  '概算金額（円）', '実費合計（円）',
  '振込日', '備考', 'ステータス', '作成日',
];

function csvEscape(v: unknown): string {
  if (v === null || v === undefined) return '""';
  const s = String(v).replace(/"/g, '""');
  return `"${s}"`;
}

function rowToCsvLine(r: Record<string, unknown>): string {
  return [
    csvEscape(r.application_number),
    csvEscape(r.applicant),
    csvEscape(r.department),
    csvEscape(r.form_type),
    r.expected_amount ?? 0,
    r.actual_amount   ?? 0,
    r.transfer_date ?? '',   // already YYYY-MM-DD from the query; no Date round-trip
    csvEscape(r.accounting_note),
    csvEscape(r.settlement_status),
    new Date(r.created_at as string).toLocaleDateString('ja-JP'),
  ].join(',');
}

// ── Cursor-based row streaming ───────────────────────────────────────────────
const BATCH_SIZE = 500;

interface CursorClient {
  read: (n: number, cb: (err: Error | null, rows: Record<string, unknown>[]) => void) => void;
  close: (cb?: () => void) => void;
}

async function readBatch(cursor: CursorClient): Promise<Record<string, unknown>[]> {
  return new Promise((resolve, reject) => {
    cursor.read(BATCH_SIZE, (err, rows) => {
      if (err) reject(err);
      else resolve(rows);
    });
  });
}

// ── Job processor ────────────────────────────────────────────────────────────
async function processCsvExport(job: Job<CsvExportPayload>): Promise<{ filename: string; rowCount: number }> {
  const jobId = job.id!;
  const { userId, ids, selectAll, filter, approvedFrom, approvedTo, transferFrom, transferTo } = job.data;

  await setCsvExportMeta(jobId, { status: 'processing' });

  const filename = `settlements_${jobId}.csv`;
  const filepath = path.join(EXPORTS_DIR, filename);

  // Acquire a dedicated client so we can use pg-cursor (pool.query won't work).
  const client = await pool.connect();
  let rowCount = 0;
  let writeStream: fs.WriteStream | null = null;

  try {
    // BOM + header so Excel opens it as UTF-8 with proper columns
    writeStream = fs.createWriteStream(filepath, { encoding: 'utf8' });
    writeStream.write('﻿');
    writeStream.write(HEADERS.join(',') + '\r\n');

    // Build query — same shape as the old sync route, just no LIMIT
    let sql: string;
    let params: unknown[];

    const SELECT_COLS = `
        SELECT
          a.application_number,
          u.full_name AS applicant,
          d.name      AS department,
          ft.title_ja AS form_type,
          s.expected_amount,
          COALESCE(s.adjusted_amount, s.actual_amount) AS actual_amount,
          /* TO_CHAR for the same reason as accountingRoutes.ts: a bare DATE comes back
             as a JS Date at server-local midnight. new Date(...).toLocaleDateString()
             below only produced the right day because this box runs JST — on a UTC
             server (the EC2 default) every 振込日 in the export would be a day early. */
          TO_CHAR(s.transfer_date, 'YYYY-MM-DD') AS transfer_date,
          s.accounting_note,
          s.status    AS settlement_status,
          s.created_at
        FROM settlements s
        JOIN applications a    ON a.id = s.application_id
        JOIN form_templates ft ON ft.id = a.template_id
        JOIN users u           ON u.id = a.applicant_id
        LEFT JOIN departments d ON d.id = u.department_id`;

    // Same status mapping as GET /accounting/settlements — keeps CSV exports
    // an exact match for whatever the on-screen 状態 pill shows.
    const STATUS_CLAUSE: Record<string, string> = {
      ALL:     `a.status IN ('SETTLEMENT_APPROVED', 'COMPLETED')`,
      PENDING: `a.status = 'SETTLEMENT_APPROVED'`,
      DONE:    `a.status = 'COMPLETED'`,
    };
    const statusClause = STATUS_CLAUSE[filter ?? 'ALL'] ?? STATUS_CLAUSE.ALL;

    if (ids && ids.length > 0) {
      // Specific IDs — manual row selection
      sql    = `${SELECT_COLS} WHERE s.id = ANY($1::uuid[]) ORDER BY s.created_at DESC`;
      params = [ids];
    } else if (selectAll) {
      // Filtered export — status + both date ranges, matching the on-screen
      // filter exactly (same builder the list endpoint uses).
      params = [];
      const dateClause = appendDateFilters({ approvedFrom, approvedTo, transferFrom, transferTo }, params);
      sql = `${SELECT_COLS}
        WHERE ${statusClause}
          AND a.archived_at IS NULL${dateClause}
        ORDER BY s.created_at DESC`;
    } else {
      // No filter — export all accounting-ready settlements (SETTLEMENT_APPROVED or COMPLETED).
      // Excludes PENDING_SETTLEMENT — approval not yet complete, not accounting's concern.
      sql    = `${SELECT_COLS} WHERE a.status IN ('SETTLEMENT_APPROVED', 'COMPLETED') AND a.archived_at IS NULL ORDER BY s.created_at DESC`;
      params = [];
    }

    const cursor = client.query(new Cursor(sql, params)) as unknown as CursorClient;

    // Read until empty
    while (true) {
      const rows = await readBatch(cursor);
      if (rows.length === 0) break;
      for (const r of rows) {
        writeStream.write(rowToCsvLine(r) + '\r\n');
        rowCount++;
      }
      // Periodically update progress for long jobs
      if (rowCount % (BATCH_SIZE * 10) === 0) {
        await job.updateProgress(rowCount);
      }
    }

    await new Promise<void>((resolve, reject) => {
      cursor.close((err?: unknown) => err ? reject(err as Error) : resolve());
    });

    await new Promise<void>((resolve, reject) => {
      writeStream!.end((err?: unknown) => err ? reject(err as Error) : resolve());
    });
  } catch (err) {
    // Best-effort cleanup of partial file
    if (writeStream) writeStream.destroy();
    fs.promises.unlink(filepath).catch(() => {});
    throw err;
  } finally {
    client.release();
  }

  await setCsvExportMeta(jobId, {
    status:     'ready',
    filename,
    rowCount,
    finishedAt: Date.now(),
  });

  // Notify requesting user via outbox → SSE.
  // Outbox publisher worker picks this up + fans out to all API instances.
  try {
    await withTransaction(async (client) => {
      await insertOutboxEvent(client, {
        event_type:         'CSV_EXPORT_READY',
        entity_type:        'csv_export',
        entity_id:          null,
        recipient_user_ids: [userId],
        payload:            { jobId, filename, rowCount },
      });
    });
  } catch (err) {
    // Don't fail the job over a missed event — the user can poll status as fallback
    console.error('[csv-worker] outbox emit failed for job', jobId, err);
  }

  return { filename, rowCount };
}

// ── Worker bootstrap ─────────────────────────────────────────────────────────
const worker = new Worker<CsvExportPayload>(
  CSV_EXPORT_QUEUE_NAME,
  processCsvExport,
  {
    connection:  bullConnection,
    concurrency: 2,           // tune up if exports are common; CSV is I/O-bound
  },
);

worker.on('completed', (job) => {
  console.log(`[csv-worker] job ${job.id} completed (${job.returnvalue?.rowCount ?? '?'} rows)`);
});

worker.on('failed', async (job, err) => {
  if (!job) return;
  console.error(`[csv-worker] job ${job.id} failed:`, err.message);
  // Mark ready=false so API can return error to user.
  /* Caught, because this is an EventEmitter listener: if it rejects, nothing awaits
     the promise, so it becomes an unhandled rejection and Node exits the whole worker.
     A job most plausibly fails BECAUSE Redis just went away — exactly when this write
     rejects (the shared client fails fast; see config/redis.ts). Losing the 'failed'
     marker is fine: the meta key has a TTL and the job is already gone. */
  try {
    await setCsvExportMeta(job.id!, {
      status:     'failed',
      error:      err.message,
      finishedAt: Date.now(),
    });
  } catch (metaErr) {
    console.error(`[csv-worker] could not record failure for job ${job.id}:`, (metaErr as Error).message);
  }
});

worker.on('error', (err) => {
  console.error('[csv-worker] worker error', err);
});

console.log('[csv-worker] running');

// ── Export file retention ────────────────────────────────────────────────────
// Nothing else deletes finished exports: the Redis metadata expires but the .csv stayed on
// disk forever, unreachable through the API and invisible until the volume filled. Sweeping
// here (rather than by cron) keeps the file's lifetime owned by the process that created it,
// and uses the SAME constant as the metadata TTL so a link never outlives its file.
//
// Safe by construction:
//   • age is taken from mtime, and the window (24h) is orders of magnitude longer than any
//     export takes, so a file still being written can never be selected;
//   • only names this worker could have produced are considered, so pointing EXPORTS_DIR at a
//     shared directory could never delete someone else's data;
//   • every failure is swallowed per-file — a sweep must never take down the worker that does
//     the actual exports.
const RETENTION_MS   = CSV_RETENTION_HOURS * 60 * 60 * 1000;
const SWEEP_EVERY_MS = 6 * 60 * 60 * 1000;
const EXPORT_NAME_RE = /^[A-Za-z0-9_-]+\.csv$/;

async function sweepOldExports(): Promise<void> {
  let removed = 0;
  let names: string[];
  try {
    names = await fs.promises.readdir(EXPORTS_DIR);
  } catch (err) {
    console.error('[csv-worker] sweep: cannot read exports dir', err);
    return;
  }

  const cutoff = Date.now() - RETENTION_MS;
  for (const name of names) {
    if (!EXPORT_NAME_RE.test(name)) continue;
    const full = path.join(EXPORTS_DIR, name);
    try {
      const st = await fs.promises.stat(full);
      if (!st.isFile() || st.mtimeMs >= cutoff) continue;
      await fs.promises.unlink(full);
      removed++;
    } catch { /* vanished or locked — next sweep will catch it */ }
  }
  if (removed > 0) {
    console.log(`[csv-worker] swept ${removed} export(s) older than ${CSV_RETENTION_HOURS}h`);
  }
}

// On boot as well as on a timer: a worker that has been down for a while comes back to a
// backlog, and a long-lived process would otherwise wait a full interval before its first tidy.
void sweepOldExports();
const sweepTimer = setInterval(() => void sweepOldExports(), SWEEP_EVERY_MS);

// ── Graceful shutdown ────────────────────────────────────────────────────────
const shutdown = async (signal: string): Promise<void> => {
  console.log(`[csv-worker] ${signal} received, draining`);
  clearInterval(sweepTimer);
  await worker.close();
  await pool.end();
  process.exit(0);
};

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT',  () => void shutdown('SIGINT'));
