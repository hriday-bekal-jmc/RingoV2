/**
 * 証拠添付フィールド — the value codec.
 *
 * An evidence value is a PLAIN STRING, one item per line. Each line is either an
 * uploaded file (`/api/files/<uuid>`, the convention the existing file field already
 * uses) or a pasted link (`https://…`).
 *
 * ── WHY NEWLINE AND NOT COMMA ────────────────────────────────────────────────
 * The existing file field comma-joins its URLs (StandardInput.tsx), which is safe only
 * because `/api/files/<uuid>` can never contain a comma. A pasted URL can, and query
 * strings in the wild frequently do. Comma-joining would silently split one link into
 * two broken ones, and the applicant would have no way to tell — the field would look
 * full and be wrong. A raw newline cannot appear in a URL, so it is the one separator
 * that cannot corrupt the value.
 *
 * ── WHY A STRING AT ALL ──────────────────────────────────────────────────────
 * Staying a plain string means repeat-group rows, CSV export, the 稟議→精算 copier, the
 * printed PDF and form_data validation all keep working with no new shape to teach
 * them. The field type is a new EDITOR, not a new storage concept.
 */

export type EvidenceKind = 'image' | 'file' | 'url';

/** What an admin may offer on a given field. Unset means all three. */
export const ALL_EVIDENCE_KINDS: EvidenceKind[] = ['image', 'file', 'url'];

/** An uploaded item, whatever its mime type, vs a pasted link. */
export type ItemKind = 'upload' | 'url';

export interface EvidenceItem {
  kind:  ItemKind;
  value: string;
  /** For an upload: the filename to show. For a URL: the host, which is the only part
   *  worth reading at a glance ("jorudan.co.jp"). */
  label: string;
}

const UPLOAD_PREFIXES = ['/api/files/', '/uploads/'];

export const isUploadLine = (line: string): boolean =>
  UPLOAD_PREFIXES.some((p) => line.startsWith(p));

/** Accepts only absolute http(s). A bare "jorudan.co.jp" is rejected rather than
 *  silently prefixed — guessing the scheme is how a link ends up pointing nowhere. */
export const isUrlLine = (line: string): boolean => /^https?:\/\/\S+$/i.test(line);

function labelFor(kind: ItemKind, value: string): string {
  if (kind === 'upload') {
    return decodeURIComponent(value.split('/').pop() ?? 'file').replace(/^\d+_/, '');
  }
  try {
    return new URL(value).host;
  } catch {
    return value;
  }
}

/** Split a stored value into items, in order. Tolerant: blank lines and stray \r
 *  (a value round-tripped through a textarea or a CSV) are dropped, not rendered. */
export function parseEvidence(value: unknown): EvidenceItem[] {
  if (typeof value !== 'string' || value.trim() === '') return [];
  return value
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((line) => {
      const kind: ItemKind = isUploadLine(line) ? 'upload' : 'url';
      return { kind, value: line, label: labelFor(kind, line) };
    });
}

/** Back to storage. An empty list is '' and never '\n', so an untouched field is
 *  indistinguishable from a never-filled one — showOnDetail hides both. */
export function serializeEvidence(items: readonly EvidenceItem[]): string {
  return items.map((i) => i.value).join('\n');
}

/**
 * What may travel from 稟議 to 精算.
 *
 * URLs only. A route link describes the same journey in both phases, but a file
 * reference must not travel: `uploaded_files` rows are claimed by exactly one
 * application (services/fileCleanup.ts back-fills application_id by scanning
 * form_data), so copying the reference would re-assign the original's file. This is
 * the same reason 'file' sits in the copier's SKIP_TYPES.
 *
 * Returns '' when nothing survives, which the copier treats as "do not write".
 */
export function copyableEvidence(value: unknown): string {
  return serializeEvidence(parseEvidence(value).filter((i) => i.kind === 'url'));
}

/** Append one item, ignoring exact duplicates — re-pasting the same link should not
 *  produce two identical rows the approver has to compare. */
export function appendEvidence(value: unknown, line: string): string {
  const items = parseEvidence(value);
  const next  = line.trim();
  if (!next || items.some((i) => i.value === next)) return serializeEvidence(items);
  return serializeEvidence([...items, { kind: isUploadLine(next) ? 'upload' : 'url', value: next, label: labelFor(isUploadLine(next) ? 'upload' : 'url', next) }]);
}

/** Remove by exact value. */
export function removeEvidence(value: unknown, line: string): string {
  return serializeEvidence(parseEvidence(value).filter((i) => i.value !== line));
}
