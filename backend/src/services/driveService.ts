// Google Drive service-account uploader.
//
// Auth priority (first match wins):
//   1. GDRIVE_SERVICE_ACCOUNT_JSON — inline JSON string (preferred, no file on disk)
//   2. GDRIVE_SERVICE_ACCOUNT_KEY  — path to JSON key file (legacy)
//
// Required:
//   GDRIVE_FOLDER_ID — default parent folder (shared with service account email)
//
// Optional per-category folders (all fall back to GDRIVE_FOLDER_ID):
//   GDRIVE_FOLDER_RECEIPTS       — expense receipts / PDFs
//   GDRIVE_FOLDER_INVOICES       — vendor invoices / bills
//   GDRIVE_FOLDER_TRANSPORTATION — transport tickets / IC records
//   GDRIVE_FOLDER_CONTRACTS      — contracts / Word / Excel
//   GDRIVE_FOLDER_OTHER          — anything else

import { google } from 'googleapis';
import type { drive_v3 } from 'googleapis';
import fs from 'fs';
import { Readable } from 'stream';
import { env } from '../config/env';
import { redis } from '../config/redis';

// ── Folder category map ───────────────────────────────────────────────────────
export type DriveFolder = 'receipts' | 'invoices' | 'transportation' | 'contracts' | 'other';

/**
 * appProperties key stamped on every file this app uploads.
 *
 * appProperties are private to the OAuth client that wrote them — invisible in the Drive UI and
 * unreachable by another app — which makes this a reliable "we created this" marker rather than
 * a guess. It is the difference between a cleanup job that removes our abandoned uploads and one
 * that removes whatever else happens to be in the folder.
 */
export const RINGO_TAG = 'ringo';

function resolveFolderId(category?: DriveFolder): string {
  const fallback = env.GDRIVE_FOLDER_ID as string;
  if (!category) return fallback;
  const map: Record<DriveFolder, string | undefined> = {
    receipts:       env.GDRIVE_FOLDER_RECEIPTS,
    invoices:       env.GDRIVE_FOLDER_INVOICES,
    transportation: env.GDRIVE_FOLDER_TRANSPORTATION,
    contracts:      env.GDRIVE_FOLDER_CONTRACTS,
    other:          env.GDRIVE_FOLDER_OTHER,
  };
  return map[category] ?? fallback;
}

// ── Auth ──────────────────────────────────────────────────────────────────────
function buildAuth() {
  const scopes = ['https://www.googleapis.com/auth/drive.file'];
  const subject = env.GDRIVE_IMPERSONATE_USER; // undefined = no impersonation

  // Prefer inline JSON (no file on disk — more secure for containers/PaaS)
  if (env.GDRIVE_SERVICE_ACCOUNT_JSON) {
    const credentials = JSON.parse(env.GDRIVE_SERVICE_ACCOUNT_JSON);
    // When GDRIVE_IMPERSONATE_USER set, use JWT so we can pass subject (DWD)
    if (subject) {
      return new google.auth.JWT({
        email:   credentials.client_email,
        key:     credentials.private_key,
        scopes,
        subject, // impersonate this Workspace user — requires DWD in Admin Console
      });
    }
    return new google.auth.GoogleAuth({ credentials, scopes });
  }

  // Fall back to key file path
  if (env.GDRIVE_SERVICE_ACCOUNT_KEY) {
    if (!fs.existsSync(env.GDRIVE_SERVICE_ACCOUNT_KEY)) {
      throw new Error(`Drive service account key not found: ${env.GDRIVE_SERVICE_ACCOUNT_KEY}`);
    }
    if (subject) {
      const keyJson = JSON.parse(fs.readFileSync(env.GDRIVE_SERVICE_ACCOUNT_KEY, 'utf-8'));
      return new google.auth.JWT({
        email:   keyJson.client_email,
        key:     keyJson.private_key,
        scopes,
        subject,
      });
    }
    return new google.auth.GoogleAuth({ keyFile: env.GDRIVE_SERVICE_ACCOUNT_KEY, scopes });
  }

  throw new Error('No Drive credentials configured (set GDRIVE_SERVICE_ACCOUNT_JSON or GDRIVE_SERVICE_ACCOUNT_KEY)');
}

// ── Client singleton ──────────────────────────────────────────────────────────
let driveClient: drive_v3.Drive | null = null;
let authClient: ReturnType<typeof buildAuth> | null = null;

function getAuth() {
  if (!authClient) authClient = buildAuth();
  return authClient;
}

export function isDriveEnabled(): boolean {
  return !!((env.GDRIVE_SERVICE_ACCOUNT_JSON || env.GDRIVE_SERVICE_ACCOUNT_KEY) && env.GDRIVE_FOLDER_ID);
}

function getDrive(): drive_v3.Drive {
  if (driveClient) return driveClient;
  driveClient = google.drive({ version: 'v3', auth: getAuth() });
  return driveClient;
}

// Access token for authenticating direct fetches to Google-hosted URLs
// (thumbnailLink). Works for both GoogleAuth and JWT auth shapes.
async function getAccessToken(): Promise<string> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const auth = getAuth() as any;
  const client = typeof auth.getClient === 'function' ? await auth.getClient() : auth;
  const res = await client.getAccessToken();
  return typeof res === 'string' ? res : (res?.token ?? '');
}

// Fetch Drive's auto-generated thumbnail (images, PDF, Office docs) — a few KB,
// rendered by Google. Returns null when the file has no thumbnail (unsupported
// type). `size` sizes the longest edge via the thumbnailLink =sNNN token.
/**
 * Fetch a Drive-generated thumbnail, cached in Redis.
 *
 * WHY the cache: the uncached path costs ~860ms of measured wall time because it
 * makes three sequential calls to Google (metadata → token → download). A page
 * with several attachments therefore burned seconds and, via the browser's
 * 6-connections-per-origin limit, delayed every other API request behind it.
 * The HTTP `max-age` on the response only helps the SAME browser on a repeat
 * view — a new user/tab paid full price every time.
 *
 * A thumbnail for a given file+size never changes (Drive files here are
 * write-once), so this is safe to cache hard. Misses are cached too (as '404')
 * so files without a thumbnail don't re-hit Drive on every render.
 */
const THUMB_TTL_SEC   = 7 * 24 * 60 * 60; // 7 days
const THUMB_MISS_TTL  = 60 * 60;          // 1 hour — re-check occasionally
const THUMB_MAX_BYTES = 512 * 1024;       // don't cache anything unexpectedly large

export async function getDriveThumbnail(
  fileId: string,
  size = 220,
): Promise<{ buffer: Buffer; contentType: string } | null> {
  const key = `thumb:${fileId}:${size}`;

  try {
    const hit = await redis.get(key);
    if (hit === '404') return null;
    if (hit) {
      const sep = hit.indexOf('|');
      return { contentType: hit.slice(0, sep), buffer: Buffer.from(hit.slice(sep + 1), 'base64') };
    }
  } catch { /* Redis down → fall through to Drive */ }

  const drive = getDrive();
  const meta = await drive.files.get({
    fileId,
    fields: 'thumbnailLink,hasThumbnail',
    supportsAllDrives: true,
  });
  if (!meta.data.hasThumbnail || !meta.data.thumbnailLink) {
    void redis.setex(key, THUMB_MISS_TTL, '404').catch(() => {});
    return null;
  }
  const link = meta.data.thumbnailLink.replace(/=s\d+$/, `=s${size}`);
  const token = await getAccessToken();
  const resp = await fetch(link, { headers: { Authorization: `Bearer ${token}` } });
  if (!resp.ok) {
    void redis.setex(key, THUMB_MISS_TTL, '404').catch(() => {});
    return null;
  }
  const buffer = Buffer.from(await resp.arrayBuffer());
  const contentType = resp.headers.get('content-type') ?? 'image/jpeg';

  if (buffer.byteLength <= THUMB_MAX_BYTES) {
    void redis.setex(key, THUMB_TTL_SEC, `${contentType}|${buffer.toString('base64')}`).catch(() => {});
  }
  return { buffer, contentType };
}

// ── Types ─────────────────────────────────────────────────────────────────────
export interface DriveUploadResult {
  fileId:          string;
  webViewLink:     string;
  webContentLink?: string | null;
}

// ── Upload ────────────────────────────────────────────────────────────────────
export async function uploadToDrive(
  filename: string,
  mimeType: string,
  stream:   Buffer | Readable, // Accept stream to avoid buffering large files in RAM
  category?: DriveFolder,
  parentFolderId?: string,
): Promise<DriveUploadResult> {
  if (!isDriveEnabled()) throw new Error('Drive integration not configured');

  const folderId = parentFolderId ?? resolveFolderId(category);
  const drive    = getDrive();

  const res = await drive.files.create({
    requestBody: {
      name:    filename,
      parents: [folderId],
      mimeType,
      // PROVENANCE, STORED — see RINGO_TAG. Without this, "ours" can only be inferred from
      // "is it in the DB?", which classifies every human-uploaded file in the folder as junk.
      appProperties: { [RINGO_TAG]: '1', uploadedAt: new Date().toISOString() },
    },
    media: {
      mimeType,
      body: stream instanceof Readable ? stream : Readable.from(stream),
    },
    fields: 'id, webViewLink, webContentLink',
    supportsAllDrives: true,
  });

  const data = res.data;
  if (!data.id) throw new Error('Drive upload returned no file id');
  return {
    fileId:         data.id,
    webViewLink:    data.webViewLink ?? `https://drive.google.com/file/d/${data.id}/view`,
    webContentLink: data.webContentLink ?? null,
  };
}

// ── Create subfolder ──────────────────────────────────────────────────────────
// Creates a named subfolder inside a parent folder. Used to create per-application
// folders (e.g. "APP-2025-001") inside the category folder.
export async function createDriveFolder(name: string, parentFolderId?: string): Promise<string> {
  if (!isDriveEnabled()) throw new Error('Drive integration not configured');

  const parent = parentFolderId ?? (env.GDRIVE_FOLDER_ID as string);
  const drive  = getDrive();

  const res = await drive.files.create({
    requestBody: {
      name,
      mimeType: 'application/vnd.google-apps.folder',
      parents:  [parent],
    },
    fields: 'id',
    supportsAllDrives: true,
  });

  if (!res.data.id) throw new Error('Drive folder creation returned no id');
  return res.data.id;
}

// ── Remove ────────────────────────────────────────────────────────────────────
/**
 * Remove a Drive file — by TRASHING it, not permanently deleting it.
 *
 * WHY TRASH
 * 1. `files.delete` does not work here. The folders live in a shared drive where the service
 *    account is a Content manager: `canDelete=false`, `canTrash=true`. Permanent delete needs
 *    the Manager role, and Drive reports the refusal as **404 notFound**, not 403 — which is
 *    why every cleanup path (application delete, the cancelled purge, the weekly audit) was
 *    logging "file not found" for files that plainly existed, and silently leaking all of them.
 * 2. Even with Manager it would be the wrong call. Trash is reversible for 30 days and empties
 *    itself, so a cleanup bug costs a restore instead of the data.
 *
 * Returns what happened so the caller can record it. A file that is already gone (or already
 * trashed) is SUCCESS — cleanup is idempotent by definition; re-running it must not raise.
 * Anything else throws, because a permission or network failure that reads as "cleaned up"
 * is how files leak in the first place.
 */
export type DriveRemovalOutcome = 'trashed' | 'already-gone';

export async function deleteFromDrive(fileId: string): Promise<DriveRemovalOutcome> {
  if (!isDriveEnabled()) return 'already-gone';
  const drive = getDrive();
  try {
    await drive.files.update({
      fileId,
      requestBody: { trashed: true },
      supportsAllDrives: true,
      fields: 'id',
    });
    return 'trashed';
  } catch (err) {
    // 404 = gone, or never existed, or not visible to this account. Nothing left to do either
    // way. 403 on a trash call means the same thing operationally: we cannot act on it.
    const code = (err as { code?: number }).code;
    if (code === 404) return 'already-gone';
    throw err;
  }
}

// ── Download stream ───────────────────────────────────────────────────────────
// Proxy a Drive file through the backend (auth-gated). Keeps files private —
// the Drive folder does NOT need link-sharing enabled.
export async function getDriveDownloadStream(fileId: string): Promise<NodeJS.ReadableStream> {
  const drive = getDrive();
  const res = await drive.files.get(
    { fileId, alt: 'media', supportsAllDrives: true },
    { responseType: 'stream' },
  );
  return res.data as unknown as NodeJS.ReadableStream;
}

// ── Orphan scan (used by weekly driveAudit job) ───────────────────────────────
/**
 * Files in the configured folders that THIS APP uploaded and the DB no longer references.
 *
 * Two filters, both load-bearing:
 *   1. `appProperties has { key='ringo' … }` — only files we created. Previously the scan
 *      returned everything in the folder, so an unrelated company document (a PDF flyer, a
 *      guide, a screenshot) was indistinguishable from an abandoned upload and was queued for
 *      permanent deletion. That it never actually deleted them was luck: the service account
 *      lacks the permission. Provenance is now stored at upload, not inferred here.
 *   2. `createdTime >= cutoff` — bounds the scan so it does not grow without limit over years.
 *      A file older than the window is simply never reported, which is the safe direction.
 *
 * Returns name and createdTime as well as the id, because the first thing anyone does with a
 * delete list is check what is on it.
 */
export interface DriveOrphan {
  id:          string;
  name:        string;
  createdTime: string | null;
  size:        number | null;
}

export async function listDriveOrphans(
  knownIds:  Set<string>,
  windowDays = 90,
): Promise<DriveOrphan[]> {
  if (!isDriveEnabled()) return [];
  const drive = getDrive();

  const folderIds = new Set<string>([
    env.GDRIVE_FOLDER_ID as string,
    ...(
      [
        env.GDRIVE_FOLDER_RECEIPTS,
        env.GDRIVE_FOLDER_INVOICES,
        env.GDRIVE_FOLDER_TRANSPORTATION,
        env.GDRIVE_FOLDER_CONTRACTS,
        env.GDRIVE_FOLDER_OTHER,
      ] as (string | undefined)[]
    ).filter(Boolean) as string[],
  ]);

  const orphans: DriveOrphan[] = [];
  const seen   = new Set<string>();   // a file in two configured folders must not be listed twice
  const cutoff = new Date(Date.now() - windowDays * 24 * 60 * 60 * 1000).toISOString();

  for (const folderId of folderIds) {
    let pageToken: string | undefined;
    do {
      const resp = await drive.files.list({
        q: `'${folderId}' in parents and trashed = false`
         + ` and mimeType != 'application/vnd.google-apps.folder'`
         + ` and createdTime >= '${cutoff}'`
         + ` and appProperties has { key='${RINGO_TAG}' and value='1' }`,
        fields: 'nextPageToken, files(id, name, createdTime, size)',
        pageSize: 200,
        pageToken,
        supportsAllDrives: true,
        includeItemsFromAllDrives: true,
      });
      for (const f of resp.data.files ?? []) {
        if (!f.id || knownIds.has(f.id) || seen.has(f.id)) continue;
        seen.add(f.id);
        orphans.push({
          id:          f.id,
          name:        f.name ?? '(no name)',
          createdTime: f.createdTime ?? null,
          size:        f.size ? Number(f.size) : null,
        });
      }
      pageToken = resp.data.nextPageToken ?? undefined;
    } while (pageToken);
  }

  return orphans;
}

/**
 * Stamp the app marker onto a file uploaded before the marker existed.
 *
 * One-off backfill helper (scripts/drive-backfill-tags.ts): a file the DB knows about but that
 * carries no marker can never be swept, because the sweep only looks at marked files. Merging
 * appProperties is additive, so this is safe to re-run.
 */
export async function tagExistingDriveFile(fileId: string): Promise<'tagged' | 'missing'> {
  if (!isDriveEnabled()) return 'missing';
  try {
    await getDrive().files.update({
      fileId,
      requestBody: { appProperties: { [RINGO_TAG]: '1', taggedAt: new Date().toISOString() } },
      supportsAllDrives: true,
      fields: 'id',
    });
    return 'tagged';
  } catch (err) {
    if ((err as { code?: number }).code === 404) return 'missing';
    throw err;
  }
}

// ── Get file bytes (for Gemini OCR) ──────────────────────────────────────────
export async function getDriveFileBuffer(fileId: string): Promise<Buffer> {
  const stream = await getDriveDownloadStream(fileId);
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    stream.on('data', (chunk: Buffer) => chunks.push(chunk));
    stream.on('end', () => resolve(Buffer.concat(chunks)));
    stream.on('error', reject);
  });
}
