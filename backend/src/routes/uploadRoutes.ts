import { Router, Request, Response } from 'express';
import multer from 'multer';
import path from 'path';
import fs from 'fs';
import fsPromises from 'fs/promises';
import { query } from '../config/db';
import { requireAuth } from '../middlewares/authMiddleware';
import { uploadLimiter } from '../middlewares/rateLimit';
import { isDriveEnabled, uploadToDrive, type DriveFolder } from '../services/driveService';
import { decodeUploadFilename, safeDiskName } from '../services/filenames';
import { isBlockedFilename, resolveMime } from '../services/fileSafety';
import { HttpError } from '../middlewares/errorHandler';

// Valid folder categories accepted from callers
const VALID_FOLDERS: DriveFolder[] = ['receipts', 'invoices', 'transportation', 'contracts', 'other'];
function parseFolder(raw: unknown): DriveFolder | undefined {
  return VALID_FOLDERS.includes(raw as DriveFolder) ? (raw as DriveFolder) : undefined;
}

const router = Router();
router.use(requireAuth);
router.use(uploadLimiter);

// Disk storage: multer streams bytes to a temp file instead of buffering in RAM.
// Prevents OOM when multiple users upload large files concurrently.
// Temp files are deleted after processing (Drive upload or FS move).
const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, UPLOADS_DIR),
    // Disk name is ASCII-only for filesystem safety; the real name is kept in the DB.
    filename:    (_req, file, cb) => cb(null, safeDiskName(file.originalname)),
  }),
  limits: { fileSize: 20 * 1024 * 1024 }, // 20 MB per file
  // Every type except programs/scripts (services/fileSafety.ts). The stored Content-Type is
  // decided from the bytes after the write, never from what the browser claims.
  fileFilter: (_req, file, cb) => {
    if (isBlockedFilename(decodeUploadFilename(file.originalname))) {
      cb(new HttpError(415, '実行ファイル・スクリプトは添付できません'));
    } else {
      cb(null, true);
    }
  },
});

const UPLOADS_DIR = path.join(__dirname, '../../uploads');
fs.mkdirSync(UPLOADS_DIR, { recursive: true });

/** First bytes of the temp file — enough for every magic number fileSafety knows. */
async function readHead(p: string): Promise<Buffer> {
  const fh = await fsPromises.open(p, 'r');
  try {
    const buf = Buffer.alloc(32);
    const { bytesRead } = await fh.read(buf, 0, 32, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    await fh.close();
  }
}

/* safeName / filename decoding live in services/filenames.ts — shared with fileRoutes so the
   download header and the stored name can never disagree about the encoding. */

// POST /api/uploads — upload one or more files
//
// Body (multipart):
//   files          — up to 10 files
//   application_id — UUID (optional, links file to an application)
//   field_name     — form field key (optional, e.g. "receipt_image")
//
// Query / body:
//   folder         — 'receipts' | 'contracts' | 'other'
//                    Determines which Drive folder receives the file.
//                    Falls back to GDRIVE_FOLDER_ID when omitted or unknown.
//                    Ignored when Drive is not configured (local FS used).
//
// Returns: { files: [{ id, url, original_name, field_name, size, mime }] }
router.post('/', upload.array('files', 10), async (req: Request, res: Response): Promise<void> => {
  const files = req.files as Express.Multer.File[] | undefined;
  if (!files || files.length === 0) {
    res.status(400).json({ error: 'ファイルが選択されていません' }); return;
  }

  const { application_id, field_name } = req.body as {
    application_id?: string;
    field_name?: string;
  };

  // Resolve Drive folder category from query param or body field
  const folderCategory = parseFolder(req.query.folder ?? req.body.folder);

  const useDrive = isDriveEnabled();

  try {
    const results = await Promise.all(
      files.map(async (f) => {
        const tempPath = f.path; // diskStorage writes here
        // busboy hands us the multipart filename decoded as latin1, so a Japanese name arrives
        // as mojibake. Repair it once, here, before it reaches Drive / the DB / the response.
        const originalName = decodeUploadFilename(f.originalname);
        let stored_path = '';
        let drive_file_id: string | null = null;
        let drive_url:     string | null = null;

        try {
          const mime = resolveMime(f.mimetype, await readHead(tempPath));
          if (useDrive) {
            const stream = fs.createReadStream(tempPath);
            const result = await uploadToDrive(originalName, mime, stream, folderCategory);
            drive_file_id = result.fileId;
            drive_url     = result.webViewLink;
            stored_path   = `drive:${result.fileId}`;
          } else {
            // Local FS — temp file is already in UPLOADS_DIR, just record its name
            stored_path = path.basename(tempPath);
          }

          const row = await query(
          `INSERT INTO uploaded_files
             (application_id, uploader_id, field_name, original_name,
              stored_path, file_size, mime_type, drive_url, drive_file_id, category)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
           RETURNING id`,
          [
            application_id ?? null,
            req.user!.id,
            field_name ?? null,
            originalName,
            stored_path,
            f.size,
            mime,
            drive_url,
            drive_file_id,
            folderCategory ?? null,
          ],
        );

          return {
            id:            row.rows[0].id as string,
            url:           `/api/files/${row.rows[0].id}`,
            original_name: originalName,
            field_name:    field_name ?? null,
            size:          f.size,
            mime,
          };
        } finally {
          // Always delete temp file — runs on success AND error.
          // Drive path: removes temp after upload. Local FS path: no-op (file stays as stored_path).
          if (useDrive) await fsPromises.unlink(tempPath).catch(() => {});
        }
      }),
    );
    res.status(201).json({ files: results });
  } catch (err) {
    console.error('[uploads] failed:', err);
    res.status(500).json({ error: 'アップロードに失敗しました' });
  }
});

// GET /api/uploads/application/:appId — file metadata for an application.
// (The binary itself is served via /api/files/:id with authz checks.)
router.get('/application/:appId', async (req: Request, res: Response): Promise<void> => {
  try {
    const result = await query(
      `SELECT id, field_name, original_name, file_size, mime_type, drive_url, created_at
       FROM uploaded_files WHERE application_id = $1 ORDER BY created_at`,
      [req.params.appId],
    );
    res.json(result.rows);
  } catch (err) {
    console.error('[uploads] list failed:', err);
    res.status(500).json({ error: 'ファイル一覧の取得に失敗しました' });
  }
});

export default router;
