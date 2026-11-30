// Auth-gated file serving. Replaces public /uploads static mount.
// Receipts/images should be migrated to Google Drive — fall back to local
// disk only for legacy rows where drive_url is null.

import { Router, Request, Response } from 'express';
import path from 'path';
import fs from 'fs';
import fsPromises from 'fs/promises';
import { query } from '../config/db';
import { isAdminUser, requireAuth } from '../middlewares/authMiddleware';
import { assertCanReadApp } from '../middlewares/authz';
import { isDriveEnabled, getDriveFileBuffer, getDriveDownloadStream, getDriveThumbnail } from '../services/driveService';
import { deleteSingleFile, type FileRow } from '../services/fileCleanup';
import { extractReceiptData, extractCustomFields, CustomFieldSpec } from '../services/geminiService';
import { env } from '../config/env';
import { contentDisposition } from '../services/filenames';
import { servingHeaders, isInlineSafe, isAiReadable, AI_MAX_BYTES } from '../services/fileSafety';
import { ocrLimiter, zipLimiter } from '../middlewares/rateLimit';
import { acquireZipSlot, streamZip, ZIP_LIMITS, type ZipFile } from '../services/attachmentZip';
import { receiptNumbersForFiles } from '../services/receiptNumbers';

/** Images/PDF render in-page; everything else downloads (fileSafety.servingHeaders).
 *  `download` (?download=1, the ⬇ button) forces a save under the original name. */
function setFileHeaders(res: Response, mime: string, name: string, download = false): void {
  const h = servingHeaders(mime);
  res.setHeader('Content-Type', h.type);
  res.setHeader('Content-Disposition', contentDisposition(name, download ? 'attachment' : h.disposition));
  if (h.sandbox) res.setHeader('Content-Security-Policy', 'sandbox');
  res.setHeader('Cache-Control', 'private, max-age=3600');
}

const UPLOADS_DIR = path.join(__dirname, '../../uploads');

const router = Router();
router.use(requireAuth);

// GET /api/files/:id — stream file binary IF caller has access to its application
router.get('/:id', async (req: Request, res: Response): Promise<void> => {
  try {
    const r = await query(
      `SELECT id, application_id, uploader_id, original_name, stored_path,
              mime_type, drive_url, drive_file_id
       FROM uploaded_files WHERE id = $1`,
      [req.params.id],
    );
    if (r.rows.length === 0) { res.status(404).json({ error: 'File not found' }); return; }
    const f = r.rows[0] as {
      id: string; application_id: string | null; uploader_id: string;
      original_name: string; stored_path: string; mime_type: string;
      drive_url: string | null; drive_file_id: string | null;
    };

    // ── Authorization: if the file is attached to an application, the
    //    caller must have read access to that application. Files with no
    //    application_id (drafts mid-upload) are restricted to uploader.
    const actor = req.user!;
    if (f.application_id) {
      await assertCanReadApp(actor, f.application_id);
    } else if (f.uploader_id !== actor.id && !isAdminUser(req.user)) {
      res.status(403).json({ error: 'このファイルにアクセスする権限がありません' });
      return;
    }

    // Drive-stored → proxy the bytes through the backend. NEVER redirect to
    // drive_url: only the service account is a member of the Shared Drive, so
    // Google would show every other user a "request access" page. Proxying
    // keeps the Drive fully private — app authz above is the only gate.
    if (f.drive_file_id && isDriveEnabled()) {
      const stream = await getDriveDownloadStream(f.drive_file_id);
      setFileHeaders(res, f.mime_type, f.original_name, req.query.download === '1');
      stream.pipe(res);
      return;
    }

    // Local fallback — stream from disk
    const abs = path.join(__dirname, '../../uploads', f.stored_path);
    if (!fs.existsSync(abs)) {
      // WARN not ERROR: recoverable, often caused by deleted/migrated files,
      // not a code bug. Internal path NOT leaked to client (info-disclosure
      // risk). Server-side log gets enough to grep + diagnose.
      console.warn('[files] missing on disk', {
        fileId:      f.id,
        stored_path: f.stored_path,
      });
      res.status(404).json({ error: 'ファイルが見つかりません' });
      return;
    }

    setFileHeaders(res, f.mime_type, f.original_name, req.query.download === '1');
    fs.createReadStream(abs).pipe(res);
  } catch (err) {
    const e = err as { status?: number; message?: string };
    if (e.status) { res.status(e.status).json({ error: e.message }); return; }
    console.error('[files] serve failed:', err);
    res.status(500).json({ error: 'ファイル取得に失敗しました' });
  }
});

// ── 添付ファイル一括ダウンロード (ZIP) ─────────────────────────────────────────────
// GET /api/files/application/:appId/zip/check — can it be zipped right now? (count, size,
//   or why not). The page calls this first so "too big" / "busy" shows as a message
//   instead of navigating to a JSON error.
// GET /api/files/application/:appId/zip       — the ZIP itself (services/attachmentZip.ts).
// Same gate as a single file: whoever can read the application may download its files.

/** The files THIS application's data references (申請 + 精算), claimed to it. */
async function loadZipFiles(appId: string): Promise<{ number: string | null; files: ZipFile[]; bytes: number }> {
  const a = await query(`SELECT application_number, form_data, settlement_data FROM applications WHERE id = $1`, [appId]);
  if (a.rows.length === 0) throw Object.assign(new Error('申請が見つかりません'), { status: 404 });
  const { application_number, form_data, settlement_data } = a.rows[0] as {
    application_number: string | null; form_data: unknown; settlement_data: unknown;
  };
  const idsOf = (v: unknown) => [...new Set([...JSON.stringify(v ?? null).matchAll(/\/api\/files\/([0-9a-f-]{36})/gi)].map((m) => m[1].toLowerCase()))];
  const ringiIds = idsOf(form_data);
  const settleIds = idsOf(settlement_data).filter((id) => !ringiIds.includes(id));
  const all = [...ringiIds, ...settleIds];
  if (all.length === 0) return { number: application_number, files: [], bytes: 0 };
  const rows = (await query(
    `SELECT id::text, original_name, stored_path, drive_file_id, COALESCE(file_size, 0)::bigint AS file_size
       FROM uploaded_files WHERE id = ANY($1::uuid[]) AND application_id = $2`,
    [all, appId],
  )).rows as { id: string; original_name: string; stored_path: string | null; drive_file_id: string | null; file_size: string }[];
  const byId = new Map(rows.map((r) => [r.id.toLowerCase(), r]));
  const nos = await receiptNumbersForFiles({ query } as never, appId, application_number);
  const folders = ringiIds.length > 0 && settleIds.length > 0;
  const files: ZipFile[] = [];
  let bytes = 0;
  for (const id of all) {
    const r = byId.get(id);
    if (!r) continue;
    bytes += Number(r.file_size) || 0;
    files.push({
      id: r.id, original_name: r.original_name, stored_path: r.stored_path, drive_file_id: r.drive_file_id,
      folder: folders ? (ringiIds.includes(id) ? '申請/' : '精算/') : '',
      receipt_no: nos.get(id) ?? null,
    });
  }
  return { number: application_number, files, bytes };
}

const zipTooBig = (n: number, bytes: number) =>
  n > ZIP_LIMITS.maxFiles || bytes > ZIP_LIMITS.maxBytes
    ? `ファイル数または容量が上限（${ZIP_LIMITS.maxFiles}件・${Math.round(ZIP_LIMITS.maxBytes / 1024 / 1024)}MB）を超えています。個別にダウンロードしてください。`
    : null;

router.get('/application/:appId/zip/check', async (req: Request, res: Response): Promise<void> => {
  try {
    await assertCanReadApp(req.user!, String(req.params.appId));
    const { files, bytes } = await loadZipFiles(String(req.params.appId));
    const tooBig = zipTooBig(files.length, bytes);
    res.json({ count: files.length, bytes, ok: files.length > 0 && !tooBig, error: files.length === 0 ? '添付ファイルがありません' : tooBig });
  } catch (err) {
    const e = err as { status?: number; message?: string };
    res.status(e.status ?? 500).json({ error: e.status ? e.message : '確認に失敗しました' });
  }
});

router.get('/application/:appId/zip', zipLimiter, async (req: Request, res: Response): Promise<void> => {
  const appId = String(req.params.appId);
  let slot: { release: () => void } | null = null;
  try {
    await assertCanReadApp(req.user!, appId);
    const { number, files, bytes } = await loadZipFiles(appId);
    if (files.length === 0) { res.status(404).json({ error: '添付ファイルがありません' }); return; }
    const tooBig = zipTooBig(files.length, bytes);
    if (tooBig) { res.status(413).json({ error: tooBig }); return; }

    const got = acquireZipSlot(req.user!.id);
    if ('busy' in got) {
      res.setHeader('Retry-After', '30');
      res.status(429).json({ error: got.busy === 'user'
        ? '別の一括ダウンロードが進行中です。完了してから再度お試しください。'
        : '現在、一括ダウンロードが混み合っています。30秒ほどしてから再度お試しください。' });
      return;
    }
    slot = got;
    const started = Date.now();
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', contentDisposition(`${number ?? '申請'}_添付ファイル.zip`, 'attachment'));
    res.setHeader('Cache-Control', 'no-store');
    /* nginx buffers proxied responses to temp FILES by default; the prod disk is small, and
       a 500 MB ZIP to a slow client would land there. Stream straight through instead. */
    res.setHeader('X-Accel-Buffering', 'no');
    const release = slot.release;
    res.on('close', release);          // client gone, finished or errored — always frees the slot
    const result = await streamZip(res, files, (cb) => res.on('close', () => { if (!res.writableFinished) cb(); }));
    console.info('[zip] done', { appId, files: files.length, bytes, ok: result.ok, missing: result.missing, ms: Date.now() - started });
  } catch (err) {
    slot?.release();
    const e = err as { status?: number; message?: string };
    if (res.headersSent) { console.error('[zip] failed mid-stream:', err); res.destroy(); return; }
    if (e.status) { res.status(e.status).json({ error: e.message }); return; }
    console.error('[zip] failed:', err);
    res.status(500).json({ error: '一括ダウンロードに失敗しました' });
  }
});

// GET /api/files/:id/thumbnail — small preview image (same authz as GET).
// Drive files → Google-generated thumbnail (images/PDF/Office), a few KB.
// Local images → the image itself (browser downscales; no resize lib on server).
// Anything without a preview → 404 so the client shows a file-type icon.
router.get('/:id/thumbnail', async (req: Request, res: Response): Promise<void> => {
  try {
    const r = await query(
      `SELECT id, application_id, uploader_id, original_name, stored_path,
              mime_type, drive_file_id
       FROM uploaded_files WHERE id = $1`,
      [req.params.id],
    );
    if (r.rows.length === 0) { res.status(404).end(); return; }
    const f = r.rows[0] as {
      id: string; application_id: string | null; uploader_id: string;
      original_name: string; stored_path: string; mime_type: string;
      drive_file_id: string | null;
    };

    const actor = req.user!;
    if (f.application_id) {
      await assertCanReadApp(actor, f.application_id);
    } else if (f.uploader_id !== actor.id && !isAdminUser(req.user)) {
      res.status(403).end();
      return;
    }

    // Long private cache — a file's thumbnail never changes.
    const cache = 'private, max-age=86400, immutable';

    if (f.drive_file_id && isDriveEnabled()) {
      const thumb = await getDriveThumbnail(f.drive_file_id);
      if (!thumb) { res.status(404).end(); return; } // no Drive thumbnail → icon fallback
      res.setHeader('Content-Type', thumb.contentType);
      res.setHeader('Cache-Control', cache);
      res.end(thumb.buffer);
      return;
    }

    // Local fallback — only raster images can preview (no server-side resize lib).
    // NOT any image/*: image/svg+xml can carry script.
    if (isInlineSafe(f.mime_type) && f.mime_type !== 'application/pdf') {
      const abs = path.join(UPLOADS_DIR, f.stored_path);
      if (!fs.existsSync(abs)) { res.status(404).end(); return; }
      res.setHeader('Content-Type', f.mime_type);
      res.setHeader('Cache-Control', cache);
      fs.createReadStream(abs).pipe(res);
      return;
    }

    res.status(404).end(); // non-image local file → icon fallback
  } catch (err) {
    const e = err as { status?: number };
    if (e.status) { res.status(e.status).end(); return; }
    console.warn('[files] thumbnail failed:', (err as Error).message);
    res.status(404).end();
  }
});

// DELETE /api/files/:id — remove a file.
//
// Unlinked files (application_id IS NULL): any owner or admin.
// Draft-linked files (application_id set, status = DRAFT): applicant or admin.
// Submitted/approved files: blocked — use the application cancel/delete flow.
router.delete('/:id', async (req: Request, res: Response): Promise<void> => {
  try {
    const r = await query(
      `SELECT uf.id, uf.application_id, uf.uploader_id, uf.stored_path, uf.drive_file_id,
              a.applicant_id, a.status AS app_status
       FROM uploaded_files uf
       LEFT JOIN applications a ON a.id = uf.application_id
       WHERE uf.id = $1`,
      [req.params.id],
    );
    if (r.rows.length === 0) { res.status(404).json({ error: 'File not found' }); return; }

    const f = r.rows[0] as FileRow & {
      application_id: string | null;
      uploader_id: string;
      applicant_id: string | null;
      app_status: string | null;
    };
    const actor = req.user!;

    if (f.application_id) {
      // Draft-linked: applicant or admin may delete (e.g. replacing a receipt)
      if (f.app_status !== 'DRAFT') {
        res.status(409).json({ error: 'ファイルはアプリケーションに紐付いているため削除できません' });
        return;
      }
      if (f.applicant_id !== actor.id && !isAdminUser(req.user)) {
        res.status(403).json({ error: 'このファイルを削除する権限がありません' });
        return;
      }
    } else {
      // Unlinked: uploader or admin
      if (f.uploader_id !== actor.id && !isAdminUser(req.user)) {
        res.status(403).json({ error: 'このファイルを削除する権限がありません' });
        return;
      }
    }

    await deleteSingleFile(f, req.user!.id);
    res.status(204).end();
  } catch (err) {
    console.error('[files] delete failed:', err);
    res.status(500).json({ error: 'ファイルの削除に失敗しました' });
  }
});

// POST /api/files/:id/ocr — run Gemini on a stored file, return { date, amount, custom }
// Images (incl. HEIC) and PDF, up to AI_MAX_BYTES. Caller must have read access to the
// associated application. Rate-limited: every call is billed by Google.
router.post('/:id/ocr', ocrLimiter, async (req: Request, res: Response): Promise<void> => {
  if (!env.GEMINI_API_KEY) {
    res.status(503).json({ error: 'AI OCR not configured on this server' });
    return;
  }

  try {
    const r = await query(
      `SELECT id, application_id, uploader_id, original_name,
              stored_path, mime_type, drive_file_id, file_size
       FROM uploaded_files WHERE id = $1`,
      [req.params.id],
    );
    if (r.rows.length === 0) { res.status(404).json({ error: 'File not found' }); return; }

    const f = r.rows[0] as {
      id: string; application_id: string | null; uploader_id: string;
      original_name: string; stored_path: string; mime_type: string;
      drive_file_id: string | null; file_size: number | string | null;
    };

    // Auth: same as GET
    const actor = req.user!;
    if (f.application_id) {
      await assertCanReadApp(actor, f.application_id);
    } else if (f.uploader_id !== actor.id && !isAdminUser(req.user)) {
      res.status(403).json({ error: 'このファイルにアクセスする権限がありません' });
      return;
    }

    if (!isAiReadable(f.mime_type)) {
      res.status(422).json({ error: 'AI読み取りは画像・PDFのみ対応しています' });
      return;
    }
    if (Number(f.file_size ?? 0) > AI_MAX_BYTES) {
      res.status(413).json({ error: 'AI読み取りは15MBまでのファイルに対応しています' });
      return;
    }

    // Fetch bytes from Drive or local FS
    let imageBuffer: Buffer;
    if (f.drive_file_id && isDriveEnabled()) {
      imageBuffer = await getDriveFileBuffer(f.drive_file_id);
    } else if (f.stored_path && !f.stored_path.startsWith('drive:')) {
      const abs = path.join(UPLOADS_DIR, f.stored_path);
      if (!fs.existsSync(abs)) {
        res.status(404).json({ error: 'ファイルが見つかりません' });
        return;
      }
      imageBuffer = await fsPromises.readFile(abs);
    } else {
      res.status(422).json({ error: 'ファイルを取得できませんでした' });
      return;
    }

    // Parse custom fields from body (optional)
    const rawCustom = req.body?.extract_fields;
    const customFields: CustomFieldSpec[] = Array.isArray(rawCustom)
      ? rawCustom.filter((x): x is CustomFieldSpec =>
          x && typeof x === 'object' && typeof x.name === 'string' && typeof x.hint === 'string',
        )
      : [];

    // Run date+amount (regex-validated) and custom semantic extraction in parallel
    const [result, custom] = await Promise.all([
      extractReceiptData(imageBuffer, f.mime_type),
      customFields.length > 0 ? extractCustomFields(imageBuffer, f.mime_type, customFields) : Promise.resolve({}),
    ]);

    res.json({ date: result.date, amount: result.amount, custom });
  } catch (err) {
    const e = err as { status?: number; message?: string };
    if (e.status) { res.status(e.status).json({ error: e.message }); return; }
    console.error('[files] OCR failed:', err);
    res.status(500).json({ error: 'OCR処理に失敗しました' });
  }
});

export default router;
