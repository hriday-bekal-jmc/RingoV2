/**
 * Upload filename handling — decode on the way in, encode on the way out.
 *
 * Japanese filenames arrived as 「ã¬ã·ã¼ãä¼ç¤¾ãªã.jpg」 because both ends were wrong:
 *
 *   IN  — multipart filenames are decoded by busboy with defParamCharset 'latin1' (still the
 *         default under multer 2.x, and multer does not expose the option). UTF-8 bytes read
 *         as latin1 is exactly the mojibake above.
 *   OUT — Content-Disposition used filename="${encodeURIComponent(name)}", but percent-escapes
 *         inside the quoted filename parameter are NOT decoded by browsers: the user saves a
 *         file literally called %E9%A0%98%E6%94%B6%E6%9B%B8.jpg. RFC 6266 has a separate
 *         parameter for non-ASCII names.
 */

/**
 * Recover the real filename from busboy's latin1 decoding.
 *
 * The round-trip check is what makes this safe to apply unconditionally: reinterpreting the
 * latin1 bytes as UTF-8 only wins if re-encoding reproduces those exact bytes. Pure ASCII is
 * unchanged, genuine UTF-8 mojibake is repaired, and a name that was ALREADY decoded correctly
 * is left alone instead of being mangled by a second decode.
 */
export function decodeUploadFilename(name: string): string {
  if (!name) return name;
  const raw  = Buffer.from(name, 'latin1');
  const utf8 = raw.toString('utf8');
  return Buffer.from(utf8, 'utf8').equals(raw) ? utf8 : name;
}

/** Strip anything that could escape the target directory or confuse a filesystem. */
export function safeDiskName(original: string): string {
  const safe = original.replace(/[^a-zA-Z0-9._-]/g, '_');
  return `${Date.now()}_${safe}`;
}

/**
 * RFC 6266 Content-Disposition value.
 *
 * Emits BOTH parameters on purpose: `filename` is a plain-ASCII fallback for anything that
 * ignores the extended form, and `filename*` carries the real UTF-8 name. Quotes, backslashes
 * and control characters are removed from the fallback so they cannot terminate the quoted
 * string early and let a crafted upload name inject header parameters.
 */
export function contentDisposition(name: string, type: 'inline' | 'attachment' = 'inline'): string {
  const fallback = (name || 'file')
    .replace(/[\u0000-\u001f\u007f"\\]/g, '')
    .replace(/[^\x20-\x7e]/g, '_')       // non-ASCII → underscore in the fallback only
    || 'file';
  return `${type}; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(name || 'file')}`;
}
