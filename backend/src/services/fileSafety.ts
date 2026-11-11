/**
 * Upload safety — every file type is accepted EXCEPT executables/scripts, so the type we
 * store and serve must never be taken on the uploader's word.
 *
 *   IN  — `isBlockedFilename` rejects programs by extension (multer fileFilter).
 *         `resolveMime` decides the stored Content-Type from the file's own first bytes:
 *         a file only counts as an image / PDF if its magic bytes say so. A ".jpg" that is
 *         really HTML is stored as application/octet-stream.
 *   OUT — `isInlineSafe` is the short list a browser may render in-page (raster images and
 *         PDF). Everything else is served as a download, so an uploaded .html / .svg can
 *         never run as a page on the RINGO origin with the user's session (stored XSS).
 *
 * ponytail: magic-byte sniffing for the inline/AI types only — no virus scan (ClamAV needs
 * ~1.5 GB RAM on the shared t2.medium). Drive scans on download; add ClamAV if a security
 * requirement appears.
 */

const BLOCKED_EXT = new Set([
  'exe', 'msi', 'bat', 'cmd', 'com', 'scr', 'ps1', 'vbs', 'vbe', 'js', 'jse', 'wsf',
  'jar', 'hta', 'lnk', 'dll', 'cpl', 'msc', 'reg', 'pif', 'sh',
]);

export function isBlockedFilename(name: string): boolean {
  const ext = name.toLowerCase().split('.').pop() ?? '';
  return name.includes('.') && BLOCKED_EXT.has(ext);
}

/** Identify the types we render or send to AI, from the bytes themselves. */
export function sniffMime(head: Buffer): string | null {
  const ascii = (a: number, b: number) => head.subarray(a, b).toString('latin1');
  if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'image/jpeg';
  if (head.length >= 8 && head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (ascii(0, 6) === 'GIF87a' || ascii(0, 6) === 'GIF89a') return 'image/gif';
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'image/webp';
  if (ascii(0, 5) === '%PDF-') return 'application/pdf';
  if (ascii(4, 8) === 'ftyp') {
    const brand = ascii(8, 12);
    if (['heic', 'heix', 'hevc', 'hevx'].includes(brand)) return 'image/heic';
    if (['mif1', 'msf1', 'heif'].includes(brand)) return 'image/heif';
  }
  return null;
}

/** Types whose claim we can verify — claiming one without matching bytes is a lie. */
const VERIFIABLE = new Set([
  'image/jpeg', 'image/jpg', 'image/pjpeg', 'image/png', 'image/gif', 'image/webp',
  'image/heic', 'image/heif', 'application/pdf',
]);

const MIME_SHAPE = /^[a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*$/i;

/**
 * Stored Content-Type: the sniffed type when the bytes are recognised; otherwise the
 * declared type, unless it claims an image/PDF the bytes deny or is not a well-formed
 * type (it ends up in a response header) — then application/octet-stream.
 */
export function resolveMime(declared: string | undefined, head: Buffer): string {
  const sniffed = sniffMime(head);
  if (sniffed) return sniffed;
  const d = (declared ?? '').toLowerCase().trim();
  if (!MIME_SHAPE.test(d) || VERIFIABLE.has(d)) return 'application/octet-stream';
  return d;
}

const INLINE_SAFE = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'application/pdf']);
export const isInlineSafe = (mime: string | null | undefined) => INLINE_SAFE.has((mime ?? '').toLowerCase());

/** What Gemini can read directly (images incl. iPhone HEIC, and PDF). */
const AI_READABLE = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/heic', 'image/heif', 'application/pdf']);
export const isAiReadable = (mime: string | null | undefined) => AI_READABLE.has((mime ?? '').toLowerCase());

/** Gemini inline requests are capped at 20 MB and base64 adds ~33%. */
export const AI_MAX_BYTES = 15 * 1024 * 1024;

/**
 * Response headers for serving a stored file. Images/PDF open in the browser; everything
 * else downloads. `sandbox` CSP is defence in depth for anything not rendered by the PDF
 * viewer (Chrome's viewer refuses to load under `sandbox`, so PDF is exempt — it cannot
 * run page script on our origin anyway).
 */
export function servingHeaders(mime: string | null | undefined): { type: string; disposition: 'inline' | 'attachment'; sandbox: boolean } {
  const m = (mime ?? '').toLowerCase();
  const inline = isInlineSafe(m);
  return {
    type: inline ? m : (MIME_SHAPE.test(m) ? m : 'application/octet-stream'),
    disposition: inline ? 'inline' : 'attachment',
    sandbox: m !== 'application/pdf',
  };
}
