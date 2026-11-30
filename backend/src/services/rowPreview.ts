// Row preview extraction — computes the compact field summary shown in list rows.
//
// Called server-side so large form_data JSONB never reaches the client.
// Only the extracted preview (subject/note chips + up to 2 numbers) is returned.
//
// Field → column mapping is driven by `row_role` (subject | amount | note):
//   subject → the row's title (first subject field) + extra subjects as chips
//   amount  → the 合計金額 column (number; optional row_compare_with for before→after)
//   note    → extra "label: value" chips shown under the subject
// Legacy `show_in_row` (boolean, no role) is still honored: text → subject,
// number/user_picker/route_entry → amount, anything else → note.
//
// Cross-schema comparison: a number field may set row_compare_with =
// '<field_name_in_other_schema>'; the two values are paired and is_different
// flags a mismatch (drives the amber before→after display).
import { withAutoSubject } from './subjectTemplate';

export interface RowTextPreview {
  label:    string;
  label_en: string;
  value:    string;
}

export interface RowNumberPreview {
  label:              string;
  label_en:           string;
  value:              number | null;
  compare_label?:     string;
  compare_label_en?:  string;
  compare_value?:     number | null;
  is_different:       boolean;
}

export interface RowPreview {
  text:    RowTextPreview | null;    // primary subject (kept for existing consumers)
  chips:   RowTextPreview[];         // subjects then notes, in order (cap MAX_CHIPS)
  numbers: RowNumberPreview[];       // amount fields, max 2
}

type RowRole = 'subject' | 'amount' | 'note';

// Cap the number of text chips surfaced in a row so a template that marks many
// fields can't make the row unbounded.
const MAX_CHIPS = 6;

// Fallback subject fields — used ONLY when a template assigns no subject role
// (or none has a value), so a row never shows a blank subject when the form
// clearly captured one. Checked against form_data keys directly (drift-proof).
const SUBJECT_FALLBACK_KEYS = [
  'subject', 'title', 'purpose', 'reason', 'content', 'summary',
  'description', 'item_name', 'details', 'name',
];

interface FieldDef {
  name:              string;
  label:             string;
  label_en?:         string;
  type:              string;
  show_in_row?:      boolean;
  row_role?:         RowRole;
  row_compare_with?: string;
  computed?:         boolean;
  sum_target?:       string;
  count_field?:      string;
  options?:          { value: string; label_ja?: string; label_en?: string }[];
  fields?:           FieldDef[]; // repeat_group children (skip for row preview)
}

interface Schema {
  fields: FieldDef[];
}

const TEXT_TYPES = new Set(['text', 'textarea', 'select']);
const AMOUNT_TYPES = new Set(['number', 'user_picker', 'route_entry']);

// Effective list-column role for a field. Explicit row_role wins; otherwise
// infer from the legacy show_in_row boolean by field type (backward compatible).
function effectiveRole(f: FieldDef): RowRole | null {
  if (f.row_role) return f.row_role;
  if (!f.show_in_row) return null;
  if (TEXT_TYPES.has(f.type)) return 'subject';
  if (AMOUNT_TYPES.has(f.type)) return 'amount';
  return 'note';
}

// field_group is a visual-only container; its children live flat at the top
// level. Expand groups so their fields are discoverable here too.
function flattenGroups(fields: FieldDef[]): FieldDef[] {
  const out: FieldDef[] = [];
  for (const f of fields) {
    if (f.type === 'field_group' && Array.isArray(f.fields)) out.push(...flattenGroups(f.fields));
    else out.push(f);
  }
  return out;
}

function toNum(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  const n = Number(raw);
  return isNaN(n) ? null : n;
}

// Human-readable value for a subject/note chip. Resolves select option labels,
// counts user_picker selections, sums route fares; otherwise stringifies.
function displayValue(f: FieldDef, data: Record<string, unknown>): string | null {
  const raw = data[f.name];
  if (f.type === 'select' && Array.isArray(f.options)) {
    const opt = f.options.find((o) => o.value === String(raw));
    if (opt?.label_ja) return opt.label_ja;
  }
  if (f.type === 'user_picker') {
    let arr: unknown[] = [];
    try { arr = Array.isArray(raw) ? raw : (typeof raw === 'string' ? JSON.parse(raw) : []); } catch { /* empty */ }
    return arr.length > 0 ? `${arr.length}` : null;
  }
  if (f.type === 'route_entry') {
    const routes = Array.isArray(raw) ? (raw as { fare?: unknown }[]) : [];
    const total = routes.reduce((s, r) => s + (Number(r.fare) || 0), 0);
    return total > 0 ? total.toLocaleString() : null;
  }
  if (raw === undefined || raw === null || String(raw).trim() === '') return null;
  return String(raw);
}

function pushAmount(
  f: FieldDef,
  data: Record<string, unknown>,
  otherData: Record<string, unknown>,
  otherFields: FieldDef[],
  numbers: RowNumberPreview[],
): void {
  if (numbers.length >= 2) return;

  if (f.type === 'user_picker') {
    const v = displayValue(f, data);
    if (v !== null) numbers.push({ label: f.label, label_en: f.label_en ?? f.label, value: Number(v), is_different: false });
    return;
  }
  if (f.type === 'route_entry') {
    const routes = Array.isArray(data[f.name]) ? (data[f.name] as { fare?: unknown }[]) : [];
    const total = routes.reduce((s, r) => s + (Number(r.fare) || 0), 0);
    if (total > 0) numbers.push({ label: f.label, label_en: f.label_en ?? f.label, value: total, is_different: false });
    return;
  }

  // number (or a non-numeric field an admin flagged Amount — coerced)
  const value = toNum(data[f.name]);
  let compareLabel: string | undefined;
  let compareLabelEn: string | undefined;
  let compareValue: number | null | undefined;
  let isDifferent = false;
  if (f.row_compare_with) {
    const other = otherFields.find((x) => x.name === f.row_compare_with);
    if (other) {
      compareLabel   = other.label;
      compareLabelEn = other.label_en ?? other.label;
      compareValue   = toNum(otherData[other.name]);
      isDifferent    = value !== null && compareValue !== null && value !== compareValue;
    }
  }
  numbers.push({
    label: f.label, label_en: f.label_en ?? f.label, value,
    compare_label: compareLabel, compare_label_en: compareLabelEn,
    compare_value: compareValue, is_different: isDifferent,
  });
}

interface Buckets {
  subjects: RowTextPreview[];
  notes:    RowTextPreview[];
  numbers:  RowNumberPreview[];
}

function processField(
  f:           FieldDef,
  data:        Record<string, unknown>,
  otherData:   Record<string, unknown>,
  otherFields: FieldDef[],
  out:         Buckets,
): void {
  const role = effectiveRole(f);
  if (!role) return;

  if (role === 'amount') { pushAmount(f, data, otherData, otherFields, out.numbers); return; }

  // subject / note — both render as text chips; only the bucket differs.
  const bucket = role === 'subject' ? out.subjects : out.notes;
  if (out.subjects.length + out.notes.length >= MAX_CHIPS) return;
  const value = displayValue(f, data);
  if (value !== null) bucket.push({ label: f.label, label_en: f.label_en ?? f.label, value });
}

export function extractRowPreview(
  ringiSchema:      Schema | null | undefined,
  formData:         Record<string, unknown> | null | undefined,
  settlementSchema: Schema | null | undefined,
  settlementData:   Record<string, unknown> | null | undefined,
): RowPreview {
  const ringiFields  = flattenGroups(ringiSchema?.fields  ?? []);
  const settleFields = flattenGroups(settlementSchema?.fields ?? []);
  /* 件名の自動作成: an empty templated 件名 shows its generated text (subjectTemplate.ts). */
  const ringiData    = withAutoSubject(formData      ?? {});
  const settleData   = withAutoSubject(settlementData ?? {});

  const out: Buckets = { subjects: [], notes: [], numbers: [] };

  // A ringi amount that a settlement field compares against would otherwise show
  // twice — once standalone, once as the settlement entry's baseline. Skip the
  // standalone one; the settlement entry alone carries the value (coloured when
  // it differs). Keeps a single amount per row instead of a redundant pair.
  const comparedRingiNames = new Set(
    settleFields.map((f) => f.row_compare_with).filter((n): n is string => !!n),
  );

  for (const f of ringiFields) {
    if (comparedRingiNames.has(f.name)) continue;
    processField(f, ringiData, settleData, settleFields, out);
  }
  for (const f of settleFields) processField(f, settleData, ringiData, ringiFields, out);

  // Subject fallback: no subject role produced a value, but the form likely
  // captured a subject-like field. Surface it so the row isn't blank.
  if (out.subjects.length === 0) {
    outer:
    for (const [data, fields] of [
      [ringiData,  ringiFields]  as const,
      [settleData, settleFields] as const,
    ]) {
      for (const key of SUBJECT_FALLBACK_KEYS) {
        const raw = data[key];
        if (raw !== undefined && raw !== null && String(raw).trim() !== '') {
          const f = fields.find((x) => x.name === key);
          if (f && !TEXT_TYPES.has(f.type)) continue; // subject is text
          out.subjects.push({
            label:    f?.label    ?? '件名',
            label_en: f?.label_en ?? f?.label ?? 'Subject',
            value:    String(raw),
          });
          break outer;
        }
      }
    }
  }

  // Amount fallback: no amount role produced a value — use grand_total if present
  // (saved by TransportationForm and other computed-total forms).
  if (out.numbers.length === 0) {
    for (const [data, fields, label] of [
      [ringiData,  ringiFields,  '合計金額'] as const,
      [settleData, settleFields, '合計金額'] as const,
    ]) {
      if (data.grand_total != null) {
        const val = toNum(data.grand_total);
        if (val !== null && val > 0) {
          const f = (fields as FieldDef[]).find((x) => x.name === 'grand_total');
          out.numbers.push({ label: f?.label ?? label, label_en: f?.label_en ?? 'Total', value: val, is_different: false });
          break;
        }
      }
    }
  }

  const chips = [...out.subjects, ...out.notes].slice(0, MAX_CHIPS);
  return { text: out.subjects[0] ?? null, chips, numbers: out.numbers };
}
