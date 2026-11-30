/**
 * 添付ファイル一括ダウンロード (ZIP) — every file one application references, in one
 * download. Built for the big monthly forms that carry dozens of receipts.
 *
 * Files live in a private Shared Drive that only the service account can read, so — like
 * GET /api/files/:id — the server is the proxy: it reads each file from Drive and writes
 * it straight into the ZIP as it goes. Nothing is buffered in memory or on disk.
 *
 * ── LOAD CONTROLS (production is one t2.medium shared with Postgres + Redis) ─────────
 *   · STORE, not deflate: receipts are JPEG / PDF / PNG, already compressed. Deflating
 *     them again burns CPU for ~0 % size gain.
 *   · One file at a time: the next Drive download starts only when the previous entry
 *     is fully written, so a 200-file ZIP holds one Drive stream, not 200.
 *   · Backpressure: piped to the response, so a slow client slows the Drive reads
 *     instead of piling bytes up in memory.
 *   · Concurrency: at most MAX_ACTIVE ZIP jobs server-wide and one per user; the rest get
 *     429 + Retry-After. (In-process counter: correct because the API runs as ONE pm2
 *     fork process. ponytail: if it ever moves to cluster mode, make this a Redis counter.)
 *   · Caps: MAX_FILES / MAX_BYTES per ZIP — beyond that, download per file.
 *   · Cancel: if the browser goes away, the archive and the current Drive stream stop.
 */
import fs from 'fs';
import path from 'path';
import { once } from 'events';
import type { Readable } from 'stream';
import type { Response } from 'express';
import { ZipArchive } from 'archiver';
import { isDriveEnabled, getDriveDownloadStream } from './driveService';

export const ZIP_LIMITS = { maxActive: 2, maxFiles: 200, maxBytes: 500 * 1024 * 1024 } as const;

let active = 0;
const activeUsers = new Set<string>();

/** Take a ZIP slot, or say why not. The returned release is idempotent. */
export function acquireZipSlot(userId: string): { release: () => void } | { busy: 'server' | 'user' } {
  if (activeUsers.has(userId)) return { busy: 'user' };
  if (active >= ZIP_LIMITS.maxActive) return { busy: 'server' };
  active++;
  activeUsers.add(userId);
  let done = false;
  return {
    release: () => {
      if (done) return;
      done = true;
      active--;
      activeUsers.delete(userId);
    },
  };
}

export interface ZipFile {
  id: string;
  original_name: string;
  stored_path: string | null;
  drive_file_id: string | null;
  /** Folder inside the ZIP ('申請/' / '精算/' or ''). */
  folder: string;
  receipt_no: string | null;
}

/** Windows / macOS-safe entry name; keeps Japanese. */
export function safeEntryName(name: string): string {
  const cleaned = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/^\.+/, '_').trim();
  return (cleaned || 'file').slice(0, 150);
}

/** 「001_申請番号-001_領収書.pdf」 — numbered so names never collide and order is kept. */
export function entryName(f: ZipFile, i: number): string {
  const no = String(i + 1).padStart(3, '0');
  return `${f.folder}${no}_${f.receipt_no ? `${safeEntryName(f.receipt_no)}_` : ''}${safeEntryName(f.original_name)}`;
}

const UPLOADS_DIR = path.join(__dirname, '../../uploads');

async function openFile(f: ZipFile): Promise<Readable | null> {
  if (f.drive_file_id && isDriveEnabled()) return (await getDriveDownloadStream(f.drive_file_id)) as Readable;
  if (!f.stored_path) return null;
  const abs = path.resolve(UPLOADS_DIR, f.stored_path);
  /* stored_path is server-written, but never let a bad row read outside uploads/. */
  if (!abs.startsWith(path.resolve(UPLOADS_DIR) + path.sep)) return null;
  return fs.existsSync(abs) ? fs.createReadStream(abs) : null;
}

/**
 * Stream `files` as a ZIP into `res`. Headers must already be set. Resolves when the
 * archive is complete or the client went away; never throws after headers are sent.
 */
export async function streamZip(res: Response, files: ZipFile[], onClientGone: (cb: () => void) => void): Promise<{ ok: boolean; missing: number }> {
  const archive = new ZipArchive({ store: true });
  let current: Readable | null = null;
  let gone = false;
  let failed = false;
  /* Settles when the job must stop (client gone / archive error), so a wait for the next
     'entry' can never hang on an aborted archive. */
  let stop!: () => void;
  const stopped = new Promise<void>((r) => { stop = r; });
  onClientGone(() => { gone = true; current?.destroy(); archive.abort(); stop(); });
  archive.on('warning', (e) => console.warn('[zip] warning:', e));
  archive.on('error', (e) => { failed = true; console.error('[zip] archive error:', e); res.destroy(e); stop(); });
  archive.pipe(res);

  const missing: string[] = [];
  for (let i = 0; i < files.length && !gone && !failed; i++) {
    const f = files[i];
    try {
      current = await openFile(f);
    } catch (e) {
      console.error('[zip] open failed', { fileId: f.id }, e);
      current = null;
    }
    if (!current) { missing.push(entryName(f, i)); continue; }
    archive.append(current, { name: entryName(f, i) });
    /* Wait until this entry is fully written before opening the next Drive stream. */
    await Promise.race([once(archive, 'entry'), stopped]).catch(() => undefined);   // once() rejects on 'error'
    current = null;
  }
  if (gone || failed) return { ok: false, missing: missing.length };
  /* Never fail silently: a file Drive could not return is named in a note inside the ZIP. */
  if (missing.length) {
    archive.append(`次のファイルは取得できませんでした:\n${missing.join('\n')}\n`, { name: '_取得できなかったファイル.txt' });
  }
  await archive.finalize();
  return { ok: true, missing: missing.length };
}
