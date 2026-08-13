// Shared physical-file deletion helpers.
//
// Call deleteFilesForApplication BEFORE the DB DELETE so uploaded_files rows
// are still readable. The ON DELETE CASCADE on applications→uploaded_files
// handles DB row cleanup after the application row is gone.
//
// Used by:
//   applicationRoutes DELETE  — draft delete
//   fileRoutes DELETE         — single-file removal (draft-linked allowed)
//   cancelledPurge            — 30-day purge of withdrawn applications
//   orphanCleanup             — hourly sweep of never-claimed uploads
//   driveAudit                — weekly sweep of app-tagged files the DB forgot
//
// EVERY removal is written to audit_logs. A file is business evidence: 「消えている」
// with no record of who removed it, when, or why is indistinguishable from data loss, and
// the answer has to survive the row that referenced it being gone. So the log carries the
// Drive id and the original filename, not just the row id.

import path from 'path';
import fs from 'fs';
import { query } from '../config/db';
import { isDriveEnabled, deleteFromDrive } from './driveService';
import type { PoolClient } from 'pg';

const UPLOADS_DIR = path.join(process.cwd(), 'uploads');

export interface FileRow {
  id: string;
  stored_path: string;
  drive_file_id: string | null;
  original_name?: string | null;
}

/** Why a file was removed — recorded verbatim in the audit row. */
export type RemovalReason =
  | 'application_deleted'
  | 'application_purged'
  | 'file_removed_by_user'
  | 'unclaimed_upload'
  | 'drive_orphan_sweep';

export type RemovalOutcome = 'trashed' | 'already-gone' | 'local-deleted' | 'failed';

type Runner = Pick<PoolClient, 'query'> | undefined;
const run = (client: Runner) =>
  client ? client.query.bind(client) : (sql: string, params?: unknown[]) => query(sql, params ?? []);

/**
 * One audit row per file removed.
 *
 * actor_id is NULL for the scheduled jobs and set when a request removed the file — the same
 * convention cancelledPurge uses, with the trigger named in metadata either way so a NULL actor
 * is never just "unknown".
 */
export async function logFileRemoval(
  entry: {
    entityType: 'file' | 'receipt';
    entityId:   string;
    driveFileId: string | null;
    name:        string | null;
    reason:      RemovalReason;
    outcome:     RemovalOutcome;
    applicationId?: string | null;
    error?:      string;
  },
  actorId?: string | null,
  client?: PoolClient,
): Promise<void> {
  await run(client)(
    `INSERT INTO audit_logs (actor_id, action, entity_type, entity_id, metadata)
     VALUES ($1, 'FILE_REMOVED', $2, $3, $4::jsonb)`,
    [
      actorId ?? null,
      entry.entityType,
      entry.entityId,
      JSON.stringify({
        drive_file_id:  entry.driveFileId,
        original_name:  entry.name,
        reason:         entry.reason,
        outcome:        entry.outcome,
        application_id: entry.applicationId ?? null,
        ...(entry.error ? { error: entry.error } : {}),
        ...(actorId ? {} : { triggered_by: 'system' }),
      }),
    ],
  );
}

/**
 * Physically remove one file, whichever backend holds it.
 *
 * Never throws: a cleanup pass must finish and account for every file even when one removal
 * fails. The failure is returned AND logged, so a leak is visible in 監査ログ instead of being
 * swallowed by `catch { /* already gone *​/ }` — which is exactly how the shared-drive
 * permission problem stayed invisible for months.
 */
export async function deletePhysicalFile(
  f: Pick<FileRow, 'stored_path' | 'drive_file_id'>,
): Promise<{ outcome: RemovalOutcome; error?: string }> {
  if (f.drive_file_id && isDriveEnabled()) {
    try {
      return { outcome: await deleteFromDrive(f.drive_file_id) };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`[file-cleanup] Drive removal FAILED for ${f.drive_file_id}: ${msg}`);
      return { outcome: 'failed', error: msg };
    }
  }
  if (f.stored_path && !f.stored_path.startsWith('drive:')) {
    try {
      fs.unlinkSync(path.join(UPLOADS_DIR, f.stored_path));
      return { outcome: 'local-deleted' };
    } catch {
      return { outcome: 'already-gone' };   // ENOENT — nothing left to remove
    }
  }
  return { outcome: 'already-gone' };
}

/**
 * Every physical file belonging to an application: uploads AND settlement receipts.
 *
 * Receipts were the leak. `receipts.drive_file_id` is NOT NULL, receipts cascade away with
 * settlements which cascade with the application, and no code path ever removed the Drive file —
 * so deleting an application orphaned every receipt attached to it, permanently and silently.
 *
 * Pass the transaction client when called inside a transaction so the SELECTs see the same
 * snapshot (the rows still exist before CASCADE fires) and the audit rows commit with the delete.
 */
export async function deleteFilesForApplication(
  applicationId: string,
  client?: PoolClient,
  reason: RemovalReason = 'application_deleted',
  actorId?: string | null,
): Promise<{ removed: number; failed: number }> {
  const q = run(client);

  const uploads = await q(
    `SELECT id, stored_path, drive_file_id, original_name
       FROM uploaded_files WHERE application_id = $1`,
    [applicationId],
  );
  const receipts = await q(
    `SELECT r.id, r.drive_file_id, r.receipt_number
       FROM receipts r
       JOIN settlements s ON s.id = r.settlement_id
      WHERE s.application_id = $1`,
    [applicationId],
  );

  let removed = 0;
  let failed  = 0;

  for (const f of uploads.rows as FileRow[]) {
    const res = await deletePhysicalFile(f);
    res.outcome === 'failed' ? failed++ : removed++;
    await logFileRemoval({
      entityType: 'file', entityId: f.id, driveFileId: f.drive_file_id,
      name: f.original_name ?? null, reason, outcome: res.outcome,
      applicationId, error: res.error,
    }, actorId, client);
  }

  for (const r of receipts.rows as Array<{ id: string; drive_file_id: string; receipt_number: string }>) {
    const res = await deletePhysicalFile({ stored_path: '', drive_file_id: r.drive_file_id });
    res.outcome === 'failed' ? failed++ : removed++;
    await logFileRemoval({
      entityType: 'receipt', entityId: r.id, driveFileId: r.drive_file_id,
      name: r.receipt_number, reason, outcome: res.outcome,
      applicationId, error: res.error,
    }, actorId, client);
  }

  if (removed || failed) {
    console.log(`[file-cleanup] application ${applicationId}: removed ${removed}, failed ${failed}`
              + ` (${uploads.rows.length} upload(s), ${receipts.rows.length} receipt(s))`);
  }
  return { removed, failed };
}

// Delete a single file physically + its DB row.
// Used by fileRoutes DELETE for draft-linked files.
export async function deleteSingleFile(f: FileRow, actorId?: string | null): Promise<void> {
  const res = await deletePhysicalFile(f);
  await logFileRemoval({
    entityType: 'file', entityId: f.id, driveFileId: f.drive_file_id,
    name: f.original_name ?? null, reason: 'file_removed_by_user',
    outcome: res.outcome, error: res.error,
  }, actorId);
  await query(`DELETE FROM uploaded_files WHERE id = $1`, [f.id]);
}

// Link uploaded files referenced in form data to their application.
//
// Files upload on file-pick — BEFORE the application exists — so their rows
// start with application_id = NULL. Without this claim step nothing ever links
// them, and the hourly orphan sweep (application_id IS NULL AND >24h) would
// destroy receipts belonging to real submitted applications.
//
// Call inside the same transaction as any write that persists form data
// (submit / draft save / resubmit / settlement). Idempotent; scoped to the
// uploader so one user can never claim another's pending uploads.
export async function claimFilesForApplication(
  client:        PoolClient,
  applicationId: string,
  uploaderId:    string,
  formData:      unknown,
): Promise<void> {
  const ids = [
    ...new Set(
      [...JSON.stringify(formData ?? {}).matchAll(/\/api\/files\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/g)]
        .map((m) => m[1]),
    ),
  ];
  if (ids.length === 0) return;
  await client.query(
    `UPDATE uploaded_files
     SET application_id = $1
     WHERE id = ANY($2::uuid[]) AND uploader_id = $3 AND application_id IS NULL`,
    [applicationId, ids, uploaderId],
  );
}
