/**
 * Drive housekeeping CLI.
 *
 *   npx tsx scripts/drive-tags.ts status     what the DB references vs. what Drive holds
 *   npx tsx scripts/drive-tags.ts backfill   stamp the app marker on files the DB still references
 *   npx tsx scripts/drive-tags.ts audit      run the orphan sweep now (honours DRIVE_AUDIT_APPLY)
 *
 * WHY backfill EXISTS
 * The sweep only ever touches files carrying `appProperties.ringo=1`, stamped at upload. Files
 * uploaded before that marker existed carry nothing, so they can never be swept — and they are
 * indistinguishable from a human's file in the same folder, which is exactly the ambiguity the
 * marker removes. Backfill closes that gap for the files the DB still knows about: those are
 * provably ours. A file whose row is already gone cannot be recovered this way and has to be
 * cleared by hand — there is no safe automatic answer for it.
 *
 * Read-only unless you pass `backfill`, and `audit` still obeys DRIVE_AUDIT_APPLY.
 */
import 'dotenv/config';
import { query } from '../src/config/db';
import { isDriveEnabled, tagExistingDriveFile, listDriveOrphans } from '../src/services/driveService';
import { runDriveAudit } from '../src/services/driveAudit';

async function referenced(): Promise<Array<{ id: string; source: string; name: string }>> {
  const r = await query(
    `SELECT drive_file_id AS id, 'uploaded_files' AS source, COALESCE(original_name, '(no name)') AS name
       FROM uploaded_files WHERE drive_file_id IS NOT NULL
     UNION ALL
     SELECT drive_file_id, 'receipts', receipt_number
       FROM receipts WHERE drive_file_id IS NOT NULL`,
    [],
  );
  return r.rows as Array<{ id: string; source: string; name: string }>;
}

async function main(): Promise<void> {
  const cmd = process.argv[2] ?? 'status';
  if (!isDriveEnabled()) {
    console.log('Drive integration is not configured — nothing to do.');
    return;
  }

  if (cmd === 'status') {
    const rows = await referenced();
    const bySource = rows.reduce<Record<string, number>>(
      (a, r) => ({ ...a, [r.source]: (a[r.source] ?? 0) + 1 }), {});
    console.log('Drive ids the DB references:', rows.length, bySource);

    const orphans = await listDriveOrphans(new Set(rows.map((r) => r.id)));
    console.log(`app-tagged files Drive holds that the DB does NOT reference: ${orphans.length}`);
    for (const o of orphans.slice(0, 30)) {
      console.log(`  ${o.id}  ${o.createdTime ?? '?'}  ${o.name}`);
    }
    console.log('\nUntagged files are invisible to this scan by design — including every file'
              + '\nuploaded before the marker shipped, and every file a human put in the folder.');
    return;
  }

  if (cmd === 'backfill') {
    const rows = await referenced();
    let tagged = 0;
    let missing = 0;
    for (const r of rows) {
      const res = await tagExistingDriveFile(r.id);
      res === 'tagged' ? tagged++ : missing++;
      if (res === 'missing') console.log(`  missing in Drive: ${r.id} (${r.source} ${r.name})`);
    }
    console.log(`backfill done — tagged ${tagged}, missing ${missing} of ${rows.length}`);
    return;
  }

  if (cmd === 'audit') {
    const res = await runDriveAudit();
    console.log(res.apply
      ? `audit applied — trashed ${res.trashed}, failed ${res.failed}`
      : `audit report-only — ${res.scanned} orphan(s) listed above; set DRIVE_AUDIT_APPLY=true to act`);
    return;
  }

  console.log('usage: drive-tags.ts [status|backfill|audit]');
}

main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
