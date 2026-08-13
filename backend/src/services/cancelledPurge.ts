// Cancelled-application purge — permanently deletes applications the applicant withdrew, once
// they are older than CANCEL_PURGE_AFTER_DAYS (default 30). Runs on a cron schedule.
//
// WHY THIS EXISTS
// Cancelling is a state transition, not a delete: the row survives so admin can still see what
// happened and the 申請番号 is never reused. But a withdrawn application is not a business record
// anybody needs forever — without a purge, "cancel" would just be a slow leak of dead rows,
// uploaded files and Drive objects. The retention window is the compromise: a month for anyone to
// notice and act, then the storage goes back.
//
// WHAT SURVIVES THE PURGE
// One audit_logs row per application, carrying its 申請番号 in the metadata. audit_logs.entity_id
// deliberately has NO foreign key, so the entry outlives the row it points at — that is what
// keeps 監査ログ readable afterwards, and the number can never be reissued because
// application_number_sequences.last_seq only increments and is keyed by template/year/prefix,
// independent of these rows.
//
// Safe-by-design, mirroring archiveCleanup:
//   - Only status='CANCELLED' is ever touched. Nothing else can be reached from here.
//   - Age is measured from cancelled_at, which ONLY a real cancellation sets. Using archived_at
//     would eventually schedule auto-archived COMPLETED work for deletion.
//   - Batched with FOR UPDATE SKIP LOCKED → short transactions, never blocks live traffic.
//   - Physical files are removed before the row, since the DB rows go with ON DELETE CASCADE and
//     would otherwise leave orphaned bytes on disk / in Drive.
//   - Disabled unless CANCEL_PURGE_ENABLED === 'true'. A destructive scheduled job should never
//     be on by default.

import cron from 'node-cron';
import { withTransaction } from '../config/db';
import { redis } from '../config/redis';
import { env } from '../config/env';
import { deleteFilesForApplication } from './fileCleanup';
import type pg from 'pg';

const BATCH_SIZE = 100;    // smaller than archive's 500: each row also does file I/O
const MAX_BATCHES = 100;   // backstop vs a runaway loop (10k rows per run)

interface Purged { count: number; applicants: string[] }

async function purgeBatch(afterDays: number): Promise<Purged> {
  return withTransaction(async (client: pg.PoolClient) => {
    const picked = await client.query<{
      id: string; applicant_id: string; application_number: string | null; cancelled_at: Date;
    }>(
      `SELECT id, applicant_id, application_number, cancelled_at
         FROM applications
        WHERE status = 'CANCELLED'
          AND cancelled_at IS NOT NULL
          AND cancelled_at < NOW() - ($1 || ' days')::interval
        ORDER BY cancelled_at ASC
        LIMIT ${BATCH_SIZE}
        FOR UPDATE SKIP LOCKED`,
      [String(afterDays)],
    );
    if (picked.rows.length === 0) return { count: 0, applicants: [] };

    for (const row of picked.rows) {
      // Audit BEFORE the delete, and copy the number into the metadata — in a moment there will
      // be no row to join to. actor_id is NULL because nobody did this; the reason says so.
      await client.query(
        `INSERT INTO audit_logs (actor_id, action, entity_type, entity_id, metadata)
         VALUES (NULL, 'APPLICATION_PURGED', 'application', $1, $2::jsonb)`,
        [row.id, JSON.stringify({
          application_number: row.application_number,
          previous_status:    'CANCELLED',
          cancelled_at:       row.cancelled_at,
          reason:             `auto: cancelled > ${afterDays} days`,
        })],
      );
      await deleteFilesForApplication(row.id, client, 'application_purged');
    }

    await client.query(
      `DELETE FROM applications WHERE id = ANY($1::uuid[])`,
      [picked.rows.map((r) => r.id)],
    );

    return {
      count: picked.rows.length,
      applicants: Array.from(new Set(picked.rows.map((r) => r.applicant_id))),
    };
  });
}

export async function runCancelledPurge(afterDays = env.CANCEL_PURGE_AFTER_DAYS): Promise<number> {
  let total = 0;
  const affected = new Set<string>();

  for (let i = 0; i < MAX_BATCHES; i++) {
    const { count, applicants } = await purgeBatch(afterDays);
    if (count === 0) break;
    total += count;
    applicants.forEach((a) => affected.add(a));
  }

  if (affected.size > 0) {
    const keys = ['dashboard:admin-overview', ...Array.from(affected, (uid) => `dashboard:summary:${uid}`)];
    await redis.del(...keys).catch(() => { /* redis down → TTL handles it */ });
  }

  return total;
}

export function scheduleCancelledPurge(): void {
  if (env.CANCEL_PURGE_ENABLED !== 'true') {
    console.log('[purge] CANCEL_PURGE_ENABLED not "true" — cancelled-application purge disabled');
    return;
  }
  const schedule = env.CANCEL_PURGE_CRON;
  if (!cron.validate(schedule)) {
    console.error(`[purge] invalid CANCEL_PURGE_CRON "${schedule}" — worker not started`);
    return;
  }
  console.log(`[purge] scheduled cancelled-application purge at cron "${schedule}" (cancelled > ${env.CANCEL_PURGE_AFTER_DAYS}d)`);
  cron.schedule(schedule, async () => {
    const start = Date.now();
    try {
      const n = await runCancelledPurge();
      if (n > 0) {
        console.log(`[purge] run complete — ${n} cancelled application(s) deleted in ${Date.now() - start}ms`);
      }
    } catch (err) {
      console.error('[purge] run failed:', err);
    }
  });
}
