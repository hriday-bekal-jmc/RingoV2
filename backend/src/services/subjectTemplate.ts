/**
 * 件名の自動作成 — a text field with `subject_template` stays a normal, optional input.
 * When the applicant leaves it empty, read views show a 件名 built from the data, e.g.
 *   `給与振込口座届（{change_type}）・{bank_name}` → 給与振込口座届（変更）・三菱UFJ銀行
 *
 * Used for forms whose paper format has no 件名 (給与振込口座, 接待交際費 …): RINGO still
 * needs one for lists, search, the detail header and the PDF. Built in
 * applyComputedFormData, so it is server-authoritative like every computed value.
 *
 * Placeholders are `{field_name}`. Values render the way a person reads them:
 * select → its label, date → 12/5, number → 12,800. `{a}〜{b}` with the same value (a
 * one-day 休暇) collapses to one date; empty values drop out, and so do the brackets
 * and separators they leave behind.
 */

interface SubjectField {
  name: string;
  type: string;
  subject_template?: string;
  options?: { value: string; label_ja?: string; label?: string }[];
}

/**
 * form_data key holding the generated 件名 per field: { subject: '…' }. The applicant's
 * own field is never written — the input form shows exactly what they typed (empty
 * stays empty). Read views (detail header, field grid, PDF, lists, search) show this
 * text only where the field itself is empty. Not a schema field.
 */
export const SUBJECT_AUTO_KEY = '_subject_auto';

/** Recompute the generated 件名 for every templated field the applicant left empty.
 *  Always rebuilt from the current data, so it can never go stale. Mutates `data`. */
export function applySubjectTemplates(subjectFields: SubjectField[], fields: SubjectField[], data: Record<string, unknown>): void {
  const auto: Record<string, string> = {};
  for (const f of subjectFields) {
    const typed = typeof data[f.name] === 'string' && (data[f.name] as string).trim() !== '';
    if (typed) continue;
    const text = renderSubject(f.subject_template!, fields, data);
    if (text) auto[f.name] = text;
  }
  if (Object.keys(auto).length) data[SUBJECT_AUTO_KEY] = auto; else delete data[SUBJECT_AUTO_KEY];
}

/** Data as a read view should see it: empty fields filled with their generated 件名.
 *  Display only — never store the result. */
export function withAutoSubject<T extends Record<string, unknown> | null | undefined>(data: T): T {
  const auto = data?.[SUBJECT_AUTO_KEY];
  if (!data || !auto || typeof auto !== 'object') return data;
  const out: Record<string, unknown> = { ...data };
  for (const [k, v] of Object.entries(auto as Record<string, unknown>)) {
    const cur = out[k];
    if (typeof v === 'string' && !(typeof cur === 'string' && cur.trim())) out[k] = v;
  }
  return out as T;
}

/** What a read view shows for `field`: the typed value, else the generated 件名. */
export function subjectOrAuto(data: Record<string, unknown> | null | undefined, field: string): string {
  const typed = data?.[field];
  if (typeof typed === 'string' && typed.trim()) return typed;
  const auto = data?.[SUBJECT_AUTO_KEY] as Record<string, string> | undefined;
  return (auto && typeof auto === 'object' ? auto[field] : '') ?? '';
}

export const SUBJECT_MAX = 100;
const PLACEHOLDER = /\{([A-Za-z0-9_]+)\}/g;

function display(f: SubjectField | undefined, raw: unknown): string {
  if (raw == null || raw === '' || Array.isArray(raw) || typeof raw === 'object') return '';
  if (f?.options?.length) {
    const o = f.options.find((x) => String(x.value) === String(raw));
    if (o) return (o.label_ja ?? o.label ?? o.value).trim();
  }
  if (f?.type === 'date') {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(raw));
    if (m) return `${Number(m[2])}/${Number(m[3])}`;
  }
  if (f?.type === 'number') {
    const n = Number(raw);
    if (Number.isFinite(n)) return n.toLocaleString('ja-JP');
  }
  return String(raw).replace(/\s+/g, ' ').trim();
}

export function renderSubject(template: string, fields: SubjectField[], data: Record<string, unknown>): string {
  const byName = new Map(fields.map((f) => [f.name, f]));
  const val = (name: string) => display(byName.get(name), data[name]);

  const out = template
    /* A range whose ends match (or one end is empty) reads as a single value. */
    .replace(/\{([A-Za-z0-9_]+)\}〜\{([A-Za-z0-9_]+)\}/g, (m, a: string, b: string) => {
      const [x, y] = [val(a), val(b)];
      if (!y || x === y) return `{${a}}`;
      if (!x) return `{${b}}`;
      return m;
    })
    .replace(PLACEHOLDER, (_m, name: string) => val(name))
    /* What an empty value leaves behind: empty brackets, doubled / dangling separators. */
    .replace(/（\s*）|\(\s*\)|「\s*」|【\s*】/g, '')
    .replace(/[・\s]*・[・\s]*/g, '・')
    .replace(/\s+/g, ' ')
    .replace(/^[\s・〜\-–]+|[\s・〜\-–]+$/g, '');

  return Array.from(out).slice(0, SUBJECT_MAX).join('');
}
