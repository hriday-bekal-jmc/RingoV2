/**
 * Mirrors backend/src/services/fileSafety.ts. Any file may be attached (except programs,
 * refused by the server); only images and PDF can be read by AI. The upload response's
 * `mime` is the server's byte-sniffed type, so it is safe to decide on.
 */
const AI_READABLE = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/heic', 'image/heif', 'application/pdf']);
export const isAiReadable = (mime?: string | null) => AI_READABLE.has((mime ?? '').toLowerCase());

/** Caption under every upload drop zone. */
export const ATTACH_HINT = { ja: 'すべての形式（実行ファイル除く）/ 最大 20MB', en: 'Any file type (no programs) — max 20 MB' };
export const AI_ATTACH_HINT = {
  ja: '画像・PDFはAI読み取り可 / その他のファイルは添付のみ — 最大20MB',
  en: 'Images & PDF can be read by AI; other files attach only — max 20 MB',
};
