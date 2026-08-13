// Weekly Drive audit — the last line of defence against leaked files.
//
// A file becomes unreachable-but-present when the DB row that named it disappears without its
// removal running: applications→uploaded_files and applications→settlements→receipts are all
// ON DELETE CASCADE, so any delete path that skips deleteFilesForApplication leaves the bytes
// behind with nothing pointing at them. This job finds those and trashes them.
//
// TWO RULES THAT MAKE IT SAFE
//
// 1. It only ever considers files THIS APP UPLOADED — `appProperties.ringo=1`, stamped at upload
//    (driveService.RINGO_TAG). The previous version defined an orphan as "any file in the folder
//    that is not in uploaded_files", and the configured folders are a company shared drive, so it
//    queued unrelated business documents — a PDF flyer, a usage guide, screenshots — for
//    PERMANENT deletion. Twenty of them, on every run. Nothing was lost only because the service
//    account is a Content manager and cannot permanently delete; Drive returned 404 for each.
//    Provenance is now stored at upload instead of inferred here.
//
// 2. It compares against EVERY table that holds a Drive id — uploaded_files AND receipts. The
//    old version read uploaded_files only, so once receipts started living in Drive, every
//    receipt in the audit window looked like an orphan.
//
// REPORT-ONLY BY DEFAULT. Set DRIVE_AUDIT_APPLY=true to let it trash. Read one report first.
// Removals are trashed, not permanently deleted (30-day recovery in Drive), and every one is
// written to audit_logs so 監査ログ can answer "what happened to that file".
//
// Schedule: first run 2 h after startup, then every 7 days.

import { query } from '../config/db';
import { env } from '../config/env';
import { isDriveEnabled, deleteFromDrive, listDriveOrphans, type DriveOrphan } from './driveService';
import { logFileRemoval } from './fileCleanup';

const INITIAL_DELAY_MS = 2 * 60 * 60 * 1000;      // 2 hours
const INTERVAL_MS      = 7 * 24 * 60 * 60 * 1000; // 7 days
const WINDOW_DAYS      = 90;

/** Every Drive id the database still refers to, from every table that stores one. */
async function referencedDriveIds(): Promise<Set<string>> {
  const r = await query(
    `SELECT drive_file_id FROM uploaded_files WHERE drive_file_id IS NOT NULL
     UNION
     SELECT drive_file_id FROM receipts WHERE drive_file_id IS NOT NULL`,
    [],
  );
  return new Set((r.rows as { drive_file_id: string }[]).map((x) => x.drive_file_id));
}

export async function runDriveAudit(): Promise<{
  scanned: number; trashed: number; failed: number; apply: boolean;
}> {
  const apply = env.DRIVE_AUDIT_APPLY === 'true';
  const empty = { scanned: 0, trashed: 0, failed: 0, apply };
  if (!isDriveEnabled()) return empty;

  try {
    const known   = await referencedDriveIds();
    const orphans = await listDriveOrphans(known, WINDOW_DAYS);

    if (orphans.length === 0) {
      console.log(`[drive-audit] clean — ${known.size} referenced file(s), no app-uploaded orphans`);
      return empty;
    }

    // Always print the list, in both modes. A delete list nobody can read is a delete list
    // nobody can check, and in report-only mode this IS the output.
    console.log(`[drive-audit] ${orphans.length} app-uploaded file(s) no longer referenced`
              + ` (${known.size} still referenced)${apply ? ' — trashing' : ' — REPORT ONLY'}`);
    for (const o of orphans) {
      console.log(`  ${o.id}  ${o.createdTime ?? '?'}  ${fmtSize(o.size)}  ${o.name}`);
    }

    let trashed = 0;
    let failed  = 0;

    if (apply) {
      for (const o of orphans) {
        try {
          const outcome = await deleteFromDrive(o.id);
          trashed++;
          await logFileRemoval({
            entityType: 'file',
            // The uploaded_files row is long gone, so there is no uuid to point at. entity_id
            // stays NULL and the Drive id lives in metadata — searchable in 監査ログ either way.
            entityId: null as unknown as string,
            driveFileId: o.id, name: o.name,
            reason: 'drive_orphan_sweep', outcome,
          });
        } catch (err) {
          failed++;
          const msg = err instanceof Error ? err.message : String(err);
          console.error(`[drive-audit] could not trash ${o.id} (${o.name}): ${msg}`);
          await logFileRemoval({
            entityType: 'file', entityId: null as unknown as string,
            driveFileId: o.id, name: o.name,
            reason: 'drive_orphan_sweep', outcome: 'failed', error: msg,
          });
        }
      }
    }

    // One summary row per run, so 監査ログ shows the job ran even when it changed nothing —
    // "no record" and "never ran" must not look the same.
    await query(
      `INSERT INTO audit_logs (actor_id, action, entity_type, entity_id, metadata)
       VALUES (NULL, 'DRIVE_AUDIT_RUN', 'system', NULL, $1::jsonb)`,
      [JSON.stringify({
        mode:            apply ? 'apply' : 'report-only',
        window_days:     WINDOW_DAYS,
        referenced:      known.size,
        orphans_found:   orphans.length,
        trashed, failed,
        triggered_by:    'system',
        sample:          orphans.slice(0, 20).map((o) => ({ id: o.id, name: o.name, created: o.createdTime })),
      })],
    );

    console.log(`[drive-audit] done — found ${orphans.length}, trashed ${trashed}, failed ${failed}`
              + (apply ? '' : ' (set DRIVE_AUDIT_APPLY=true to act on this list)'));
    return { scanned: orphans.length, trashed, failed, apply };
  } catch (err) {
    console.error('[drive-audit] audit run failed:', err);
    return empty;
  }
}

const fmtSize = (n: number | null): string =>
  n == null ? '?' : n > 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)}MB` : `${Math.ceil(n / 1024)}KB`;

export function scheduleDriveAudit(): void {
  setTimeout(() => void runDriveAudit(), INITIAL_DELAY_MS);
  setInterval(() => void runDriveAudit(), INTERVAL_MS).unref();
}
