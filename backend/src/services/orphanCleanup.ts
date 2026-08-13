// Unclaimed-upload cleanup — runs every hour.
//
// Removes uploaded_files rows with application_id IS NULL older than 24 hours: uploads that were
// never attached to an application (user closed the form without submitting, or removed a file
// in the UI while the DELETE /files/:id call was lost to a network error).
//
// The physical file goes first, so a row is never left pointing at a file that is already gone.
// Removal + outcome go through fileCleanup, so these deletions land in 監査ログ like every other
// one — previously they were logged as a bare count, which meant a file that failed to delete was
// indistinguishable from one that succeeded.

import { query } from '../config/db';
import { deletePhysicalFile, logFileRemoval, type FileRow } from './fileCleanup';

const ORPHAN_AGE_HOURS = 24;
const INTERVAL_MS = 60 * 60 * 1000; // 1 hour

async function runOrphanCleanup(): Promise<void> {
  try {
    const r = await query(
      `SELECT id, stored_path, drive_file_id, original_name
       FROM uploaded_files
       WHERE application_id IS NULL
         AND created_at < NOW() - INTERVAL '${ORPHAN_AGE_HOURS} hours'`,
      [],
    );
    if (r.rows.length === 0) return;

    const rows = r.rows as FileRow[];
    let removed = 0;
    let failed  = 0;
    // The DB row is dropped either way: it describes a file we are done with, and keeping it
    // would only make the same failing removal retry every hour forever. The audit row is what
    // preserves the fact that it existed.
    for (const f of rows) {
      const res = await deletePhysicalFile(f);
      res.outcome === 'failed' ? failed++ : removed++;
      await logFileRemoval({
        entityType: 'file', entityId: f.id, driveFileId: f.drive_file_id,
        name: f.original_name ?? null, reason: 'unclaimed_upload',
        outcome: res.outcome, error: res.error,
      });
    }

    await query(`DELETE FROM uploaded_files WHERE id = ANY($1::uuid[])`, [rows.map((f) => f.id)]);
    console.log(`[orphan-cleanup] removed ${removed} unclaimed upload(s)`
              + (failed ? `, ${failed} FAILED (see 監査ログ)` : ''));
  } catch (err) {
    console.error('[orphan-cleanup] failed:', err);
  }
}

export function scheduleOrphanCleanup(): void {
  // Run once shortly after startup, then every hour.
  setTimeout(() => void runOrphanCleanup(), 5 * 60 * 1000);
  setInterval(() => void runOrphanCleanup(), INTERVAL_MS).unref();
}
