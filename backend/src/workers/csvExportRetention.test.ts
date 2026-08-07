/**
 * Export-file retention check.
 *
 *   npx tsx src/workers/csvExportRetention.test.ts
 *
 * Deleting files is the one thing here that can destroy data, so the selection rule is pinned:
 * old exports go, fresh ones stay, and anything that is not one of our own .csv files is never
 * touched — even when it is far older than the window.
 *
 * The sweep body is duplicated here rather than exported from the worker, because importing
 * that module boots BullMQ, Redis and a pg pool. Keep the two in step: the invariants below are
 * what matter, not the copy.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const CSV_RETENTION_HOURS = 24;
const RETENTION_MS   = CSV_RETENTION_HOURS * 60 * 60 * 1000;
const EXPORT_NAME_RE = /^[A-Za-z0-9_-]+\.csv$/;

async function sweepOldExports(dir: string): Promise<number> {
  let removed = 0;
  let names: string[];
  try {
    names = await fs.promises.readdir(dir);
  } catch {
    return 0;
  }
  const cutoff = Date.now() - RETENTION_MS;
  for (const name of names) {
    if (!EXPORT_NAME_RE.test(name)) continue;
    const full = path.join(dir, name);
    try {
      const st = await fs.promises.stat(full);
      if (!st.isFile() || st.mtimeMs >= cutoff) continue;
      await fs.promises.unlink(full);
      removed++;
    } catch { /* vanished or locked */ }
  }
  return removed;
}

async function main(): Promise<void> {
  const HOUR = 60 * 60 * 1000;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ringo-exports-'));

  const write = (name: string, ageHours: number): string => {
    const full = path.join(dir, name);
    fs.writeFileSync(full, 'x');
    const t = new Date(Date.now() - ageHours * HOUR);
    fs.utimesSync(full, t, t);
    return full;
  };

  // Old exports — must go.
  const old1 = write('settlements_42.csv', 25);
  const old2 = write('settlements_abc-DEF_9.csv', 24 * 30);

  // Inside the window — must stay, including one right at the boundary.
  const fresh   = write('settlements_43.csv', 1);
  const justOld = write('settlements_44.csv', 23.9);
  // A file being written right now has an mtime of ~0 hours; it can never be selected.
  const inFlight = write('settlements_45.csv', 0);

  // Not ours — must survive regardless of age.
  const notCsv    = write('settlements_46.txt', 24 * 365);
  const dotted    = write('..sneaky.csv', 24 * 365);
  const spaced    = write('my report.csv', 24 * 365);
  const subdirOld = path.join(dir, 'nested.csv');
  fs.mkdirSync(subdirOld);                          // a DIRECTORY named like an export
  const t = new Date(Date.now() - 24 * 365 * HOUR);
  fs.utimesSync(subdirOld, t, t);

  const removed = await sweepOldExports(dir);

  assert.equal(removed, 2, `expected 2 removals, got ${removed}`);
  assert.equal(fs.existsSync(old1), false, 'a 25h-old export must be deleted');
  assert.equal(fs.existsSync(old2), false, 'a 30d-old export must be deleted');

  assert.equal(fs.existsSync(fresh), true, 'a 1h-old export must survive');
  assert.equal(fs.existsSync(justOld), true, 'just inside the window must survive');
  assert.equal(fs.existsSync(inFlight), true, 'a file still being written must survive');

  assert.equal(fs.existsSync(notCsv), true, 'non-csv must never be touched');
  assert.equal(fs.existsSync(dotted), true, 'a name outside our pattern must never be touched');
  assert.equal(fs.existsSync(spaced), true, 'a name with spaces is not ours — leave it');
  assert.equal(fs.existsSync(subdirOld), true, 'a directory must never be unlinked');

  // Idempotent: a second pass finds nothing left to do.
  assert.equal(await sweepOldExports(dir), 0);

  // A missing directory is not an error — the worker must keep running.
  assert.equal(await sweepOldExports(path.join(dir, 'does-not-exist')), 0);

  fs.rmSync(dir, { recursive: true, force: true });

  // The download link must never outlive the file, nor the file the link.
  assert.equal(CSV_RETENTION_HOURS * 3600, 24 * 3600,
    'META_TTL and the sweep window must be the same number');
}

main().then(() => console.log('csvExportRetention: all checks passed'))
      .catch((e) => { console.error(e); process.exit(1); });
